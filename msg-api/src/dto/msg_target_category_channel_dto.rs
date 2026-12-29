use robotech::macros::crud_dto;

#[crud_dto]
pub struct MsgTargetCategoryChannelDto {
    /// 目标类别ID
    pub target_category_id: u64,
    /// 渠道ID
    pub channel_id: u64,
    /// 是否默认渠道
    ///
    /// 同一目标类别下**可以标多条**（如短信 + 邮件并存），它是投递的回退出口：
    /// 消息目标没有显式渠道行（未指定）时按这几条投；一条默认都没标时该类别没有默认渠道，
    /// 这类目标不投递。新建消息目标**不会**再用它预填或复制成显式绑定。
    pub is_default: bool,
}
