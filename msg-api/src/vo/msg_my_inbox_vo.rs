//! # 当前登录用户的个人消息收件箱
//!
//! 与管理端的投递目标 VO 不同，这里不暴露其他接收人、原始目标配置和审计字段，
//! 只保留桌面提醒需要的内容。用户身份始终由服务端从登录上下文取得。

use robotech::api::U64;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

/// 一条本人可见的消息或报警通知。
#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct MsgMyInboxItemVo {
    /// `msg_delivery_target.id`，标记已读时使用
    pub target_id: U64,
    /// 投递记录 ID
    pub delivery_id: U64,
    /// 事件编码
    pub event_code: String,
    /// 消息分类稳定编码
    pub category_code: Option<String>,
    /// 事件来源稳定编码
    pub event_source_code: Option<String>,
    /// message=普通消息，alarm=报警通知
    pub kind: String,
    /// 级别编码快照
    pub level_code: Option<String>,
    /// 级别值快照，1 最严重
    pub level_value: Option<i16>,
    /// 标题
    pub title: String,
    /// 正文
    pub content: String,
    /// 附加内容，通常是 JSON 文本
    pub ext: Option<String>,
    /// 业务对象 ID
    pub business_id: U64,
    /// 业务触发时间（毫秒）
    pub business_trigger_ms: U64,
    /// 消息中心接收时间（毫秒）
    pub receive_ms: U64,
    /// 目标是否已读
    pub read: bool,
}

/// 桌面顶栏与两个 widget 的未读概览。
#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct MsgMyInboxSummaryVo {
    /// 全部普通消息与报警的未读总数
    pub unread_total: u64,
    /// 普通消息未读数
    pub unread_message: u64,
    /// 报警通知未读数
    pub unread_alarm: u64,
    /// 最近一条普通消息
    pub latest_message: Option<MsgMyInboxItemVo>,
    /// 最近一条报警通知
    pub latest_alarm: Option<MsgMyInboxItemVo>,
}

/// 全部已读的结果。
#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct MsgMyInboxReadAllVo {
    /// 本次被置为已读的条数；已经读过的不重复计数
    pub updated: u64,
}
