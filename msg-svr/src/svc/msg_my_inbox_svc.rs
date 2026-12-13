//! # 当前用户的个人消息收件箱
//!
//! 管理端的 `/msg/delivery-target/page` 可以按任意目标筛选，不能直接给桌面用：
//! 前端传入别人的 ID 就会越权。这里所有方法都只接收已经由登录上下文解析出的
//! `user_id`，查询和更新同时限定 `target_category=user` 与 `target_id=user_id`。
//!
//! 只展示渠道已经回写为成功（1）或已读（3）的目标。投递中、失败、跳过的记录
//! 不是用户可阅读的消息，也不计入未读。

use msg_api::dic::DeliverTargetStatus;
use msg_api::mo::{
    msg_delivery, msg_delivery_target, msg_event_source, msg_message_category, msg_target_category,
};
use msg_api::vo::{MsgMyInboxItemVo, MsgMyInboxReadAllVo, MsgMyInboxSummaryVo};
use robotech::api::{PageRx, Ro, U64};
use robotech::dao::DaoError;
use robotech::db::get_db_conn;
use robotech::svc::SvcError;
use sea_orm::{
    ActiveModelTrait, ColumnTrait, Condition, EntityTrait, PaginatorTrait, QueryFilter, QueryOrder,
    QuerySelect, QueryTrait, Set,
};
use std::collections::{HashMap, HashSet};

const USER_CATEGORY_CODE: &str = "user";
const ALARM_CATEGORY_CODE: &str = "alarm";
const ALARM_SOURCE_CODE: &str = "alarm";
/// 遥控下行不是桌面通知，避免把定位卡控制指令混进普通消息。
const LOCATOR_CATEGORY_CODE: &str = "locator_card";
const MAX_PAGE_SIZE: u64 = 50;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MyInboxKind {
    Message,
    Alarm,
}

impl MyInboxKind {
    pub fn parse(raw: Option<&str>) -> Result<Self, SvcError> {
        match raw.unwrap_or("message").trim() {
            "" | "message" | "normal" => Ok(Self::Message),
            "alarm" => Ok(Self::Alarm),
            other => Err(SvcError::Runtime(anyhow::anyhow!(
                "未知的消息类别 `{other}`，只支持 message / alarm"
            ))),
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::Message => "message",
            Self::Alarm => "alarm",
        }
    }
}

#[derive(Debug, Default)]
struct Classification {
    alarm_category_ids: Vec<i64>,
    alarm_source_ids: Vec<i64>,
    locator_category_ids: Vec<i64>,
}

pub struct MsgMyInboxSvc;

#[allow(clippy::result_large_err)]
impl MsgMyInboxSvc {
    pub async fn summary(user_id: u64) -> Result<Ro<MsgMyInboxSummaryVo>, SvcError> {
        let db = get_db_conn()?;
        let db = db.as_ref();
        let user_category_id = user_category_id(db).await?;
        let classification = Classification::load(db).await?;

        let unread_message = count_targets(
            db,
            user_id,
            user_category_id,
            MyInboxKind::Message,
            true,
            &classification,
        )
        .await?;
        let unread_alarm = count_targets(
            db,
            user_id,
            user_category_id,
            MyInboxKind::Alarm,
            true,
            &classification,
        )
        .await?;

        let latest_message = latest_item(
            db,
            user_id,
            user_category_id,
            MyInboxKind::Message,
            &classification,
        )
        .await?;
        let latest_alarm = latest_item(
            db,
            user_id,
            user_category_id,
            MyInboxKind::Alarm,
            &classification,
        )
        .await?;

        Ok(
            Ro::success("查询成功".to_string()).extra(Some(MsgMyInboxSummaryVo {
                unread_total: unread_message + unread_alarm,
                unread_message,
                unread_alarm,
                latest_message,
                latest_alarm,
            })),
        )
    }

