use robotech::macros::dao;

/// 单事件渠道投递配额
///
/// 只由投递侧占用与计数，不对外提供 CRUD 入口。
#[dao]
pub struct MsgEventChannelQuotaDao;
