use robotech::macros::dao;

/// 消息分类
#[dao(
    like_columns: [
        Column::Code,
        Column::Name,
        Column::Remark,
    ],
)]
pub struct MsgMessageCategoryDao;