    pub async fn page(
        user_id: u64,
        kind: MyInboxKind,
        unread_only: bool,
        page_num: u64,
        page_size: u64,
    ) -> Result<Ro<PageRx<MsgMyInboxItemVo>>, SvcError> {
        let db = get_db_conn()?;
        let db = db.as_ref();
        let user_category_id = user_category_id(db).await?;
        let classification = Classification::load(db).await?;
        let page_num = page_num.max(1);
        let page_size = page_size.clamp(1, MAX_PAGE_SIZE);

        let mut query = msg_delivery_target::Entity::find()
            .filter(msg_delivery_target::Column::TargetCategoryId.eq(user_category_id))
            .filter(msg_delivery_target::Column::TargetId.eq(user_id.to_string()))
            .filter(visible_status_condition())
            .filter(
                msg_delivery_target::Column::DeliveryId
                    .in_subquery(delivery_id_query(kind, &classification)),
            );
        if unread_only {
            query = query.filter(
                msg_delivery_target::Column::DeliverTargetStatus
                    .eq(DeliverTargetStatus::Success as i16),
            );
        }
        query = query
            .order_by_desc(msg_delivery_target::Column::CreateMs)
            .order_by_desc(msg_delivery_target::Column::Id);

        let paginator = query.paginate(db, page_size);
        let total = paginator.num_items().await.map_err(DaoError::from)?;
        if total == 0 {
            return Ok(Ro::success("查询成功".to_string()).extra(Some(
                PageRx::builder()
                    .page_num(U64(page_num))
                    .total(U64(0))
                    .list(Vec::new())
                    .build(),
            )));
        }

        let total_pages = total.div_ceil(page_size);
        let safe_page = page_num.min(total_pages.max(1));
        let targets = paginator
            .fetch_page(safe_page - 1)
            .await
            .map_err(DaoError::from)?;
        let items = load_items(db, targets, &classification).await?;

        Ok(Ro::success("查询成功".to_string()).extra(Some(
            PageRx::builder()
                .page_num(U64(safe_page))
                .total(U64(total))
                .list(items)
                .build(),
        )))
    }

    /// 标记一条本人消息已读；重复调用幂等。目标不存在或不属于本人时返回 NotFound，
    /// 不向调用方区分“别人的 ID”和“不存在”，避免探测他人投递记录。
    pub async fn mark_read(user_id: u64, target_id: u64) -> Result<Ro<()>, SvcError> {
        let db = get_db_conn()?;
        let db = db.as_ref();
        let user_category_id = user_category_id(db).await?;
        let target = msg_delivery_target::Entity::find_by_id(target_id as i64)
            .filter(msg_delivery_target::Column::TargetCategoryId.eq(user_category_id))
            .filter(msg_delivery_target::Column::TargetId.eq(user_id.to_string()))
            .filter(visible_status_condition())
            .one(db)
            .await
            .map_err(DaoError::from)?
            .ok_or_else(|| SvcError::NotFound("消息不存在".to_string()))?;

        if target.deliver_target_status != DeliverTargetStatus::Read as i16 {
            let mut active: msg_delivery_target::ActiveModel = target.into();
            active.deliver_target_status = Set(DeliverTargetStatus::Read as i16);
            active.update_ms = Set(crate::utils::server_now_ms() as i64);
            active.updater_id = Set(user_id as i64);
            active.update(db).await.map_err(DaoError::from)?;
        }
        Ok(Ro::success("已标记为已读".to_string()))
    }

