//! 桌面推送帧的组装。
//!
//! 帧由 `sse` 渠道发送器在投递时生成：`msg.delivery.sse` 是广播队列，所有实例都
//! 收到任务，只有持有该用户连接的那个实例真正写出去。这里只负责把投递快照拼成
//! 浏览器认识的 JSON，分类口径与收件箱保持一致，不再经过内部 NATS 主题。

use crate::mo::{msg_delivery, msg_event_source, msg_message_category};
use msg_api::msg::DeliveryMsg;
use serde::Serialize;
use sea_orm::DatabaseConnection;
use std::collections::HashSet;

/// 桌面推送的 SSE 事件名：浏览器用 `addEventListener` 订阅这个名称。
pub const DESKTOP_EVENT_NAME: &str = "desktop-notification";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopPush {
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

/// # 组装一帧桌面推送
///
/// 从投递记录读标题/内容/附加内容与级别快照，类别与来源编码用来分桶（消息 / 报警），
/// 口径与收件箱一致：同一件事在实时帧和刷新后的列表里必须落在同一个桶。
///
/// 返回 `None` 表示这条投递不该出现在桌面（定位卡遥控下行），调用方按「无内容可发」处理。
pub async fn build_push(
    db: &DatabaseConnection,
    delivery_id: i64,
) -> Result<Option<DesktopPush>, sea_orm::DbErr> {
    let Some(delivery) = msg_delivery::Entity::find_by_id(delivery_id).one(db).await? else {
        return Ok(None);
    };
    let message_category = msg_message_category::Entity::find_by_id(delivery.message_category_id)
        .one(db)
        .await?;
    let source = msg_event_source::Entity::find_by_id(delivery.event_source_id)
        .one(db)
        .await?;
    let alarm_category = crate::cache::get_message_cache()
        .get(&delivery.event_code)
        .filter(|cached| cached.category.id as i64 == delivery.message_category_id)
        .map(|cached| cached.category.alarm);
    let category_code = message_category.map(|row| row.code).unwrap_or_default();
    let source_code = source.map(|row| row.code).unwrap_or_default();
    let kind = kind_of(
        &category_code,
        &source_code,
        &delivery.event_code,
        delivery.level_group_code.as_deref(),
        alarm_category,
    );
    if kind == "message" && category_code == "locator_card" {
        return Ok(None);
    }

    Ok(Some(DesktopPush {
        r#type: DESKTOP_EVENT_NAME,
        delivery_id: Some(delivery.id.max(0) as u64),
        event_code: delivery.event_code,
        kind,
        level_code: delivery.level_code,
        level_value: delivery.level_value,
        title: delivery.title,
        content: delivery.content,
        ext: delivery.ext,
        business_id: Some(delivery.business_id.max(0) as u64),
        business_trigger_ms: Some(delivery.business_trigger_ms.max(0) as u64),
        receive_ms: delivery.receive_ms.max(0) as u64,
        send_ms: wheel_rs::time_utils::now_ms() as u64,
    }))
}

/// # 组装非持久化消息的桌面帧
///
/// 没有投递记录可查，类别与来源编码从消息缓存取（与 `kind_of` 的口径一致），
/// 级别快照缺省。帧里没有 `delivery_id`，浏览器不会把它当成可补发的锚点。
pub fn build_push_live(task: &DeliveryMsg) -> Option<DesktopPush> {
    let cache = crate::cache::get_message_cache();
    let cached = cache.get(&task.event_code);
    let category_code = cached.map(|c| c.category.code.clone()).unwrap_or_default();
    let source_code = cached.map(|c| c.source.code.clone()).unwrap_or_default();
    let alarm_category = cached.map(|c| c.category.alarm);
    let kind = kind_of(
        &category_code,
        &source_code,
        &task.event_code,
        None,
        alarm_category,
    );
    if kind == "message" && category_code == "locator_card" {
        return None;
    }

    Some(DesktopPush {
        r#type: DESKTOP_EVENT_NAME,
        delivery_id: None,
        event_code: task.event_code.clone(),
        kind,
        level_code: None,
        level_value: None,
        title: task.title.clone(),
        content: task.content.clone(),
        ext: task.ext.clone(),
        business_id: task.business_id,
        business_trigger_ms: task.business_trigger_ms,
        receive_ms: task.create_ms,
        send_ms: wheel_rs::time_utils::now_ms() as u64,
    })
}

impl DesktopPush {
    /// SSE 帧：`id` 用投递 ID，浏览器重连时通过 `Last-Event-ID` 原样带回。
    ///
    /// 非持久化消息没有投递 ID，省略 `id` 行——发一个空 id 会把浏览器的
    /// `lastEventId` 重置掉，反而丢掉落线前的锚点。
    /// JSON 序列化会把字符串里的换行转义成 `\n`，不会破坏 `data:` 的单行约定。
    pub fn to_sse_frame(&self) -> String {
        let data = serde_json::to_string(self).unwrap_or_default();
        let id_line = self
            .delivery_id
            .map(|value| format!("id: {value}\n"))
            .unwrap_or_default();
        format!("{id_line}event: {DESKTOP_EVENT_NAME}\ndata: {data}\n\n")
    }
}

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
