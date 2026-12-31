use robotech::macros::vo;

#[vo]
pub struct MsgEventChannelQuotaVo {
    /// ID
    pub id: u64,
    /// 事件编码
    pub event_code: String,
    /// 业务ID
    pub business_id: u64,
    /// 渠道ID
    pub channel_id: u64,
    /// 收件人目标类别ID
    pub target_category_id: u64,
    /// 收件人目标标识
    pub target_id: String,
    /// 已占用投递次数
    pub used_count: u64,
    /// 创建者ID
    pub creater_id: u64,
    /// 创建时间戳
    pub create_ms: u64,
    /// 更新者ID
    pub updater_id: u64,
    /// 更新时间戳
    pub update_ms: u64,
}
