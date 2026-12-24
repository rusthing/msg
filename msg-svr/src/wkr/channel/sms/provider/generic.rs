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
            common::render_with(
                task,
                &body_template,
                &[
                    ("mobile", mobile),
                    ("sign", &env.sign),
                    ("templateId", &env.template_id),
                    ("templateParam", &env.template_param),
                ],
            )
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

#[cfg(test)]
mod tests {
    use super::*;
    use msg_api::cst::ChannelCode;
    use serde_json::json;

    fn envelope(body_template: &str) -> SmsEnvelope {
        let raw = json!({
            "provider": "generic",
            "gatewayUrl": "http://sms-gw/send",
            "bodyTemplate": body_template,
            "sign": "【XX】",
            "templateId": "T1"
        });
        SmsEnvelope::parse(&raw.to_string()).expect("配置解析失败")
    }

    fn task() -> DeliveryMsg {
        DeliveryMsg {
            persisted: true,
            delivery_id: None,
            delivery_target_id: None,
            delivery_channel_id: None,
            event_code: "alarm.dtw.dwell".to_string(),
            message_id: 6,
            event_source_id: 3,
            message_category_id: 1,
            business_id: None,
            business_trigger_ms: None,
            first_trigger_ms: None,
            first_receive_ms: None,
            title: "告警".to_string(),
            content: "50碱区域有人停留超时".to_string(),
            ext: None,
            create_ms: 1_795_000_000_000,
            simulated: false,
            redeliver: false,
            target_category_code: "user".to_string(),
            target_category_id: 1,
            target_id: "1".to_string(),
            channel_id: 5,
            channel_type: ChannelCode::Sms.as_str().to_string(),
            address: Some("13800000000".to_string()),
        }
    }

    #[test]
    fn body_template_renders_mobile_and_sign() {
        let env = envelope(r#"{"phone":"{{mobile}}","text":"{{sign}}{{content}}","tpl":"{{templateId}}"}"#);
        let request = Generic
            .build(&env, &task(), "13800000000")
            .expect("报文组装失败");
        assert_eq!(
            request.body,
            r#"{"phone":"13800000000","text":"【XX】50碱区域有人停留超时","tpl":"T1"}"#
        );
    }

    #[test]
    fn default_body_carries_mobile_content_sign() {
        let env = envelope("");
        let request = Generic
            .build(&env, &task(), "13800000000")
            .expect("报文组装失败");
        let value: Value = serde_json::from_str(&request.body).expect("默认报文不是 JSON");
        assert_eq!(value["mobile"], "13800000000");
        assert_eq!(value["sign"], "【XX】");
        assert_eq!(value["content"], "50碱区域有人停留超时");
    }
}
