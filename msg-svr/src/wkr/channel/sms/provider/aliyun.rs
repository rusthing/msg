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

        let template_code = select_template_code(env, task);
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
            ("TemplateCode", template_code),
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
        // 阿里云的成功与部分失败都走 HTTP 200（业务码在 Code 里）；鉴权 / RAM 权限 /
        // 签名类错误则直接回 HTTP 4xx，响应体仍是同一套 JSON（Code / Message /
        // RequestId）。两种都要把平台码和 RequestId 留下来：前者进
        // provider_error_code 给界面展示，后者用于找阿里云对账，不能只塞进截断文本。
        let value: Option<Value> = serde_json::from_str(body).ok();

        if !(200..300).contains(&status) {
            let code = value
                .as_ref()
                .and_then(|v| v.get("Code"))
                .and_then(Value::as_str)
                .unwrap_or_default();
            let message = value
                .as_ref()
                .and_then(|v| v.get("Message"))
                .and_then(Value::as_str)
                .unwrap_or_default();
            let request_id = value
                .as_ref()
                .and_then(|v| v.get("RequestId"))
                .and_then(Value::as_str)
                .map(str::to_string);
            let mut outcome = ProviderOutcome::failure(
                Self::classify(status, code),
                (!code.is_empty()).then(|| code.to_string()),
                if message.is_empty() {
                    format!("HTTP {status}: {}", common::truncate(body, 300))
                } else {
                    message.to_string()
                },
            );
            outcome.request_id = request_id;
            return outcome;
        }

        let value: Value = match value {
            Some(value) => value,
            None => return ProviderOutcome::success(None, None, "已提交"),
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

        let mut outcome = ProviderOutcome::failure(
            Self::classify(status, code),
            Some(code.to_string()),
            if message.is_empty() {
                common::truncate(body, 300).to_string()
            } else {
                message.to_string()
            },
        );
        outcome.request_id = request_id;
        outcome
    }
}

impl Aliyun {
    /// 错误码 / HTTP 状态 → 失败种类
    ///
    /// - `Throttled`：限流 / 日限额，退避后重投有意义；
    /// - `Permanent`：号码、模板、模板变量等，重投多少次都一样，直接终态；
    /// - `Auth`：AK / 签名 / RAM 权限 / 余额，重投只会刷错误日志，直接终态；
    /// - 其余（含未知码、5xx、网络级错误）按可重试处理。
    fn classify(status: u16, code: &str) -> FailureKind {
        match code {
            "isv.BUSINESS_LIMIT_CONTROL" | "isv.DAY_LIMIT_CONTROL" => FailureKind::Throttled,
            "isv.MOBILE_NUMBER_ILLEGAL"
            | "isv.MOBILE_NUMBER_BLACKLIST"
            | "isv.MOBILE_COUNT_OVER_LIMIT"
            | "isv.SMS_TEMPLATE_ILLEGAL"
            | "isv.SMS_SIGNATURE_ILLEGAL"
            | "isv.TEMPLATE_MISSING_PARAMETERS"
            | "isv.INVALID_JSON_PARAM"
            | "isv.PARAM_LENGTH_LIMIT"
            | "isv.PARAM_NOT_SUPPORT_URL"
            | "isv.OUT_OF_SERVICE" => FailureKind::Permanent,
            "isv.AMOUNT_NOT_ENOUGH"
            | "isv.ACCOUNT_NOT_EXISTS"
            | "InvalidAccessKeyId.NotFound"
            | "InvalidAccessKeyId.Inactive"
            | "SignatureDoesNotMatch"
            | "Forbidden.RAM"
            | "NoPermission" => FailureKind::Auth,
            _ => {
                if status == 401 || status == 403 {
                    FailureKind::Auth
                } else if (400..500).contains(&status) {
                    // 4xx 说明请求本身被平台拒绝（参数 / 路径 / 方法），重投不会变好
                    FailureKind::Permanent
                } else {
                    FailureKind::Retryable
                }
            }
        }
    }
}

