-- 报警消息的来源改挂「人员定位」，两条超时催办改挂「报警中心」
--
-- 报警侧只有 dtw 一个事件来源（alarm_event_source 仅 dtw），事件策略同步到
-- 消息中心时报警消息本就该挂在 dtw 来源下；历史种子数据把这批 alarm.dtw.*
-- 报警建在了 alarm（报警中心）来源，导致 msg-web 消息定义的「报警中心」页签下
-- 全是人员定位的报警。报警侧的登记契约核对过去只纠名称/类别/模板，不纠来源，
-- 所以存量数据一直停在旧来源。
--
-- 只有两条超时催办（alarm.timeout.unconfirmed / alarm.timeout.unhandled）是
-- 报警中心自己发出的，来源应是「报警中心」（code=alarm），不随策略来源走。
-- 按 code 取来源 ID（不写死主键）；两条 update 都幂等，重复执行不命中。

-- 1. 报警事件消息 → 人员定位
update public.msg_message m
set event_source_id = dtw.id,
    update_ms = 1798164000000
from public.msg_event_source alarm,
     public.msg_event_source dtw
where alarm.code = 'alarm'
  and dtw.code = 'dtw'
  and m.event_source_id = alarm.id
  and m.event_code like 'alarm.%'
  and m.event_code not in ('alarm.timeout.unconfirmed', 'alarm.timeout.unhandled');

-- 2. 两条超时催办 → 报警中心
update public.msg_message m
set event_source_id = alarm.id,
    update_ms = 1798164000000
from public.msg_event_source alarm
where alarm.code = 'alarm'
  and m.event_source_id <> alarm.id
  and m.event_code in ('alarm.timeout.unconfirmed', 'alarm.timeout.unhandled');
