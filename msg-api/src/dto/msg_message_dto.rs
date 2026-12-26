use robotech::macros::crud_dto;

#[crud_dto]
pub struct MsgMessageDto {
    /// 事件来源ID
    pub event_source_id: u64,
    /// 消息分类ID
    pub category_id: u64,
    /// 事件分组ID；空表示未分组，必须与事件来源一致
    pub event_group_id: Option<u64>,
    /// 事件编码（在应用中定义，事件触发时传递出来）
    /// @len 1..=50
    pub event_code: String,
    /// 名称
    /// @len 1..=50
    pub name: String,
    /// 是否持久化（如果不持久化，投递将不会保存到数据库）
    #[db_default]
    pub persisted: bool,
    /// 标题模板（`{{var}}` / `{{var:json}}` 取消息 labels 与 annotations；`${var}` 是等价别名；为 null 时用发布方给的标题）
    /// @len 0..=150
    pub title_template: Option<String>,
    /// 内容模板（`{{var}}` / `{{var:json}}` 取消息 labels 与 annotations；`${var}` 是等价别名；为 null 时用发布方给的内容）
    /// @len 0..
    pub content_template: Option<String>,
    /// 附加内容模板（渲染结果原样下发，格式不约定；为 null 时用发布方给的附加内容）
    /// @len 0..
    pub ext_template: Option<String>,
    /// 备注
    /// @len 0..=50
    pub remark: Option<String>,
    /// 启用
    #[db_default]
    pub enabled: bool,
    /// 允许模拟投递
    ///
    /// 默认开（与数据库默认值一致）：关闭时带 `simulated=true` 标记的通知会在
    /// 投递前被丢弃，不会发到大屏。`msg-pub` 不传该字段时按默认值注册，
    /// 需要禁止模拟的服务要显式配置关闭。
    #[db_default]
    pub sim_enabled: bool,
}
