//! # 火山引擎短信
//!
//! 接口 `sms.volcengineapi.com`，Action `SendSms`，Version `2020-01-01`，
//! 鉴权 HMAC-SHA256（类 SigV4 派生密钥链）。成功时 `ResponseMetadata.Error` 为空。

use super::{ProviderOutcome, ProviderRequest, SmsBuildError, SmsProvider};
use crate::wkr::channel::FailureKind;
use crate::wkr::channel::sms::common;
use crate::wkr::channel::sms::options::SmsEnvelope;
use crate::wkr::channel::sms::sign::{
    canonical_query, hmac_sha256_bytes, hmac_sha256_hex, sha256_hex,
};
use chrono::Utc;
use msg_api::msg::DeliveryMsg;
use reqwest::Method;
use serde_json::Value;

const HOST: &str = "sms.volcengineapi.com";
const SERVICE: &str = "volcSMS";

/// 火山引擎短信驱动
pub struct Volcengine;

impl SmsProvider for Volcengine {
    fn validate(&self, env: &SmsEnvelope) -> Result<(), String> {
        for (field, label) in [
            ("accessKey", "AccessKey"),
            ("secretKey", "SecretKey"),
            ("smsAccount", "短信签名通道号 SmsAccount"),
            ("sign", "短信签名 Sign"),
            ("templateId", "模板编号 TemplateID"),
        ] {
            if env.str(field).trim().is_empty() {
                return Err(format!("缺少 {label}（`{field}`）"));
            }
        }
        Ok(())
    }

    fn build(
        &self,
        env: &SmsEnvelope,
        task: &DeliveryMsg,
        mobile: &str,
    ) -> Result<ProviderRequest, SmsBuildError> {
        let access_key = env.str("accessKey");
        let secret_key = env.str("secretKey");
        let region = env.str("region");
        let region = if region.is_empty() {
            "cn-north-1".to_string()
        } else {
            region
        };

        let params = common::template_params(&env.template_param, task).map_err(SmsBuildError)?;
        let template_param = if params.is_null() {
            "{}".to_string()
        } else {
            params.to_string()
        };

        let mut payload = serde_json::json!({
            "SmsAccount": env.str("smsAccount"),
            "Sign": env.str("sign"),
            "TemplateID": env.str("templateId"),
            "TemplateParam": template_param,
            "PhoneNumbers": mobile,
        });
        let callback = env.str("callbackUrl");
        if !callback.is_empty() {
            payload["CallbackURL"] = Value::String(callback);
        }
        let body = payload.to_string();

        let x_date = Utc::now().format("%Y%m%dT%H%M%SZ").to_string();
        let date = x_date[..8].to_string();
        let query = canonical_query(&[
            ("Action".to_string(), "SendSms".to_string()),
            ("Version".to_string(), "2020-01-01".to_string()),
        ]);

        let canonical_headers =
            format!("content-type:application/json; charset=utf-8\nhost:{HOST}\nx-date:{x_date}\n");
        let signed_headers = "content-type;host;x-date";
        let canonical_request = format!(
            "POST\n/\n{query}\n{canonical_headers}\n{signed_headers}\n{}",
            sha256_hex(body.as_bytes())
        );
        let credential_scope = format!("{date}/{region}/{SERVICE}/request");
        let string_to_sign = format!(
            "HMAC-SHA256\n{x_date}\n{credential_scope}\n{}",
            sha256_hex(canonical_request.as_bytes())
        );

        let k_date = hmac_sha256_bytes(secret_key.as_bytes(), date.as_bytes());
        let k_region = hmac_sha256_bytes(&k_date, region.as_bytes());
        let k_service = hmac_sha256_bytes(&k_region, SERVICE.as_bytes());
        let k_signing = hmac_sha256_bytes(&k_service, b"request");
        let signature = hmac_sha256_hex(&k_signing, string_to_sign.as_bytes());

        let authorization = format!(
            "HMAC-SHA256 Credential={access_key}/{credential_scope}, SignedHeaders={signed_headers}, Signature={signature}"
        );

        Ok(ProviderRequest {
            method: Method::POST,
            url: format!("https://{HOST}/?{query}"),
            headers: vec![
                ("Host".to_string(), HOST.to_string()),
                ("X-Date".to_string(), x_date),
                ("X-Content-Sha256".to_string(), sha256_hex(body.as_bytes())),
                (
                    "Content-Type".to_string(),
                    "application/json; charset=utf-8".to_string(),
                ),
                ("Authorization".to_string(), authorization),
            ],
            body,
            content_type: "application/json; charset=utf-8".to_string(),
        })
    }

