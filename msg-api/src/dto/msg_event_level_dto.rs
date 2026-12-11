use robotech::macros::crud_dto;

/// 事件级别投影；同组 value 越小越严重。
#[crud_dto]
pub struct MsgEventLevelDto {
    /// 级别分组ID
    pub level_group_id: u64,
    /// 编码
    /// @len 1..=50
    pub code: String,
    /// 名称
    /// @len 1..=50
    pub name: String,
    /// 级别值，同组内唯一，1 最严重
    /// @range 1..=5
    pub value: i16,
    /// 展示颜色（#RRGGBB，可为 null）
    /// @len 0..=16
    pub color: Option<String>,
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
