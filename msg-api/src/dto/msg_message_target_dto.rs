use robotech::macros::crud_dto;

#[crud_dto]
pub struct MsgMessageTargetDto {
    /// 消息ID
    pub message_id: u64,
    /// 目标类别ID
    /// @values
    pub target_category_id: u64,
    /// 目标标识（用户 / 角色 / 分组 / 大屏的业务标识，最长 100 字符）
    ///
    /// 空串表示该类别下的全部目标：大屏这类动态接入的目标，发布方没法在
    /// 登记时知道有哪些屏，只能声明「发给大屏这一类」。
    /// @len 0..=100
    pub target_id: String,
    /// 生效条件（JSON 对象，空串表示无条件生效）
    ///
    /// 键值必须全部在匹配上下文里出现且相等，这条目标才参与投递。匹配上下文由
    /// 消息中心内置字段（`eventCode` 事件编码、`noticeType` 通知场景、`noticeSeq`
    /// 催办级次，优先级高于发布方 labels 同名键）与消息 `labels`（`alertLevelId`、
    /// `regionId` 等）组成。带 `noticeType` 的催办消息只投给显式配置了
    /// `noticeType` 条件且命中的目标；例如把同一事件的未确认第 1 级催给值班员、
    /// 第 2 级催给值班经理。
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
    /// 同步 `msg_message_target_channel`。不传或传空表示**没指定渠道**——不写绑定行，
    /// 投递解析时回退到目标类别的默认渠道（`msg_target_category_channel` 里
    /// `is_default` 的那几条，可以多条并存；一条都没标时该类别没有默认渠道，
    /// 这条目标不投递），所以之后调整默认
    /// 渠道集会立即生效。传了就是显式绑定，优先于类别默认渠道。
    /// 修改时传空数组等于清掉原有绑定、改回「未指定」。
    #[req_only]
    #[fill_by_svc]
    pub channel_ids: Vec<U64>,
}
