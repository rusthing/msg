use robotech::macros::dic;
use strum::{AsRefStr, Display, EnumString};

/// 被投递渠道 VO 用作字段，所以必须声明 `default`。
#[dic(default = Delivering)]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, AsRefStr, Display, EnumString)]
#[strum(serialize_all = "kebab-case")]
pub enum DeliverChannelStatus {
    /// 投递中
    Delivering = 0,
    /// 投递成功
    Success = 1,
    /// 投递失败
    Failed = 2,
    /// 已抑制（超出单事件渠道投递上限，未组任务、未发送）
    Suppressed = 3,
}
