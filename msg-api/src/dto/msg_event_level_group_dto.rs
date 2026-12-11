use robotech::macros::crud_dto;

/// 事件分级体系投影；code 是跨服务幂等关联键。
#[crud_dto]
pub struct MsgEventLevelGroupDto {
    /// 编码
    /// @len 1..=50
    pub code: String,
    /// 名称
    /// @len 1..=50
    pub name: String,
    /// 备注
    /// @len 0..=200
    pub remark: Option<String>,
    /// 是否由外部来源注册；页面只读由前端按该标记控制
    #[db_default]
    pub external: bool,
    /// 归档标记；归档后不再用于新配置，历史消息仍保留关联
    #[db_default]
    pub archived: bool,
}
