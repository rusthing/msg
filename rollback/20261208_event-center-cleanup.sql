-- 线上回退：清理事件中心在消息中心留下的登记
--
-- 适用库：msg 库。执行方式：psql -d msg -f 20261208_event-center-cleanup.sql
--
-- 原则：只拆「还会投递」的配置，不删历史投递记录。
--   - 两条 event.timeout.* 消息停用、目标与渠道档位删除；
--   - event 来源/类别改名标记已停用（表没有 enabled 字段，且 msg_delivery 有外键）；
--   - msg_delivery / msg_delivery_target 历史全留，审计链不断。
--
-- 回退后 alarm 启动会把 alarm.timeout.unconfirmed / alarm.timeout.unhandled
-- 两条新消息登记到 msg_message（挂在 alarm 类别下）。运营需要在 msg-web 给这两条
-- 新消息重新配目标和渠道——旧 event.timeout.* 的目标不会自动迁移，因为文案里的
-- 变量（eventId / eventState / timeoutMinutes）与 alarm 侧渲染的 labels 不同。

\set ON_ERROR_STOP on

-- 1) 回退前快照：确认线上确实登记过事件中心的东西
select id, code, name from msg_event_source where code = 'event';
select id, code, name from msg_message_category where code = 'event';
select id, event_code, name, enabled
  from msg_message
 where event_code in ('event.timeout.unconfirmed', 'event.timeout.unhandled');

-- 2) 拆掉两条消息的目标与渠道档位
--    先删子表，避免留下悬空 target
delete from msg_message_target_channel
 where message_target_id in (
   select t.id
     from msg_message_target t
     join msg_message m on m.id = t.message_id
    where m.event_code in ('event.timeout.unconfirmed', 'event.timeout.unhandled')
 );

delete from msg_message_target
 where message_id in (
   select id from msg_message
    where event_code in ('event.timeout.unconfirmed', 'event.timeout.unhandled')
 );

-- 3) 停用两条消息本身（保留行，msg_delivery 外键还在）
update msg_message
   set enabled = false,
       remark = coalesce(remark, '') || ' [事件中心已下线，改用 alarm.timeout.*]'
 where event_code in ('event.timeout.unconfirmed', 'event.timeout.unhandled');

-- 4) 来源/类别改名标记（没有 enabled 列；保留行以免打断历史外键）
update msg_event_source
   set name = name || '（已停用）',
       remark = coalesce(remark, '') || ' [事件中心已下线]'
 where code = 'event'
   and name not like '%已停用%';

update msg_message_category
   set name = name || '（已停用）',
       remark = coalesce(remark, '') || ' [事件中心已下线]'
 where code = 'event'
   and name not like '%已停用%';

-- 5) 校验：两条老消息应该没有目标，两条新消息由 alarm 启动后登记
select m.event_code, m.enabled, count(t.id) as 目标数
  from msg_message m
  left join msg_message_target t on t.message_id = m.id
 where m.event_code in (
   'event.timeout.unconfirmed', 'event.timeout.unhandled',
   'alarm.timeout.unconfirmed', 'alarm.timeout.unhandled'
 )
 group by m.event_code, m.enabled
 order by m.event_code;

-- alarm 启动登记后，运营在 msg-web 给 alarm.timeout.* 配目标/渠道，
-- 并确认消息类别是「报警」（alarm），不再是「事件通知」（event）。
