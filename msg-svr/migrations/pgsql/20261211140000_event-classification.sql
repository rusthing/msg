-- 事件级别投影、来源分类树与投递快照。
-- msg 不直接维护 alarm/dcc 的级别和分类；code 是跨服务幂等关联键。

alter table msg_message_category
   alter column code type VARCHAR(100),
   alter column remark type VARCHAR(200);

alter table msg_message_category
   add column event_source_id INT8 null,
   add column parent_code     VARCHAR(100) null,
   add column tree_code       VARCHAR(150) null,
   add column external        BOOL not null default false,
   add column archived        BOOL not null default false;

comment on column msg_message_category.event_source_id is
'所属事件来源；空表示升级前的全局兼容类别（如固定 alarm 类别）';
comment on column msg_message_category.parent_code is
'父分类稳定编码，空表示来源根分类；旧全局类别为空';
comment on column msg_message_category.tree_code is
'来源内路径编码，由注册同步维护；旧全局类别为空';
comment on column msg_message_category.external is
'是否由 alarm 等外部来源注册；为 true 时 msg 页面只读';
comment on column msg_message_category.archived is
'归档标记；保留消息和历史投递外键，不再用于新配置';

-- 旧约束只允许全局唯一编码和名称。分类按来源隔离后，编码可在不同来源重复；
-- 名称唯一性交由服务层按来源/父级校验，避免不同来源无法使用相同分类名。
alter table msg_message_category drop constraint if exists ak_code_msg_message_category;
alter table msg_message_category drop constraint if exists ak_name_msg_message_category;

create unique index AK_SOURCE_AND_CODE_MSG_MESSAGE_CATEGORY
   on msg_message_category (event_source_id, code);
create unique index AK_GLOBAL_CODE_MSG_MESSAGE_CATEGORY
   on msg_message_category (code) where event_source_id is null;
create index idx_msg_message_category_source_tree
   on msg_message_category (event_source_id, tree_code);
create index idx_msg_message_category_source_parent
   on msg_message_category (event_source_id, parent_code);

alter table msg_message_category
   add constraint fk_event_source_id__from__msg_event_source foreign key (event_source_id)
      references msg_event_source (id) on delete restrict on update restrict;

create table msg_event_level_group (
   id                   INT8                 not null,
   code                 VARCHAR(50)          not null,
   name                 VARCHAR(50)          not null,
   remark               VARCHAR(200)         null,
   external             BOOL                 not null default false,
   archived             BOOL                 not null default false,
   creater_id           INT8                 not null,
   create_ms            INT8                 not null,
   updater_id           INT8                 not null,
   update_ms            INT8                 not null,
   constraint PK_MSG_EVENT_LEVEL_GROUP primary key (id),
   constraint AK_CODE_MSG_EVENT_LEVEL_GROUP unique (code)
);

comment on table msg_event_level_group is '事件分级体系的只读投影，由 alarm 按稳定 code 注册';

create table msg_event_level (
   id                   INT8                 not null,
   level_group_id       INT8                 not null,
   code                 VARCHAR(50)          not null,
   name                 VARCHAR(50)          not null,
   value                INT2                 not null,
   color                VARCHAR(16)          null,
   remark               VARCHAR(200)         null,
   external             BOOL                 not null default false,
   archived             BOOL                 not null default false,
   creater_id           INT8                 not null,
   create_ms            INT8                 not null,
   updater_id           INT8                 not null,
   update_ms            INT8                 not null,
   constraint PK_MSG_EVENT_LEVEL primary key (id),
   constraint AK_CODE_MSG_EVENT_LEVEL unique (code),
   constraint AK_GROUP_AND_VALUE_MSG_EVENT_LEVEL unique (level_group_id, value),
   constraint FK_LEVEL_GROUP_ID__MSG_EVENT_LEVEL foreign key (level_group_id)
      references msg_event_level_group (id) on delete restrict on update restrict
);

comment on table msg_event_level is '事件级别的只读投影；同组 value 越小越严重，与 alarm 保持一致';

create index idx_msg_event_level_group on msg_event_level (level_group_id);

alter table msg_delivery
   add column level_group_code   VARCHAR(50)  null,
   add column level_code         VARCHAR(50)  null,
   add column level_value        INT2         null,
   add column category_code      VARCHAR(100) null,
   add column category_tree_code VARCHAR(150) null;

comment on column msg_delivery.level_group_code is '本次投递的分级体系编码快照；旧消息为空';
comment on column msg_delivery.level_code is '本次投递的事件级别编码快照；旧消息为空';
comment on column msg_delivery.level_value is '本次投递的级别值快照，1 最严重；旧消息为空';
comment on column msg_delivery.category_code is '本次投递的事件分类稳定编码快照；未分类或旧消息为空';
comment on column msg_delivery.category_tree_code is '本次投递的分类树路径快照，仅用于追溯';

create index idx_msg_delivery_level_code on msg_delivery (level_group_code, level_code);
create index idx_msg_delivery_category_code on msg_delivery (category_code);
