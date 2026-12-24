//! # 腾讯云短信
//!
//! 接口 `sms.tencentcloudapi.com`，Action `SendSms`，Version `2021-01-11`，
//! 鉴权 TC3-HMAC-SHA256。注意：HTTP 200 也可能业务失败，结果在
//! `Response.SendStatusSet[0].Code`（`Ok` 为成功）。

use super::{ProviderOutcome, ProviderRequest, SmsBuildError, SmsProvider};
use crate::wkr::channel::FailureKind;
use crate::wkr::channel::sms::common;
use crate::wkr::channel::sms::options::SmsEnvelope;
use crate::wkr::channel::sms::sign::{hmac_sha256_bytes, hmac_sha256_hex, sha256_hex};
use chrono::Utc;
use msg_api::msg::DeliveryMsg;
use reqwest::Method;
use serde_json::Value;

const HOST: &str = "sms.tencentcloudapi.com";
const SERVICE: &str = "sms";

/// 腾讯云短信驱动
pub struct Tencent;

impl SmsProvider for Tencent {
    fn validate(&self, env: &SmsEnvelope) -> Result<(), String> {
        for (field, label) in [
            ("secretId", "SecretId"),
            ("secretKey", "SecretKey"),
            ("sdkAppId", "SdkAppId"),
            ("signName", "短信签名 SignName"),
            ("templateId", "模板编号 TemplateId"),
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
        let secret_id = env.str("secretId");
        let secret_key = env.str("secretKey");
        let region = env.str("region");
        let region = if region.is_empty() {
            "ap-guangzhou".to_string()
        } else {
            region
        };

        let params_json =
            common::template_params(&env.template_param, task).map_err(SmsBuildError)?;
        let params = common::ordered_params(&params_json);
        let session_context = env.str("sessionContext");

        let mut payload = serde_json::json!({
            "PhoneNumberSet": [e164(mobile)],
            "SmsSdkAppId": env.str("sdkAppId"),
            "SignName": env.str("signName"),
            "TemplateId": env.str("templateId"),
            "TemplateParamSet": params,
        });
        if !session_context.is_empty() {
            payload["SessionContext"] = Value::String(session_context);
        }
        let body = payload.to_string();

        let timestamp = Utc::now().timestamp();
        let date = Utc::now().format("%Y-%m-%d").to_string();

        let canonical_headers =
            format!("content-type:application/json; charset=utf-8\nhost:{HOST}\n");
        let signed_headers = "content-type;host";
        let canonical_request = format!(
            "POST\n/\n\n{canonical_headers}\n{signed_headers}\n{}",
            sha256_hex(body.as_bytes())
        );
        let credential_scope = format!("{date}/{SERVICE}/tc3_request");
        let string_to_sign = format!(
            "TC3-HMAC-SHA256\n{timestamp}\n{credential_scope}\n{}",
            sha256_hex(canonical_request.as_bytes())
        );

        let k_date = hmac_sha256_bytes(format!("TC3{secret_key}").as_bytes(), date.as_bytes());
        let k_service = hmac_sha256_bytes(&k_date, SERVICE.as_bytes());
        let k_signing = hmac_sha256_bytes(&k_service, b"tc3_request");
        let signature = hmac_sha256_hex(&k_signing, string_to_sign.as_bytes());

        let authorization = format!(
            "TC3-HMAC-SHA256 Credential={secret_id}/{credential_scope}, SignedHeaders={signed_headers}, Signature={signature}"
        );

        Ok(ProviderRequest {
            method: Method::POST,
            url: format!("https://{HOST}"),
            headers: vec![
                ("Authorization".to_string(), authorization),
                ("X-TC-Action".to_string(), "SendSms".to_string()),
                ("X-TC-Version".to_string(), "2021-01-11".to_string()),
                ("X-TC-Region".to_string(), region),
                ("X-TC-Timestamp".to_string(), timestamp.to_string()),
                (
                    "Content-Type".to_string(),
                    "application/json; charset=utf-8".to_string(),
                ),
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
        let response = value.get("Response").cloned().unwrap_or(Value::Null);

        // 网关层错误（鉴权 / 参数）：Response.Error
        if let Some(error) = response.get("Error") {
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

        // 逐号码结果：本渠道一次只发一个号码，取第一条
        let first = response
            .get("SendStatusSet")
            .and_then(Value::as_array)
            .and_then(|items| items.first());
        let Some(first) = first else {
            return ProviderOutcome::failure(
                FailureKind::Retryable,
                None,
                format!("响应缺少 SendStatusSet: {}", common::truncate(body, 300)),
            );
        };

        let code = first
            .get("Code")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let message = first
            .get("Message")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let serial_no = first
            .get("SerialNo")
            .and_then(Value::as_str)
            .map(str::to_string);
        let request_id = response
            .get("RequestId")
            .and_then(Value::as_str)
            .map(str::to_string);

        if code == "Ok" {
            return ProviderOutcome::success(
                serial_no,
                request_id,
                if message.is_empty() {
                    "已提交".to_string()
                } else {
                    message.to_string()
                },
            );
        }
        ProviderOutcome::failure(
            classify(code),
            Some(code.to_string()),
            if message.is_empty() {
                common::truncate(body, 300).to_string()
            } else {
                message.to_string()
            },
        )
    }
}

/// 腾讯错误码 → 失败分类
fn classify(code: &str) -> FailureKind {
    match code {
        c if c.starts_with("LimitExceeded") => FailureKind::Throttled,
        c if c.starts_with("InvalidParameter")
            || c.contains("PhoneNumberInvalid")
            || c.contains("TemplateParamSetError")
            || c.contains("SignNameIllegal")
            || c.contains("TemplateIdIllegal") =>
        {
            FailureKind::Permanent
        }
        c if c.starts_with("AuthFailure") || c.contains("InsufficientBalance") => FailureKind::Auth,
        _ => FailureKind::Retryable,
    }
}

/// 腾讯要求 E.164：11 位国内号码补 `+86`，已有 `+` 原样保留
fn e164(mobile: &str) -> String {
    if mobile.starts_with('+') {
        mobile.to_string()
    } else if mobile.len() == 11 && mobile.starts_with('1') {
        format!("+86{mobile}")
    } else {
        mobile.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wkr::channel::sms::options::SmsEnvelope;
    use serde_json::json;

    fn envelope() -> SmsEnvelope {
        let raw = json!({
            "provider": "tencent",
            "secretId": "sid",
            "secretKey": "skey",
            "sdkAppId": "140000",
            "signName": "【XX】",
            "templateId": "1234"
        });
        SmsEnvelope::parse(&raw.to_string()).expect("配置解析失败")
    }

    #[test]
    fn e164_adds_country_code() {
        assert_eq!(e164("13800000000"), "+8613800000000");
        assert_eq!(e164("+8613800000000"), "+8613800000000");
    }

    #[test]
    fn ok_status_set_parses_serial_no() {
        let outcome = Tencent.parse(
            &envelope(),
            200,
            r#"{"Response":{"SendStatusSet":[{"SerialNo":"s-1","PhoneNumber":"+86138","Code":"Ok","Message":"send success"}],"RequestId":"r-1"}}"#,
        );
        assert!(outcome.ok);
        assert_eq!(outcome.provider_msg_id.as_deref(), Some("s-1"));
    }

    #[test]
    fn business_error_is_classified() {
        let outcome = Tencent.parse(
            &envelope(),
            200,
            r#"{"Response":{"SendStatusSet":[{"Code":"LimitExceeded.PhoneNumberThirtySecondLimit","Message":"频繁"}]}}"#,
        );
        assert_eq!(outcome.kind, FailureKind::Throttled);
    }
}
