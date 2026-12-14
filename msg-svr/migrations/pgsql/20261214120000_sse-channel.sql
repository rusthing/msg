-- Web 客户端的实时通道：sse 渠道
--
-- 1. 渠道唯一键从 channel_type 放宽到 (channel_type, name)
--
--    原先「一个类型一条渠道」把类型和实例混成一个概念：短信网关主备、SSE 多入口、
--    灰度中的新端点都没法并存，换配置只能原地改、没有并行的第二条。类型决定发送器
--    与 options 结构，实例决定具体配置，二者分开。
--
-- 2. 新增 sse 渠道
--
--    浏览器 EventSource 长连接，单向（服务端 → 浏览器）、按 user_id 精确投递。
--    身份来自网关注入的 X-User-Id，不使用 websocket 渠道那套类别级共享令牌：
--    共享令牌 + 类别广播会让持有令牌的人收到该类别下所有人的消息。
--
--    options 里的 auth=gateway-user 是发送器/连接端读取的约定，表示「不校验共享令牌」。
--
-- 3. 投递队列 msg.delivery.sse
--
--    连接只存在于某一个实例上，因此队列必须是广播语义（persisted=false）：
--    所有实例都收到任务，谁持有该用户的连接谁写。
--
-- 4. 把 sse 加进 user 类别的默认渠道集，但不设为 is_default
--
--    20261125100000 起这张表是「显式绑定之外的回退出口」：每个类别只有一条
--    is_default，user 类别当前是短信。若把 sse 设成默认，存量消息目标会从
--    「发短信」变成「只发 SSE」，属于静默改变投递行为，不能在本迁移里做。
--    所以这里只登记绑定：新建消息目标时可以预填，存量消息要实时提醒需在
--    msg_message_target_channel 上显式勾选。
--
--    收件箱可见性不依赖渠道配置（投递目标落库即可见），因此即使没有勾选 sse，
--    「我的消息/我的报警」仍能读到消息，只是不会实时弹提示。

alter table public.msg_channel drop constraint AK_CHANNEL_TYPE_MSG_CHANNEL;

alter table public.msg_channel
    add constraint AK_CHANNEL_TYPE_NAME_MSG_CHANNEL unique (channel_type, name);

comment on column public.msg_channel.channel_type is
'渠道类型
决定用哪个发送器、options 按哪套结构解析与校验，也是投递主题 msg.delivery.{channel_type} 的末段
取值见 msg-api 的 ChannelCode（websocket / nats / sms / email / sse）
同一类型可有多条渠道实例，实例间以 name 区分
@len 1..=20';

comment on table public.msg_channel is
'渠道
投递的出口，由 (channel_type, name) 唯一标识：类型决定发送器与 options 的结构，同时是投递主题末段
同一类型可配多条实例（不同名称、不同 options），发送器按类型分发、配置按渠道行读取
新增内置类型要同时改 ChannelCode、实现发送器并配一条投递队列 msg.delivery.{channel_type}';

insert into public.msg_channel
    (id, channel_type, name, options, payload_template, remark, enabled,
     creater_id, create_ms, updater_id, update_ms)
select (select coalesce(max(id), 0) + 1 from public.msg_channel),
       'sse', 'Web 客户端渠道', '{"auth":"gateway-user"}', null,
       '浏览器 EventSource 长连接：按用户 ID 精确投递，身份取网关注入的 X-User-Id',
       true, 0, 1797273600000, 0, 1797273600000
where not exists (
    select 1 from public.msg_channel where channel_type = 'sse'
);

insert into public.msg_delivery_queue
    (id, code, name, persisted, remark, creater_id, create_ms, updater_id, update_ms)
select (select coalesce(max(id), 0) + 1 from public.msg_delivery_queue),
       'msg.delivery.sse', 'sse 投递队列', false,
       '浏览器 SSE 长连接广播：所有实例都收，谁持有该用户连接谁写',
       0, 1797273600000, 0, 1797273600000
where not exists (
    select 1 from public.msg_delivery_queue where code = 'msg.delivery.sse'
);

insert into public.msg_target_category_channel
    (id, target_category_id, channel_id, is_default,
     creater_id, create_ms, updater_id, update_ms)
select (select coalesce(max(id), 0) + 1 from public.msg_target_category_channel),
       (select id from public.msg_target_category where code = 'user'),
       (select id from public.msg_channel where channel_type = 'sse' limit 1),
       false, 0, 1797273600000, 0, 1797273600000
where exists (select 1 from public.msg_target_category where code = 'user')
  and exists (select 1 from public.msg_channel where channel_type = 'sse')
  and not exists (
      select 1
      from public.msg_target_category_channel c
      join public.msg_channel ch on ch.id = c.channel_id
      join public.msg_target_category tc on tc.id = c.target_category_id
      where tc.code = 'user' and ch.channel_type = 'sse'
  );

-- 5. 投递目标状态不再决定收件箱可见性
--
--    以前收件箱只查 Success / Read，短信没发成功这条消息在桌面上就不存在。
--    现在可见性只看「这条消息有没有落成这个人的投递目标」：渠道失败是渠道侧
--    的事实，消息本身用户依然应该读到。Read 仍是终态，未读只看它。

comment on column public.msg_delivery_target.deliver_target_status is
'投递状态（外部渠道聚合结果 + 用户已读标记）
@enum DeliverTargetStatus default=Delivering
  0=Delivering  投递中
  1=Success     投递成功
  2=Failed      投递失败
  3=Read        目标已读（用户点开，终态）
  4=Skipped     未展开到可投目标（0 人或全部无地址）
只表达「渠道发得怎样」和「用户读没读」，不决定收件箱是否可见：
可见性由 user 目标的投递记录是否落库决定，短信失败不会让消息从收件箱消失';