    pub async fn mark_all_read(
        user_id: u64,
        kind: Option<MyInboxKind>,
    ) -> Result<Ro<MsgMyInboxReadAllVo>, SvcError> {
        let db = get_db_conn()?;
        let db = db.as_ref();
        let user_category_id = user_category_id(db).await?;
        let classification = Classification::load(db).await?;
        let now = crate::utils::server_now_ms() as i64;

        let mut updated = 0u64;
        let kinds = match kind {
            Some(kind) => vec![kind],
            None => vec![MyInboxKind::Message, MyInboxKind::Alarm],
        };
        for kind in kinds {
            let result = msg_delivery_target::Entity::update_many()
                .col_expr(
                    msg_delivery_target::Column::DeliverTargetStatus,
                    sea_orm::sea_query::Expr::value(DeliverTargetStatus::Read as i16),
                )
                .col_expr(
                    msg_delivery_target::Column::UpdateMs,
                    sea_orm::sea_query::Expr::value(now),
                )
                .col_expr(
                    msg_delivery_target::Column::UpdaterId,
                    sea_orm::sea_query::Expr::value(user_id as i64),
                )
                .filter(msg_delivery_target::Column::TargetCategoryId.eq(user_category_id))
                .filter(msg_delivery_target::Column::TargetId.eq(user_id.to_string()))
                .filter(
                    msg_delivery_target::Column::DeliverTargetStatus
                        .eq(DeliverTargetStatus::Success as i16),
                )
                .filter(
                    msg_delivery_target::Column::DeliveryId
                        .in_subquery(delivery_id_query(kind, &classification)),
                )
                .exec(db)
                .await
                .map_err(DaoError::from)?;
            updated += result.rows_affected;
        }

        Ok(Ro::success("全部已读".to_string()).extra(Some(MsgMyInboxReadAllVo { updated })))
    }
}

fn visible_status_condition() -> Condition {
    Condition::any()
        .add(
            msg_delivery_target::Column::DeliverTargetStatus
                .eq(DeliverTargetStatus::Success as i16),
        )
        .add(msg_delivery_target::Column::DeliverTargetStatus.eq(DeliverTargetStatus::Read as i16))
}

async fn user_category_id(db: &sea_orm::DatabaseConnection) -> Result<i64, SvcError> {
    msg_target_category::Entity::find()
        .filter(msg_target_category::Column::Code.eq(USER_CATEGORY_CODE))
        .one(db)
        .await
        .map_err(DaoError::from)?
        .map(|row| row.id)
        .ok_or_else(|| {
            SvcError::Runtime(anyhow::anyhow!(
                "消息目标类别 `{USER_CATEGORY_CODE}` 不存在，请检查 msg_target_category 种子数据"
            ))
        })
}

impl Classification {
    async fn load(db: &sea_orm::DatabaseConnection) -> Result<Self, SvcError> {
        let categories = msg_message_category::Entity::find()
            .all(db)
            .await
            .map_err(DaoError::from)?;
        let sources = msg_event_source::Entity::find()
            .all(db)
            .await
            .map_err(DaoError::from)?;

        let alarm_source_ids = sources
            .iter()
            .filter(|row| row.code == ALARM_SOURCE_CODE)
            .map(|row| row.id)
            .collect::<Vec<_>>();
        let locator_category_ids = categories
            .iter()
            .filter(|row| row.code == LOCATOR_CATEGORY_CODE)
            .map(|row| row.id)
            .collect::<Vec<_>>();

        // 类别父子关系保存的是 parent_code，且 code 只在同一来源内唯一。
        // 与消息缓存、实时通知共用同一套 (event_source_id, code) 子树规则。
        let alarm_category_ids = crate::wkr::desktop::alarm_category_ids(
            categories.iter().map(|row| {
                (
                    row.id,
                    row.event_source_id,
                    row.code.clone(),
                    row.parent_code.clone(),
                )
            }),
            &alarm_source_ids.iter().copied().collect::<HashSet<_>>(),
        )
        .into_iter()
        .collect();

        Ok(Self {
            alarm_category_ids,
            alarm_source_ids,
            locator_category_ids,
        })
    }

    /// 当前页条目的实际分类；与 `delivery_id_query` 的筛选口径保持一致。
    fn kind_of(
        &self,
        category_id: i64,
        source_id: i64,
        category_code: &str,
        source_code: &str,
        event_code: &str,
        level_group_code: Option<&str>,
    ) -> MyInboxKind {
        let alarm = self.alarm_category_ids.contains(&category_id)
            || self.alarm_source_ids.contains(&source_id)
            || crate::wkr::desktop::is_alarm_event(
                category_code,
                source_code,
                event_code,
                level_group_code,
            );
        if alarm {
            MyInboxKind::Alarm
        } else {
            MyInboxKind::Message
        }
    }
}

