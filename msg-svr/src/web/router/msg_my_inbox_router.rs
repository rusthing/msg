//! 个人收件箱路由。登录即可访问，不挂管理权限点；具体数据隔离由服务层完成。

use robotech::macros::router;

#[router(routes [
    ("/msg/my/inbox/summary", get(summary)),
    ("/msg/my/inbox/page", get(page)),
    ("/msg/my/inbox/read-all", post(mark_all_read)),
    ("/msg/my/inbox/{target_id}/read", post(mark_read)),
])]
struct MsgMyInboxRouter;
