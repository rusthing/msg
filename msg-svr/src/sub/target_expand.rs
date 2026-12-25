//! # 投递目标展开与去重
//!
//! `msg_message_target` 里配的是**抽象目标**（用户 / 角色 / 组织 / 大屏 / 定位卡
//! 这类非人员类别），这里把它展开成「一个人 + 一个地址」：
//!
//! ```text
//! user  目标  → 用户ID
//! role  目标  → 角色下的全部用户
//! org   目标  → 组织（含下级，tree_code 前缀）下的全部用户
//! 其它类别   → 按类别上注册的规则展开：target_keys 从消息 labels 取目标标识
//!              （值内逗号分隔多个），allow_broadcast=false 时禁止空目标
//! ```
//!
//! 两条去重规则：
//!
//! 1. **人**：按用户 ID 去重，顺序 `user > role > org` 先到先得。同一人被多条
//!    目标命中时，只保留第一条命中的渠道配置，`origin` 把全部来源记下来
//!    （`user:2,role:2,org:1001`），便于回溯「这条投递是谁带来的」。
//!    落库时目标类别统一成 `user`、`target_id` 取用户 ID，所以 `msg_delivery_target`
//!    上原有的 `(delivery_id, target_category_id, target_id)` 唯一键就是人去重。
//! 2. **地址**：不同的人可能共用一个值班手机号 / 公共邮箱（source 侧唯一约束
//!    只管「一个人一个号」，管不住「多人同号」），因此再按 `(channel_id, 规范化地址)`
//!    去一次，先到先得，被抑制的渠道只打日志不建行。
//!
//! 展开结果为空（0 人）或某人的渠道都取不到地址时，不静默丢弃：目标行照样落库，
//! 状态记 `Skipped`，原因进日志，避免这类目标永远挂在「投递中」。
//!
//! ## 为什么直接查 Entity 而不是 Svc
//!
//! 展开要按 `Id in (...)` 批量取用户、按 `tree_code` 前缀取组织子树，Svc 的
//! QueryDto 只支持等值条件，一条消息会退化成 N 次往返。这里直接走 SeaORM 的
//! Entity 查询，全部批量，共 4～5 次往返。

use crate::cache::{ChannelCache, MessageCache, TargetCache, TargetCondition};
use crate::mo::msg_org::Entity as OrgEntity;
use crate::mo::msg_org_user::{Column as OrgUserCol, Entity as OrgUserEntity};
use crate::mo::msg_person::{Column as PersonCol, Entity as PersonEntity};
use crate::mo::msg_role::{Column as RoleCol, Entity as RoleEntity};
use crate::mo::msg_role_user::{Column as RoleUserCol, Entity as RoleUserEntity};
use crate::mo::msg_user::{Column as UserCol, Entity as UserEntity};
use msg_api::cst::ChannelCode;
use sea_orm::{ColumnTrait, ConnectionTrait, EntityTrait, QueryFilter};
use std::collections::{HashMap, HashSet};
use tracing::warn;

/// 目标类别编码（`msg_target_category.code` 的种子值）
const TC_USER: &str = "user";
const TC_ROLE: &str = "role";
const TC_ORG: &str = "org";
/// 一条非人员目标按类别配置最多展开多少个落地目标
const MAX_TARGET_IDS: usize = 32;
/// `user` 类别的固定 ID（种子 id=1）
///
/// 消息只配了 `role` / `org` 目标时，缓存里没有 `user` 类别的行可借 ID，展开
/// 出来的人仍要落成 `user` 类别，这里用种子值兜底。种子没上线前就定死为 1，
/// 改动种子必须同步改这里。
const TC_USER_ID_FALLBACK: u64 = 1;

/// `origin` 列宽（`msg_delivery_target.origin`，varchar(200)）
const ORIGIN_MAX_CHARS: usize = 200;

/// # 构造目标生效条件的匹配上下文
///
/// 事件编码、通知场景、催办级次是消息自身的事实，不允许发布方往 `labels` 里
/// 自己塞：先拷 `labels`，再**剔除 `eventCode` / `noticeType` / `noticeSeq`
/// 三个同名保留键**，最后写入消息自身的值（内置优先）。所以运营在目标条件里
/// 直接写这三个字段即可，即使发布方伪造同名 label 也不会生效。
pub(crate) fn condition_context(
    labels: &HashMap<String, String>,
    event_code: &str,
    notice_type: Option<&str>,
    notice_seq: Option<u16>,
) -> HashMap<String, String> {
    let mut ctx = labels.clone();
    for key in ["eventCode", "noticeType", "noticeSeq"] {
        ctx.remove(key);
    }
    ctx.insert("eventCode".to_string(), event_code.to_string());
    if let Some(notice_type) = notice_type {
        ctx.insert("noticeType".to_string(), notice_type.to_string());
    }
    if let Some(notice_seq) = notice_seq {
        ctx.insert("noticeSeq".to_string(), notice_seq.to_string());
    }
    ctx
}

/// # 渠道要的地址种类
///
/// 只有真正「打给某个人」的渠道需要地址；大屏、定位卡这类按连接 / 目标标识
/// 路由的渠道不参与地址解析，展开时地址留空。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum AddressKind {
    /// 手机号：用户 `mobile` 优先，人员档案 `mobile` 兜底
    Mobile,
    /// 邮箱：用户 `email` 优先，人员档案 `email` 兜底
    Email,
}

impl AddressKind {
    /// 渠道类型 → 地址种类；`None` 表示该渠道不需要地址
    ///
    /// 只有短信 / 邮件要把消息投到个人，其余渠道按连接或卡号路由，展开时不解析地址。
    ///
    /// 按渠道类型判断，**不是**按渠道名或编码：短信 / 邮件要地址，大屏与 NATS
    /// 不要。渠道类型认不出来时当作不需要地址，正好与「这个类型没有发送器、
    /// 投递会报渠道未实现」一致。
    fn of_channel(channel_type: &str) -> Option<Self> {
        match ChannelCode::from_code(channel_type)? {
            ChannelCode::Sms => Some(Self::Mobile),
            ChannelCode::Email => Some(Self::Email),
            ChannelCode::Websocket | ChannelCode::Nats | ChannelCode::Sse => None,
        }
    }
}

