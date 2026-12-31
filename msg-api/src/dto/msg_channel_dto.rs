use robotech::macros::crud_dto;

#[crud_dto]
pub struct MsgChannelDto {
    /// 渠道类型：渠道唯一标识，决定用哪个发送器、options 按哪套结构解析
    /// （见 `ChannelCode`），同时是投递主题 `msg.delivery.{channel_type}` 的末段。
    ///
    /// 库里允许存未登记的类型，投递时会报「渠道未实现」。
    /// @len 1..=20
    pub channel_type: String,
    /// 名称
    /// @len 1..=50
    pub name: String,
    /// 配置（JSON，结构由 channel_type 决定；各类型的字段见发送器里的 Options 结构）
    /// @len 0..
    pub options: Option<String>,
    /// 载荷模板：决定这个渠道的报文正文长什么样，为空时用发送器的通用帧
    ///
    /// 通用变量：`{{targetId}}` `{{eventCode}}` `{{title}}` `{{content}}` `{{ext}}`
    /// `{{firstReceiveMs}}` `{{businessTriggerMs}}`；业务协议（如定位卡的
    /// `deviceId` / `code` / `message`）由注册渠道的一方在模板里写死。
    /// 语法与消息模板一致
    /// （`{{变量:过滤器}}`，字符串要写成 `{{title:json}}`）；`${变量}` 是等价别名。
    /// 改这里不用重启：渠道写操作会触发消息缓存全量重建。
    /// @len 0..
    pub payload_template: Option<String>,
    /// 同一事件在该渠道对每个收件人的最大投递次数
    ///
    /// 0 表示不限；仅 `quotaCounted=true` 的轮次（报警成立与持续提醒）校验并占额。
    /// 按 (event_code, business_id, channel_id, target_category_id, target_id) 计数，
    /// 手工重投与模拟消息不占额。
    /// @range 0..=2147483647
    #[db_default]
    pub max_deliver_per_event: u64,
    /// 备注
    /// @len 0..=50
    pub remark: Option<String>,
    /// 启用
    #[db_default]
    pub enabled: bool,
}
