-- 个人收件箱按「接收人 + 状态 + 时间」查询。
-- 原唯一键 (delivery_id, target_category_id, target_id) 以 delivery_id 开头，
-- 无法支撑当前用户维度的分页与未读统计。
-- target_id 使用 varchar 保存用户 ID（跨服务弱引用），查询同样按字符串绑定。

create index if not exists idx_msg_delivery_target_inbox
    on msg_delivery_target (target_category_id, target_id, deliver_target_status, create_ms);
