use robotech::macros::vo;

#[vo]
pub struct MsgEventGroupVo {
    /// ID
    pub id: u64,
    /// 所属事件来源ID
    pub event_source_id: u64,
    /// 分组编码
    pub code: String,
    /// 分组名称
    pub name: String,
    /// 备注
    pub remark: Option<String>,
    /// 父分组稳定编码
    pub parent_code: Option<String>,
    /// 来源内路径编码
    pub tree_code: Option<String>,
    /// 是否由外部来源注册
    pub external: bool,
    /// 是否归档
    pub archived: bool,
    /// 创建者ID
    pub creater_id: u64,
    /// 创建时间戳
    pub create_ms: u64,
    /// 更新者ID
    pub updater_id: u64,
    /// 更新时间戳
    pub update_ms: u64,
}