/// # 展开后的一个落地目标
#[derive(Debug, Clone)]
pub(crate) struct ExpandedTarget {
    /// 目标类别 ID（人一律 `user`；非人员类别沿用原类别）
    pub category_id: u64,
    /// 目标类别编码（任务下发用）
    pub category_code: String,
    /// 最终目标标识：用户 ID / 大屏标识 / 卡号等
    pub target_id: String,
    /// 命中的原始目标（`user:2,role:2,org:1001`），非人员类别为空
    pub origin: Option<String>,
    /// 该目标可投的渠道（地址已解析好）
    pub channels: Vec<ExpandedChannel>,
}

/// # 展开后的一个渠道 + 地址
#[derive(Debug, Clone)]
pub(crate) struct ExpandedChannel {
    pub channel: ChannelCache,
    /// 收件地址；不走地址的渠道为 `None`
    pub address: Option<String>,
}

/// # 没展开出可投目标的原目标
///
/// 落 `msg_delivery_target` 时状态记 `Skipped`，保留「这次投过这个类别」的事实。
#[derive(Debug, Clone)]
pub(crate) struct SkippedTarget {
    pub category_id: u64,
    pub category_code: String,
    /// 原始目标标识（保持配置里的值，便于按配置反查）
    pub target_id: String,
    pub origin: Option<String>,
    /// 落库原因说明（日志与人工排查用，不进库）
    pub reason: String,
}

/// # 一次展开的全部结果
#[derive(Debug, Default)]
pub(crate) struct ExpandOutcome {
    /// 可以投的目标
    pub targets: Vec<ExpandedTarget>,
    /// 0 人或全部无地址的目标
    pub skipped: Vec<SkippedTarget>,
    /// 因地址重复被抑制的渠道数（只做观测）
    pub suppressed: usize,
}

/// # 一个人的命中记录（展开过程中的中间态）
struct Hit<'a> {
    /// 第一条命中它的目标配置的渠道
    channels: &'a [ChannelCache],
    /// 命中的原始目标链
    origins: Vec<String>,
}

