use robotech::macros::vo;

#[vo]
pub struct MsgMessageCategoryVo {
    /// ID
    pub id: u64,
    /// 编码
    pub code: String,
    /// 名称
    pub name: String,
    /// 备注
    pub remark: Option<String>,
    /// 所属事件来源；空表示升级前的全局兼容类别
    pub event_source_id: Option<u64>,
    /// 父分类稳定编码；空表示来源根分类
    pub parent_code: Option<String>,
    /// 来源内路径编码；旧全局类别为空
    pub tree_code: Option<String>,
    /// 是否由外部来源注册
    pub external: bool,
    /// 归档标记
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
