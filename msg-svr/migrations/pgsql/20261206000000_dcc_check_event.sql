-- 数据检查中心报警：异常与执行失败共用一条事件。
--
-- 严重程度不是四个事件码：dcc-svr 上报时带 alertLevelId，报警中心按级别规则
-- 路由到 msg.publish.alarm.<n>，消息中心只按这一条事件找目标。模板留空——正文
-- 由报警中心策略渲染，msg 侧重渲染会把 labels 冲掉。
INSERT INTO public.msg_message (id, event_source_id, category_id, name, event_code, persisted, title_template, content_template, ext_template, remark, enabled, creater_id, create_ms, updater_id, update_ms, sim_enabled) VALUES (13, 2, 2, '数据检查异常', 'dcc.check.breach', true, NULL, NULL, NULL, '数据检查中心：异常与执行失败共用，按严重程度级别规则路由', true, 0, 1796524800000, 0, 1796524800000, true);

-- 默认给大屏广播一路 websocket；短信/邮件/用户目标由 dcc 控制台按需追加。
INSERT INTO public.msg_message_target (id, message_id, target_category_id, target_id, creater_id, create_ms, updater_id, update_ms) VALUES (18, 13, 4, '', 0, 1796524800000, 0, 1796524800000);
INSERT INTO public.msg_message_target_channel (id, message_target_id, channel_id, creater_id, create_ms, updater_id, update_ms) VALUES (18, 18, 2, 0, 1796524800000, 0, 1796524800000);
