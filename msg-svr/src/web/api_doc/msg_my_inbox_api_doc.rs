use crate::web::ctrl::msg_my_inbox_ctrl::*;
use linkme::distributed_slice;
use robotech::web::API_DOC_SLICE;
use utoipa::OpenApi;
use utoipa_swagger_ui::Url;

/// 当前登录用户个人收件箱的 OpenAPI 分组。
#[derive(OpenApi)]
#[openapi(paths(summary, page, mark_read, mark_all_read))]
pub struct MsgMyInboxApiDoc;

#[distributed_slice(API_DOC_SLICE)]
static BUILD_MY_INBOX_API_DOC_FN: fn() -> (Url<'static>, utoipa::openapi::OpenApi) =
    build_my_inbox_api_doc;

fn build_my_inbox_api_doc() -> (Url<'static>, utoipa::openapi::OpenApi) {
    (
        "/msg-my-inbox/openapi.json".into(),
        MsgMyInboxApiDoc::openapi(),
    )
}