/// # 展开消息的全部目标
///
/// 只读：全部查询都在调用方给的事务 / 连接上跑，不写库。失败返回 `Err`，
/// 调用方按「可重投」处理（查询失败不是配置问题，重投有意义）。
///
/// `labels` 是发布方随消息上报的结构化标签：类别上配了 `target_keys` 时，
/// 目标标识从这里取，与模板渲染用的是同一份数据。
///
/// `condition` 是目标生效条件的匹配上下文：在 `labels` 基础上由消息中心注入
/// 内置字段 `eventCode` / `noticeType` / `noticeSeq`（见 `condition_context`），
/// 同名 labels 键被内置值覆盖。
pub(crate) async fn expand_targets<C>(
    db: &C,
    msg: &MessageCache,
    labels: &HashMap<String, String>,
    condition_context: &HashMap<String, String>,
) -> Result<ExpandOutcome, String>
where
    C: ConnectionTrait,
{
    let mut outcome = ExpandOutcome::default();

    // 消息带通知场景（超时催办）时，只允许显式配置了 noticeType 条件的目标命中，
    // 防止无条件/仅按其他标签分流的普通通知目标误收催办。普通通知没有
    // noticeType 键，要求 noticeType 的目标自然也不会命中。
    let notice_scoped = condition_context.contains_key(crate::cache::NOTICE_TYPE_KEY);

    // ── 0. 生效条件筛选 ──
    //
    // 只保留条件被这组上下文满足的目标：写法非法的记 Skipped 并剔除；未命中是
    // 正常配置（这条消息本来就不该发给它），不记 Skipped，否则每次投递都会给
    // 无关的目标刷一条审计。
    let active_targets: Vec<&TargetCache> = {
        let mut active = Vec::with_capacity(msg.targets.len());
        for target in &msg.targets {
            match &target.condition {
                TargetCondition::Invalid(_) => outcome.skipped.push(SkippedTarget {
                    category_id: target.target_category.id,
                    category_code: target.target_category.code.clone(),
                    target_id: target.target_id.clone(),
                    origin: Some(origin_of(&target.target_category.code, &target.target_id)),
                    reason: format!(
                        "生效条件写法非法，已跳过（{}）",
                        target.condition.describe()
                    ),
                }),
                condition if condition.allows(condition_context, notice_scoped) => {
                    active.push(target)
                }
                _ => {}
            }
        }
        active
    };

    // ── 0.1 人员类别的动态目标标识 ──
    //
    // 人员类别（user / role / org）历史上只认配置里写死的 `target_id`：发布方在
    // 登记模板时就得知道收件人是谁。可运行期才知道收件人的场景（「把待办催办发给
    // 当前轮次的任务办理人」）拿不到固定标识，只能随消息走。所以与大屏 / 定位卡
    // 同一口径：类别上配了 `target_keys` 时，空 `target_id` 表示「标识由消息
    // labels 给出」，这里先摊成多条带具体标识的目标，下游各分支继续按
    // `target_id` 处理，不必知道标识是配置给的还是消息给的。
    let materialized = materialize_person_targets(&active_targets, labels, &mut outcome);
    let active_targets: Vec<&TargetCache> = materialized.iter().collect();

    // 落人用的类别：优先借缓存里已有的 user 目标 ID，没有就用种子值
    let user_cat_id = msg
        .targets
        .iter()
        .find(|t| t.target_category.code == TC_USER)
        .map(|t| t.target_category.id)
        .unwrap_or(TC_USER_ID_FALLBACK);

    // 先到先得：Vec 保序（决定投递顺序与「地址重复留谁」），HashMap 做索引
    let mut hit_order: Vec<u64> = Vec::new();
    let mut hits: HashMap<u64, Hit<'_>> = HashMap::new();

    // ── 1. user 目标：target_id 就是用户 ID ──
    for target in active_targets
        .iter()
        .copied()
        .filter(|t| t.target_category.code == TC_USER)
    {
        match target.target_id.trim().parse::<u64>() {
            Ok(user_id) => add_hit(
                &mut hits,
                &mut hit_order,
                user_id,
                &target.channels,
                origin_of(&target.target_category.code, &target.target_id),
            ),
            Err(_) => outcome.skipped.push(SkippedTarget {
                category_id: target.target_category.id,
                category_code: target.target_category.code.clone(),
                target_id: target.target_id.clone(),
                origin: Some(origin_of(&target.target_category.code, &target.target_id)),
                reason: format!(
                    "用户目标的 target_id 不是合法用户ID（{:?}）",
                    target.target_id
                ),
            }),
        }
    }

    // ── 2. role 目标：角色下的全部用户 ──
    let role_targets: Vec<&TargetCache> = active_targets
        .iter()
        .copied()
        .filter(|t| t.target_category.code == TC_ROLE)
        .collect();
    if !role_targets.is_empty() {
        let mut role_ids: Vec<i64> = Vec::new();
        for target in &role_targets {
            match target.target_id.trim().parse::<i64>() {
                Ok(id) => role_ids.push(id),
                Err(_) => outcome.skipped.push(SkippedTarget {
                    category_id: target.target_category.id,
                    category_code: target.target_category.code.clone(),
                    target_id: target.target_id.clone(),
                    origin: Some(origin_of(&target.target_category.code, &target.target_id)),
                    reason: format!(
                        "角色目标的 target_id 不是合法角色ID（{:?}）",
                        target.target_id
                    ),
                }),
            }
        }
        role_ids.sort_unstable();
        role_ids.dedup();

        let roles = RoleEntity::find()
            .filter(RoleCol::Id.is_in(role_ids.clone()))
            .all(db)
            .await
            .map_err(|e| format!("查询角色失败: {e}"))?;
        let role_enabled: HashMap<i64, bool> = roles.iter().map(|r| (r.id, r.enabled)).collect();

        // 不启用的角色整条跳过：配置里点过停用就是不想再发给它
        let active_role_ids: Vec<i64> = role_ids
            .iter()
            .copied()
            .filter(|id| role_enabled.get(id).copied().unwrap_or(false))
            .collect();
        for target in &role_targets {
            let Ok(id) = target.target_id.trim().parse::<i64>() else {
                continue;
            };
            if !role_enabled.contains_key(&id) {
                outcome.skipped.push(SkippedTarget {
                    category_id: target.target_category.id,
                    category_code: target.target_category.code.clone(),
                    target_id: target.target_id.clone(),
                    origin: Some(origin_of(&target.target_category.code, &target.target_id)),
                    reason: format!("角色 {id} 不在投影中（adm 未同步）"),
                });
            } else if !role_enabled[&id] {
                outcome.skipped.push(SkippedTarget {
                    category_id: target.target_category.id,
                    category_code: target.target_category.code.clone(),
                    target_id: target.target_id.clone(),
                    origin: Some(origin_of(&target.target_category.code, &target.target_id)),
                    reason: format!("角色 {id} 已停用"),
                });
            }
        }

        if !active_role_ids.is_empty() {
            let members = RoleUserEntity::find()
                .filter(RoleUserCol::RoleId.is_in(active_role_ids.clone()))
                .all(db)
                .await
                .map_err(|e| format!("查询角色成员失败: {e}"))?;

            // 归属到配置里的角色 ID（不是成员行），origin 才指向原始配置
            let mut member_by_role: HashMap<i64, Vec<i64>> = HashMap::new();
            for m in members {
                member_by_role.entry(m.role_id).or_default().push(m.user_id);
            }
            for target in &role_targets {
                let Ok(id) = target.target_id.trim().parse::<i64>() else {
                    continue;
                };
                let Some(users) = member_by_role.get(&id) else {
                    continue;
                };
                for user_id in users {
                    if *user_id < 0 {
                        continue;
                    }
                    add_hit(
                        &mut hits,
                        &mut hit_order,
                        *user_id as u64,
                        &target.channels,
                        origin_of(&target.target_category.code, &target.target_id),
                    );
                }
            }
        }
    }

    // ── 3. org 目标：组织及其下级 ──
    let org_targets: Vec<&TargetCache> = active_targets
        .iter()
        .copied()
        .filter(|t| t.target_category.code == TC_ORG)
        .collect();
    if !org_targets.is_empty() {
        // 整棵组织树一次取回：禁用的连带（上级停用 → 子树都不投）必须在祖先链上
        // 判断，只查子树拿不到祖先的开关。
        let orgs = OrgEntity::find()
            .all(db)
            .await
            .map_err(|e| format!("查询组织树失败: {e}"))?;
        let disabled_codes: HashSet<&str> = orgs
            .iter()
            .filter(|o| !o.enabled)
            .map(|o| o.tree_code.as_str())
            .collect();

        let mut member_org_ids: Vec<i64> = Vec::new();
        for target in &org_targets {
            let Ok(id) = target.target_id.trim().parse::<i64>() else {
                outcome.skipped.push(SkippedTarget {
                    category_id: target.target_category.id,
                    category_code: target.target_category.code.clone(),
                    target_id: target.target_id.clone(),
                    origin: Some(origin_of(&target.target_category.code, &target.target_id)),
                    reason: format!(
                        "组织目标的 target_id 不是合法组织ID（{:?}）",
                        target.target_id
                    ),
                });
                continue;
            };
            let Some(org) = orgs.iter().find(|o| o.id == id) else {
                outcome.skipped.push(SkippedTarget {
                    category_id: target.target_category.id,
                    category_code: target.target_category.code.clone(),
                    target_id: target.target_id.clone(),
                    origin: Some(origin_of(&target.target_category.code, &target.target_id)),
                    reason: format!("组织 {id} 不在投影中（adm 未同步）"),
                });
                continue;
            };
            if blocked(&org.tree_code, &disabled_codes) {
                outcome.skipped.push(SkippedTarget {
                    category_id: target.target_category.id,
                    category_code: target.target_category.code.clone(),
                    target_id: target.target_id.clone(),
                    origin: Some(origin_of(&target.target_category.code, &target.target_id)),
                    reason: format!("组织 {id} 或其上级已停用"),
                });
                continue;
            }

            let parent_code = org.tree_code.clone();
            let target_orgs: Vec<i64> = orgs
                .iter()
                .filter(|o| o.tree_code.starts_with(&parent_code))
                .filter(|o| !blocked(&o.tree_code, &disabled_codes))
                .map(|o| o.id)
                .collect();
            if target_orgs.is_empty() {
                outcome.skipped.push(SkippedTarget {
                    category_id: target.target_category.id,
                    category_code: target.target_category.code.clone(),
                    target_id: target.target_id.clone(),
                    origin: Some(origin_of(&target.target_category.code, &target.target_id)),
                    reason: format!("组织 {id} 及其下级已全部停用"),
                });
                continue;
            }
            member_org_ids.extend(target_orgs);
        }

        member_org_ids.sort_unstable();
        member_org_ids.dedup();

        if !member_org_ids.is_empty() {
            let members = OrgUserEntity::find()
                .filter(OrgUserCol::OrgId.is_in(member_org_ids))
                .all(db)
                .await
                .map_err(|e| format!("查询组织成员失败: {e}"))?;

            // 成员行只记「哪个组织」，origin 要指回配置里的组织目标
            for target in &org_targets {
                let Ok(id) = target.target_id.trim().parse::<i64>() else {
                    continue;
                };
                let Some(org) = orgs.iter().find(|o| o.id == id) else {
                    continue;
                };
                if blocked(&org.tree_code, &disabled_codes) {
                    continue;
                }
                let parent_code = org.tree_code.clone();
                let sub_ids: HashSet<i64> = orgs
                    .iter()
                    .filter(|o| o.tree_code.starts_with(&parent_code))
                    .map(|o| o.id)
                    .collect();
                for m in members.iter().filter(|m| sub_ids.contains(&m.org_id)) {
                    if m.user_id < 0 {
                        continue;
                    }
                    add_hit(
                        &mut hits,
                        &mut hit_order,
                        m.user_id as u64,
                        &target.channels,
                        origin_of(&target.target_category.code, &target.target_id),
                    );
                }
            }
        }
    }

    // ── 4. 非人员类别（大屏、定位卡、自定义类别）：按类别上声明的规则展开 ──
    //
    //   类别配了 `target_keys`：目标标识从消息 labels 按序取（值内逗号分隔多个），
    //   一条配置拆成多条落地目标；没配就用配置的 `target_id`。
    //   `allow_broadcast=false` 的类别不接受空 target_id，直接记 Skipped——
    //   「哪类目标不能广播」由类别 owner 注册时声明，这里不做任何特例判断。
    let mut non_person_seen: HashMap<(u64, String), usize> = HashMap::new();
    for target in active_targets
        .iter()
        .copied()
        .filter(|t| !matches!(t.target_category.code.as_str(), TC_USER | TC_ROLE | TC_ORG))
    {
        let needs_address = target
            .channels
            .iter()
            .any(|c| AddressKind::of_channel(&c.channel_type).is_some());
        if needs_address {
            // 这类目标没有地址可取，配了短信 / 邮件只会落 Skipped
            outcome.skipped.push(SkippedTarget {
                category_id: target.target_category.id,
                category_code: target.target_category.code.clone(),
                target_id: target.target_id.clone(),
                origin: None,
                reason: format!(
                    "目标类别 {} 配了需要地址的渠道，但该类目标没有地址",
                    target.target_category.code
                ),
            });
            continue;
        }

        let (ids, truncated) = target_ids_of(&target.target_id, &target.target_category, labels);
        if truncated {
            warn!(
                "目标标识超过 {} 个，只投前 {} 个: category={}, event_code={}",
                MAX_TARGET_IDS, MAX_TARGET_IDS, target.target_category.code, msg.event_code
            );
        }
        if ids.is_empty() {
            outcome.skipped.push(SkippedTarget {
                category_id: target.target_category.id,
                category_code: target.target_category.code.clone(),
                target_id: target.target_id.clone(),
                origin: None,
                reason: empty_target_reason(target),
            });
            continue;
        }

        for id in ids {
            // 同一类别的多条配置可能展开出同一个标识：合并渠道，只落一行
            let key = (target.target_category.id, id.clone());
            if let Some(&idx) = non_person_seen.get(&key) {
                let existing = &mut outcome.targets[idx];
                for channel in &target.channels {
                    if existing.channels.iter().any(|c| c.channel.id == channel.id) {
                        continue;
                    }
                    existing.channels.push(ExpandedChannel {
                        channel: channel.clone(),
                        address: None,
                    });
                }
                continue;
            }
            non_person_seen.insert(key, outcome.targets.len());
            outcome.targets.push(ExpandedTarget {
                category_id: target.target_category.id,
                category_code: target.target_category.code.clone(),
                target_id: id,
                origin: None,
                channels: target
                    .channels
                    .iter()
                    .map(|c| ExpandedChannel {
                        channel: c.clone(),
                        address: None,
                    })
                    .collect(),
            });
        }
    }

    // ── 5. 解析用户地址，生成落地目标 ──
    if !hit_order.is_empty() {
        let user_ids: Vec<i64> = hit_order.iter().map(|id| *id as i64).collect();
        let users = UserEntity::find()
            .filter(UserCol::Id.is_in(user_ids))
            .all(db)
            .await
            .map_err(|e| format!("查询用户失败: {e}"))?;
        let user_by_id: HashMap<i64, &_> = users.iter().map(|u| (u.id, u)).collect();

        let person_ids: Vec<i64> = users.iter().filter_map(|u| u.person_id).collect();
        let persons = if person_ids.is_empty() {
            Vec::new()
        } else {
            PersonEntity::find()
                .filter(PersonCol::Id.is_in(person_ids))
                .all(db)
                .await
                .map_err(|e| format!("查询人员档案失败: {e}"))?
        };
        let person_by_id: HashMap<i64, &_> = persons.iter().map(|p| (p.id, p)).collect();

        // 地址去重：同一个人已定，不同的人共用同一个号才可能撞
        let mut taken: HashMap<(u64, String), u64> = HashMap::new();

        for user_id in hit_order {
            let hit = hits
                .remove(&user_id)
                .expect("hit_order 与 hits 同步维护，这里必存在");
            let origin = Some(truncate_origin(hit.origins.join(",")));

            let Some(user) = user_by_id.get(&(user_id as i64)) else {
                outcome.skipped.push(SkippedTarget {
                    category_id: user_cat_id,
                    category_code: TC_USER.to_string(),
                    target_id: user_id.to_string(),
                    origin,
                    reason: format!("用户 {user_id} 不在投影中（adm 未同步）"),
                });
                continue;
            };
            if !user.enabled {
                outcome.skipped.push(SkippedTarget {
                    category_id: user_cat_id,
                    category_code: TC_USER.to_string(),
                    target_id: user_id.to_string(),
                    origin,
                    reason: format!("用户 {user_id} 已停用"),
                });
                continue;
            }
            let person = user.person_id.and_then(|id| person_by_id.get(&id));

            let mut routes: Vec<ExpandedChannel> = Vec::new();
            for channel in hit.channels {
                let address = match AddressKind::of_channel(&channel.channel_type) {
                    None => None,
                    Some(kind) => {
                        let raw = match kind {
                            AddressKind::Mobile => user
                                .mobile
                                .as_deref()
                                .filter(|v| !v.trim().is_empty())
                                .or_else(|| {
                                    person.and_then(|p| {
                                        p.mobile.as_deref().filter(|v| !v.trim().is_empty())
                                    })
                                }),
                            AddressKind::Email => user
                                .email
                                .as_deref()
                                .filter(|v| !v.trim().is_empty())
                                .or_else(|| {
                                    person.and_then(|p| {
                                        p.email.as_deref().filter(|v| !v.trim().is_empty())
                                    })
                                }),
                        };
                        match raw {
                            Some(value) => Some(normalize_address(value)),
                            None => {
                                // 这个渠道取不到地址：跳过这一路，但这个人还有别的渠道可投
                                warn!(
                                    "用户 {user_id} 无 {:?} 地址，跳过渠道 {}（消息 {}）",
                                    kind, channel.channel_type, msg.event_code
                                );
                                continue;
                            }
                        }
                    }
                };

                if let Some(addr) = &address {
                    match taken.get(&(channel.id, addr.clone())) {
                        Some(owner) => {
                            // 不同人共用同一个号：先到先得，后者这一路不发
                            warn!(
                                "地址重复，抑制后到的渠道: channel={}, address={addr}, 已归用户 {owner}, 本次用户 {user_id}（消息 {}）",
                                channel.channel_type, msg.event_code
                            );
                            outcome.suppressed += 1;
                            continue;
                        }
                        None => {
                            taken.insert((channel.id, addr.clone()), user_id);
                        }
                    }
                }

                routes.push(ExpandedChannel {
                    channel: channel.clone(),
                    address,
                });
            }

            if routes.is_empty() {
                outcome.skipped.push(SkippedTarget {
                    category_id: user_cat_id,
                    category_code: TC_USER.to_string(),
                    target_id: user_id.to_string(),
                    origin,
                    reason: format!("用户 {user_id} 在本次目标配置的渠道上都没有可用地址"),
                });
                continue;
            }

            outcome.targets.push(ExpandedTarget {
                category_id: user_cat_id,
                category_code: TC_USER.to_string(),
                target_id: user_id.to_string(),
                origin,
                channels: routes,
            });
        }
    }

    Ok(outcome)
}

