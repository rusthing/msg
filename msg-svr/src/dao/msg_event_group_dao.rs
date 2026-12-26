use robotech::macros::dao;

/// 事件分组：按事件来源隔离；外部来源按 (event_source_id, code) 幂等注册
#[dao(
    unique_keys: [
        ("event_source_id,code", "来源与分组编码"),
    ],
    like_columns: [
        Column::Code,
        Column::Name,
        Column::Remark,
        Column::ParentCode,
        Column::TreeCode,
    ],
)]
pub struct MsgEventGroupDao;
