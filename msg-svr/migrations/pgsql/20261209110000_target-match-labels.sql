-- 消息目标加「生效条件」：同一条消息可以按 labels 分流到不同目标。
--
-- 背景：报警的确认超时 / 处理超时只有两个固定事件码（alarm.timeout.unconfirmed /
-- alarm.timeout.unhandled），于是 11 个报警事件的催办共用一套目标，SOS 与聚集的
-- 催办必然发给同一批人。alarm 发消息时已经把区分信息放进 labels（policyCode 是
-- 报警事件码，另有 alertLevelId / timeoutKind / regionId），所以缺的不是新事件码，
-- 而是让目标自己带条件：键值全部在 labels 里出现且相等才生效，空串表示无条件生效。
--
-- 条件列必须进唯一键，否则「SOS 投大屏」与「聚集投大屏」都是
-- (message_id, target_category_id, target_id = '')，第二条插不进来。

alter table msg_message_target
    add column if not exists match_labels varchar(500) not null default '';

-- 旧的三列唯一约束。名字是 PD 按 AK_<列>_<表> 生成后被 PostgreSQL 截断到
-- 63 字节的结果，只能按截断名删。
alter table msg_message_target
    drop constraint if exists "ak_message_id_and_target_category_id_and_target_id_msg_message_";

-- 新的四列唯一约束。
--
-- 用 DO 块判存在再建：新库从建表脚本建起来时约束已经在了，直接 add 会撞名；
-- 线上已跑的库由上面那条 drop 腾出位置。新约束名同样会超过 63 字节，
-- PG 截断后是 ak_message_id_and_target_category_id_and_target_id_and_match_la，
-- 框架的唯一键注册表会自动登记截断形态，不用在这里改名。
do $$
begin
    if not exists (
        select 1
        from pg_constraint
        where conrelid = 'msg_message_target'::regclass
          and conname = 'ak_message_id_and_target_category_id_and_target_id_and_match_la'
    ) then
        alter table msg_message_target
            add constraint "ak_message_id_and_target_category_id_and_target_id_and_match_labels_msg_message_target"
            unique (message_id, target_category_id, target_id, match_labels);
    end if;
end $$;
