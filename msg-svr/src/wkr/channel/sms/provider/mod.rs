//! # 短信平台驱动
//!
//! 每个平台实现一个 [`SmsProvider`]：签名、报文组装、成功判定、错误分类都收敛在
//! 驱动内部；发送器只做配置加载、频控、HTTP 发送、结果回填，不感知平台差异。
//!
//! 新增平台：在 `msg-api` 的 [`SmsProvider`] 枚举加编码 → 实现本目录下一个驱动 →
//! 在 [`provider_for`] 登记。

pub mod aliyun;
pub mod generic;
pub mod huawei;
pub mod tencent;
pub mod volcengine;
pub mod yunpian;

use super::options::SmsEnvelope;
use crate::wkr::channel::FailureKind;
use msg_api::cst::SmsProvider as SmsProviderCode;
use msg_api::msg::DeliveryMsg;
use reqwest::Method;

/// # 组好的平台请求
pub struct ProviderRequest {
    pub method: Method,
    pub url: String,
    pub headers: Vec<(String, String)>,
    /// 已序列化的报文（JSON 或 form-urlencoded）
    pub body: String,
    pub content_type: String,
}

/// # 平台响应解析结论（单条号码）
#[derive(Debug, Clone)]
pub struct ProviderOutcome {
    pub ok: bool,
    pub kind: FailureKind,
    /// 平台流水号（BizId / SerialNo / smsMsgId / MessageId）
    pub provider_msg_id: Option<String>,
    /// 平台请求 ID（RequestId，对账用）
    pub request_id: Option<String>,
    /// 平台返回错误码（成功时为空）
    pub error_code: Option<String>,
    /// 截断后的详情（成功 / 失败原因）
    pub message: String,
}

impl ProviderOutcome {
    /// 成功结论
    pub fn success(
        provider_msg_id: Option<String>,
        request_id: Option<String>,
        message: impl Into<String>,
    ) -> Self {
        Self {
            ok: true,
            kind: FailureKind::Retryable,
            provider_msg_id,
            request_id,
            error_code: None,
            message: message.into(),
        }
    }

    /// 失败结论
    pub fn failure(
        kind: FailureKind,
        error_code: Option<String>,
        message: impl Into<String>,
    ) -> Self {
        Self {
            ok: false,
            kind,
            provider_msg_id: None,
            request_id: None,
            error_code,
            message: message.into(),
        }
    }
}

/// 组请求阶段错误：配置缺失 / 报文不合法，按永久失败处理
#[derive(Debug)]
pub struct SmsBuildError(pub String);

impl std::fmt::Display for SmsBuildError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for SmsBuildError {}

/// # 平台驱动接口
pub trait SmsProvider: Send + Sync {
    /// 渠道保存 / 加载期校验：缺字段、配置非法在这里返回中文错误
    fn validate(&self, env: &SmsEnvelope) -> Result<(), String>;

    /// 组一次请求（单号码）
    fn build(
        &self,
        env: &SmsEnvelope,
        task: &DeliveryMsg,
        mobile: &str,
    ) -> Result<ProviderRequest, SmsBuildError>;

    /// 解析 HTTP 响应；必须把「HTTP 200 但业务失败」也解析成失败结论
    fn parse(&self, env: &SmsEnvelope, status: u16, body: &str) -> ProviderOutcome;
}

/// 按平台编码取驱动
pub fn provider_for(code: SmsProviderCode) -> Box<dyn SmsProvider> {
    match code {
        SmsProviderCode::Aliyun => Box::new(aliyun::Aliyun),
        SmsProviderCode::Generic => Box::new(generic::Generic),
        SmsProviderCode::Huawei => Box::new(huawei::Huawei),
        SmsProviderCode::Tencent => Box::new(tencent::Tencent),
        SmsProviderCode::Volcengine => Box::new(volcengine::Volcengine),
        SmsProviderCode::Yunpian => Box::new(yunpian::Yunpian),
    }
}