/// # 人员类别的动态目标标识
///
/// 人员类别（user / role / org）的目标行只要写了 `target_id`，那份配置就绑死了
/// 一个收件人；这在「登记模板时就知道发给谁」的报警场景够用，但运行期才知道收件人
/// 的场景不行——待办催办要发给「这一轮的任务办理人」，模板登记时根本不知道是谁。
///
/// 所以人员类别也接受「标识由消息给」：类别上配了 `target_keys`（例如用户类别配
/// `userIds`），目标行的 `target_id` 留空，投递时按序在消息 labels 里找第一个有值
/// 的键，逗号分隔多个标识。展开后每条目标只带一个标识，下游 user / role / org
/// 三个分支照旧按 `target_id` 处理。
///
/// 三条边界：
/// - 写了具体 `target_id` 的目标一律不动：那是运营的明确指定，不能被消息里的标签
///   改写，否则一个发布方就能把消息发到没配过的收件人；
/// - 类别没配 `target_keys` 时保持原样，下游继续按「标识非法 / 不允许广播」记
///   Skipped，历史口径不变；
/// - 配了 `target_keys` 但 labels 里一个键都没有，记 Skipped 后丢弃这条目标：
///   配置已经声明「标识来自消息」，消息没给就是这条投递不该发生。
fn materialize_person_targets(
    targets: &[&TargetCache],
    labels: &HashMap<String, String>,
    outcome: &mut ExpandOutcome,
) -> Vec<TargetCache> {
    let mut materialized = Vec::with_capacity(targets.len());
    for target in targets {
        let category = &target.target_category;
        let is_person = matches!(category.code.as_str(), TC_USER | TC_ROLE | TC_ORG);
        if !is_person || !target.target_id.trim().is_empty() {
            materialized.push((*target).clone());
            continue;
        }
        let (ids, truncated) = target_ids_of(&target.target_id, category, labels);
        if truncated {
            warn!(
                category = %category.code,
                "消息 labels 里的目标标识超过 {MAX_TARGET_IDS} 个，已截断"
            );
        }
        if ids.is_empty() {
            outcome.skipped.push(SkippedTarget {
                category_id: category.id,
                category_code: category.code.clone(),
                target_id: target.target_id.clone(),
                origin: Some(origin_of(&category.code, &target.target_id)),
                reason: empty_target_reason(target),
            });
            continue;
        }
        for id in ids {
            let mut item = (*target).clone();
            item.target_id = id;
            materialized.push(item);
        }
    }
    materialized
}

