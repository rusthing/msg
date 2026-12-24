//! # 云片短信
//!
//! 接口 `sms.yunpian.com`，apikey Basic 鉴权。支持模板短信（`tpl_id` +
//! `tpl_value`）与纯文本（`text`）两种方式；成功 `code=0`。

use super::{ProviderOutcome, ProviderRequest, SmsBuildError, SmsProvider};
use crate::wkr::channel::FailureKind;
use crate::wkr::channel::sms::common;
use crate::wkr::channel::sms::options::SmsEnvelope;
use crate::wkr::channel::sms::sign::percent_encode;
use base64::engine::{Engine, general_purpose::STANDARD};
use msg_api::msg::DeliveryMsg;
use reqwest::Method;
use serde_json::Value;

/// 云片短信驱动
pub struct Yunpian;

impl SmsProvider for Yunpian {
    fn validate(&self, env: &SmsEnvelope) -> Result<(), String> {
        if env.str("apikey").trim().is_empty() {
            return Err("缺少 apikey".to_string());
        }
        if env.str("tplId").trim().is_empty() && env.str("text").trim().is_empty() {
            return Err("模板短信需配 `tplId`，纯文本需配 `text`".to_string());
        }
        Ok(())
    }

    fn build(
        &self,
        env: &SmsEnvelope,
        task: &DeliveryMsg,
        mobile: &str,
    ) -> Result<ProviderRequest, SmsBuildError> {
        let apikey = env.str("apikey");
        let tpl_id = env.str("tplId");
        let is_template = !tpl_id.is_empty();

        let (path, mut form): (String, Vec<(&str, String)>) = if is_template {
            let params =
                common::template_params(&env.template_param, task).map_err(SmsBuildError)?;
            let object = params.as_object().cloned().unwrap_or_default();
            let mut tpl_value = object
                .iter()
                .map(|(key, value)| {
                    let value = match value {
                        Value::String(text) => text.clone(),
                        Value::Null => String::new(),
                        other => other.to_string(),
                    };
                    format!("{}={}", percent_encode(key), percent_encode(&value))
                })
                .collect::<Vec<_>>()
                .join("&");
            if tpl_value.is_empty() {
                tpl_value = env.str("tplValue");
            }
            (
                "tpl_single_send.json".to_string(),
                vec![
                    ("apikey", apikey.clone()),
                    ("mobile", mobile.to_string()),
                    ("tpl_id", tpl_id),
                    ("tpl_value", tpl_value),
                ],
            )
        } else {
            let text = format!(
                "{}{}",
                env.str("sign"),
                common::render(task, &env.str("text"))
            );
            (
                "single_send.json".to_string(),
                vec![
                    ("apikey", apikey.clone()),
                    ("mobile", mobile.to_string()),
                    ("text", text),
                ],
            )
        };

        if let Some(notify) = env.opt("notifyUrl") {
            form.push(("notify_url", notify));
        }

        let body = form
            .iter()
            .map(|(key, value)| format!("{}={}", percent_encode(key), percent_encode(value)))
            .collect::<Vec<_>>()
            .join("&");

        let authorization = STANDARD.encode(format!("{apikey}:{apikey}"));
        let endpoint = env.str("endpoint");
        let endpoint = if endpoint.is_empty() {
            "https://sms.yunpian.com/v2/sms".to_string()
        } else {
            endpoint.trim_end_matches('/').to_string()
        };

        Ok(ProviderRequest {
            method: Method::POST,
            url: format!("{endpoint}/{path}"),
            headers: vec![(
                "Authorization".to_string(),
                format!("Basic {authorization}"),
            )],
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
        let code = value.get("code").and_then(Value::as_i64).unwrap_or(-1);
        let message = value.get("msg").and_then(Value::as_str).unwrap_or_default();
        let sid = value
            .get("data")
            .and_then(|data| data.get("sid").or_else(|| data.get("Sid")))
            .and_then(Value::as_str)
            .map(str::to_string);

        if code == 0 {
            return ProviderOutcome::success(sid, None, {
                if message.is_empty() {
                    "已提交".to_string()
                } else {
                    message.to_string()
                }
            });
        }

        let code_text = code.to_string();
        let kind = match code {
            c if c == 1 => FailureKind::Auth,
            c if (40_000..50_000).contains(&c) => FailureKind::Auth,
            c if (20_000..30_000).contains(&c) => FailureKind::Permanent,
            _ => FailureKind::Retryable,
        };
        ProviderOutcome::failure(
            kind,
            Some(code_text),
            if message.is_empty() {
                common::truncate(body, 300).to_string()
            } else {
                message.to_string()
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
            "provider": "yunpian",
            "apikey": "kp",
            "text": "{{content}}"
        });
        SmsEnvelope::parse(&raw.to_string()).expect("配置解析失败")
    }

    #[test]
    fn code_zero_is_success() {
        let outcome = Yunpian.parse(
            &envelope(),
            200,
            r#"{"code":0,"msg":"OK","data":{"sid":"y-1"}}"#,
        );
        assert!(outcome.ok);
        assert_eq!(outcome.provider_msg_id.as_deref(), Some("y-1"));
    }

    #[test]
    fn bad_apikey_is_auth() {
        let outcome = Yunpian.parse(&envelope(), 200, r#"{"code":40101,"msg":"apikey错误"}"#);
        assert_eq!(outcome.kind, FailureKind::Auth);
    }
}
