//! # 短信渠道发送器
//!
//! 渠道类型仍是 `sms`，平台差异由 [`options::SmsEnvelope::provider`] 声明，驱动在
//! [`provider`] 目录下。发送器只做：取渠道配置 → 校验 → 本地频控 → 组请求 →
//! HTTP 发送 → 解析结论 → 回填平台痕迹。
//!
//! ## options 结构
//!
//! 公共字段见 [`options`]；各平台专属字段（AK/SK、签名、模板编号等）由对应
//! provider 自取，见 `provider/<平台>.rs` 顶部注释。
//!
//! ## 失败语义
//!
//! 失败带 [`FailureKind`]：瞬时错误 / 限流交回队列重投，永久失败 / 鉴权失败不再
//! 重投（见 [`SendOutcome::is_final`]）。

pub(crate) mod common;
mod options;
mod provider;
mod rate;
mod sign;

pub(crate) use options::SmsEnvelope;
pub(crate) use provider::provider_for;

use super::{ChannelSender, FailureKind, ProviderTrace, SendOutcome};
use crate::cache::get_message_cache;
use async_trait::async_trait;
use msg_api::cst::ChannelCode;
use msg_api::msg::DeliveryMsg;
use provider::SmsBuildError;
use reqwest::header::CONTENT_TYPE;
use std::sync::OnceLock;
use std::time::Duration;
use tracing::{debug, error, warn};

/// 短信渠道发送器
pub struct SmsSender;

#[async_trait]
impl ChannelSender for SmsSender {
    fn channel(&self) -> ChannelCode {
        ChannelCode::Sms
    }

    async fn send(&self, task: &DeliveryMsg) -> SendOutcome {
        let Some(raw_address) = task
            .address
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
        else {
            return failed(
                "短信渠道缺少收件手机号（msg_delivery_channel.address 为空）",
                FailureKind::Permanent,
                None,
            );
        };
        let mobile = common::normalize_mobile(raw_address);

        let Some(options_raw) = channel_options_by_id(task.channel_id) else {
            warn!(
                "消息缓存里找不到短信渠道配置: channel_id={}, event_code={}",
                task.channel_id, task.event_code
            );
            return failed(
                "渠道配置缺失（缓存未找到该渠道）",
                FailureKind::Permanent,
                None,
            );
        };

        let env = match SmsEnvelope::parse(&options_raw) {
            Ok(env) => env,
            Err(reason) => {
                error!(
                    "短信渠道配置解析失败: channel_id={}, err={reason}",
                    task.channel_id
                );
                return failed(
                    format!("短信渠道配置解析失败: {reason}"),
                    FailureKind::Permanent,
                    None,
                );
            }
        };

        let provider = provider_for(env.provider);
        if let Err(reason) = provider.validate(&env) {
            error!(
                "短信渠道配置不合法: channel_id={}, provider={}, err={reason}",
                task.channel_id, env.provider
            );
            return failed(
                format!("短信渠道配置不合法: {reason}"),
                FailureKind::Permanent,
                None,
            );
        }

        match rate::check(task.channel_id, &mobile, env.qps, env.daily_per_mobile) {
            rate::Limit::Throttled => {
                return failed(
                    "本地频控：超出渠道 QPS 或号码日上限",
                    FailureKind::Throttled,
                    Some(env.provider),
                );
            }
            rate::Limit::Ok => {}
        }

        let request = match provider.build(&env, task, &mobile) {
            Ok(request) => request,
            Err(SmsBuildError(reason)) => {
                return failed(
                    format!("短信报文组装失败: {reason}"),
                    FailureKind::Permanent,
                    Some(env.provider),
                );
            }
        };

        let client = shared_client();
        let mut builder = client
            .request(request.method, &request.url)
            .timeout(Duration::from_millis(env.timeout_ms.max(1_000)))
            .header(CONTENT_TYPE, &request.content_type);
        for (name, value) in &request.headers {
            builder = builder.header(name.as_str(), value.as_str());
        }
        if !request.body.is_empty() {
            builder = builder.body(request.body);
        }

        let response = match builder.send().await {
            Ok(response) => response,
            Err(e) => {
                error!(
                    "短信平台请求失败: mobile={}, event_code={}, err={e}",
                    mask(&mobile),
                    task.event_code
                );
                return failed(
                    format!("短信平台请求失败: {e}"),
                    FailureKind::Retryable,
                    Some(env.provider),
                );
            }
        };
        let status = response.status().as_u16();
        let body = match response.text().await {
            Ok(body) => body,
            Err(e) => {
                return failed(
                    format!("短信平台响应读取失败: {e}"),
                    FailureKind::Retryable,
                    Some(env.provider),
                );
            }
        };

        let outcome = provider.parse(&env, status, &body);
        let trace = ProviderTrace {
            provider_code: Some(env.provider.as_str().to_string()),
            provider_msg_id: outcome.provider_msg_id.clone(),
            provider_error_code: outcome.error_code.clone(),
            provider_request_id: outcome.request_id.clone(),
        };

        if outcome.ok {
            debug!(
                "短信已提交: mobile={}, provider={}, msg_id={:?}",
                mask(&mobile),
                env.provider,
                outcome.provider_msg_id
            );
            SendOutcome::Delivered {
                address: format!("sms:{mobile}"),
                provider_ref: outcome.provider_msg_id,
                trace,
            }
        } else {
            match outcome.kind {
                FailureKind::Auth => error!(
                    "短信平台鉴权/账户失败: mobile={}, provider={}, code={:?}, message={}",
                    mask(&mobile),
                    env.provider,
                    outcome.error_code,
                    outcome.message
                ),
                _ => warn!(
                    "短信平台发送失败: mobile={}, provider={}, code={:?}, kind={:?}, message={}",
                    mask(&mobile),
                    env.provider,
                    outcome.error_code,
                    outcome.kind,
                    outcome.message
                ),
            }
            SendOutcome::Failed {
                reason: outcome.message,
                kind: outcome.kind,
                trace,
            }
        }
    }
}

