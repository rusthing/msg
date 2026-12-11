use robotech::macros::crud_dto;

#[crud_dto]
pub struct MsgMessageCategoryDto {
    /// 编码
    /// @len 1..=100
    pub code: String,
    /// 所属事件来源；空表示升级前的全局兼容类别
    pub event_source_id: Option<u64>,
    /// 名称
    /// @len 1..=50
    pub name: String,
    /// 备注
    /// @len 0..=200
    pub remark: Option<String>,
    /// 父分类稳定编码；空表示来源根分类
    /// @len 0..=100
    pub parent_code: Option<String>,
    /// 来源内路径编码，由注册同步维护；旧全局类别为空
    /// @len 0..=150
    pub tree_code: Option<String>,
    /// 是否由 alarm 等外部来源注册；页面只读由前端按该标记控制
    #[db_default]
    pub external: bool,
    /// 归档标记；保留历史消息关联，不再用于新配置
    #[db_default]
    pub archived: bool,
}
