use robotech::macros::ctrl;

#[ctrl(skip = [sync, del_by_id, del_by_query_dto])]
struct MsgMessageCategoryCtrl;

#[utoipa::path(
    post,
    path = "/msg/message-category/sync",
    responses((status = OK, body = Ro<u64>))
)]
#[debug_handler]
#[log_call]
pub async fn sync(
    headers: HeaderMap,
    Json(mut dto): Json<crate::dto::MsgMessageCategorySyncDto>,
) -> Result<Json<Ro<u64>>, CtrlError> {
    dto.updater_id = Some(get_current_user_id(&headers)?);
    Ok(Json(MsgMessageCategorySvc::sync::<sea_orm::DatabaseTransaction>(dto, None).await?))
}

#[utoipa::path(
    delete,
    path = "/msg/message-category/{id}",
    params(("id" = U64, Path, description = "记录ID")),
    responses((status = OK, body = Ro<crate::vo::MsgMessageCategoryVo>))
)]
#[debug_handler]
#[log_call]
pub async fn del_by_id(
    headers: HeaderMap,
    Path(id): Path<U64>,
) -> Result<Json<Ro<crate::vo::MsgMessageCategoryVo>>, CtrlError> {
    let user_id = get_current_user_id(&headers)?.0;
    Ok(Json(
        MsgMessageCategorySvc::delete_with_operator(id, user_id).await?,
    ))
}

#[utoipa::path(
    delete,
    path = "/msg/message-category",
    params(crate::dto::MsgMessageCategoryQueryDto),
    responses((status = OK, body = Ro<serde_json::Value>))
)]
#[debug_handler]
#[log_call]
pub async fn del_by_query_dto(
    headers: HeaderMap,
    Query(mut dto): Query<crate::dto::MsgMessageCategoryQueryDto>,
) -> Result<Json<Ro<()>>, CtrlError> {
    dto._current_user_id = Some(get_current_user_id(&headers)?);
    Ok(Json(
        MsgMessageCategorySvc::del_by_query_dto::<sea_orm::DatabaseTransaction>(dto, None).await?,
    ))
}
