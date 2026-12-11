use crate::dto::{
    MsgMessageCategoryAddDto, MsgMessageCategoryModifyDto, MsgMessageCategoryQueryDto,
    MsgMessageCategorySyncDto,
};
use crate::mo::msg_message_category::{Entity, Model};
use robotech::macros::svc;

use super::msg_external_guard::{
    ensure_batch_delete_allowed, ensure_external_add_allowed,
    ensure_external_flag_change_allowed, ensure_external_flag_change_allowed_opt,
    ensure_id_writable, external_required_id, ExternalRecord,
};

impl ExternalRecord for Model {
    fn is_external(&self) -> bool {
        self.external
    }
}

/// 消息类别中的外部注册分类只读；旧的全局 alarm 类别 external=false，
/// 以及普通用户自建的本地类别，仍可按原流程维护。
#[svc(
    before_add = Self::before_add,
    before_modify = Self::before_modify,
    before_sync = Self::before_sync,
    before_del_by_id = Self::before_del_by_id,
    before_del_by_query_dto = Self::before_del_by_query_dto,
    after_write = crate::cache::on_message_cache_refresh
)]
pub struct MsgMessageCategorySvc;

impl MsgMessageCategorySvc {
    async fn before_add<C: ConnectionTrait>(
        dto: MsgMessageCategoryAddDto,
        _db: &C,
    ) -> Result<MsgMessageCategoryAddDto, SvcError> {
        ensure_external_add_allowed(dto._current_user_id, dto.external)?;
        Ok(dto)
    }

    async fn before_modify<C: ConnectionTrait>(
        dto: MsgMessageCategoryModifyDto,
        db: &C,
    ) -> Result<MsgMessageCategoryModifyDto, SvcError> {
        let id = dto.id.ok_or_else(external_required_id)?;
        ensure_id_writable::<Entity, _>(db, id.0, Some(dto._current_user_id.0), "修改").await?;
        ensure_external_flag_change_allowed(dto._current_user_id, dto.external)?;
        Ok(dto)
    }

    async fn before_sync<C: ConnectionTrait>(
        dto: MsgMessageCategorySyncDto,
        db: &C,
    ) -> Result<MsgMessageCategorySyncDto, SvcError> {
        let id = dto.id.ok_or_else(external_required_id)?;
        let user_id = dto.updater_id.map(|id| id.0);
        ensure_id_writable::<Entity, _>(db, id.0, user_id, "同步").await?;
        ensure_external_flag_change_allowed_opt(dto.updater_id, dto.external)?;
        Ok(dto)
    }

    async fn before_del_by_id<C: ConnectionTrait>(id: U64, db: &C) -> Result<U64, SvcError> {
        ensure_id_writable::<Entity, _>(db, id.0, None, "删除").await?;
        Ok(id)
    }

    async fn before_del_by_query_dto<C: ConnectionTrait>(
        dto: MsgMessageCategoryQueryDto,
        db: &C,
    ) -> Result<MsgMessageCategoryQueryDto, SvcError> {
        let rows = Self::list_by_query_dto(dto.clone(), Some(db))
            .await?
            .extra
            .unwrap_or_default();
        ensure_batch_delete_allowed(dto._current_user_id, rows.iter().any(|row| row.external))?;
        Ok(dto)
    }

    /// 带请求头操作人的单条删除；复用批删钩子及缓存刷新。
    pub async fn delete_with_operator(
        id: U64,
        user_id: u64,
    ) -> Result<Ro<crate::vo::MsgMessageCategoryVo>, SvcError> {
        let current = Self::get_by_id::<sea_orm::DatabaseConnection>(id, None)
            .await?
            .extra
            .ok_or(SvcError::NotFound(id.to_string()))?;
        let db = robotech::db::get_db_conn()?;
        ensure_id_writable::<Entity, _>(db.as_ref(), id.0, Some(user_id), "删除").await?;
        Self::del_by_query_dto::<sea_orm::DatabaseTransaction>(
            MsgMessageCategoryQueryDto {
                id: Some(id),
                _current_user_id: Some(U64(user_id)),
                ..Default::default()
            },
            None,
        )
        .await?;
        Ok(Ro::success("删除成功".to_string()).extra(Some(current)))
    }
}
