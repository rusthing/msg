//! # 阿里云短信（Dysmsapi）
//!
//! RPC 风格接口，GET 参数签名：HMAC-SHA1，密钥为 `AccessKeySecret&`。
//! 接口文档：`SendSms` / Version `2017-05-25`，成功 `Code=OK`。

use super::{ProviderOutcome, ProviderRequest, SmsBuildError, SmsProvider};
use crate::wkr::channel::FailureKind;
use crate::wkr::channel::sms::common;
use crate::wkr::channel::sms::options::SmsEnvelope;
use crate::wkr::channel::sms::sign::{canonical_query, hmac_sha1_base64, percent_encode};
use chrono::Utc;
use msg_api::msg::DeliveryMsg;
use reqwest::Method;
use serde_json::Value;
use uuid::Uuid;

/// 阿里云短信驱动
pub struct Aliyun;

impl SmsProvider for Aliyun {
    fn validate(&self, env: &SmsEnvelope) -> Result<(), String> {
        for (field, label) in [
            ("accessKeyId", "AccessKey ID"),
            ("accessKeySecret", "AccessKey Secret"),
            ("signName", "短信签名 SignName"),
            ("templateCode", "模板编号 TemplateCode"),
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
        let access_key_id = env.str("accessKeyId");
        let access_key_secret = env.str("accessKeySecret");
        let endpoint = env.str("endpoint").trim_end_matches('/').to_string();
        let endpoint = if endpoint.is_empty() {
            "https://dysmsapi.aliyuncs.com".to_string()
        } else {
            endpoint
        };
        let region_id = env.str("regionId");
        let region_id = if region_id.is_empty() {
            "cn-hangzhou".to_string()
        } else {
            region_id
        };

        let params_json =
            common::template_params(&env.template_param, task).map_err(SmsBuildError)?;
        let template_param = if params_json.is_null() {
            "{}".to_string()
        } else {
            params_json.to_string()
        };

        let mut params: Vec<(&str, String)> = vec![
            ("Action", "SendSms".to_string()),
            ("Version", "2017-05-25".to_string()),
            ("Format", "JSON".to_string()),
            ("AccessKeyId", access_key_id),
            ("SignatureMethod", "HMAC-SHA1".to_string()),
            ("SignatureVersion", "1.0".to_string()),
            ("SignatureNonce", Uuid::new_v4().to_string()),
            (
                "Timestamp",
                Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string(),
            ),
            ("RegionId", region_id),
            ("PhoneNumbers", mobile.to_string()),
            ("SignName", env.str("signName")),
            ("TemplateCode", env.str("templateCode")),
            ("TemplateParam", template_param),
        ];
        let out_id = env.str("outId");
        if !out_id.is_empty() {
            params.push(("OutId", out_id));
        }

        let canonical = canonical_query(&params);
        let string_to_sign = format!("GET&{}&{}", percent_encode("/"), percent_encode(&canonical));
        let signing_key = format!("{access_key_secret}&");
        let signature = hmac_sha1_base64(signing_key.as_bytes(), string_to_sign.as_bytes());

        let url = format!(
            "{endpoint}/?{canonical}&Signature={}",
            percent_encode(&signature)
        );
        Ok(ProviderRequest {
            method: Method::GET,
            url,
            headers: Vec::new(),
            body: String::new(),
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
            .get("Code")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let message = value
            .get("Message")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let biz_id = value
            .get("BizId")
            .and_then(Value::as_str)
            .map(str::to_string);
        let request_id = value
            .get("RequestId")
            .and_then(Value::as_str)
            .map(str::to_string);

        if code == "OK" {
            return ProviderOutcome::success(biz_id, request_id, {
                if message.is_empty() {
                    "已提交".to_string()
                } else {
                    message.to_string()
                }
            });
        }

        let kind = match code {
            "isv.BUSINESS_LIMIT_CONTROL" => FailureKind::Throttled,
            "isv.MOBILE_NUMBER_ILLEGAL"
            | "isv.MOBILE_NUMBER_BLACKLIST"
            | "isv.SMS_TEMPLATE_ILLEGAL"
            | "isv.SMS_SIGNATURE_ILLEGAL" => FailureKind::Permanent,
            "isv.AMOUNT_NOT_ENOUGH"
            | "isv.ACCOUNT_NOT_EXISTS"
            | "InvalidAccessKeyId.NotFound"
            | "SignatureDoesNotMatch" => FailureKind::Auth,
            _ => FailureKind::Retryable,
        };
        ProviderOutcome::failure(
            kind,
            Some(code.to_string()),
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
            "provider": "aliyun",
            "accessKeyId": "ak",
            "accessKeySecret": "secret",
            "signName": "【XX】",
            "templateCode": "SMS_1"
        });
        SmsEnvelope::parse(&raw.to_string()).expect("配置解析失败")
    }

    #[test]
    fn ok_response_parses_biz_id() {
        let outcome = Aliyun.parse(
            &envelope(),
            200,
            r#"{"Code":"OK","Message":"OK","BizId":"123","RequestId":"r-1"}"#,
        );
        assert!(outcome.ok);
        assert_eq!(outcome.provider_msg_id.as_deref(), Some("123"));
        assert_eq!(outcome.request_id.as_deref(), Some("r-1"));
    }

    #[test]
    fn illegal_mobile_is_permanent() {
        let outcome = Aliyun.parse(
            &envelope(),
            200,
            r#"{"Code":"isv.MOBILE_NUMBER_ILLEGAL","Message":"号码非法"}"#,
        );
        assert!(!outcome.ok);
        assert_eq!(outcome.kind, FailureKind::Permanent);
        assert_eq!(
            outcome.error_code.as_deref(),
            Some("isv.MOBILE_NUMBER_ILLEGAL")
        );
    }

    #[test]
    fn limit_control_is_throttled() {
        let outcome = Aliyun.parse(&envelope(), 200, r#"{"Code":"isv.BUSINESS_LIMIT_CONTROL"}"#);
        assert_eq!(outcome.kind, FailureKind::Throttled);
    }
}