/// 按渠道 ID 取 options（不再按事件 + 类型取第一条：同类型可以并存多个平台渠道）
fn channel_options_by_id(channel_id: u64) -> Option<String> {
    get_message_cache().values().find_map(|message| {
        message
            .channels
            .iter()
            .find(|channel| channel.id == channel_id)
            .and_then(|channel| channel.options.clone())
    })
}

/// 共享 HTTP 客户端（连接池复用；超时按渠道配置在请求级覆盖）
///
/// 必须带 TLS：阿里云、腾讯云、华为云、火山引擎、云片全部是 HTTPS 接口（只有
/// 内网自定义网关才可能走 http）。根证书用 webpki-roots 编进二进制，与邮件渠道
/// 一致，不依赖宿主机/容器的 CA 存储；ALPN 只声明 http/1.1，和关闭 http2 特性
/// 的构建一致。
fn shared_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        static CRYPTO: OnceLock<()> = OnceLock::new();
        CRYPTO.get_or_init(|| {
            // 框架若已装过 provider，重复安装返回 Err，无害。
            let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
        });

        let mut roots = rustls::RootCertStore::empty();
        roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
        let mut tls = rustls::ClientConfig::builder()
            .with_root_certificates(roots)
            .with_no_client_auth();
        tls.alpn_protocols = vec![b"http/1.1".to_vec()];

        reqwest::Client::builder()
            .use_preconfigured_tls(tls)
            .build()
            .expect("构建短信 HTTP 客户端失败")
    })
}

/// 手机号脱敏：留前 3 后 4，中间打码
fn mask(mobile: &str) -> String {
    if mobile.len() <= 7 {
        return mobile.to_string();
    }
    format!("{}****{}", &mobile[..3], &mobile[mobile.len() - 4..])
}

/// 构造失败结论，顺带挂上平台编码
fn failed(
    reason: impl Into<String>,
    kind: FailureKind,
    provider: Option<msg_api::cst::SmsProvider>,
) -> SendOutcome {
    SendOutcome::Failed {
        reason: reason.into(),
        kind,
        trace: ProviderTrace {
            provider_code: provider.map(|provider| provider.as_str().to_string()),
            provider_msg_id: None,
            provider_error_code: None,
            provider_request_id: None,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mask_keeps_head_and_tail() {
        assert_eq!(mask("13800000000"), "138****0000");
        assert_eq!(mask("123"), "123");
    }
}
