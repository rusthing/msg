use robotech::macros::dao;

/// 事件级别
#[dao(
    unique_keys: [
        ("code", "编码"),
        ("level_group_id,value", "分组与级别值"),
    ],
    like_columns: [
        Column::Code,
        Column::Name,
        Column::Remark,
    ],
)]
pub struct MsgEventLevelDao;
