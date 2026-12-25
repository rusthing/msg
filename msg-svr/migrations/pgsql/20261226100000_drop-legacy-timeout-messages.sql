-- 超时催办改版：清理两条固定催办消息（alarm.timeout.unconfirmed / alarm.timeout.unhandled）
-- 对应模型：msg.ldm / msg-pgsql.pdm / create-table-pgsql.sql
--
-- 新模型下催办复用原报警事件编码：MessageMsg 增加内置字段 noticeType（通知阶段）
-- 与 noticeSeq（级次），消息目标按条件里的 noticeType / noticeSeq 分流；
-- 旧的两条全局催办消息及其目标不再使用。
--
-- 数据处置：
--   1. 受影响的消息、目标、目标-渠道档位先整份备份到 bak_20261226_* 表（回退用）；
--   2. 删除目标与目标-渠道档位（配置数据，可直接删）；
--   3. 消息行保留并停用——msg_delivery 对 msg_message 是 restrict 外键，历史投递记录还要追溯。

/*==============================================================*/
/* 1. 变更前备份（回退用）                                       */
/*==============================================================*/
create table if not exists bak_20261226_msg_timeout_message as
select *
  from msg_message
 where event_code in ('alarm.timeout.unconfirmed', 'alarm.timeout.unhandled');

create table if not exists bak_20261226_msg_timeout_target as
select t.*
  from msg_message_target t
  join msg_message m on m.id = t.message_id
 where m.event_code in ('alarm.timeout.unconfirmed', 'alarm.timeout.unhandled');

create table if not exists bak_20261226_msg_timeout_target_channel as
select tc.*
  from msg_message_target_channel tc
  join msg_message_target t on t.id = tc.message_target_id
  join msg_message m on m.id = t.message_id
 where m.event_code in ('alarm.timeout.unconfirmed', 'alarm.timeout.unhandled');

/*==============================================================*/
/* 2. 拆掉目标与渠道档位（先子表，避免留下悬空 target）           */
/*==============================================================*/
delete from msg_message_target_channel
 where message_target_id in (
   select t.id
     from msg_message_target t
     join msg_message m on m.id = t.message_id
    where m.event_code in ('alarm.timeout.unconfirmed', 'alarm.timeout.unhandled')
 );

delete from msg_message_target
 where message_id in (
   select id
     from msg_message
    where event_code in ('alarm.timeout.unconfirmed', 'alarm.timeout.unhandled')
 );

/*==============================================================*/
/* 3. 停用两条旧消息（保留行，msg_delivery 外键还在）             */
/*==============================================================*/
update msg_message
   set enabled = false,
       remark = coalesce(remark, '') || ' [超时催办改版已停用，改用原事件编码 + noticeType/noticeSeq]'
 where event_code in ('alarm.timeout.unconfirmed', 'alarm.timeout.unhandled');

-- 4) 校验：两条旧消息应 enabled=false 且无目标
select m.event_code, m.enabled, count(t.id) as 目标数
  from msg_message m
  left join msg_message_target t on t.message_id = m.id
 where m.event_code in ('alarm.timeout.unconfirmed', 'alarm.timeout.unhandled')
 group by m.id, m.event_code, m.enabled;