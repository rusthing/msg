//! # 本地频控（进程内，尽力而为）
//!
//! - 渠道级 QPS 令牌桶：超出平台侧限流之前先在本地挡住一批；
//! - 单号码日上限：避免误配置把同一个号码刷爆。
//!
//! 多副本之间不共享计数，这里只是第一道缓冲；平台侧限流码仍会由 provider 解析成
//! [`FailureKind::Throttled`] 退回队列重投。

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

/// 频控结论
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Limit {
    Ok,
    Throttled,
}

struct ChannelBucket {
    last: Instant,
    tokens: f64,
}

struct MobileCount {
    day: u64,
    count: u32,
}

static BUCKETS: OnceLock<Mutex<HashMap<u64, ChannelBucket>>> = OnceLock::new();
static MOBILES: OnceLock<Mutex<HashMap<(u64, String), MobileCount>>> = OnceLock::new();

/// 检查本次发送是否放行
///
/// - `qps` 为 0 不做渠道限流；
/// - `daily_per_mobile` 为 0 不做号码日上限。
pub fn check(channel_id: u64, mobile: &str, qps: u32, daily_per_mobile: u32) -> Limit {
    if qps > 0 {
        let map = BUCKETS.get_or_init(|| Mutex::new(HashMap::new()));
        let mut guard = map.lock().unwrap();
        let now = Instant::now();
        let capacity = qps as f64;
        let bucket = guard.entry(channel_id).or_insert(ChannelBucket {
            last: now,
            tokens: capacity,
        });
        let elapsed = now.duration_since(bucket.last).as_secs_f64();
        bucket.tokens = (bucket.tokens + elapsed * capacity).min(capacity);
        bucket.last = now;
        if bucket.tokens < 1.0 {
            return Limit::Throttled;
        }
        bucket.tokens -= 1.0;
    }

    if daily_per_mobile > 0 {
        let map = MOBILES.get_or_init(|| Mutex::new(HashMap::new()));
        let mut guard = map.lock().unwrap();
        let day = today_days();
        let key = (channel_id, mobile.to_string());
        let entry = guard.entry(key).or_insert(MobileCount { day, count: 0 });
        if entry.day != day {
            entry.day = day;
            entry.count = 0;
        }
        if entry.count >= daily_per_mobile {
            return Limit::Throttled;
        }
        entry.count += 1;

        // 号码计数只增不删：跨天清一次旧条目，避免长期跑下来内存无限涨
        if guard.len() > 10_000 {
            guard.retain(|_, count| count.day == day);
        }
    }

    Limit::Ok
}

fn today_days() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs() / 86_400)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unlimited_passes() {
        assert_eq!(check(1, "13800000000", 0, 0), Limit::Ok);
    }

    #[test]
    fn daily_limit_blocks_after_cap() {
        let channel = 900_001;
        let mobile = "13800000001";
        for _ in 0..3 {
            assert_eq!(check(channel, mobile, 0, 3), Limit::Ok);
        }
        assert_eq!(check(channel, mobile, 0, 3), Limit::Throttled);
    }
}
