-- 单事件渠道投递上限：
-- 1. 渠道配置「同一事件在该渠道对每个收件人的最大投递次数」，0 表示不限；
-- 2. 新增配额计数表，按事件 × 渠道 × 收件人累计占额。

alter table public.msg_channel
    add column if not exists max_deliver_per_event INT8 not null default 0;

comment on column public.msg_channel.max_deliver_per_event is
'同一事件在该渠道对每个收件人的最大投递次数
0 表示不限；仅 quotaCounted=true 的轮次（报警成立与持续提醒）校验并占额
按 (event_code, business_id, channel_id, target_category_id, target_id) 计数，手工重投与模拟不占额
@range 0..=2147483647';

create table msg_event_channel_quota (
   id                   INT8                 not null,
   event_code           VARCHAR(50)          not null,
   business_id          INT8                 not null,
   channel_id           INT8                 not null,
   target_category_id   INT8                 not null,
   target_id            VARCHAR(100)         not null,
   used_count           INT8                 not null default 0,
   creater_id           INT8                 not null,
   create_ms            INT8                 not null,
   updater_id           INT8                 not null,
   update_ms            INT8                 not null,
   constraint PK_MSG_EVENT_CHANNEL_QUOTA primary key (id),
   constraint AK_EVENT_CODE_AND_BUSINESS_ID_AND_CHANNEL_ID_AND_TARGET_CATEGORY_ID_AND_TARGET_ID_MSG_EVENT_CHANNEL_QUOTA unique (event_code, business_id, channel_id, target_category_id, target_id)
);

comment on table msg_event_channel_quota is
'单事件渠道投递配额
同一事件在同一渠道对每个收件人的投递计数；仅 quotaCounted=true 的轮次（报警成立与持续提醒）占额
手工重投、模拟消息与非持久化消息不占额';

comment on column msg_event_channel_quota.id is 'ID';
comment on column msg_event_channel_quota.event_code is '事件编码
与 msg_delivery.event_code 同口径
@len 1..=50';
comment on column msg_event_channel_quota.business_id is '业务ID
与 msg_delivery.business_id 同口径（报警场景为报警ID），int8 存 u64 位模式';
comment on column msg_event_channel_quota.channel_id is '渠道ID
关联 msg_channel.id；每条渠道实例单独计数';
comment on column msg_event_channel_quota.target_category_id is '收件人目标类别ID
与 msg_delivery_target.target_category_id 同口径';
comment on column msg_event_channel_quota.target_id is '收件人目标标识
与 msg_delivery_target.target_id 同口径；空串表示该类别广播目标
@len 0..=100';
comment on column msg_event_channel_quota.used_count is '已占用投递次数
建任务即占额，失败不返还；事件生命周期内累计，无时间窗口
@range 0..=2147483647';
comment on column msg_event_channel_quota.creater_id is '创建者ID';
comment on column msg_event_channel_quota.create_ms is '创建时间戳';
comment on column msg_event_channel_quota.updater_id is '更新者ID';
comment on column msg_event_channel_quota.update_ms is '更新时间戳';

create unique index msg_event_channel_quota_PK on msg_event_channel_quota (id);
