//! # 个人桌面通道（SSE）
//!
//! `/msg/my/sse`：浏览器 `EventSource` 连上来，服务端单向推送，用于桌面「我的消息 /
//! 我的报警」的实时提醒。
//!
//! ## 为什么是 SSE 不是 WebSocket
//!
//! 这条通道只有服务端 → 浏览器一个方向。WS 的握手升级、自定义头缺失（只能把令牌
//! 塞进 query）、双向心跳在这里都是负担。SSE 走普通 HTTP：浏览器自动带 HttpOnly
//! Cookie，网关验签后注入 `X-User-Id`；断线重连由浏览器自己完成，并通过
//! `Last-Event-ID` 告诉服务端「我收到哪一帧了」。
//!
//! ## 身份
//!
//! 只认网关注入的 `X-User-Id`，不接受 query 里的 userId / token：入口处客户端自带
//! 的身份头已经被网关剥掉。
//!
//! ## 补发
//!
//! 重连带 `Last-Event-ID`（投递 ID）时，补发该 ID 之后最近的 [`REPLAY_LIMIT`] 条。
//! 补发只是让提示连贯；收件箱列表才是事实来源，补发查询失败只记日志，不阻断连接。

use crate::mo::{msg_delivery_target, msg_target_category};
use crate::wkr::{conn, desktop};
use axum::body::Body;
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use bytes::Bytes;
use futures::stream;
use robotech::web::ctrl_utils::get_current_user_id;
use sea_orm::{ColumnTrait, EntityTrait, QueryFilter, QueryOrder, QuerySelect};
use std::convert::Infallible;
use std::time::Duration;
use tokio::sync::mpsc;
use tracing::{info, warn};

/// 用户目标的类别编码
const TC_USER: &str = "user";
/// 断线期间最多补发多少帧：收件箱列表才是事实来源，帧只是提示
const REPLAY_LIMIT: u64 = 20;
/// 心跳间隔：注释帧，浏览器忽略内容，只用来让网关/代理不把连接判成空闲
const PING_SECS: u64 = 25;

/// # 建立 SSE 长连接
pub async fn stream(headers: HeaderMap) -> Response {
    let user_id = match get_current_user_id(&headers) {
        Ok(id) => id.0,
        Err(_) => return StatusCode::UNAUTHORIZED.into_response(),
    };
    let last_event_id = headers
        .get("last-event-id")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.trim().parse::<u64>().ok());

    let capacity = crate::config::get_msg_config().ws.send_queue_size.max(1);
    let (sender, receiver) = mpsc::channel::<String>(capacity);

    // 补发在注册之前取：注册之后的新帧走队列，顺序才不会插到补发帧前面。
    // 这个窗口里新产生的帧会丢，但前端重连后本来就会重新拉 summary 补齐。
    let replay = replay_frames(user_id, last_event_id).await;

    // 守卫必须活到响应体结束：SSE 的 handler 返回时连接还在传输，
    // 提前 drop 会让连接立刻从注册表消失，发送器就找不到这个人。
    let guard = conn::register_user(user_id, sender.clone());
    for frame in replay {
        if sender.try_send(frame).is_err() {
            break;
        }
    }

    let ping_sender = sender.clone();
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(Duration::from_secs(PING_SECS));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        ticker.tick().await;
        loop {
            ticker.tick().await;
            if ping_sender.send(": ping\n\n".to_string()).await.is_err() {
                break;
            }
        }
    });

    info!("桌面 SSE 通道已连接: user_id={user_id}, last_event_id={last_event_id:?}");

    let body = Body::from_stream(stream::unfold(
        (receiver, guard),
        |(mut rx, guard)| async move {
            rx.recv()
                .await
                .map(|text| (Ok::<_, Infallible>(Bytes::from(text)), (rx, guard)))
        },
    ));
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "text/event-stream; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-cache, no-transform")
        .header(header::CONNECTION, "keep-alive")
        // 反向代理不缓冲：否则帧会攒到连接关闭才一次性吐出
        .header("X-Accel-Buffering", "no")
        .body(body)
        .expect("构建 SSE 响应头不应失败")
}

/// # 断线补发
///
/// `Last-Event-ID` 是投递 ID：查该用户在这之后、最近的若干条投递，按时间正序返回帧。
/// 没有这个头（首次连接）时直接返回空，不做全量推送——首次加载由收件箱列表负责。
async fn replay_frames(user_id: u64, last_event_id: Option<u64>) -> Vec<String> {
    let Some(last_id) = last_event_id else {
        return Vec::new();
    };
    let Ok(db) = robotech::db::get_db_conn() else {
        return Vec::new();
    };
    let db = db.as_ref();
    let category = match msg_target_category::Entity::find()
        .filter(msg_target_category::Column::Code.eq(TC_USER))
        .one(db)
        .await
    {
        Ok(Some(row)) => row,
        Ok(None) => return Vec::new(),
        Err(e) => {
            warn!("查询用户目标类别失败，跳过断线补发: {e}");
            return Vec::new();
        }
    };

    let targets = match msg_delivery_target::Entity::find()
        .filter(msg_delivery_target::Column::TargetCategoryId.eq(category.id))
        .filter(msg_delivery_target::Column::TargetId.eq(user_id.to_string()))
        .filter(msg_delivery_target::Column::DeliveryId.gt(last_id as i64))
        .order_by_desc(msg_delivery_target::Column::DeliveryId)
        .limit(REPLAY_LIMIT)
        .all(db)
        .await
    {
        Ok(rows) => rows,
        Err(e) => {
            warn!("查询断线补发帧失败: {e}");
            return Vec::new();
        }
    };

    let mut frames = Vec::with_capacity(targets.len());
    for target in targets.into_iter().rev() {
        match desktop::build_push(db, target.delivery_id).await {
            Ok(Some(push)) => frames.push(push.to_sse_frame()),
            Ok(None) => {}
            Err(e) => warn!("组装断线补发帧失败: delivery_id={}: {e}", target.delivery_id),
        }
    }
    frames
}
