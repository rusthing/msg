use robotech::macros::crud_dto;

#[crud_dto]
pub struct MsgEventGroupDto {
    /// 所属事件来源ID；创建后不可修改
    pub event_source_id: u64,
    /// 分组编码，来源内唯一，创建后不可修改
    /// @len 1..=100
    pub code: String,
    /// 分组名称
    /// @len 1..=50
    pub name: String,
    /// 备注
    /// @len 0..=200
    pub remark: Option<String>,
    /// 父分组稳定编码；空表示来源根分组
    /// @len 0..=100
    pub parent_code: Option<String>,
    /// 来源内路径编码；外部注册时由来源系统给出，仅用于追溯
    /// @len 0..=150
    pub tree_code: Option<String>,
    /// 是否由外部来源注册；普通用户不可修改或删除
    #[db_default]
    pub external: bool,
    /// 归档标记；保留历史消息关联，不再用于新配置
    #[db_default]
    pub archived: bool,
}
