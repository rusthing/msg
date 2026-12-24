//! # 短信渠道通用配置
//!
//! `msg_channel.options` 是一段 JSON：公共字段（provider / 签名 / 模板 / 频控）在
//! 这里解析，平台专属字段原样留在 [`SmsEnvelope::raw`] 里由各 provider 自取。
//!
//! ```json
//! {
//!   "provider": "aliyun",
//!   "sign": "【XX系统】",
//!   "templateId": "SMS_123456",
//!   "templateParam": "{\"1\":\"{{content}}\",\"2\":\"{{title}}\"}",
//!   "timeoutMs": 5000,
//!   "qps": 0,
//!   "dailyPerMobile": 0
//! }
//! ```

use msg_api::cst::SmsProvider;
use serde_json::Value;

/// 默认单次发送预算（毫秒）
const DEFAULT_TIMEOUT_MS: u64 = 5_000;

/// 短信渠道配置信封：公共字段 + 原始 JSON（平台字段自取）
#[derive(Debug, Clone)]
pub struct SmsEnvelope {
    /// 实际平台
    pub provider: SmsProvider,
    /// 短信签名（展示 / 拼接正文用，如 `【XX系统】`）
    pub sign: String,
    /// 平台模板编号（模板短信必填；纯文本渠道可空）
    pub template_id: String,
    /// 模板变量映射 JSON 模板，如 `{"1":"{{content}}","2":"{{title}}"}`
    pub template_param: String,
    /// 单次发送超时（毫秒）
    pub timeout_ms: u64,
    /// 本地 QPS 上限，0 表示不限
    pub qps: u32,
    /// 单号码每日发送上限，0 表示不限
    pub daily_per_mobile: u32,
    /// 原始 options JSON（平台专属字段在这里取）
    pub raw: Value,
}

impl SmsEnvelope {
    /// 解析渠道 options；配置缺失 / 不是 JSON 对象 / provider 未知时返回中文错误
    pub fn parse(options: &str) -> Result<Self, String> {
        let raw: Value = serde_json::from_str(options.trim())
            .map_err(|e| format!("渠道配置不是合法 JSON: {e}"))?;
        let Some(obj) = raw.as_object() else {
            return Err("渠道配置必须是 JSON 对象".to_string());
        };

        let provider_code = obj
            .get("provider")
            .and_then(Value::as_str)
            .ok_or("缺少 provider 字段（短信平台编码）")?;
        let provider = SmsProvider::from_code(provider_code.trim())
            .ok_or_else(|| format!("未知短信平台: {}", provider_code.trim()))?;

        let get_str = |key: &str| {
            obj.get(key)
                .and_then(Value::as_str)
                .unwrap_or_default()
                .trim()
                .to_string()
        };
        let get_u64 =
            |key: &str, default: u64| obj.get(key).and_then(Value::as_u64).unwrap_or(default);
        let get_u32 = |key: &str, default: u32| {
            obj.get(key)
                .and_then(Value::as_u64)
                .map(|value| value as u32)
                .unwrap_or(default)
        };

        Ok(Self {
            provider,
            sign: get_str("sign"),
            template_id: get_str("templateId"),
            template_param: get_str("templateParam"),
            timeout_ms: get_u64("timeoutMs", DEFAULT_TIMEOUT_MS),
            qps: get_u32("qps", 0),
            daily_per_mobile: get_u32("dailyPerMobile", 0),
            raw,
        })
    }

    /// 取平台专属字符串字段，缺省返回空串
    ///
    /// 首尾空白一律裁掉：从云控制台复制 AK/模板编号/签名时很容易带上前后空格，
    /// 这些值会被原样放进签名串或请求参数，平台只会回一个笼统的「签名不合法 /
    /// 模板不存在」，排查成本远高于在入口裁掉。
    pub fn str(&self, key: &str) -> String {
        self.raw
            .get(key)
            .and_then(Value::as_str)
            .unwrap_or_default()
            .trim()
            .to_string()
    }

    /// 取平台专属可选字符串字段；空串归一为 `None`
    pub fn opt(&self, key: &str) -> Option<String> {
        let value = self.str(key);
        if value.trim().is_empty() {
            None
        } else {
            Some(value)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn trims_whitespace_around_string_fields() {
        let raw = json!({
            "provider": " aliyun ",
            "sign": " 【测试】 ",
            "templateId": " SMS_512947212 ",
            "signName": " 广西中联博远信息技术 ",
            "templateCode": " SMS_512947212 "
        });
        let env = SmsEnvelope::parse(&raw.to_string()).expect("配置解析失败");
        assert_eq!(env.provider, SmsProvider::Aliyun);
        assert_eq!(env.sign, "【测试】");
        assert_eq!(env.template_id, "SMS_512947212");
        assert_eq!(env.str("signName"), "广西中联博远信息技术");
        assert_eq!(env.str("templateCode"), "SMS_512947212");
        assert_eq!(env.opt("templateCode").as_deref(), Some("SMS_512947212"));
    }

    #[test]
    fn whitespace_only_field_is_none() {
        let raw = json!({"provider": "generic", "gatewayUrl": "   "});
        let env = SmsEnvelope::parse(&raw.to_string()).expect("配置解析失败");
        assert_eq!(env.opt("gatewayUrl"), None);
        assert_eq!(env.str("gatewayUrl"), "");
    }
}
