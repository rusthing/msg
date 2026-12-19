use crate::web::ctrl::msg_my_inbox_ctrl::*;
use linkme::distributed_slice;
use robotech::web::API_DOC_SLICE;
use utoipa::OpenApi;

/// 当前登录用户个人收件箱的 OpenAPI 分组。
#[derive(OpenApi)]
#[openapi(paths(summary, page, mark_read, mark_all_read))]
pub struct MsgMyInboxApiDoc;

#[distributed_slice(API_DOC_SLICE)]
static BUILD_MY_INBOX_API_DOC_FN: fn() -> utoipa::openapi::OpenApi =
    MsgMyInboxApiDoc::openapi;