/// # 非人员类别的目标标识
///
/// 三级规则，从具体到泛化：
///
/// 1. 目标行写了具体 `target_id`：就是它——一条配置指定一个目标，最具体；
/// 2. `target_id` 为空（按类别广播）且类别配了 `target_keys`：按顺序在消息
///    labels 里找第一个有值的键，值内用逗号分隔多个目标；一个键都没值返回空
///    列表（调用方记 Skipped）；
/// 3. `target_id` 为空且没配 `target_keys`：空串在允许广播的类别里仍是一条落地
///    目标（沿用历史广播语义），不允许广播的类别直接没有标识。
fn target_ids_of(
    target_id: &str,
    category: &crate::cache::TargetCategoryCache,
    labels: &HashMap<String, String>,
) -> (Vec<String>, bool) {
    let explicit = target_id.trim();
    if !explicit.is_empty() {
        return (vec![explicit.to_string()], false);
    }
    let keys = category
        .target_keys
        .as_deref()
        .map(str::trim)
        .filter(|keys| !keys.is_empty());

    let Some(keys) = keys else {
        // 没配 keys：走到这里 target_id 一定是空串，「类别全部目标」是一条落地目标
        if !category.allow_broadcast {
            return (Vec::new(), false);
        }
        return (vec![String::new()], false);
    };

    let raw = keys
        .split(',')
        .map(str::trim)
        .filter(|key| !key.is_empty())
        .find_map(|key| labels.get(key).map(|v| v.trim()).filter(|v| !v.is_empty()));
    let Some(raw) = raw else {
        return (Vec::new(), false);
    };

    // 去重保序：同一个标识重复出现只发一次
    let mut ids = Vec::new();
    let mut seen = HashSet::new();
    for id in raw.split(',').map(str::trim).filter(|id| !id.is_empty()) {
        if seen.insert(id) {
            ids.push(id.to_string());
        }
    }
    let truncated = ids.len() > MAX_TARGET_IDS;
    ids.truncate(MAX_TARGET_IDS);
    (ids, truncated)
}

