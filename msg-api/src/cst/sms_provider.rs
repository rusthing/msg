//! # 短信平台编码
//!
//! 一条 `channel_type = sms` 的渠道可以挂在任意短信平台上：平台差异由
//! `msg_channel.options.provider` 声明，发送器内按编码选择对应的 provider 驱动。
//!
//! 与 [`ChannelCode`](crate::cst::ChannelCode) 不同：这里不新增投递渠道类型，
//! 投递主题仍是 `msg.delivery.sms`，同一条队列内可以并存多条不同平台的渠道实例。

use std::fmt;

/// 内置短信平台
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum SmsProvider {
    /// 阿里云短信（Dysmsapi，RPC + HMAC-SHA1 签名）
    Aliyun,
    /// 腾讯云短信（TC3-HMAC-SHA256 签名）
    Tencent,
    /// 华为云短信（X-WSSE，SHA256 摘要）
    Huawei,
    /// 火山引擎短信（AK/SK，HMAC-SHA256 签名）
    Volcengine,
    /// 云片短信（apikey 鉴权）
    Yunpian,
    /// 自定义 HTTP 网关（无签名 / 静态头，对接自建或遗留网关）
    Generic,
}

impl SmsProvider {
    /// 所有内置平台，按编码字典序排列
    pub const ALL: [SmsProvider; 6] = [
        SmsProvider::Aliyun,
        SmsProvider::Generic,
        SmsProvider::Huawei,
        SmsProvider::Tencent,
        SmsProvider::Volcengine,
        SmsProvider::Yunpian,
    ];

    /// 平台编码（`msg_channel.options.provider` 与日志 `provider_code` 取值）
    pub const fn as_str(self) -> &'static str {
        match self {
            SmsProvider::Aliyun => "aliyun",
            SmsProvider::Generic => "generic",
            SmsProvider::Huawei => "huawei",
            SmsProvider::Tencent => "tencent",
            SmsProvider::Volcengine => "volcengine",
            SmsProvider::Yunpian => "yunpian",
        }
    }

    /// 中文名称，用于配置说明与日志
    pub const fn label(self) -> &'static str {
        match self {
            SmsProvider::Aliyun => "阿里云短信",
            SmsProvider::Generic => "自定义 HTTP 网关",
            SmsProvider::Huawei => "华为云短信",
            SmsProvider::Tencent => "腾讯云短信",
            SmsProvider::Volcengine => "火山引擎短信",
            SmsProvider::Yunpian => "云片短信",
        }
    }

    /// 编码 → 平台；未登记的编码返回 `None`
    pub fn from_code(code: &str) -> Option<Self> {
        Self::ALL
            .into_iter()
            .find(|provider| provider.as_str() == code)
    }
}

impl fmt::Display for SmsProvider {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}
