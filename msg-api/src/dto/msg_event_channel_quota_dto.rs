use robotech::macros::crud_dto;

/// # 单事件渠道投递配额
///
/// 内部计数表：同一事件在同一渠道对每个收件人的投递次数。
#[crud_dto]
pub struct MsgEventChannelQuotaDto {
    /// 事件编码，与 `msg_delivery.event_code` 同口径
    /// @len 1..=50
    pub event_code: String,
    /// 业务ID，与 `msg_delivery.business_id` 同口径（报警为报警ID）
    pub business_id: u64,
    /// 渠道ID
    pub channel_id: u64,
    /// 收件人目标类别ID
    pub target_category_id: u64,
    /// 收件人目标标识；空串表示该类别广播目标
    /// @len 0..=100
    pub target_id: String,
    /// 已占用投递次数
    /// @range 0..=2147483647
    #[db_default]
    pub used_count: u64,
}
