use robotech::macros::ctrl;

#[ctrl(skip = [sync, del_by_id, del_by_query_dto])]
struct MsgEventLevelGroupCtrl;

/// sync 的 updaterId 原用于源端审计；对外必须以已认证请求头为准，
/// 否则普通用户可伪造 0 绕过 external 写保护。
#[utoipa::path(
    post,
    path = "/msg/event-level-group/sync",
    responses((status = OK, body = Ro<u64>))
)]
#[debug_handler]
#[log_call]
pub async fn sync(
    headers: HeaderMap,
    Json(mut dto): Json<crate::dto::MsgEventLevelGroupSyncDto>,
) -> Result<Json<Ro<u64>>, CtrlError> {
    dto.updater_id = Some(get_current_user_id(&headers)?);
    Ok(Json(
        MsgEventLevelGroupSvc::sync::<sea_orm::DatabaseTransaction>(dto, None).await?,
    ))
}

/// 单删需要请求头操作人：系统 0 可对账，普通用户不能删除 external 记录。
#[utoipa::path(
    delete,
    path = "/msg/event-level-group/{id}",
    params(("id" = U64, Path, description = "记录ID")),
    responses((status = OK, body = Ro<crate::vo::MsgEventLevelGroupVo>))
)]
#[debug_handler]
#[log_call]
pub async fn del_by_id(
    headers: HeaderMap,
    Path(id): Path<U64>,
) -> Result<Json<Ro<crate::vo::MsgEventLevelGroupVo>>, CtrlError> {
    let user_id = get_current_user_id(&headers)?.0;
    Ok(Json(
        MsgEventLevelGroupSvc::delete_with_operator(id, user_id).await?,
    ))
}

/// 批量删除同样传入操作人，避免框架查询 DTO 无法从请求体获得身份。
#[utoipa::path(
    delete,
    path = "/msg/event-level-group",
    params(crate::dto::MsgEventLevelGroupQueryDto),
    responses((status = OK, body = Ro<serde_json::Value>))
)]
#[debug_handler]
#[log_call]
pub async fn del_by_query_dto(
    headers: HeaderMap,
    Query(mut dto): Query<crate::dto::MsgEventLevelGroupQueryDto>,
) -> Result<Json<Ro<()>>, CtrlError> {
    dto._current_user_id = Some(get_current_user_id(&headers)?);
    Ok(Json(
        MsgEventLevelGroupSvc::del_by_query_dto::<sea_orm::DatabaseTransaction>(dto, None).await?,
    ))
}
