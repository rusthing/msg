-- 消息分类回归固定四类：普通消息、报警、遥测、遥控。
-- 从 msg 移除事件分类树投影（来源分类由 alarm/dcc 按事件分组自行维护），
-- 并把消息定义、历史投递统一归到四类消息分类之一。
--
-- 逐类归口口径：
--   * smw（工作流）消息：smw.instance.withdraw、smw.task.remind → 普通消息（normal）
--   * dcc（数据检查）消息：dcc.check.*（含挂在 dcc-check-group-* 检查分组下的）→ 报警（alarm）
--   * alarm（报警中心）消息：alarm.dtw.*、alarm.timeout.* → 报警（alarm）
--   * pong（网络拨测）消息：pong.target.* → 报警（alarm）
--   * dtw 遥测：telemetry.dtw.position.updated → 遥测（telemetry）
--   * 其余普通消息（如 sse.smoke.*）保持普通消息（normal）

-- 1. 工作流消息归普通消息
update msg_message m
   set category_id = (select id from msg_message_category where code = 'normal')
 where m.category_id not in (select id from msg_message_category
                             where code in ('normal', 'alarm', 'telemetry', 'locator_card'))
   and (m.event_code like 'smw.%'
        or m.event_source_id = (select id from msg_event_source where code = 'smw')
        or m.category_id in (select id from msg_message_category where code = 'smw'));

-- 2. 数据检查、报警、网络拨测消息归报警
update msg_message m
   set category_id = (select id from msg_message_category where code = 'alarm')
 where m.category_id not in (select id from msg_message_category
                             where code in ('normal', 'alarm', 'telemetry', 'locator_card'))
   and (m.event_code like 'alarm.%'
        or m.event_code like 'dcc.%'
        or m.event_code like 'pong.%'
        or m.event_source_id in (select id from msg_event_source where code in ('alarm', 'dcc', 'pong'))
        or m.category_id in (select id from msg_message_category where code like 'dcc-%')
        or m.category_id in (select id from msg_message_category where event_source_id is not null));

-- 3. 遥测、遥控消息按事件编码前缀归口（旧的来源分类树节点同样按此前缀拆开）
update msg_message m
   set category_id = (select id from msg_message_category where code = 'telemetry')
 where m.category_id not in (select id from msg_message_category
                             where code in ('normal', 'alarm', 'telemetry', 'locator_card'))
   and m.event_code like 'telemetry.%';

update msg_message m
   set category_id = (select id from msg_message_category where code = 'locator_card')
 where m.category_id not in (select id from msg_message_category
                             where code in ('normal', 'alarm', 'telemetry', 'locator_card'))
   and m.event_code like 'locator_card.%';

-- 4. 其余仍指向非四类分类的消息定义兜底归普通消息
update msg_message m
   set category_id = (select id from msg_message_category where code = 'normal')
 where m.category_id not in (select id from msg_message_category
                             where code in ('normal', 'alarm', 'telemetry', 'locator_card'));

-- 5. 历史投递跟随消息定义的消息分类
update msg_delivery d
   set message_category_id = m.category_id
  from msg_message m
 where m.id = d.message_id
   and d.message_category_id <> m.category_id;

update msg_delivery d
   set message_category_id = (select id from msg_message_category where code = 'normal')
 where d.message_category_id not in (select id from msg_message_category
                                     where code in ('normal', 'alarm', 'telemetry', 'locator_card'));

-- 6. 删除来源分类树节点与历史分类（工作流、dcc 检查分组等）
delete from msg_message_category
 where code not in ('normal', 'alarm', 'telemetry', 'locator_card');

-- 7. 回退 msg_message_category 的来源/树结构，回到四类消息分类字典
alter table msg_message_category drop constraint if exists fk_event_source_id__from__msg_event_source;

drop index if exists ak_source_and_code_msg_message_category;
drop index if exists ak_global_code_msg_message_category;
drop index if exists idx_msg_message_category_source_tree;
drop index if exists idx_msg_message_category_source_parent;

alter table msg_message_category
   drop column event_source_id,
   drop column parent_code,
   drop column tree_code,
   drop column external,
   drop column archived,
   alter column code type varchar(50),
   alter column remark type varchar(50);

alter table msg_message_category
   add constraint ak_code_msg_message_category unique (code),
   add constraint ak_name_msg_message_category unique (name);

comment on table msg_message_category is '消息分类
普通消息、报警、遥测、遥控四类消息的分类字典';
comment on column msg_message_category.code is '编码
@len 1..=50';
comment on column msg_message_category.name is '名称
@len 1..=50';
comment on column msg_message_category.remark is '备注
@len 0..=50';
comment on column msg_message.category_id is '消息分类ID';
comment on column msg_delivery.message_category_id is '消息分类ID';

-- 8. 删除投递记录上的事件分类快照列
drop index if exists idx_msg_delivery_category_code;

alter table msg_delivery
   drop column category_code,
   drop column category_tree_code;