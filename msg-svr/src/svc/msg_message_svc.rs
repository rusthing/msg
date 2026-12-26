use robotech::macros::svc;
use validator::ValidationError;

/// 消息模板
///
/// 三份模板都在保存前做语法校验（`utils::validate_template_field`）：旧语法
/// `{key}`、未知过滤器、未闭合的 `{{` / `${` 都会在写库前被拒掉，避免上线后
/// 才在渲染日志里发现。`${key}` 与 `{{key}}` 是等价写法，不会被误判。
#[svc(
    before_add = Self::before_add,
    before_modify = Self::before_modify,
    after_write = crate::cache::on_message_cache_refresh
)]
pub struct MsgMessageSvc;

impl MsgMessageSvc {
    async fn before_add<C: ConnectionTrait>(
        add_dto: MsgMessageAddDto,
        _db: &C,
    ) -> Result<MsgMessageAddDto, SvcError> {
        crate::utils::validate_template_field(
            "title_template",
            add_dto.title_template.as_ref().and_then(Option::as_deref),
        )?;
        crate::utils::validate_template_field(
            "content_template",
            add_dto.content_template.as_ref().and_then(Option::as_deref),
        )?;
        crate::utils::validate_template_field(
            "ext_template",
            add_dto.ext_template.as_ref().and_then(Option::as_deref),
        )?;
        if let (Some(source_id), Some(group_id)) = (
            add_dto.event_source_id.map(|v| v.0),
            add_dto.event_group_id.flatten().map(|v| v.0),
        ) {
            ensure_event_group_source(_db, source_id, Some(group_id)).await?;
        }
        Ok(add_dto)
    }

    async fn before_modify<C: ConnectionTrait>(
        modify_dto: MsgMessageModifyDto,
        _db: &C,
    ) -> Result<MsgMessageModifyDto, SvcError> {
        crate::utils::validate_template_field(
            "title_template",
            modify_dto
                .title_template
                .as_ref()
                .and_then(Option::as_deref),
        )?;
        crate::utils::validate_template_field(
            "content_template",
            modify_dto
                .content_template
                .as_ref()
                .and_then(Option::as_deref),
        )?;
        crate::utils::validate_template_field(
            "ext_template",
            modify_dto.ext_template.as_ref().and_then(Option::as_deref),
        )?;
        let source_changed = modify_dto.event_source_id.is_some();
        let group_changed = modify_dto.event_group_id.is_some();
        if source_changed || group_changed {
            let id = modify_dto.id.ok_or_else(|| {
                SvcError::Validation(
                    ValidationError::new("id_required")
                        .with_message(std::borrow::Cow::Borrowed("id不能为空")),
                )
            })?;
            let current = crate::mo::msg_message::Entity::find_by_id(id.0 as i64)
                .one(_db)
                .await
                .map_err(|e| SvcError::Runtime(anyhow::anyhow!("查询消息定义失败: {e}")))?
                .ok_or_else(|| SvcError::NotFound(id.to_string()))?;
            let final_source = modify_dto
                .event_source_id
                .map(|v| v.0)
                .unwrap_or(current.event_source_id as u64);
            let final_group = match &modify_dto.event_group_id {
                Some(group) => group.map(|v| v.0),
                None => current.event_group_id.map(|v| v as u64),
            };
            ensure_event_group_source(_db, final_source, final_group).await?;
        }
        Ok(modify_dto)
    }
}

/// 消息定义绑定的事件分组必须存在且与消息事件来源一致；空表示未分组。
async fn ensure_event_group_source<C: sea_orm::ConnectionTrait>(
    db: &C,
    source_id: u64,
    group_id: Option<u64>,
) -> Result<(), SvcError> {
    let Some(group_id) = group_id else {
        return Ok(());
    };
    let group = crate::mo::msg_event_group::Entity::find_by_id(group_id as i64)
        .one(db)
        .await
        .map_err(|e| SvcError::Runtime(anyhow::anyhow!("查询事件分组失败: {e}")))?
        .ok_or_else(|| {
            SvcError::Validation(
                ValidationError::new("event_group_not_found")
                    .with_message(std::borrow::Cow::Borrowed("事件分组不存在")),
            )
        })?;
    if group.event_source_id != source_id as i64 {
        return Err(SvcError::Validation(
            ValidationError::new("event_group_source_mismatch")
                .with_message(std::borrow::Cow::Borrowed("事件分组必须属于消息的事件来源")),
        ));
    }
    Ok(())
}
