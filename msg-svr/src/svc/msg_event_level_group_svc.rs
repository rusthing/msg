use crate::dto::{
    MsgEventLevelGroupAddDto, MsgEventLevelGroupModifyDto, MsgEventLevelGroupQueryDto,
    MsgEventLevelGroupSyncDto,
};
use crate::mo::msg_event_level_group::{Entity, Model};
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

/// 分级体系是 alarm 拥有的外部投影；普通用户只能维护本地体系。
#[svc(
    before_add = Self::before_add,
    before_modify = Self::before_modify,
    before_sync = Self::before_sync,
    before_del_by_id = Self::before_del_by_id,
    before_del_by_query_dto = Self::before_del_by_query_dto
)]
pub struct MsgEventLevelGroupSvc;

impl MsgEventLevelGroupSvc {
    async fn before_add<C: ConnectionTrait>(
        dto: MsgEventLevelGroupAddDto,
        _db: &C,
    ) -> Result<MsgEventLevelGroupAddDto, SvcError> {
        ensure_external_add_allowed(dto._current_user_id, dto.external)?;
        Ok(dto)
    }

    async fn before_modify<C: ConnectionTrait>(
        dto: MsgEventLevelGroupModifyDto,
        db: &C,
    ) -> Result<MsgEventLevelGroupModifyDto, SvcError> {
        let id = dto.id.ok_or_else(external_required_id)?;
        ensure_id_writable::<Entity, _>(db, id.0, Some(dto._current_user_id.0), "修改").await?;
        ensure_external_flag_change_allowed(dto._current_user_id, dto.external)?;
        Ok(dto)
    }

    async fn before_sync<C: ConnectionTrait>(
        dto: MsgEventLevelGroupSyncDto,
        db: &C,
    ) -> Result<MsgEventLevelGroupSyncDto, SvcError> {
        let id = dto.id.ok_or_else(external_required_id)?;
        let user_id = dto.updater_id.map(|id| id.0);
        ensure_id_writable::<Entity, _>(db, id.0, user_id, "同步").await?;
        ensure_external_flag_change_allowed_opt(dto.updater_id, dto.external)?;
        Ok(dto)
    }

    async fn before_del_by_id<C: ConnectionTrait>(id: U64, db: &C) -> Result<U64, SvcError> {
        // 宏的单删钩子拿不到请求头身份；HTTP 走 `delete_with_operator`。
        ensure_id_writable::<Entity, _>(db, id.0, None, "删除").await?;
        Ok(id)
    }

    async fn before_del_by_query_dto<C: ConnectionTrait>(
        dto: MsgEventLevelGroupQueryDto,
        db: &C,
    ) -> Result<MsgEventLevelGroupQueryDto, SvcError> {
        // 用实际查询（含 _keyword）判断，避免关键字漏掉待删的 external 行。
        let rows = Self::list_by_query_dto(dto.clone(), Some(db))
            .await?
            .extra
            .unwrap_or_default();
        ensure_batch_delete_allowed(dto._current_user_id, rows.iter().any(|row| row.external))?;
        Ok(dto)
    }

    /// 带请求头操作人的单条删除；复用批删钩子和 after_write。
    pub async fn delete_with_operator(
        id: U64,
        user_id: u64,
    ) -> Result<Ro<crate::vo::MsgEventLevelGroupVo>, SvcError> {
        let current = Self::get_by_id::<sea_orm::DatabaseConnection>(id, None)
            .await?
            .extra
            .ok_or(SvcError::NotFound(id.to_string()))?;
        let db = robotech::db::get_db_conn()?;
        ensure_id_writable::<Entity, _>(db.as_ref(), id.0, Some(user_id), "删除").await?;
        Self::del_by_query_dto::<sea_orm::DatabaseTransaction>(
            MsgEventLevelGroupQueryDto {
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
