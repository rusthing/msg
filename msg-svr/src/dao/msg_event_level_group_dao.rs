use robotech::macros::dao;

/// 事件级别分组
#[dao(
    unique_keys: [
        ("code", "编码"),
    ],
    like_columns: [
        Column::Code,
        Column::Name,
        Column::Remark,
    ],
)]
pub struct MsgEventLevelGroupDao;
