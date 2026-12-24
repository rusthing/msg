//! # 自定义 HTTP 网关
//!
//! 对接自建网关或遗留平台：无签名 / 静态请求头，报文由 `bodyTemplate` 渲染，
//! 成功判定取响应 JSON 的 `successField`（可选 `successValue` 比对）。

use super::{ProviderOutcome, ProviderRequest, SmsBuildError, SmsProvider};
use crate::wkr::channel::FailureKind;
use crate::wkr::channel::sms::common;
use crate::wkr::channel::sms::options::SmsEnvelope;
use msg_api::msg::DeliveryMsg;
use reqwest::Method;
use serde_json::Value;

/// 自定义网关驱动
pub struct Generic;

impl SmsProvider for Generic {
    fn validate(&self, env: &SmsEnvelope) -> Result<(), String> {
        if env.str("gatewayUrl").trim().is_empty() {
            return Err("缺少 gatewayUrl（网关地址）".to_string());
        }
        Ok(())
    }

    fn build(
        &self,
        env: &SmsEnvelope,
        task: &DeliveryMsg,
        mobile: &str,
    ) -> Result<ProviderRequest, SmsBuildError> {
        let url = env.str("gatewayUrl");
        let method = match env.str("method").to_uppercase() {
            ref m if m.is_empty() || m == "POST" => Method::POST,
            ref m if m == "GET" => Method::GET,
            other => return Err(SmsBuildError(format!("不支持的 method: {other}"))),
        };

        let body_template = env.str("bodyTemplate");
        let body = if body_template.trim().is_empty() {
            serde_json::to_string(&serde_json::json!({
                "mobile": mobile,
                "title": task.title,
                "content": task.content,
                "sign": env.sign,
                "templateId": env.template_id,
                "templateParam": env.template_param,
            }))
            .map_err(|e| SmsBuildError(e.to_string()))?
        } else {
            common::render(task, &body_template)
        };

        let headers: Vec<(String, String)> = env
            .raw
            .get("headers")
            .and_then(Value::as_object)
            .map(|object| {
                object
                    .iter()
                    .filter_map(|(key, value)| {
                        value.as_str().map(|text| (key.clone(), text.to_string()))
                    })
                    .collect()
            })
            .unwrap_or_default();

        let content_type = if env.str("contentType").trim().is_empty() {
            "application/json".to_string()
        } else {
            env.str("contentType")
        };

        Ok(ProviderRequest {
            method,
            url,
            headers,
            body,
            content_type,
        })
    }

    fn parse(&self, env: &SmsEnvelope, status: u16, body: &str) -> ProviderOutcome {
        if !(200..300).contains(&status) {
            return ProviderOutcome::failure(
                FailureKind::Retryable,
                None,
                format!("HTTP {status}: {}", common::truncate(body, 300)),
            );
        }

        let value: Value = match serde_json::from_str(body) {
            Ok(value) => value,
            // 回包不是 JSON：网关没报错就算已提交，不按失败重投
            Err(_) => return ProviderOutcome::success(None, None, "已提交"),
        };

        let field = env.str("successField");
        if field.is_empty() {
            return ProviderOutcome::success(None, None, "已提交");
        }
        let actual = value.get(&field).map(|value| match value {
            Value::String(text) => text.clone(),
            other => other.to_string(),
        });
        let Some(actual) = actual else {
            return ProviderOutcome::failure(
                FailureKind::Permanent,
                Some(field.clone()),
                format!("响应缺少字段 `{field}`: {}", common::truncate(body, 300)),
            );
        };

        let expect = env.str("successValue");
        let ok = expect.is_empty() || actual == expect;
        if ok {
            ProviderOutcome::success(None, None, "已提交")
        } else {
            ProviderOutcome::failure(
                FailureKind::Permanent,
                Some(actual),
                format!("平台返回失败: {}", common::truncate(body, 300)),
            )
        }
    }
}
