-- 短信渠道多平台化：投递日志记录平台侧流水与错误码
--
-- 短信渠道不再绑定单一自建网关：`msg_channel.options.provider` 声明实际平台
-- （aliyun / tencent / huawei / volcengine / yunpian / generic）。每次发送尝试在
-- 日志里留下平台侧事实：平台编码、平台流水号、错误码、请求 ID，便于对账与排查。
--
-- 这四列只对短信渠道有值，非短信渠道保持为空；存量日志回填为空。

alter table public.msg_delivery_channel_log
    add column if not exists provider_code        varchar(20) null,
    add column if not exists provider_msg_id      varchar(64) null,
    add column if not exists provider_error_code  varchar(64) null,
    add column if not exists provider_request_id  varchar(64) null;

comment on column public.msg_delivery_channel_log.provider_code is
'短信平台编码（msg_channel.options.provider：aliyun/tencent/huawei/volcengine/yunpian/generic）；非短信渠道为空';

comment on column public.msg_delivery_channel_log.provider_msg_id is
'平台流水号（阿里云 BizId / 腾讯 SerialNo / 华为 smsMsgId / 火山 MessageId）';

comment on column public.msg_delivery_channel_log.provider_error_code is
'平台返回的错误码（成功时为空）';

comment on column public.msg_delivery_channel_log.provider_request_id is
'平台请求 ID（RequestId / 对账标识）';
