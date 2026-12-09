use robotech::macros::crud_dto;

#[crud_dto]
pub struct MsgMessageTargetDto {
    /// 消息ID
    pub message_id: u64,
    /// 目标类别ID
    pub target_category_id: u64,
    /// 目标标识（用户 / 角色 / 分组 / 大屏的业务标识，最长 100 字符）
    ///
    /// 空串表示该类别下的全部目标：大屏这类动态接入的目标，发布方没法在
    /// 登记时知道有哪些屏，只能声明「发给大屏这一类」。
    /// @len 0..=100
    pub target_id: String,
    /// 生效条件（JSON 对象，空串表示无条件生效）
    ///
    /// 键值必须全部在消息的 `labels` 里出现且相等，这条目标才参与投递。用它把
    /// 同一条消息按 `policyCode`（报警事件码）、`alertLevelId`、`timeoutKind`、
    /// `regionId` 等分流到不同目标，例如「SOS 的确认超时催给应急队、聚集的催给
    /// 值班经理」。
    ///
    /// 不传等同空串：DTO 字段统一被包成 `Option`，缺省是 `NotSet`，落库走列的
    /// 默认值 `''`（无条件生效）。修改时传空串表示清掉原有条件。
    ///
    /// 条件也进唯一键，所以同一条消息、同一目标类别与标识可以并存多条不同条件
    /// 的目标；条件完全相同的才算重复。
    /// @len 0..=500
    pub match_labels: String,
    /// 这条目标要走的渠道 ID（可多条）
    ///
    /// 请求专用字段，不落在 `msg_message_target` 表上：服务层在同一个事务里
    /// 同步 `msg_message_target_channel`。新增/修改都接受；不传时服务端按
    /// 目标类别的默认渠道写入显式绑定（兼容发布方自动注册），类别也没配
    /// 渠道则报错，不会建出一条没有出口的目标。
    #[req_only]
    #[fill_by_svc]
    pub channel_ids: Vec<U64>,
}