/// 空目标的跳过原因：区分「类别禁止广播」与「标签里没有目标标识」
fn empty_target_reason(target: &TargetCache) -> String {
    match target
        .target_category
        .target_keys
        .as_deref()
        .map(str::trim)
        .filter(|keys| !keys.is_empty())
    {
        Some(keys) => format!(
            "目标类别 {} 从消息 labels 取目标标识，但 labels 中没有配置的键（{keys}）",
            target.target_category.code
        ),
        None if !target.target_category.allow_broadcast => format!(
            "目标类别 {} 不允许广播，但 target_id 为空",
            target.target_category.code
        ),
        None => String::new(),
    }
}

/// # 祖先链上（含自身）有没有停用的组织
///
/// 组织停用是连带的：上级关了，整棵子树都不投。只判断目标组织自己的 `enabled`
/// 会把「上级停用但下级还开着」的组织照发出去，所以沿树编码逐段回溯。
fn blocked(tree_code: &str, disabled_codes: &HashSet<&str>) -> bool {
    (3..=tree_code.len()).step_by(3).any(|len| {
        tree_code
            .get(..len)
            .map(|prefix| disabled_codes.contains(prefix))
            .unwrap_or(false)
    })
}

/// 记一次命中
/// 记一次命中：同一个人只保留第一条命中的渠道配置，来源全部记下来
fn add_hit<'a>(
    hits: &mut HashMap<u64, Hit<'a>>,
    hit_order: &mut Vec<u64>,
    user_id: u64,
    channels: &'a [ChannelCache],
    origin: String,
) {
    if let Some(hit) = hits.get_mut(&user_id) {
        hit.origins.push(origin);
        return;
    }
    hit_order.push(user_id);
    hits.insert(
        user_id,
        Hit {
            channels,
            origins: vec![origin],
        },
    );
}

/// `origin` 片段：`类别:原始目标标识`
fn origin_of(category_code: &str, target_id: &str) -> String {
    format!("{category_code}:{target_id}")
}

/// 地址规范化：去首尾空白、手机号去掉中间的空格与连字符
///
/// 只做「同号不同写法」的归一，不做号码合法性校验（那是 adm 侧的活）。
fn normalize_address(value: &str) -> String {
    let trimmed = value.trim();
    if trimmed
        .chars()
        .all(|c| c.is_ascii_digit() || matches!(c, ' ' | '-' | '+'))
    {
        trimmed
            .chars()
            .filter(|c| !matches!(c, ' ' | '-'))
            .collect()
    } else {
        trimmed.to_lowercase()
    }
}

