use crate::dao::MsgDeliveryQueueDao;
use crate::wkr::channel::sms::{provider_for, SmsEnvelope};
use msg_api::cst::{ChannelCode, MSG_DELIVERY_TOPIC_PREFIX};
use robotech::macros::svc;
use sea_orm::{ColumnTrait, Condition};
use validator::ValidationError;

/// 渠道
///
/// 写操作要同时刷新两份内存状态：消息缓存（`enabled` 决定还给不给这个渠道
/// 生成投递任务）和投递队列快照（主题末段就是渠道类型，禁用要停订阅）。
/// 两者都由 [`crate::wkr::on_channel_refresh`] 一起发信号。
///
/// 改 `code` 时还要把投递队列的主题一起改掉，见 [`MsgChannelSvc::before_modify`]。
#[svc(
    before_add = Self::before_add,
    before_modify = Self::before_modify,
    after_write = crate::wkr::on_channel_refresh
)]
pub struct MsgChannelSvc;

impl MsgChannelSvc {
    /// 保存前校验载荷模板语法与短信渠道配置
    async fn before_add<C: ConnectionTrait>(
        add_dto: MsgChannelAddDto,
        _db: &C,
    ) -> Result<MsgChannelAddDto, SvcError> {
        crate::utils::validate_template_field(
            "payload_template",
            add_dto.payload_template.as_ref().and_then(Option::as_deref),
        )?;
        validate_sms(
            add_dto.channel_type.as_deref(),
            add_dto.options.as_ref().and_then(Option::as_deref),
        )?;
        Ok(add_dto)
    }

    /// # 改渠道类型时同步改投递队列的主题
    ///
    /// 投递队列**不存 `channel_id`**，渠道信息只在主题里：`msg.delivery.{渠道类型}`
    /// 的末段就是 `msg_channel.channel_type`。所以改了类型而不同步主题，队列就指向一个
    /// 不存在的渠道——重载时被跳过、打一条 warn，表现是「消息突然不发了」，而且没有任何
    /// 写操作报错。这里把两处改动放进同一个事务：要么都成，要么都回滚。
    ///
    /// ## 为什么直接走 DAO，而不用 `MsgDeliveryQueueSvc::modify`
    ///
    /// 后者的 `before_modify` 会校验「主题里的渠道必须存在」。本钩子运行时渠道行
    /// 还没更新，库里仍是旧类型，校验必然失败。级联写属于内部改写，
    /// 新主题由新类型拼出来，不需要再过一遍格式/存在性校验。
    ///
    /// ## 只改主题里带旧类型的那条
    ///
    /// 一个渠道配一条队列，条件就是旧主题全等。若新主题已被别的队列占用，
    /// `AK_CODE_MSG_DELIVERY_QUEUE` 会在 update 时报重复键，事务整体回滚。
    async fn before_modify<C: ConnectionTrait>(
        modify_dto: MsgChannelModifyDto,
        db: &C,
    ) -> Result<MsgChannelModifyDto, SvcError> {
        crate::utils::validate_template_field(
            "payload_template",
            modify_dto
                .payload_template
                .as_ref()
                .and_then(Option::as_deref),
        )?;
        validate_sms(
            modify_dto.channel_type.as_deref(),
            modify_dto.options.as_ref().and_then(Option::as_deref),
        )?;

        // 没改渠道类型就没什么可级联的
        let (Some(id), Some(new_type)) = (modify_dto.id, modify_dto.channel_type.clone()) else {
            return Ok(modify_dto);
        };

        // 记录不存在时交给后面的 update 报 NotFound，这里不抢它的错
        let Some(old) = Self::get_by_id(id, Some(db)).await?.extra else {
            return Ok(modify_dto);
        };
        if old.channel_type == new_type {
            return Ok(modify_dto);
        }

        let old_topic = format!("{MSG_DELIVERY_TOPIC_PREFIX}{}", old.channel_type);
        let new_topic = format!("{MSG_DELIVERY_TOPIC_PREFIX}{new_type}");

        let rows: Vec<crate::mo::msg_delivery_queue::Model> =
            MsgDeliveryQueueDao::list_by_condition(
                Condition::all().add(crate::mo::msg_delivery_queue::Column::Code.eq(old_topic)),
                &None,
                db,
            )
            .await?;

        for model in rows {
            let mut active: crate::mo::msg_delivery_queue::ActiveModel = model.into();
            active.code = sea_orm::ActiveValue::Set(new_topic.clone());
            MsgDeliveryQueueDao::update(active, db).await?;
        }

        Ok(modify_dto)
    }
}

/// 短信渠道保存期校验：解析公共配置 → 取平台驱动 → 校验平台专属必填项
///
/// 非短信渠道直接放行；options 为空时也放行（新建未填配置的草稿由发送期报错）。
fn validate_sms(channel_type: Option<&str>, options: Option<&str>) -> Result<(), SvcError> {
    if channel_type != Some(ChannelCode::Sms.as_str()) {
        return Ok(());
    }
    let Some(options) = options.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(());
    };

    let env = SmsEnvelope::parse(options).map_err(|reason| {
        SvcError::Validation(ValidationError::new("短信渠道配置").with_message(reason.into()))
    })?;
    let provider = provider_for(env.provider);
    provider.validate(&env).map_err(|reason| {
        SvcError::Validation(ValidationError::new("短信渠道配置").with_message(reason.into()))
    })?;
    Ok(())
}
