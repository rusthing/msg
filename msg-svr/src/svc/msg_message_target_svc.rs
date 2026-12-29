use crate::dao::MsgMessageTargetChannelDao;
use crate::mo::msg_message_target_channel::{
    ActiveModel as TargetChannelActiveModel, Column as TargetChannelColumn,
};
use robotech::macros::svc;
use sea_orm::{ActiveValue::Set, ColumnTrait, Condition};
use std::collections::HashSet;

/// # 消息目标服务
///
/// 渠道绑定在写入这一行时一起落库：`add` / `modify` 的后置钩子与主体写在
/// 同一个事务里，先删掉该目标原有的绑定行，再按提交的 `channelIds` 重建，
/// 事务提交后由 `after_write` 统一刷新消息缓存。
///
/// 只写「显式指定」的渠道：`channelIds` 不传（或传空）表示这个目标**没指定
/// 渠道**，此时不写绑定行，投递解析时回退到目标类别的默认渠道
/// （`msg_target_category_channel`，`is_default` 优先）。所以后来调整默认渠道集，
/// 对没指定渠道的目标立即生效；显式指定过的目标不受影响。
#[svc(
    after_add = Self::sync_channels_on_add,
    after_modify = Self::sync_channels_on_modify,
    after_del_by_id = Self::cleanup_channels_on_delete,
    after_write = crate::cache::on_message_cache_refresh
)]
pub struct MsgMessageTargetSvc;

impl MsgMessageTargetSvc {
    /// # 去重显式指定的渠道
    ///
    /// 只处理调用方给的那份 ID 列表，不在这里补默认渠道：默认渠道的回退发生在
    /// 投递解析（缓存组装）时，写进绑定行就等于把「未指定」固化掉，默认渠道集
    /// 之后改了也不会跟随。
    fn explicit_channel_ids(channel_ids: Option<Vec<U64>>) -> Vec<u64> {
        channel_ids
            .unwrap_or_default()
            .into_iter()
            .map(|id| id.0)
            .collect::<HashSet<_>>()
            .into_iter()
            .collect()
    }

    /// # 覆盖目标的渠道绑定
    ///
    /// 删除与插入共用调用方的事务：任何一条渠道无效都会让整次新增/修改回滚，
    /// 不会留下「目标建好了但渠道没绑全」的半状态。
    async fn replace_bindings<C>(
        target_id: u64,
        channel_ids: Vec<u64>,
        operator_id: u64,
        db: &C,
    ) -> Result<(), SvcError>
    where
        C: ConnectionTrait + Sync,
    {
        MsgMessageTargetChannelDao::delete_by_condition(
            Condition::all().add(TargetChannelColumn::MessageTargetId.eq(target_id as i64)),
            db,
        )
        .await?;
        for channel_id in channel_ids {
            MsgMessageTargetChannelDao::insert(
                TargetChannelActiveModel {
                    message_target_id: Set(target_id as i64),
                    channel_id: Set(channel_id as i64),
                    creater_id: Set(operator_id as i64),
                    ..Default::default()
                },
                db,
            )
            .await?;
        }
        Ok(())
    }

    /// # 新增后写入渠道绑定
    ///
    /// 只有调用方显式给了渠道才写绑定行；没给（`channelIds` 缺省或为空）就是
    /// 「未指定」，一行不写，投递解析时按目标类别的默认渠道走。
    async fn sync_channels_on_add<C>(
        dto: MsgMessageTargetAddDto,
        one: MsgMessageTargetVo,
        db: &C,
    ) -> Result<MsgMessageTargetVo, SvcError>
    where
        C: ConnectionTrait + Sync,
    {
        let channels = Self::explicit_channel_ids(dto.channel_ids);
        if !channels.is_empty() {
            Self::replace_bindings(one.id.0, channels, dto._current_user_id.0, db).await?;
        }
        Ok(one)
    }

    /// # 修改后重写渠道绑定
    ///
    /// 没带 `channelIds` 的局部修改（如只改开关）不碰绑定行；带了空数组表示
    /// 「改回未指定」——清掉显式绑定，重新按目标类别的默认渠道走。
    async fn sync_channels_on_modify<C>(
        dto: MsgMessageTargetModifyDto,
        one: MsgMessageTargetVo,
        db: &C,
    ) -> Result<MsgMessageTargetVo, SvcError>
    where
        C: ConnectionTrait + Sync,
    {
        if let Some(channel_ids) = dto.channel_ids {
            let channels = Self::explicit_channel_ids(Some(channel_ids));
            Self::replace_bindings(one.id.0, channels, dto._current_user_id.0, db).await?;
        }
        Ok(one)
    }

    /// # 删除目标时清理绑定
    ///
    /// 绑定没有独立入口后，这条清理必须跟着目标走，避免留下永远读不到的孤儿行。
    async fn cleanup_channels_on_delete<C>(
        _id: U64,
        one: MsgMessageTargetVo,
        db: &C,
    ) -> Result<MsgMessageTargetVo, SvcError>
    where
        C: ConnectionTrait + Sync,
    {
        MsgMessageTargetChannelDao::delete_by_condition(
            Condition::all().add(TargetChannelColumn::MessageTargetId.eq(one.id.0 as i64)),
            db,
        )
        .await?;
        Ok(one)
    }
}