/// `origin` 按列宽截断（按字符，避免切出坏字符）
fn truncate_origin(mut origin: String) -> String {
    if origin.chars().count() <= ORIGIN_MAX_CHARS {
        return origin;
    }
    origin = origin.chars().take(ORIGIN_MAX_CHARS).collect();
    origin
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 手机号去空格 / 连字符；邮箱转小写；非号码不做字符清洗
    #[test]
    fn normalize_address_keeps_same_number_in_one_form() {
        assert_eq!(normalize_address(" 138 0013-8000 "), "13800138000");
        assert_eq!(normalize_address("+86 138-0013-8000"), "+8613800138000");
        assert_eq!(normalize_address(" Foo@Example.COM "), "foo@example.com");
    }

    /// origin 按字符截断，超长不留坏字符
    #[test]
    fn truncate_origin_counts_chars() {
        let short = "user:2,role:2".to_string();
        assert_eq!(truncate_origin(short.clone()), short);

        let long = "org:1001,".repeat(40);
        let cut = truncate_origin(long.clone());
        assert_eq!(cut.chars().count(), ORIGIN_MAX_CHARS);
        assert!(long.starts_with(&cut));
    }

    /// 组织停用要连带整棵子树：只判自己是漏的，最典型的是「上级停用、下级还开着」
    #[test]
    fn blocked_covers_ancestors() {
        let disabled: HashSet<&str> = HashSet::from(["001", "001002"]);
        assert!(blocked("001", &disabled), "自身停用");
        assert!(blocked("001002", &disabled), "自身停用");
        assert!(blocked("001002003", &disabled), "上级停用要连带");
        assert!(blocked("001002003004", &disabled), "隔代上级停用也要连带");
        assert!(!blocked("002", &disabled), "无关分支");
        assert!(!blocked("002001", &disabled), "无关分支的下级");
    }

    /// 渠道 → 地址种类：只有短信 / 邮件要地址，大屏与 NATS 不要
    #[test]
    fn only_personal_channels_need_address() {
        assert_eq!(AddressKind::of_channel("sms"), Some(AddressKind::Mobile));
        assert_eq!(AddressKind::of_channel("email"), Some(AddressKind::Email));
        assert_eq!(AddressKind::of_channel("websocket"), None);
        assert_eq!(AddressKind::of_channel("nats"), None);
        // 定位卡渠道的类型已从 locator 改成 nats；旧值不再认识
        assert_eq!(AddressKind::of_channel("locator"), None);
        // 任何未登记的类型都不解析地址
        assert_eq!(AddressKind::of_channel("unknown"), None);
    }

    /// 生效条件：空串与 `{}` 都是无条件，永远命中
    #[test]
    fn condition_any_always_hits() {
        let none = labels(&[]);
        assert!(TargetCondition::parse("").hit(&none));
        assert!(TargetCondition::parse("   ").hit(&none));
        assert!(TargetCondition::parse("{}").hit(&none));
    }

    /// 生效条件：键值全部命中才生效，缺一个都不行
    #[test]
    fn condition_requires_all_pairs() {
        let l = labels(&[
            ("policyCode", "alarm.dtw.sos"),
            ("timeoutKind", "unconfirmed"),
        ]);
        assert!(TargetCondition::parse(r#"{"policyCode":"alarm.dtw.sos"}"#).hit(&l));
        // 别的报警事件不命中
        assert!(!TargetCondition::parse(r#"{"policyCode":"alarm.dtw.gather"}"#).hit(&l));
        // 多要求一个 labels 里没有的键 -> 不命中
        assert!(
            !TargetCondition::parse(r#"{"policyCode":"alarm.dtw.sos","alertLevelId":"84"}"#)
                .hit(&l)
        );
    }

    /// 生效条件：数字与布尔按字符串比较（运营填 84 与 labels 的 "84" 相等）
    #[test]
    fn condition_coerces_scalar_values() {
        let l = labels(&[("alertLevelId", "84"), ("simulated", "true")]);
        assert!(TargetCondition::parse(r#"{"alertLevelId":84}"#).hit(&l));
        assert!(TargetCondition::parse(r#"{"simulated":true}"#).hit(&l));
    }

    /// 生效条件写法非法时必须不命中——退化成无条件会把该只发某个事件的目标变全量
    #[test]
    fn condition_invalid_never_hits() {
        for raw in [
            r#"{"a":}"#,
            r#"[1,2]"#,
            r#"{"a":{"b":1}}"#,
            r#"{"":{"a":"1"}}"#,
        ] {
            let condition = TargetCondition::parse(raw);
            assert!(
                matches!(condition, TargetCondition::Invalid(_)),
                "应判为非法: {raw}"
            );
            assert!(!condition.hit(&labels(&[])), "非法条件不能命中: {raw}");
            assert!(
                !condition.hit(&labels(&[("a", "1")])),
                "非法条件不能命中: {raw}"
            );
        }
    }

    fn labels(pairs: &[(&str, &str)]) -> HashMap<String, String> {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    }

    fn category(
        allow_broadcast: bool,
        target_keys: Option<&str>,
    ) -> crate::cache::TargetCategoryCache {
        crate::cache::TargetCategoryCache {
            id: 5,
            code: "locator-card-no".to_string(),
            name: "定位卡-卡号".to_string(),
            allow_broadcast,
            target_keys: target_keys.map(str::to_string),
        }
    }

    /// 每个目标类别只认自己配置的键：卡号清单 / 单卡 / 区域 ID 互不串台
    ///
    /// 报警中心按白名单透传，labels 可能同时带着多个键；类别的 `target_keys`
    /// 只列了哪些键就从哪些键取，没列的键不会兜底。「定位卡-卡号」列了两个键，
    /// 按序取第一个有值的：有清单用清单，没清单才退回单卡。
    #[test]
    fn target_ids_take_only_category_configured_key() {
        let all = labels(&[
            ("locatorCode", "C001"),
            ("locatorCodes", "C001,C002"),
            ("regionId", "9"),
        ]);
        // 定位卡-卡号：清单优先，展开成两张卡
        let (ids, _) = target_ids_of("", &category(false, Some("locatorCodes,locatorCode")), &all);
        assert_eq!(ids, vec!["C001".to_string(), "C002".to_string()]);
        // 清单键没值时退回单卡键；区域 ID 不会被卡号类别取走
        let single = labels(&[
            ("locatorCodes", "  "),
            ("locatorCode", "C001"),
            ("regionId", "9"),
        ]);
        let (ids, _) = target_ids_of(
            "",
            &category(false, Some("locatorCodes,locatorCode")),
            &single,
        );
        assert_eq!(ids, vec!["C001".to_string()]);
        // 超员：区域目标只认 regionId
        let (ids, _) = target_ids_of("", &category(false, Some("regionId")), &all);
        assert_eq!(ids, vec!["9".to_string()]);
    }

    /// 目标行写了具体 target_id 时不再看 labels：定向一条就只发一条
    #[test]
    fn explicit_target_id_wins_over_keys() {
        let all = labels(&[("locatorCodes", "C001,C002")]);
        let (ids, _) = target_ids_of("C009", &category(false, Some("locatorCodes")), &all);
        assert_eq!(ids, vec!["C009".to_string()]);
        // 允许广播的类别也一样：写了具体目标就不是广播
        let (ids, _) = target_ids_of("C009", &category(true, Some("locatorCodes")), &all);
        assert_eq!(ids, vec!["C009".to_string()]);
    }

    /// 逗号分隔、空白与重复剔除、保序；空 labels / 空串不产生标识
    #[test]
    fn target_ids_split_trim_and_dedupe() {
        let cat = category(false, Some("locatorCodes"));
        let value = labels(&[("locatorCodes", " C1 ,, C2,C1,  ,C3 ")]);
        let (ids, truncated) = target_ids_of("", &cat, &value);
        assert_eq!(
            ids,
            vec!["C1".to_string(), "C2".to_string(), "C3".to_string()]
        );
        assert!(!truncated);

        assert!(target_ids_of("", &cat, &labels(&[])).0.is_empty());
        assert!(
            target_ids_of("", &cat, &labels(&[("locatorCodes", "   ")]))
                .0
                .is_empty()
        );
    }

    /// 超过 32 个截断，并标记 truncated
    #[test]
    fn target_ids_cap_at_limit() {
        let cat = category(false, Some("locatorCodes"));
        let raw = (0..40)
            .map(|i| format!("C{i:02}"))
            .collect::<Vec<_>>()
            .join(",");
        let (ids, truncated) = target_ids_of("", &cat, &labels(&[("locatorCodes", raw.as_str())]));
        assert_eq!(ids.len(), MAX_TARGET_IDS);
        assert!(truncated);
        assert_eq!(ids.first().map(String::as_str), Some("C00"));
        assert_eq!(ids.last().map(String::as_str), Some("C31"));

        let raw = (0..32)
            .map(|i| format!("C{i:02}"))
            .collect::<Vec<_>>()
            .join(",");
        let (ids, truncated) = target_ids_of("", &cat, &labels(&[("locatorCodes", raw.as_str())]));
        assert_eq!(ids.len(), MAX_TARGET_IDS);
        assert!(!truncated);
    }

    /// 没配标识键：用配置的 target_id；空目标按 allow_broadcast 决定
    #[test]
    fn target_ids_without_keys_follow_broadcast_flag() {
        let cat = category(true, None);
        assert_eq!(
            target_ids_of("S01", &cat, &labels(&[])).0,
            vec!["S01".to_string()]
        );
        // 允许广播：空目标仍是一条落地目标，沿用历史语义
        assert_eq!(target_ids_of("", &cat, &labels(&[])).0, vec![String::new()]);

        // 禁止广播：空目标没有落地标识，交给调用方记 Skipped
        let strict = category(false, None);
        assert!(target_ids_of("", &strict, &labels(&[])).0.is_empty());
    }

    /// 人员类别（user / role / org）也能从 labels 取标识
    ///
    /// 待办催办要发给「这一轮的任务办理人」，模板登记时不知道是谁，只能把标识放在
    /// 消息里；配置侧写空 target_id + 类别上配 userIds，展开成每个用户一条。
    fn person_target(code: &str, target_id: &str, keys: Option<&str>) -> TargetCache {
        let mut cat = category(false, keys);
        cat.code = code.to_string();
        TargetCache {
            id: 7,
            target_category: cat,
            target_id: target_id.to_string(),
            match_labels: String::new(),
            condition: TargetCondition::Any,
            channels: Vec::new(),
        }
    }

    #[test]
    fn person_targets_take_ids_from_labels() {
        let user = person_target(TC_USER, "", Some("userIds"));
        let role = person_target(TC_ROLE, "", Some("roleIds"));
        let all = labels(&[
            ("subjects", "user:2,role:9"),
            ("userIds", "2, 3"),
            ("roleIds", "9"),
        ]);
        let targets = vec![&user, &role];
        let mut outcome = ExpandOutcome::default();
        let out = materialize_person_targets(&targets, &all, &mut outcome);

        assert!(outcome.skipped.is_empty(), "取到标识不该记 Skipped");
        assert_eq!(out.len(), 3);
        assert_eq!(out[0].target_id, "2");
        assert_eq!(out[1].target_id, "3");
        assert_eq!(out[2].target_id, "9");
        assert_eq!(out[2].target_category.code, TC_ROLE);
        // 展开出来的目标是复制品，原配置对象不被改写
        assert_eq!(user.target_id, "");
    }

    /// 写了具体 target_id 的人员目标不被消息里的标签改写
    #[test]
    fn person_targets_keep_explicit_id() {
        let user = person_target(TC_USER, "2", Some("userIds"));
        let all = labels(&[("userIds", "9")]);
        let mut outcome = ExpandOutcome::default();
        let out = materialize_person_targets(&[&user], &all, &mut outcome);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].target_id, "2");
        assert!(outcome.skipped.is_empty());
    }

    /// 声明了从 labels 取标识却没给值：这条目标不投，记 Skipped
    #[test]
    fn person_targets_without_labels_are_skipped() {
        let user = person_target(TC_USER, "", Some("userIds"));
        let mut outcome = ExpandOutcome::default();
        let out = materialize_person_targets(&[&user], &labels(&[]), &mut outcome);
        assert!(out.is_empty());
        assert_eq!(outcome.skipped.len(), 1);
        assert!(outcome.skipped[0].reason.contains("userIds"));
    }

    /// 没配标识键的人员目标保持原样，历史口径（非法标识 / 不允许广播）不变
    #[test]
    fn person_targets_without_keys_are_untouched() {
        let user = person_target(TC_USER, "2", None);
        let blank = person_target(TC_USER, "", None);
        let mut outcome = ExpandOutcome::default();
        let out = materialize_person_targets(&[&user, &blank], &labels(&[]), &mut outcome);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].target_id, "2");
        // 空 target_id + 禁止广播：与「非人员类别」同一句跳过原因
        assert_eq!(outcome.skipped.len(), 1);
        assert!(outcome.skipped[0].reason.contains("不允许广播"));
    }

    /// 非人员目标不受这段逻辑影响：大屏的空 target_id 仍是广播语义
    #[test]
    fn non_person_targets_are_untouched() {
        let screen = person_target("screen", "", Some("userIds"));
        let all = labels(&[("userIds", "2")]);
        let mut outcome = ExpandOutcome::default();
        let out = materialize_person_targets(&[&screen], &all, &mut outcome);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].target_id, "");
        assert!(outcome.skipped.is_empty());
    }

    #[test]
    fn condition_context_injects_builtins_and_drops_forged_labels() {
        let raw = labels(&[
            ("eventCode", "forged"),
            ("noticeType", "forged"),
            ("noticeSeq", "99"),
            ("alertLevelId", "3"),
        ]);
        let ctx = condition_context(&raw, "alarm.dtw.sos", Some("timeoutUnconfirmed"), Some(2));
        assert_eq!(
            ctx.get("eventCode").map(String::as_str),
            Some("alarm.dtw.sos")
        );
        assert_eq!(
            ctx.get("noticeType").map(String::as_str),
            Some("timeoutUnconfirmed")
        );
        assert_eq!(ctx.get("noticeSeq").map(String::as_str), Some("2"));
        assert_eq!(ctx.get("alertLevelId").map(String::as_str), Some("3"));

        // 普通通知：没有 noticeType / noticeSeq，伪造的同名标签也被剔除
        let plain = condition_context(&raw, "dcc.check", None, None);
        assert_eq!(
            plain.get("eventCode").map(String::as_str),
            Some("dcc.check")
        );
        assert!(!plain.contains_key("noticeType"));
        assert!(!plain.contains_key("noticeSeq"));
    }

    #[test]
    fn notice_scoped_only_allows_targets_with_notice_type_condition() {
        let ctx = condition_context(
            &labels(&[("alertLevelId", "3")]),
            "alarm.dtw.sos",
            Some("timeoutUnconfirmed"),
            Some(1),
        );
        let any = TargetCondition::parse("");
        let by_level = TargetCondition::parse(r#"{"alertLevelId":"3"}"#);
        let by_event = TargetCondition::parse(r#"{"eventCode":"alarm.dtw.sos"}"#);
        let by_notice = TargetCondition::parse(r#"{"noticeType":"timeoutUnconfirmed"}"#);
        let by_seq =
            TargetCondition::parse(r#"{"noticeType":"timeoutUnconfirmed","noticeSeq":"1"}"#);
        let other_notice = TargetCondition::parse(r#"{"noticeType":"timeoutUnhandled"}"#);

        // 带通知场景（催办）时：只有显式写了 noticeType 且命中的目标生效
        assert!(!any.allows(&ctx, true));
        assert!(!by_level.allows(&ctx, true));
        assert!(!by_event.allows(&ctx, true));
        assert!(by_notice.allows(&ctx, true));
        assert!(by_seq.allows(&ctx, true));
        assert!(!other_notice.allows(&ctx, true));
        // 普通通知（notice_scoped=false）：无条件/按标签目标照常生效，
        // 要求 noticeType 的目标自然不命中
        let plain = condition_context(
            &labels(&[("alertLevelId", "3")]),
            "alarm.dtw.sos",
            None,
            None,
        );
        assert!(any.allows(&plain, false));
        assert!(by_level.allows(&plain, false));
        assert!(by_event.allows(&plain, false));
        assert!(!by_notice.allows(&plain, false));
        assert!(!by_seq.allows(&plain, false));
    }
}
