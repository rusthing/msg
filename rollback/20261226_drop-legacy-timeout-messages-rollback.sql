-- 回退：超时催办改版 → 恢复两条固定催办消息（alarm.timeout.unconfirmed / alarm.timeout.unhandled）
--
-- 适用库：msg 库。执行方式：psql -d msg -f 20261226_drop-legacy-timeout-messages-rollback.sql
--
-- 顺序：先停 msg 服务，执行本脚本，回退代码/镜像（并删除 sqlx 迁移记录里
--       20261226100000 这一行），再启动 msg；与此同时 alarm 侧执行
--       alarm/rollback/20261226_timeout-escalation-rules-rollback.sql。
--
-- 依赖迁移 20261226100000_drop-legacy-timeout-messages.sql 建的备份表：
--   bak_20261226_msg_timeout_message / bak_20261226_msg_timeout_target /
--   bak_20261226_msg_timeout_target_channel。
-- 本脚本可重复执行（恢复时按主键 on conflict do nothing）。

\set ON_ERROR_STOP on

-- 1) 恢复两条消息的启用状态与原始备注
update msg_message m
   set enabled = b.enabled,
       remark = b.remark,
       updater_id = b.updater_id,
       update_ms = b.update_ms
  from bak_20261226_msg_timeout_message b
 where b.id = m.id;

-- 2) 恢复目标与目标-渠道档位
insert into msg_message_target
select * from bak_20261226_msg_timeout_target
on conflict (id) do nothing;

insert into msg_message_target_channel
select * from bak_20261226_msg_timeout_target_channel
on conflict (id) do nothing;

-- 3) 校验：两条旧消息应重新启用且目标数、渠道档位数与备份表一致
select m.event_code, m.enabled, count(distinct t.id) as 目标数
  from msg_message m
  left join msg_message_target t on t.message_id = m.id
 where m.event_code in ('alarm.timeout.unconfirmed', 'alarm.timeout.unhandled')
 group by m.id, m.event_code, m.enabled;

select count(*) as 备份目标数 from bak_20261226_msg_timeout_target;
select count(*) as 现有目标数
  from msg_message_target t
  join msg_message m on m.id = t.message_id
 where m.event_code in ('alarm.timeout.unconfirmed', 'alarm.timeout.unhandled');