/// 选择模板编号：结束通知（恢复 / 巡检终止）走 `endTemplateCode`（未配置时沿用主模板）。
///
/// 报警中心结束报警时由 `close_notice` 统一在标题末尾追加「（已恢复）」或
/// 「（巡检终止）」，触发通知没有这个后缀。触发短信模板通常带「请及时处理」，
/// 套到恢复/终止通知上语义不对，所以渠道可单配一条结束通知模板。
fn select_template_code(env: &SmsEnvelope, task: &DeliveryMsg) -> String {
    let end_code = env.str("endTemplateCode");
    let is_end = task.title.ends_with("（已恢复）") || task.title.ends_with("（巡检终止）");
    if is_end && !end_code.is_empty() {
        end_code
    } else {
        env.str("templateCode")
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

    #[test]
    fn forbidden_http_403_keeps_code_and_request_id() {
        // 真实线上响应形态：RAM 子账号无 dysms:SendSms 权限时回的 HTTP 403
        let outcome = Aliyun.parse(
            &envelope(),
            403,
            r#"{"Code":"Forbidden.RAM","Message":"User not authorized to operate on the specified resource.","RequestId":"req-403","AccessDeniedDetail":{"AuthAction":"dysms:SendSms","NoPermissionType":"ImplicitDeny"}}"#,
        );
        assert!(!outcome.ok);
        assert_eq!(outcome.kind, FailureKind::Auth);
        assert_eq!(outcome.error_code.as_deref(), Some("Forbidden.RAM"));
        assert_eq!(outcome.request_id.as_deref(), Some("req-403"));
        assert_eq!(
            outcome.message,
            "User not authorized to operate on the specified resource."
        );
    }

    #[test]
    fn http_403_without_json_body_falls_back_to_status() {
        let outcome = Aliyun.parse(&envelope(), 403, "Forbidden");
        assert_eq!(outcome.kind, FailureKind::Auth);
        assert!(outcome.error_code.is_none());
        assert!(outcome.message.contains("HTTP 403"));
    }

    #[test]
    fn template_missing_parameters_is_permanent() {
        let outcome = Aliyun.parse(
            &envelope(),
            200,
            r#"{"Code":"isv.TEMPLATE_MISSING_PARAMETERS","Message":"模板变量缺少对应参数值","RequestId":"req-t"}"#,
        );
        assert_eq!(outcome.kind, FailureKind::Permanent);
        assert_eq!(outcome.request_id.as_deref(), Some("req-t"));
    }

    #[test]
    fn unknown_4xx_is_permanent_and_5xx_is_retryable() {
        let bad_request = Aliyun.parse(&envelope(), 400, r#"{"Code":"InvalidParameter"}"#);
        assert_eq!(bad_request.kind, FailureKind::Permanent);
        let server_error = Aliyun.parse(&envelope(), 502, "Bad Gateway");
        assert_eq!(server_error.kind, FailureKind::Retryable);
    }

    fn task_with_title(title: &str) -> DeliveryMsg {
        DeliveryMsg {
            persisted: true,
            delivery_id: None,
            delivery_target_id: None,
            delivery_channel_id: None,
            event_code: "dcc.check.1".to_string(),
            message_id: 6,
            event_source_id: 3,
            message_category_id: 1,
            business_id: None,
            business_trigger_ms: None,
            first_trigger_ms: None,
            first_receive_ms: None,
            title: title.to_string(),
            content: "一号氯压机（XI_C501_PV）已恢复正常".to_string(),
            ext: None,
            create_ms: 1_795_000_000_000,
            simulated: false,
            redeliver: false,
            target_category_code: "user".to_string(),
            target_category_id: 1,
            target_id: "1".to_string(),
            channel_id: 5,
            channel_type: "sms".to_string(),
            address: Some("13800000000".to_string()),
        }
    }

    fn envelope_with_end_template() -> SmsEnvelope {
        let raw = json!({
            "provider": "aliyun",
            "accessKeyId": "ak",
            "accessKeySecret": "secret",
            "signName": "【XX】",
            "templateCode": "SMS_1",
            "endTemplateCode": "SMS_END"
        });
        SmsEnvelope::parse(&raw.to_string()).expect("配置解析失败")
    }

    #[test]
    fn trigger_uses_main_template_and_end_uses_end_template() {
        let env = envelope_with_end_template();
        let trigger = Aliyun
            .build(&env, &task_with_title("设备停机警告"), "13800000000")
            .expect("触发器模板组装失败");
        assert!(trigger.url.contains("TemplateCode=SMS_1&"));
        let recovered = Aliyun
            .build(&env, &task_with_title("设备停机警告（已恢复）"), "13800000000")
            .expect("恢复模板组装失败");
        assert!(recovered.url.contains("TemplateCode=SMS_END&"));
        let stopped = Aliyun
            .build(&env, &task_with_title("设备检查执行失败（巡检终止）"), "13800000000")
            .expect("终止模板组装失败");
        assert!(stopped.url.contains("TemplateCode=SMS_END&"));
    }

    #[test]
    fn end_notice_falls_back_to_main_template_when_end_template_absent() {
        let env = envelope();
        let recovered = Aliyun
            .build(&env, &task_with_title("设备停机警告（已恢复）"), "13800000000")
            .expect("恢复模板组装失败");
        assert!(recovered.url.contains("TemplateCode=SMS_1&"));
    }
}
