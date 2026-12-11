-- 退役数据检查中心的共享消息 `dcc.check.breach`（含更早的分级事件码）。
--
-- 报警事件码逐检查项生成（`dcc.check.<检查项ID>`）：报警中心按策略登记消息，
-- 消息中心里一条检查项一条消息，名称就是检查项名称，接收目标也配在它自己那条
-- 消息上。共享消息让消息名退化成事件码，也让「哪一项发给谁」只能靠生效条件表达，
-- 已废弃。
--
-- 只删彻底没人用的记录：仍有目标或投递记录的保留（先人工核对再处理），
-- 免得把线上正在投递的配置删掉。

-- `20261206000000_dcc_check_event.sql` 给共享消息种的大屏广播目标也一并清掉：
-- 它属于已退役的共享消息，逐项消息的目标由 dcc 控制台按项维护。
DELETE FROM public.msg_message_target_channel c
 WHERE c.message_target_id IN (
        SELECT t.id
          FROM public.msg_message_target t
          JOIN public.msg_message m ON m.id = t.message_id
         WHERE m.event_code = 'dcc.check.breach'
       );

DELETE FROM public.msg_message_target t
 USING public.msg_message m
 WHERE t.message_id = m.id
   AND m.event_code = 'dcc.check.breach';

DELETE FROM public.msg_message m
 WHERE m.event_code IN (
        'dcc.check.breach',
        'dcc.check.breach.general',
        'dcc.check.breach.major',
        'dcc.check.breach.severe',
        'dcc.check.breach.urgent',
        'dcc.check.error'
       )
   AND NOT EXISTS (SELECT 1 FROM public.msg_message_target t WHERE t.message_id = m.id)
   AND NOT EXISTS (SELECT 1 FROM public.msg_delivery d WHERE d.message_id = m.id);
