use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use typed_builder::TypedBuilder;

/// 从 NATS 收到的消息负载
#[derive(Debug, Serialize, Deserialize, Clone, TypedBuilder)]
#[serde(rename_all = "camelCase")]
pub struct MessageMsg {
    pub event_code: String,
    /// 消息模板编码
    ///
    /// **可选**。默认按 [`Self::event_code`] 去 `msg_message` 里查模板渲染。
    /// 只有当「发布方的事件编码」和「消息中心的模板编码」不一致时才需要给：
    /// 例如同一事件在不同场景要按不同模板渲染文案。
    ///
    /// 服务端按它（缺省时回落 `event_code`）查模板，投递任务里下发的事件编码
    /// 仍取发布方的 [`Self::event_code`]：大屏按事件编码路由/渲染时拿到的是
    /// 真实事件，而不是模板编码。
    #[serde(default)]
    #[builder(default)]
    pub template_code: Option<String>,
    /// 业务 ID
    ///
    /// **可选**。与 `event_code`、`business_trigger_ms` 一起构成幂等键
    /// `(event_code, business_id, business_trigger_ms)`，三者都在时才判重。
    ///
    /// 留空的情形：发布方没有业务对象可指。不落库的消息（`persisted = false`）
    /// 填不填都不参与幂等——没有投递记录可存幂等键，语义就是 at-most-once；
    /// 有业务对象时照样可以填，服务端会原样带进投递任务。
    ///
    /// 落库的消息（`msg_message.persisted = true`）必须给出这个值，
    /// 否则 `msg-svr` 在幂等阶段直接失败（`Discard`）。
    #[serde(default)]
    pub business_id: Option<u64>,
    /// 业务触发时间戳（毫秒）
    ///
    /// **可选**，与 `business_id` 同进同退，两个都给出才参与幂等。
    ///
    /// 取事件实际发生的时间，而不是发布调用的时间：
    /// - 重投/重放时必须保持不变，否则幂等失效、同一条消息会被重复投递；
    /// - 同一业务对象的第二次真实触发必须给出新的时间戳，否则会被判为重复而跳过。
    ///
    /// 服务端不兜底：补 `now` 会让每次重投都算新消息，补 0 又会吞掉后续真实触发。
    #[serde(default)]
    pub business_trigger_ms: Option<u64>,
    /// 事件**首次**触发时间戳（毫秒，业务/发布方时钟），与 [`Self::business_trigger_ms`] 分工不同
    ///
    /// **可选**，不参与幂等，只用来算端到端延迟：
    ///
    /// - `business_trigger_ms` 是「这一次业务动作」的时间，跟着幂等键走，每次
    ///   通知都不同（报警重复提醒就是靠它区分）；
    /// - `first_trigger_ms` 是「这件事什么时候开始发生」，同一条报警通知多次都是同一个
    ///   值，所以拿它和投递完成时间相减才是有意义的端到端延迟。
    ///
    /// 发布方拿不到事件起点时留空，服务端不兜底——补 `now` 会让延迟恒为 0，
    /// 补 `business_trigger_ms` 又等于把「通知时间」冒充「事件时间」。
    ///
    /// 这个时间戳来自发布方链路，带着发布方（或终端设备）的时钟，可能与服务端
    /// 差几秒甚至更多。要算不受时钟偏差影响的延迟，用 [`Self::first_receive_ms`]。
    #[serde(default)]
    #[builder(default)]
    pub first_trigger_ms: Option<u64>,
    /// 链路**第一跳**收到原始事件的时刻（毫秒，服务端时钟）
    ///
    /// **可选**，不参与幂等。发布方把「自己收到原始事件的时刻」原样带下来，
    /// 服务端不再重新打点——它是整条链路上第一个可信的服务端时间锚点。
    ///
    /// 与 [`Self::first_trigger_ms`] 的区别是**谁的时钟**：那个是业务事实
    /// （事件发生了），这个是对时事实（我们的服务什么时候知道的）。终端时钟
    /// 不可靠时（离线补传、设备没对时），只有它能算端到端延迟。
    #[serde(default)]
    #[builder(default)]
    pub first_receive_ms: Option<u64>,
    /// 路由标签：一组结构化的 key-value，匹配、分组、路由都只看它
    ///
    /// **只是模板变量**：`title_template` / `content_template` /
    /// `ext_template` 里的 `{{key}}`（或等价别名 `${key}`）会从 `labels` 与
    /// [`Self::annotations`] 中取值（同名时以 `labels` 为准）。
    ///
    /// `_` 开头的键是**保留命名空间**：msg-svr 会注入 `_create_ms`、
    /// `_business_trigger_ms`、`_business_id`、`_message_id`、`_event_code`，
    /// 优先级高于这里，发布方写同名键会被忽略。时间戳不必自己塞——模板里
    /// `{{_create_ms:time(%F %T)}}` 直接可用。
    ///
    /// 渲染完就不再随投递任务下发，只留在 `msg_delivery.labels` 的快照里
    /// 供排查。接收方要用的字段，必须写进模板变成 `content` 或 `ext`。
    #[serde(default)]
    #[builder(default)]
    pub labels: HashMap<String, String>,
    /// 可读标注：详细描述、坐标这类展示用字段
    ///
    /// 与 `labels` 一样只是模板的输入变量（同名时以 `labels` 为准），
    /// 不随投递下发。大屏要落点，就得把坐标写进 `ext_template`（机器数据）
    /// 或 `content_template`（可读正文），由模板渲染成 JSON 文本交给大屏解析。
    #[serde(default)]
    #[builder(default)]
    pub annotations: HashMap<String, String>,
    /// 发布方自带的标题
    ///
    /// **可选**。`msg_message.title_template` 有值时以模板渲染结果为准，
    /// 这个值只在模板为 `null` 时使用。两边都空 `msg-svr` 直接拒收。
    #[serde(default)]
    #[builder(default)]
    pub title: Option<String>,
    /// 发布方自带的内容
    ///
    /// **可选**，取舍规则同 [`Self::title`]。
    #[serde(default)]
    #[builder(default)]
    pub content: Option<String>,
    /// 发布方自带的附加内容
    ///
    /// **可选**，取舍规则同 [`Self::title`]。格式不做任何约定：
    /// 可以是 JSON、可以是人话，接收方自己判断怎么解。
    #[serde(default)]
    #[builder(default)]
    pub ext: Option<String>,
    /// 本次事件的分级体系稳定编码；旧发布方为空。
    #[serde(default)]
    #[builder(default)]
    pub level_group_code: Option<String>,
    /// 本次事件的事件级别稳定编码；旧发布方为空。
    #[serde(default)]
    #[builder(default)]
    pub level_code: Option<String>,
    /// 本次事件的级别值快照（alarm 口径：1 最严重）。
    #[serde(default)]
    #[builder(default)]
    pub level_value: Option<i16>,
    /// 通知场景（可选）
    ///
    /// 普通通知留空；超时催办填 `timeoutUnconfirmed`（超时未确认）或
    /// `timeoutUnhandled`（超时未处理）。消息中心把它作为内置条件字段
    /// `noticeType` 注入目标匹配上下文：带通知场景的消息只投给**显式配置了
    /// `noticeType` 条件且命中**的目标，避免普通通知目标误收催办。
    #[serde(default)]
    #[builder(default)]
    pub notice_type: Option<String>,
    /// 通知级次（可选，仅超时催办）
    ///
    /// 对应策略催办规则的级次 `seq`（第几级），消息中心作为内置条件字段
    /// `noticeSeq` 参与匹配，运营据此把不同级次升级给不同目标。
    #[serde(default)]
    #[builder(default)]
    pub notice_seq: Option<u16>,
    /// 是否计入「同一事件 × 渠道 × 收件人」的投递上限
    ///
    /// 缺省或 `false` 不校验也不占额；只有显式 `true` 才在建渠道投递行时预占配额。
    /// 报警中心只在成立（Trigger）与持续提醒（Remind）轮次置 `true`，确认、结束、
    /// 手工重发与超时催办都不占额；模拟消息即使置 `true` 也会被消息中心豁免。
    #[serde(default)]
    #[builder(default)]
    pub quota_counted: Option<bool>,
}
