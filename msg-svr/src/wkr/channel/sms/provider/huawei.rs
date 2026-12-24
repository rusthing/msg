//! # 华为云短信（MSGSMS）
//!
//! 接口 `/sms/batchSendSms/v1`，form-urlencoded 报文，鉴权走 `X-WSSE`：
//! `PasswordDigest = Base64(SHA256(Nonce + Created + appSecret))`。成功 `code=000000`。

use super::{ProviderOutcome, ProviderRequest, SmsBuildError, SmsProvider};
use crate::wkr::channel::FailureKind;
use crate::wkr::channel::sms::common;
use crate::wkr::channel::sms::options::SmsEnvelope;
use crate::wkr::channel::sms::sign::sha256_base64;
use chrono::Utc;
use msg_api::msg::DeliveryMsg;
use reqwest::Method;
use serde_json::Value;
use uuid::Uuid;

/// 华为云短信驱动
pub struct Huawei;

impl SmsProvider for Huawei {
    fn validate(&self, env: &SmsEnvelope) -> Result<(), String> {
        for (field, label) in [
            ("appKey", "AppKey"),
            ("appSecret", "AppSecret"),
            ("sender", "通道号 sender（from）"),
            ("templateId", "模板编号 templateId"),
            ("signature", "短信签名 signature"),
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
        let app_key = env.str("appKey");
        let app_secret = env.str("appSecret");
        let endpoint = env.str("endpoint").trim_end_matches('/').to_string();
        let endpoint = if endpoint.is_empty() {
            "https://smsapi.cn-north-4.myhuaweicloud.com:443".to_string()
        } else {
            endpoint
        };

        let params_json =
            common::template_params(&env.template_param, task).map_err(SmsBuildError)?;
        let params = common::ordered_params(&params_json);
        let template_paras = serde_json::to_string(&params)
            .map_err(|e| SmsBuildError(format!("模板变量序列化失败: {e}")))?;

        let nonce = Uuid::new_v4().simple().to_string();
        let created = Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();
        let digest_source = format!("{nonce}{created}{app_secret}");
        let password_digest = sha256_base64(digest_source.as_bytes());

        let wsse = format!(
            "UsernameToken Username=\"{app_key}\", PasswordDigest=\"{password_digest}\", Nonce=\"{nonce}\", Created=\"{created}\""
        );

        let mut form: Vec<(&str, String)> = vec![
            ("from", env.str("sender")),
            ("to", mobile.to_string()),
            ("templateId", env.str("templateId")),
            ("templateParas", template_paras),
            ("signature", env.str("signature")),
        ];
        let callback = env.str("statusCallback");
        if !callback.is_empty() {
            form.push(("statusCallback", callback));
        }

        let body = form
            .iter()
            .map(|(key, value)| {
                format!(
                    "{}={}",
                    crate::wkr::channel::sms::sign::percent_encode(key),
                    crate::wkr::channel::sms::sign::percent_encode(value)
                )
            })
            .collect::<Vec<_>>()
            .join("&");

        Ok(ProviderRequest {
            method: Method::POST,
            url: format!("{endpoint}/sms/batchSendSms/v1"),
            headers: vec![
                (
                    "Authorization".to_string(),
                    "WSSE realm=\"SDP\",profile=\"UsernameToken\",type=\"Appkey\"".to_string(),
                ),
                ("X-WSSE".to_string(), wsse),
            ],
            body,
            content_type: "application/x-www-form-urlencoded".to_string(),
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
        let code = value
            .get("code")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let description = value
            .get("description")
            .and_then(Value::as_str)
            .unwrap_or_default();

        if code == "000000" {
            let sms_msg_id = value
                .get("result")
                .and_then(Value::as_array)
                .and_then(|items| items.first())
                .and_then(|item| item.get("smsMsgId"))
                .and_then(Value::as_str)
                .map(str::to_string);
            return ProviderOutcome::success(
                sms_msg_id,
                None,
                if description.is_empty() {
                    "已提交".to_string()
                } else {
                    description.to_string()
                },
            );
        }

        let kind = match code {
            "E000101" | "E000102" | "E000103" => FailureKind::Auth,
            "E000503" => FailureKind::Permanent,
            "E000502" | "E000504" | "E000505" => FailureKind::Throttled,
            _ => FailureKind::Retryable,
        };
        ProviderOutcome::failure(
            kind,
            Some(code.to_string()),
            if description.is_empty() {
                common::truncate(body, 300).to_string()
            } else {
                description.to_string()
            },
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wkr::channel::sms::options::SmsEnvelope;
    use serde_json::json;

    fn envelope() -> SmsEnvelope {
        let raw = json!({
            "provider": "huawei",
            "appKey": "ak",
            "appSecret": "secret",
            "sender": "1069",
            "templateId": "abc",
            "signature": "【XX】"
        });
        SmsEnvelope::parse(&raw.to_string()).expect("配置解析失败")
    }

    #[test]
    fn success_parses_sms_msg_id() {
        let outcome = Huawei.parse(
            &envelope(),
            200,
            r#"{"code":"000000","description":"Success","result":[{"smsMsgId":"h-1"}]}"#,
        );
        assert!(outcome.ok);
        assert_eq!(outcome.provider_msg_id.as_deref(), Some("h-1"));
    }

    #[test]
    fn auth_error_is_classified() {
        let outcome = Huawei.parse(
            &envelope(),
            200,
            r#"{"code":"E000101","description":"鉴权失败"}"#,
        );
        assert_eq!(outcome.kind, FailureKind::Auth);
    }
}
