//! 当前登录用户的个人收件箱接口。
//!
//! 不使用 `#[ctrl]` 生成管理端 CRUD：这些接口的唯一数据范围是登录用户本人，
//! 不接受请求参数里的 userId，也不提供管理端的全量分页、删除和修改能力。

use crate::svc::{MsgMyInboxSvc, MyInboxKind};
use axum::Json;
use axum::debug_handler;
use axum::extract::{Path, Query};
use axum::http::HeaderMap;
use msg_api::vo::{MsgMyInboxItemVo, MsgMyInboxReadAllVo, MsgMyInboxSummaryVo};
use robotech::api::{PageRx, Ro};
use robotech::web::CtrlError;
use robotech::web::ctrl_utils::get_current_user_id;
use serde::Deserialize;

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MyInboxPageQuery {
    /// message=普通消息（默认），alarm=报警通知
    pub kind: Option<String>,
    /// 只看未读；缺省返回成功投递的全部消息
    pub unread_only: Option<bool>,
    pub page_num: Option<u64>,
    pub page_size: Option<u64>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MyInboxReadAllQuery {
    /// 不传表示普通消息与报警全部已读
    pub kind: Option<String>,
}

#[utoipa::path(
    get,
    path = "/msg/my/inbox/summary",
    responses((status = OK, body = Ro<MsgMyInboxSummaryVo>))
)]
#[debug_handler]
pub async fn summary(headers: HeaderMap) -> Result<Json<Ro<MsgMyInboxSummaryVo>>, CtrlError> {
    let user_id = get_current_user_id(&headers)?.0;
    Ok(Json(MsgMyInboxSvc::summary(user_id).await?))
}

#[utoipa::path(
    get,
    path = "/msg/my/inbox/page",
    params(
        ("kind" = Option<String>, Query, description = "message 或 alarm"),
        ("unreadOnly" = Option<bool>, Query, description = "是否只看未读"),
        ("pageNum" = Option<u64>, Query, description = "页码，从 1 开始"),
        ("pageSize" = Option<u64>, Query, description = "每页条数，最大 50")
    ),
    responses((status = OK, body = Ro<PageRx<MsgMyInboxItemVo>>))
)]
#[debug_handler]
pub async fn page(
    headers: HeaderMap,
    Query(query): Query<MyInboxPageQuery>,
) -> Result<Json<Ro<PageRx<MsgMyInboxItemVo>>>, CtrlError> {
    let user_id = get_current_user_id(&headers)?.0;
    let kind = MyInboxKind::parse(query.kind.as_deref())?;
    Ok(Json(
        MsgMyInboxSvc::page(
            user_id,
            kind,
            query.unread_only.unwrap_or(false),
            query.page_num.unwrap_or(1),
            query.page_size.unwrap_or(10),
        )
        .await?,
    ))
}

#[utoipa::path(
    post,
    path = "/msg/my/inbox/{target_id}/read",
    params(("target_id" = u64, Path, description = "本人的投递目标 ID")),
    responses((status = OK, description = "已标记为已读"))
)]
#[debug_handler]
pub async fn mark_read(
    headers: HeaderMap,
    Path(target_id): Path<u64>,
) -> Result<Json<Ro<()>>, CtrlError> {
    let user_id = get_current_user_id(&headers)?.0;
    Ok(Json(MsgMyInboxSvc::mark_read(user_id, target_id).await?))
}

#[utoipa::path(
    post,
    path = "/msg/my/inbox/read-all",
    params(("kind" = Option<String>, Query, description = "不传则全部已读")),
    responses((status = OK, body = Ro<MsgMyInboxReadAllVo>))
)]
#[debug_handler]
pub async fn mark_all_read(
    headers: HeaderMap,
    Query(query): Query<MyInboxReadAllQuery>,
) -> Result<Json<Ro<MsgMyInboxReadAllVo>>, CtrlError> {
    let user_id = get_current_user_id(&headers)?.0;
    let kind = query
        .kind
        .as_deref()
        .filter(|raw| !raw.trim().is_empty())
        .map(|raw| MyInboxKind::parse(Some(raw)))
        .transpose()?;
    Ok(Json(MsgMyInboxSvc::mark_all_read(user_id, kind).await?))
}
