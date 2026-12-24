//! # sse 渠道发送器
//!
//! 浏览器 EventSource 长连接：单向（服务端 → 浏览器），按 `user_id` 精确投递。
//!
//! ## 身份与寻址
//!
//! 连接由 `/msg/my/sse` 建立，用户身份取网关注入的 `X-User-Id`，不使用 websocket
//! 渠道那套类别级共享令牌：共享令牌 + 类别广播会让持有令牌的人收到该类别下所有人的
//! 消息，个人收件箱不能这么开。
//!
//! 投递任务里的 `target_id` 是展开后的用户 ID（role / org 在展开阶段已转成用户），
//! 本实例只推给自己持有的该用户连接。
//!
//! ## 离线
//!
//! 本实例没有连接不算失败：用户可能连在别的实例（队列是广播，那边会写），也可能
//! 确实不在线。离线用户的收件箱靠 `msg_delivery_target` 持久化，重连后由前端拉
//! `summary` 补齐，所以这里返回 [`SendOutcome::NoConnection`]，不重试、不补投。
//!
//! ## 帧
//!
//! ```text
//! id: 9000000000000000001
//! event: desktop-notification
//! data: {"type":"desktop-notification",...}
//! ```
//!
//! `id` 是投递 ID：浏览器断开重连时自动带 `Last-Event-ID`，`/msg/my/sse` 用它
//! 补发断线期间漏掉的帧。

use super::{ChannelSender, FailureKind, SendOutcome};
use crate::wkr::{conn, desktop};
use async_trait::async_trait;
use msg_api::cst::ChannelCode;
use msg_api::msg::DeliveryMsg;
use tracing::warn;

/// 目标类别：只有用户目标走浏览器长连接
const TC_USER: &str = "user";

/// sse 渠道发送器
pub struct SseSender;

#[async_trait]
impl ChannelSender for SseSender {
    fn channel(&self) -> ChannelCode {
        ChannelCode::Sse
    }

    async fn send(&self, task: &DeliveryMsg) -> SendOutcome {
        if task.target_category_code != TC_USER {
            return SendOutcome::Failed {
                reason: format!(
                    "sse 渠道只投用户目标，收到 target_category={}",
                    task.target_category_code
                ),
                kind: FailureKind::Permanent,
                trace: super::ProviderTrace::default(),
            };
        }
        let Ok(user_id) = task.target_id.parse::<u64>() else {
            return SendOutcome::Failed {
                reason: format!("用户 ID 不是合法数字: {}", task.target_id),
                kind: FailureKind::Permanent,
                trace: super::ProviderTrace::default(),
            };
        };
        let push = match task.delivery_id {
            Some(delivery_id) => {
                let db = match robotech::db::get_db_conn() {
                    Ok(db) => db,
                    Err(e) => {
                        return SendOutcome::Failed {
                            reason: format!("取数据库连接失败: {e}"),
                            kind: FailureKind::Retryable,
                            trace: super::ProviderTrace::default(),
                        };
                    }
                };
                match desktop::build_push(db.as_ref(), delivery_id as i64).await {
                    Ok(Some(push)) => push,
                    Ok(None) => {
                        // 定位卡遥控下行这类投递不进桌面，静默跳过即可
                        warn!(delivery_id, "这条投递没有可下发的桌面内容，跳过");
                        return SendOutcome::NoConnection;
                    }
                    Err(e) => {
                        return SendOutcome::Failed {
                            reason: format!("组装桌面帧失败: {e}"),
                            kind: FailureKind::Retryable,
                            trace: super::ProviderTrace::default(),
                        };
                    }
                }
            }
            None if task.persisted => {
                return SendOutcome::Failed {
                    reason: "持久化投递缺少 delivery_id".to_string(),
                    kind: FailureKind::Permanent,
                    trace: super::ProviderTrace::default(),
                };
            }
            // 非持久化消息没有投递记录可查，直接用任务里的渲染结果组帧
            None => match desktop::build_push_live(task) {
                Some(push) => push,
                None => return SendOutcome::NoConnection,
            },
        };

        if conn::send_user(user_id, push.to_sse_frame()) {
            SendOutcome::Delivered {
                address: format!("user:{user_id}"),
                provider_ref: None,
                trace: super::ProviderTrace::default(),
            }
        } else {
            SendOutcome::NoConnection
        }
    }
}
