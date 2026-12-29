use robotech::macros::vo;

#[vo]
pub struct MsgTargetCategoryChannelVo {
    /// ID
    pub id: u64,
    /// 目标类别ID
    pub target_category_id: u64,
    /// 渠道ID
    pub channel_id: u64,
    /// 是否默认渠道
    ///
    /// 同一目标类别下可以标多条；消息目标没有显式渠道行（未指定）时按这几条投递，
    /// 一条都没标则该类别没有默认渠道、这类目标不投递。
    pub is_default: bool,
    /// 创建者ID
    pub creater_id: u64,
    /// 创建时间戳
    pub create_ms: u64,
    /// 更新者ID
    pub updater_id: u64,
    /// 更新时间戳
    pub update_ms: u64,
}