    fn parse(&self, _env: &SmsEnvelope, status: u16, body: &str) -> ProviderOutcome {
        if !(200..300).contains(&status) {
            let kind = if status == 401 || status == 403 {
                FailureKind::Auth
            } else {
                FailureKind::Retryable
            };
            return ProviderOutcome::failure(
                kind,
                None,
                format!("HTTP {status}: {}", common::truncate(body, 300)),
            );
        }

        let value: Value = match serde_json::from_str(body) {
            Ok(value) => value,
            Err(_) => return ProviderOutcome::success(None, None, "已提交"),
        };
        let meta = value
            .get("ResponseMetadata")
            .cloned()
            .unwrap_or(Value::Null);
        let request_id = meta
            .get("RequestId")
            .and_then(Value::as_str)
            .map(str::to_string);

        if let Some(error) = meta.get("Error") {
            let code = error
                .get("Code")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let message = error
                .get("Message")
                .and_then(Value::as_str)
                .unwrap_or_default();
            return ProviderOutcome::failure(
                classify(code),
                Some(code.to_string()),
                if message.is_empty() {
                    common::truncate(body, 300).to_string()
                } else {
                    message.to_string()
                },
            );
        }

        let message_id = value
            .get("Result")
            .and_then(|result| result.get("MessageId").or_else(|| result.get("messageId")))
            .and_then(Value::as_str)
            .map(str::to_string);
        ProviderOutcome::success(message_id, request_id, "已提交")
    }
}

/// 火山错误码 → 失败分类
fn classify(code: &str) -> FailureKind {
    match code {
        c if c.contains("Throttling") || c.contains("FlowControl") || c.contains("RateLimit") => {
            FailureKind::Throttled
        }
        c if c.starts_with("InvalidParameter")
            || c.contains("PhoneNumberInvalid")
            || c.contains("Template")
            || c.contains("Sign") =>
        {
            FailureKind::Permanent
        }
        c if c.contains("SignatureDoesNotMatch")
            || c.contains("AuthenticationFailed")
            || c.contains("InsufficientBalance")
            || c.contains("Forbidden") =>
        {
            FailureKind::Auth
        }
        _ => FailureKind::Retryable,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wkr::channel::sms::options::SmsEnvelope;
    use serde_json::json;

    fn envelope() -> SmsEnvelope {
        let raw = json!({
            "provider": "volcengine",
            "accessKey": "ak",
            "secretKey": "sk",
            "smsAccount": "sms-1",
            "sign": "【XX】",
            "templateId": "tpl-1"
        });
        SmsEnvelope::parse(&raw.to_string()).expect("配置解析失败")
    }

    #[test]
    fn success_has_no_error() {
        let outcome = Volcengine.parse(
            &envelope(),
            200,
            r#"{"ResponseMetadata":{"RequestId":"r-1"},"Result":{"MessageId":"v-1"}}"#,
        );
        assert!(outcome.ok);
        assert_eq!(outcome.provider_msg_id.as_deref(), Some("v-1"));
        assert_eq!(outcome.request_id.as_deref(), Some("r-1"));
    }

    #[test]
    fn error_is_classified() {
        let outcome = Volcengine.parse(
            &envelope(),
            200,
            r#"{"ResponseMetadata":{"Error":{"Code":"InvalidParameter.PhoneNumberInvalid","Message":"号码非法"}}}"#,
        );
        assert_eq!(outcome.kind, FailureKind::Permanent);
    }
}