/// 构造投递 ID 子查询。所有列都来自 `msg_delivery`，与目标表是分开的子查询，
/// 因此不会受到外部查询同名 `delivery_id` 的影响。
fn delivery_id_query(
    kind: MyInboxKind,
    classification: &Classification,
) -> sea_orm::sea_query::SelectStatement {
    let mut condition = Condition::all();
    let alarm_level_groups = ["default_alarm_level", "national_emergency"];
    match kind {
        MyInboxKind::Alarm => {
            let mut any = Condition::any()
                .add(msg_delivery::Column::EventCode.eq(ALARM_CATEGORY_CODE))
                .add(msg_delivery::Column::EventCode.like("alarm.%"))
                .add(msg_delivery::Column::LevelGroupCode.is_in(alarm_level_groups));
            if !classification.alarm_category_ids.is_empty() {
                any = any.add(
                    msg_delivery::Column::MessageCategoryId
                        .is_in(classification.alarm_category_ids.clone()),
                );
            }
            if !classification.alarm_source_ids.is_empty() {
                any = any.add(
                    msg_delivery::Column::EventSourceId
                        .is_in(classification.alarm_source_ids.clone()),
                );
            }
            condition = condition.add(any);
        }
        MyInboxKind::Message => {
            // 以下与报警条件互为补集；可空的级别分组单独处理 NULL。
            condition = condition
                .add(msg_delivery::Column::EventCode.ne(ALARM_CATEGORY_CODE))
                .add(msg_delivery::Column::EventCode.not_like("alarm.%"))
                // NOT IN 对 NULL 不成立；普通消息必须保留没有级别分组的记录。
                .add(
                    Condition::any()
                        .add(msg_delivery::Column::LevelGroupCode.is_null())
                        .add(msg_delivery::Column::LevelGroupCode.is_not_in(alarm_level_groups)),
                );
            if !classification.alarm_category_ids.is_empty() {
                condition = condition.add(
                    msg_delivery::Column::MessageCategoryId
                        .is_not_in(classification.alarm_category_ids.clone()),
                );
            }
            if !classification.alarm_source_ids.is_empty() {
                condition = condition.add(
                    msg_delivery::Column::EventSourceId
                        .is_not_in(classification.alarm_source_ids.clone()),
                );
            }
            if !classification.locator_category_ids.is_empty() {
                condition = condition.add(
                    msg_delivery::Column::MessageCategoryId
                        .is_not_in(classification.locator_category_ids.clone()),
                );
            }
        }
    }

    msg_delivery::Entity::find()
        .select_only()
        .column(msg_delivery::Column::Id)
        .filter(condition)
        .into_query()
}

async fn count_targets(
    db: &sea_orm::DatabaseConnection,
    user_id: u64,
    user_category_id: i64,
    kind: MyInboxKind,
    unread_only: bool,
    classification: &Classification,
) -> Result<u64, SvcError> {
    let mut query = msg_delivery_target::Entity::find()
        .filter(msg_delivery_target::Column::TargetCategoryId.eq(user_category_id))
        .filter(msg_delivery_target::Column::TargetId.eq(user_id.to_string()))
        .filter(
            msg_delivery_target::Column::DeliveryId
                .in_subquery(delivery_id_query(kind, classification)),
        );
    if unread_only {
        query = query.filter(
            msg_delivery_target::Column::DeliverTargetStatus
                .eq(DeliverTargetStatus::Success as i16),
        );
    } else {
        query = query.filter(visible_status_condition());
    }
    let count = query.count(db).await.map_err(DaoError::from)?;
    Ok(count)
}

