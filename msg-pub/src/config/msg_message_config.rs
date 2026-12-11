//! # 消息模板配置
//!
//! 业务方在自身配置里声明要发布的消息（模板、所属类别、所属事件来源），
//! 启动时转成 AddDto 直接调用 msg-svr 的 `add` 接口注册。
//! 与 [`MsgEventSourceConfig`](crate::MsgEventSourceConfig) 一样只做声明，
//! 不封装注册流程——是否需要判重、何时注册由业务方自己决定。
//!
//! ## 模拟投递（`sim-enabled`）
//!
//! 注册消息时可以声明 `sim-enabled`，**不写时默认 `true`**：老服务升级
//! msg-pub 后，不传该字段的行为与过去一致，仍然允许模拟投递。生产上要禁止
//! 模拟，需要显式配置 `sim-enabled: false`，或在管理端关闭该消息的
//! 「允许模拟」。这个开关只影响带 `simulated=true` 标记的通知，真实消息不受影响。

use derive_setters::Setters;
use msg_api_client::dto::MsgMessageAddDto;
use o2o::o2o;
use robotech::api::U64;
use robotech::cst::user_id_cst::SYS_OPERATOR_USER_ID;
use serde::{Deserialize, Serialize};
use typed_builder::TypedBuilder;

/// # 消息类别配置
///
/// 对应 `msg_message_category`。类别是 msg 侧的消息分类（缓存组装时
/// **必须有类别**，无类别的消息不会进模板缓存）。
#[derive(o2o, Debug, Clone, Serialize, Deserialize, Setters, TypedBuilder)]
#[owned_into(msg_api_client::dto::MsgMessageCategoryAddDto)]
#[ghosts(
    id: Default::default(),
    event_source_id: Default::default(),
    parent_code: Default::default(),
    tree_code: Default::default(),
    external: Default::default(),
    archived: Default::default(),
    _current_ms: Default::default(),
    _current_user_id: robotech::cst::user_id_cst::SYS_OPERATOR_USER_ID.into(),
)]
#[serde(rename_all = "kebab-case")]
pub struct MsgMessageCategoryConfig {
    #[into(Some(~))]
    pub code: String,
    #[into(Some(~))]
    pub name: String,
    #[into(Some(~))]
    #[serde(default)]
    #[builder(default)]
    pub remark: Option<String>,
}

/// # 消息模板配置
///
/// 对应 `msg_message`。msg-svr 收到消息后按 `event_code` 查模板决定渲染与
/// 投递，模板不存在消息会被当作处理失败重投。
///
/// `event_source_id` / `category_id` 是关联 ID（由 `add` 事件来源与类别后从
/// 返回记录里取），因此本结构不做 o2o 直转，用 [`Self::to_add_dto`] 组装。
#[derive(Debug, Clone, Serialize, Deserialize, TypedBuilder)]
#[serde(rename_all = "kebab-case")]
pub struct MsgMessageConfig {
    /// 所属事件来源编码（须已注册，如 dtw 的 `event_source.location.code`）
    pub source_code: String,
    /// 消息类别（按 code 幂等注册，不存在时自动创建）
    pub category: MsgMessageCategoryConfig,
    /// 事件编码——发布 `MessageMsg` 时填的就是它，msg-svr 按它查模板
    pub event_code: String,
    /// 名称（唯一）
    pub name: String,
    /// 是否持久化
    #[serde(default = "persisted_default")]
    #[builder(default = persisted_default())]
    pub persisted: bool,
    /// 是否允许模拟投递
    ///
    /// **缺省为 `true`**：老服务不写这个字段时行为与过去「模拟消息直接放行」
    /// 一致，不会因为升级 msg-pub 而把联调流量挡掉。生产上要禁止模拟投递，
    /// 需要显式配置 `sim-enabled: false`（或在管理端关闭该消息的「允许模拟」）。
    #[serde(default = "sim_enabled_default")]
    #[builder(default = sim_enabled_default())]
    pub sim_enabled: bool,
    /// 标题模板（为 null 时用发布方给的标题）
    ///
    /// 首行可用 `@engine: <name>` 声明模板引擎（如 `@engine: minijinja`），
    /// 没有声明时默认使用 `robotech` 引擎。
    ///
    /// robotech 引擎：占位符 `{{变量}}`（或等价别名 `${变量}`）取消息的 `labels` / `annotations`，
    /// 也可以用服务端注入的 `_create_ms` / `_event_code` 等（`_` 前缀是保留命名空间）。
    /// 占位符后面可以接格式化过滤器：`{{triggerMs:time(%m-%d %H:%M)}}`、`{{name:default(未知)}}`、
    /// `{{phone:mask(3,4)}}`。`${变量}` 与 `{{变量}}` 完全等价，可同模板混用。
    ///
    /// minijinja 引擎：支持 `{% if %}` / `{% for %}` / `{% switch %}` 等控制流语法。
    ///
    /// 完整语法见框架层 `robotech::template`。
    #[serde(default)]
    #[builder(default)]
    pub title_template: Option<String>,
    /// 内容模板（为 null 时用发布方给的内容），语法同 [`Self::title_template`]
    #[serde(default)]
    #[builder(default)]
    pub content_template: Option<String>,
    /// 附加内容模板（渲染结果原样下发，格式不约定；为 null 时用发布方给的附加内容）
    ///
    /// 语法同上。首行可用 `@engine: <name>` 声明模板引擎。
    /// 要输出 JSON 时字符串值用 `{{var:json}}`（自带引号并转义），
    /// 时间用 `{{var:time(%F %T)|json}}`。相对时间（`{{var:since}}`）每次渲染结果
    /// 都不同，`ext` 要留可追溯的快照就用 `{{_create_ms}}` 这种原始毫秒。
    #[serde(default)]
    #[builder(default)]
    pub ext_template: Option<String>,
    /// 备注
    #[serde(default)]
    #[builder(default)]
    pub remark: Option<String>,
}

fn persisted_default() -> bool {
    true
}

/// `sim_enabled` 的缺省值
///
/// 与数据库列的默认值保持一致（都为 `true`）。老服务不传该字段时，注册上来
/// 的消息允许模拟投递；需要关闭的服务显式写 `sim-enabled: false`。
fn sim_enabled_default() -> bool {
    true
}

impl MsgMessageConfig {
    /// # 组装 `MsgMessageAddDto`
    ///
    /// `event_source_id` 为事件来源记录 ID，`category_id` 为消息类别记录 ID
    /// （都由调用方 `add` 之后从返回记录里取）。组装结果可直接交给
    /// `msg_api_client.message.add(&dto)`。
    ///
    /// ## 参数
    ///
    /// - `event_source_id`: 事件来源 ID
    /// - `category_id`: 消息类别 ID（必填）
    pub fn to_add_dto(&self, event_source_id: u64, category_id: u64) -> MsgMessageAddDto {
        MsgMessageAddDto {
            event_source_id: Some(U64(event_source_id)),
            category_id: Some(U64(category_id)),
            event_code: Some(self.event_code.clone()),
            name: Some(self.name.clone()),
            persisted: Some(self.persisted),
            sim_enabled: Some(self.sim_enabled),
            title_template: Some(self.title_template.clone()),
            content_template: Some(self.content_template.clone()),
            ext_template: Some(self.ext_template.clone()),
            remark: Some(self.remark.clone()),
            _current_user_id: U64(SYS_OPERATOR_USER_ID),
            ..Default::default()
        }
    }
}
