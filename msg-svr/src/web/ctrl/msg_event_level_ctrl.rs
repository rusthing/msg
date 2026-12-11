use robotech::macros::ctrl;

#[ctrl(skip = [sync, del_by_id, del_by_query_dto])]
struct MsgEventLevelCtrl;

#[utoipa::path(
    post,
    path = "/msg/event-level/sync",
    responses((status = OK, body = Ro<u64>))
)]
#[debug_handler]
#[log_call]
pub async fn sync(
    headers: HeaderMap,
    Json(mut dto): Json<crate::dto::MsgEventLevelSyncDto>,
) -> Result<Json<Ro<u64>>, CtrlError> {
    dto.updater_id = Some(get_current_user_id(&headers)?);
    Ok(Json(MsgEventLevelSvc::sync::<sea_orm::DatabaseTransaction>(dto, None).await?))
}

#[utoipa::path(
    delete,
    path = "/msg/event-level/{id}",
    params(("id" = U64, Path, description = "记录ID")),
    responses((status = OK, body = Ro<crate::vo::MsgEventLevelVo>))
)]
#[debug_handler]
#[log_call]
pub async fn del_by_id(
    headers: HeaderMap,
    Path(id): Path<U64>,
) -> Result<Json<Ro<crate::vo::MsgEventLevelVo>>, CtrlError> {
    let user_id = get_current_user_id(&headers)?.0;
    Ok(Json(
        MsgEventLevelSvc::delete_with_operator(id, user_id).await?,
    ))
}

#[utoipa::path(
    delete,
    path = "/msg/event-level",
    params(crate::dto::MsgEventLevelQueryDto),
    responses((status = OK, body = Ro<serde_json::Value>))
)]
#[debug_handler]
#[log_call]
pub async fn del_by_query_dto(
    headers: HeaderMap,
    Query(mut dto): Query<crate::dto::MsgEventLevelQueryDto>,
) -> Result<Json<Ro<()>>, CtrlError> {
    dto._current_user_id = Some(get_current_user_id(&headers)?);
    Ok(Json(
        MsgEventLevelSvc::del_by_query_dto::<sea_orm::DatabaseTransaction>(dto, None).await?,
    ))
}