async fn latest_item(
    db: &sea_orm::DatabaseConnection,
    user_id: u64,
    user_category_id: i64,
    kind: MyInboxKind,
    classification: &Classification,
) -> Result<Option<MsgMyInboxItemVo>, SvcError> {
    let targets = msg_delivery_target::Entity::find()
        .filter(msg_delivery_target::Column::TargetCategoryId.eq(user_category_id))
        .filter(msg_delivery_target::Column::TargetId.eq(user_id.to_string()))
        .filter(visible_status_condition())
        .filter(
            msg_delivery_target::Column::DeliveryId
                .in_subquery(delivery_id_query(kind, classification)),
        )
        .order_by_desc(msg_delivery_target::Column::CreateMs)
        .order_by_desc(msg_delivery_target::Column::Id)
        .limit(1)
        .all(db)
        .await
        .map_err(DaoError::from)?;
    let mut items = load_items(db, targets, classification).await?;
    Ok(items.pop())
}

async fn load_items(
    db: &sea_orm::DatabaseConnection,
    targets: Vec<msg_delivery_target::Model>,
    classification: &Classification,
) -> Result<Vec<MsgMyInboxItemVo>, SvcError> {
    if targets.is_empty() {
        return Ok(Vec::new());
    }
    let delivery_ids = targets
        .iter()
        .map(|row| row.delivery_id)
        .collect::<Vec<_>>();
    let deliveries = msg_delivery::Entity::find()
        .filter(msg_delivery::Column::Id.is_in(delivery_ids))
        .all(db)
        .await
        .map_err(DaoError::from)?;
    let delivery_by_id = deliveries
        .into_iter()
        .map(|row| (row.id, row))
        .collect::<HashMap<_, _>>();

    let category_ids = delivery_by_id
        .values()
        .map(|row| row.message_category_id)
        .collect::<HashSet<_>>()
        .into_iter()
        .collect::<Vec<_>>();
    let source_ids = delivery_by_id
        .values()
        .map(|row| row.event_source_id)
        .collect::<HashSet<_>>()
        .into_iter()
        .collect::<Vec<_>>();
    let categories = msg_message_category::Entity::find()
        .filter(msg_message_category::Column::Id.is_in(category_ids))
        .all(db)
        .await
        .map_err(DaoError::from)?;
    let sources = msg_event_source::Entity::find()
        .filter(msg_event_source::Column::Id.is_in(source_ids))
        .all(db)
        .await
        .map_err(DaoError::from)?;
    let category_code = categories
        .into_iter()
        .map(|row| (row.id, row.code))
        .collect::<HashMap<_, _>>();
    let source_code = sources
        .into_iter()
        .map(|row| (row.id, row.code))
        .collect::<HashMap<_, _>>();

    let mut result = Vec::with_capacity(targets.len());
    for target in targets {
        let Some(delivery) = delivery_by_id.get(&target.delivery_id) else {
            continue;
        };
        let category = category_code.get(&delivery.message_category_id).cloned();
        let source = source_code.get(&delivery.event_source_id).cloned();
        let kind = classification.kind_of(
            delivery.message_category_id,
            delivery.event_source_id,
            category.as_deref().unwrap_or_default(),
            source.as_deref().unwrap_or_default(),
            &delivery.event_code,
            delivery.level_group_code.as_deref(),
        );

        result.push(MsgMyInboxItemVo {
            target_id: U64(target.id as u64),
            delivery_id: U64(delivery.id as u64),
            event_code: delivery.event_code.clone(),
            category_code: category,
            event_source_code: source,
            kind: kind.as_str().to_string(),
            level_code: delivery.level_code.clone(),
            level_value: delivery.level_value,
            title: delivery.title.clone(),
            content: delivery.content.clone(),
            ext: delivery.ext.clone(),
            business_id: U64(delivery.business_id.max(0) as u64),
            business_trigger_ms: U64(delivery.business_trigger_ms.max(0) as u64),
            receive_ms: U64(delivery.receive_ms.max(0) as u64),
            read: target.deliver_target_status == DeliverTargetStatus::Read as i16,
        });
    }
    Ok(result)
}
