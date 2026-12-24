//! # 签名与编码工具（纯函数，单独可测）
//!
//! 各平台签名链不一样，这里只放最底层的原语：百分号编码、HMAC、摘要。
//! 拼接顺序（canonical request / credential scope）留在各 provider 里。

use base64::engine::{general_purpose::STANDARD, Engine};
use hmac::{Hmac, Mac};
use sha1::Sha1;
use sha2::{Digest, Sha256};

type HmacSha1 = Hmac<Sha1>;
type HmacSha256 = Hmac<Sha256>;

/// RFC3986 百分号编码：未保留字符原样，其余按 `%XX` 大写
pub fn percent_encode(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.as_bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*byte as char)
            }
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

/// 按字典序拼 canonical query string（`k1=v1&k2=v2`，键值都做百分号编码）
pub fn canonical_query<K: AsRef<str>, V: AsRef<str>>(params: &[(K, V)]) -> String {
    let mut sorted: Vec<&(K, V)> = params.iter().collect();
    sorted.sort_by(|a, b| {
        a.0.as_ref()
            .cmp(b.0.as_ref())
            .then(a.1.as_ref().cmp(b.1.as_ref()))
    });
    sorted
        .iter()
        .map(|(key, value)| {
            format!(
                "{}={}",
                percent_encode(key.as_ref()),
                percent_encode(value.as_ref())
            )
        })
        .collect::<Vec<_>>()
        .join("&")
}

/// SHA256 摘要，小写十六进制
pub fn sha256_hex(data: &[u8]) -> String {
    let mut digest = Sha256::new();
    digest.update(data);
    hex::encode(digest.finalize())
}

/// SHA256 摘要，Base64（华为 WSSE PasswordDigest）
pub fn sha256_base64(data: &[u8]) -> String {
    let mut digest = Sha256::new();
    digest.update(data);
    STANDARD.encode(digest.finalize())
}

/// HMAC-SHA1，Base64（阿里云 RPC 签名）
pub fn hmac_sha1_base64(key: &[u8], data: &[u8]) -> String {
    let mut mac = HmacSha1::new_from_slice(key).expect("HMAC 接受任意长度密钥");
    mac.update(data);
    STANDARD.encode(mac.finalize().into_bytes())
}

/// HMAC-SHA256，输出原始字节（派生签名密钥用）
pub fn hmac_sha256_bytes(key: &[u8], data: &[u8]) -> Vec<u8> {
    let mut mac = HmacSha256::new_from_slice(key).expect("HMAC 接受任意长度密钥");
    mac.update(data);
    mac.finalize().into_bytes().to_vec()
}

/// HMAC-SHA256，小写十六进制（TC3 / 火山签名）
pub fn hmac_sha256_hex(key: &[u8], data: &[u8]) -> String {
    hex::encode(hmac_sha256_bytes(key, data))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn percent_encode_keeps_unreserved() {
        assert_eq!(percent_encode("abcXYZ09_-~."), "abcXYZ09_-~.");
        assert_eq!(percent_encode("a b"), "a%20b");
        assert_eq!(percent_encode("北京"), "%E5%8C%97%E4%BA%AC");
    }

    #[test]
    fn canonical_query_sorts_and_encodes() {
        let params = vec![
            ("b".to_string(), "2".to_string()),
            ("a".to_string(), "1".to_string()),
        ];
        assert_eq!(canonical_query(&params), "a=1&b=2");
    }

    /// 空串 SHA256 是公开已知值，兜住摘要实现没接反
    #[test]
    fn sha256_of_empty_is_known() {
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
    }
}
