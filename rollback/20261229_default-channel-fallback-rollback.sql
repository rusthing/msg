-- 回滚 20261229180000_default-channel-fallback.sql
--
-- 该迁移只改注释、不动结构与数据，回滚就是把注释恢复成 20261125120000 的口径。

comment on table public.msg_target_category_channel is
'目标类别渠道（默认渠道集）
新建消息目标时的预填模板：界面预填、服务端在自动注册时写入目标的显式绑定
投递不再回退到这里，只认 msg_message_target_channel';

comment on column public.msg_target_category_channel.is_default is
'是否默认渠道
同一目标类别下最多一条；新建消息目标时优先用它预填
投递侧没有「无显式绑定时回退」的逻辑';

comment on table public.msg_message_target_channel is
'消息目标渠道（投递渠道的唯一来源）
一条消息的某个目标走哪些渠道，只认这张表；同一目标至少一条、不重复
消息目标新增/修改时由服务端在同一事务里同步，删除目标时一并清理';

comment on column public.msg_message_target_channel.message_target_id is
'消息目标ID
关联 msg_message_target；与 channel_id 组成 AK，同一目标不会重复挂同一渠道';
