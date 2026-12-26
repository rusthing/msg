-- 消息中心事件分组：按事件来源隔离的分组字典，可由外部来源按 code 幂等注册。
-- 与四类固定消息分类解耦：消息分类管消息性质，事件分组管业务分组。

create table msg_event_group (
   id                   INT8                 not null,
   event_source_id      INT8                 not null,
   code                 VARCHAR(100)         not null,
   name                 VARCHAR(50)          not null,
   remark               VARCHAR(200)         null,
   parent_code          VARCHAR(100)         null,
   tree_code            VARCHAR(150)         null,
   external             BOOL                 not null default false,
   archived             BOOL                 not null default false,
   creater_id           INT8                 not null,
   create_ms            INT8                 not null,
   updater_id           INT8                 not null,
   update_ms            INT8                 not null,
   constraint PK_MSG_EVENT_GROUP primary key (id),
   constraint AK_SOURCE_AND_CODE_MSG_EVENT_GROUP unique (event_source_id, code)
);

comment on table msg_event_group is
'事件分组：按事件来源隔离的分组字典；code 是来源内稳定编码，外部来源可按 code 幂等注册';

comment on column msg_event_group.id is 'ID';
comment on column msg_event_group.event_source_id is '所属事件来源ID';
comment on column msg_event_group.code is '稳定分组编码，来源内唯一，创建后不可修改
@len 1..=100';
comment on column msg_event_group.name is '分组名称
@len 1..=50';
comment on column msg_event_group.remark is '备注
@len 0..=200';
comment on column msg_event_group.parent_code is '父分组稳定编码；空表示来源根分组
@len 0..=100';
comment on column msg_event_group.tree_code is '来源内路径编码，外部注册时由来源系统给出，仅用于追溯
@len 0..=150';
comment on column msg_event_group.external is '是否由外部来源注册；普通用户不可修改或删除';
comment on column msg_event_group.archived is '归档标记；保留历史消息关联，不再用于新配置';
comment on column msg_event_group.creater_id is '创建者ID';
comment on column msg_event_group.create_ms is '创建时间戳';
comment on column msg_event_group.updater_id is '更新者ID';
comment on column msg_event_group.update_ms is '更新时间戳';

create unique index msg_event_group_PK on msg_event_group (id);
create index idx_msg_event_group_source on msg_event_group (event_source_id, parent_code);
create index idx_msg_event_group_tree on msg_event_group (event_source_id, tree_code);

alter table msg_event_group
   add constraint fk_event_source_id__msg_event_group foreign key (event_source_id)
      references msg_event_source (id) on delete restrict on update restrict;

alter table msg_message
   add column event_group_id INT8 null;

comment on column msg_message.event_group_id is
'事件分组ID；空表示未分组，必须与事件来源一致';

alter table msg_message
   add constraint fk_event_group_id__msg_message foreign key (event_group_id)
      references msg_event_group (id) on delete restrict on update restrict;

create index idx_msg_message_event_group on msg_message (event_group_id);