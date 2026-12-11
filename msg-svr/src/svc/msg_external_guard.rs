//! 外部注册配置的服务层写保护。
//!
//! 页面隐藏按钮只是体验层；add/modify/sync/delete 最终都必须在这里校验。
//! 系统注册对账使用 `_current_user_id=0`，普通用户不能写或删 external 记录。

use robotech::api::U64;
use robotech::dao::DaoError;
use robotech::svc::SvcError;
use robotech::cst::user_id_cst::SYS_OPERATOR_USER_ID;
use sea_orm::{ConnectionTrait, EntityTrait, PrimaryKeyTrait};
use validator::ValidationError;

/// 三类受保护投影 Model 均提供 external 标记。
pub(crate) trait ExternalRecord {
    fn is_external(&self) -> bool;
}

pub(crate) fn ensure_external_add_allowed(
    user_id: U64,
    external: Option<bool>,
) -> Result<(), SvcError> {
    if external.unwrap_or(false) && user_id.0 != SYS_OPERATOR_USER_ID {
        return Err(external_forbidden("只有系统操作人可以登记外部注册配置"));
    }
    Ok(())
}

pub(crate) fn ensure_external_flag_change_allowed(
    user_id: U64,
    external: Option<bool>,
) -> Result<(), SvcError> {
    ensure_external_flag_change_allowed_opt(Some(user_id), external)
}

pub(crate) fn ensure_external_flag_change_allowed_opt(
    user_id: Option<U64>,
    external: Option<bool>,
) -> Result<(), SvcError> {
    if external == Some(true) && user_id.map(|id| id.0) != Some(SYS_OPERATOR_USER_ID) {
        return Err(external_forbidden("只有系统操作人可以设置 external 标记"));
    }
    Ok(())
}

/// 按 ID 查当前记录并保护修改/删除。`user_id=None` 表示宏的单删钩子
/// 无法取得请求人：外部记录一律拒绝；HTTP 入口会改走带身份的批量删除。
pub(crate) async fn ensure_id_writable<E, C>(
    db: &C,
    id: u64,
    user_id: Option<u64>,
    action: &str,
) -> Result<(), SvcError>
where
    E: EntityTrait,
    E::Model: ExternalRecord,
    <<E as EntityTrait>::PrimaryKey as PrimaryKeyTrait>::ValueType: From<i64>,
    C: ConnectionTrait,
{
    if user_id == Some(SYS_OPERATOR_USER_ID) {
        return Ok(());
    }
    let current = E::find_by_id(id as i64)
        .one(db)
        .await
        .map_err(DaoError::from)?;
    if current.is_some_and(|row| row.is_external()) {
        let allowed = user_id == Some(SYS_OPERATOR_USER_ID);
        if !allowed {
            return Err(external_readonly(action));
        }
    }
    Ok(())
}

pub(crate) fn ensure_batch_delete_allowed(
    user_id: Option<U64>,
    has_external: bool,
) -> Result<(), SvcError> {
    if has_external && user_id.map(|id| id.0) != Some(SYS_OPERATOR_USER_ID) {
        return Err(external_readonly("删除"));
    }
    Ok(())
}

pub(crate) fn external_required_id() -> SvcError {
    SvcError::Validation(
        ValidationError::new("id_required").with_message(std::borrow::Cow::Borrowed("id不能为空")),
    )
}

fn external_readonly(action: &str) -> SvcError {
    external_forbidden(format!(
        "外部注册配置不允许普通用户{action}；如需变更请由系统注册对账处理"
    ))
}

fn external_forbidden(message: impl Into<std::borrow::Cow<'static, str>>) -> SvcError {
    SvcError::Validation(
        ValidationError::new("external_config_readonly").with_message(message.into()),
    )
}
