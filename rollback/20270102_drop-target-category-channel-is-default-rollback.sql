-- 回滚 20270102120000_drop-target-category-channel-is-default.sql
--
-- 恢复 is_default 列。回滚后旧代码按 is_default=true 过滤默认渠道，而本迁移后
-- 表内所有绑定都已成为默认渠道；为保持口径一致，恢复出的列默认值为 true，
-- 存量行全部置为 true（迁移前那条 is_default=false 的历史行不再区分）。

alter table public.msg_target_category_channel
    add column if not exists is_default BOOL not null default true;

update public.msg_target_category_channel
set is_default = true
where is_default is distinct from true;

comment on table public.msg_target_category_channel is
'目标类别渠道（默认渠道集）
消息目标没有显式渠道行（msg_message_target_channel）时，投递按这里标了 is_default 的渠道回退
默认可以标多条（如短信 + 邮件都算默认）；一条都没标的类别视为没有默认渠道，未指定渠道的目标不投递
显式绑定优先于这里；新建消息目标时渠道留空即「未指定」，保存后不写绑定行，投递才按这里解析';

comment on column public.msg_target_category_channel.is_default is
'是否默认渠道：可标多条（如短信 + 邮件），标了的都参与回退；一条都没标表示该类别没有默认渠道。消息目标没有显式渠道行时才用它，显式绑定优先';
