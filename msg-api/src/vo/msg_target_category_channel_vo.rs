use robotech::macros::vo;

#[vo]
pub struct MsgTargetCategoryChannelVo {
    /// ID
    pub id: u64,
    /// 目标类别ID
    pub target_category_id: u64,
    /// 渠道ID
    ///
    /// 本表是目标类别的默认渠道集，每一行都是该目标类别的默认渠道，可以多条并存
    /// （如短信 + 邮件）；消息目标没有显式渠道行（未指定）时按该类别全部绑定投递，
    /// 一条都没有则这类目标不投递。
    pub channel_id: u64,
    /// 创建者ID
    pub creater_id: u64,
    /// 创建时间戳
    pub create_ms: u64,
    /// 更新者ID
    pub updater_id: u64,
    /// 更新时间戳
    pub update_ms: u64,
}
