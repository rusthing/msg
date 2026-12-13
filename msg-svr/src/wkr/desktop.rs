//! 桌面登录用户的内部实时通知。
//!
//! 消息只由一个 NATS 消费者处理，但用户的浏览器连接可能落在任意实例，因此
//! 这里用 Core NATS 广播一次内部事件；每个实例只向自己本地的、已经通过网关
//! 认证的用户连接转发。内部事件的 `recipients` 不会下发给浏览器。

use crate::wkr::conn;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};
use tracing::{debug, warn};

const DESKTOP_EVENT_SUBJECT: &str = "msg.desktop.user-event";
static SUBSCRIBED: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopNotification {
    /// 本次展开后的具体用户 ID；角色/组织已在展开阶段变成用户。
    pub recipients: Vec<u64>,
    pub delivery_id: Option<u64>,
    pub event_code: String,
    pub category_code: String,
    pub event_source_code: String,
    pub level_code: Option<String>,
    pub level_value: Option<i16>,
    pub level_group_code: Option<String>,
    /// 消息缓存按完整类别子树计算；旧生产者/缓存未就绪时为 None，接收端回退到编码判定。
    #[serde(default)]
    pub alarm_category: Option<bool>,
    pub title: String,
    pub content: String,
    pub ext: Option<String>,
    pub business_id: Option<u64>,
    pub business_trigger_ms: Option<u64>,
    pub receive_ms: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopPush {
    r#type: &'static str,
    delivery_id: Option<u64>,
    event_code: String,
    kind: &'static str,
    level_code: Option<String>,
    level_value: Option<i16>,
    title: String,
    content: String,
    ext: Option<String>,
    business_id: Option<u64>,
    business_trigger_ms: Option<u64>,
    receive_ms: u64,
    send_ms: u64,
}

/// 报警口径与个人收件箱保持一致：报警类别/来源/事件码，或报警级别分组快照。
pub fn kind_of(
    category_code: &str,
    source_code: &str,
    event_code: &str,
    level_group_code: Option<&str>,
    alarm_category: Option<bool>,
) -> &'static str {
    if alarm_category == Some(true)
        || is_alarm_event(category_code, source_code, event_code, level_group_code)
    {
        "alarm"
    } else {
        "message"
    }
}

/// 计算 alarm 类别及其全部后代。`(event_source_id, code)` 是来源内唯一键；
/// `None` 表示升级前的全局兼容类别，不能和某来源的同名分类合并。
pub fn alarm_category_ids<I>(rows: I, alarm_source_ids: &HashSet<i64>) -> HashSet<i64>
where
    I: IntoIterator<Item = (i64, Option<i64>, String, Option<String>)>,
{
    let rows = rows.into_iter().collect::<Vec<_>>();
    let mut alarm_keys = HashSet::new();
    for (_, source_id, code, _) in &rows {
        if code == "alarm" || source_id.is_some_and(|source| alarm_source_ids.contains(&source)) {
            alarm_keys.insert((*source_id, code.clone()));
        }
    }
    loop {
        let before = alarm_keys.len();
        for (_, source_id, code, parent_code) in &rows {
            let Some(parent_code) = parent_code.as_deref() else {
                continue;
            };
            if alarm_keys.contains(&(*source_id, parent_code.to_string())) {
                alarm_keys.insert((*source_id, code.clone()));
            }
        }
        if alarm_keys.len() == before {
            break;
        }
    }
    rows.into_iter()
        .filter(|(_, source_id, code, _)| {
            alarm_keys.contains(&(*source_id, code.clone()))
                || source_id.is_some_and(|source| alarm_source_ids.contains(&source))
        })
        .map(|(id, _, _, _)| id)
        .collect()
}

/// 与历史收件箱共用的报警判定，避免实时帧和刷新后的分类不一致。
pub fn is_alarm_event(
    category_code: &str,
    source_code: &str,
    event_code: &str,
    level_group_code: Option<&str>,
) -> bool {
    category_code == "alarm"
        || source_code == "alarm"
        || event_code == "alarm"
        || event_code.starts_with("alarm.")
        || level_group_code
            .is_some_and(|code| matches!(code.trim(), "default_alarm_level" | "national_emergency"))
}

pub async fn publish(notification: &DesktopNotification) {
    if notification.recipients.is_empty() {
        return;
    }
    let kind = kind_of(
        &notification.category_code,
        &notification.event_source_code,
        &notification.event_code,
        notification.level_group_code.as_deref(),
        notification.alarm_category,
    );
    // 普通遥控下行不是桌面消息；若它同时满足报警语义，则仍归入报警并提醒。
    if kind == "message" && notification.category_code == "locator_card" {
        return;
    }
    if let Err(error) =
        robotech::mq::nats::publish(DESKTOP_EVENT_SUBJECT, notification, false).await
    {
        // 实时提醒只是增强能力；持久化消息仍可通过轮询看到，不能影响主投递链路。
        warn!("发布桌面实时通知失败: {error}");
    }
}

/// 幂等注册：`setup_wkr` 热更新可能重复执行，但同一进程只需要一个广播订阅。
#[cfg(test)]
mod tests {
    use super::{alarm_category_ids, is_alarm_event};
    use std::collections::HashSet;

    #[test]
    fn alarm_subtree_is_scoped_by_event_source() {
        let rows = vec![
            (1, None, "alarm".to_string(), None),
            (6, Some(10), "alarm".to_string(), None),
            (2, Some(10), "region".to_string(), Some("alarm".to_string())),
            (3, Some(20), "region".to_string(), None),
            (4, Some(20), "enter".to_string(), Some("region".to_string())),
            (5, Some(30), "device".to_string(), None),
        ];
        let ids = alarm_category_ids(rows, &HashSet::from([30]));
        assert!(ids.contains(&1));
        assert!(ids.contains(&2));
        assert!(!ids.contains(&3));
        assert!(!ids.contains(&4));
        assert!(ids.contains(&5));
    }

    #[test]
    fn classifies_alarm_by_stable_semantics_not_title() {
        assert!(is_alarm_event("alarm", "dtw", "region.enter", None));
        assert!(is_alarm_event("region", "alarm", "region.enter", None));
        assert!(is_alarm_event("region", "dtw", "alarm.region.enter", None));
        assert!(is_alarm_event(
            "region",
            "dtw",
            "region.enter",
            Some("default_alarm_level")
        ));
        assert!(is_alarm_event(
            "check",
            "dcc",
            "check.failed",
            Some("national_emergency")
        ));
    }

    #[test]
    fn keeps_ordinary_messages_out_of_alarm_widget() {
        assert!(!is_alarm_event("notice", "system", "system.notice", None));
        assert!(!is_alarm_event(
            "check",
            "dcc",
            "check.failed",
            Some("custom_business_level")
        ));
        // 标题里出现“报警”不是分类依据，避免普通公告被误报。
        assert!(!is_alarm_event("notice", "system", "system.notice", None));
    }
}

pub async fn setup() -> anyhow::Result<()> {
    if SUBSCRIBED.swap(true, Ordering::AcqRel) {
        return Ok(());
    }
    robotech::mq::nats::subscribe(
        DESKTOP_EVENT_SUBJECT,
        None,
        None,
        None,
        |message| async move {
            let notification = match serde_json::from_slice::<DesktopNotification>(&message.payload)
            {
                Ok(value) => value,
                Err(error) => {
                    warn!("解析桌面实时通知失败: {error}");
                    return Ok(());
                }
            };
            let kind = kind_of(
                &notification.category_code,
                &notification.event_source_code,
                &notification.event_code,
                notification.level_group_code.as_deref(),
                notification.alarm_category,
            );
            let send_ms = wheel_rs::time_utils::now_ms() as u64;
            let push = DesktopPush {
                r#type: "desktop-notification",
                delivery_id: notification.delivery_id,
                event_code: notification.event_code,
                kind,
                level_code: notification.level_code,
                level_value: notification.level_value,
                title: notification.title,
                content: notification.content,
                ext: notification.ext,
                business_id: notification.business_id,
                business_trigger_ms: notification.business_trigger_ms,
                receive_ms: notification.receive_ms,
                send_ms,
            };
            let Ok(text) = serde_json::to_string(&push) else {
                return Ok(());
            };
            for user_id in notification.recipients {
                // 没有本地连接是正常情况：用户可能连在别的实例，或当前未登录。
                if !conn::send_user(user_id, text.clone()) {
                    debug!(user_id, "本实例没有该用户的桌面连接");
                }
            }
            Ok(())
        },
    )
    .await
    .inspect_err(|_| SUBSCRIBED.store(false, Ordering::Release))?;
    Ok(())
}
