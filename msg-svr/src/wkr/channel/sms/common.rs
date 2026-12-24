//! # 各 provider 共用的渲染与归一化

use crate::utils::render_template;
use msg_api::msg::DeliveryMsg;
use serde_json::Value;
use std::collections::HashMap;

/// 模板内置变量：平台模板变量映射与自定义网关正文都从这里取
pub fn builtins(task: &DeliveryMsg) -> HashMap<&'static str, String> {
    let mut map = HashMap::from([
        ("eventCode", task.event_code.clone()),
        ("title", task.title.clone()),
        ("content", task.content.clone()),
    ]);
    if let Some(ext) = task.ext.as_deref() {
        map.insert("ext", ext.to_owned());
    }
    if let Some(ms) = task.first_trigger_ms {
        map.insert("firstTriggerMs", ms.to_string());
    }
    if let Some(ms) = task.business_trigger_ms {
        map.insert("businessTriggerMs", ms.to_string());
    }
    map
}

/// 渲染一段模板（labels / annotations 短信渠道用不上，留空）
pub fn render(task: &DeliveryMsg, template: &str) -> String {
    render_template(template, &builtins(task), &HashMap::new(), &HashMap::new())
}

/// 渲染报文模板，并把网关类报文才用得上的逐条变量并进内置变量：
/// `mobile`（本条号码）、`sign`（短信签名）、`templateId`（模板编号）、
/// `templateParam`（模板变量映射原文）。缺失的变量按渲染器约定保留原占位符。
pub fn render_with(
    task: &DeliveryMsg,
    template: &str,
    extra: &[(&'static str, &str)],
) -> String {
    let mut vars = builtins(task);
    for (key, value) in extra {
        vars.insert(key, (*value).to_string());
    }
    render_template(template, &vars, &HashMap::new(), &HashMap::new())
}

/// 手机号归一化：去掉空格 / 横线 / 括号，保留前导 `+` 与数字
pub fn normalize_mobile(raw: &str) -> String {
    raw.chars()
        .filter(|ch| ch.is_ascii_digit() || *ch == '+')
        .collect()
}

/// 渲染并解析模板变量映射（`templateParam` 是一段 JSON 模板）
///
/// 返回 `Value::Null` 表示渠道没配模板变量；解析不出 JSON 时返回错误，
/// 不把坏报文发给平台。
pub fn template_params(template_param: &str, task: &DeliveryMsg) -> Result<Value, String> {
    let template = template_param.trim();
    if template.is_empty() {
        return Ok(Value::Null);
    }
    let text = render(task, template);
    let value: Value = serde_json::from_str(&text)
        .map_err(|e| format!("模板变量映射不是合法 JSON: {e}（渲染结果: {text}）"))?;
    Ok(value)
}

/// 模板变量按数字键 `1..N` 排序取值，拼成字符串数组（腾讯云 `TemplateParamSet`）
pub fn ordered_params(params: &Value) -> Vec<String> {
    let Some(object) = params.as_object() else {
        return Vec::new();
    };
    let mut keys: Vec<&String> = object.keys().collect();
    keys.sort_by(|a, b| {
        let order = |key: &str| key.parse::<u32>().unwrap_or(u32::MAX);
        order(a).cmp(&order(b)).then(a.cmp(b))
    });
    keys.into_iter()
        .map(|key| match object[key] {
            Value::String(ref text) => text.clone(),
            Value::Null => String::new(),
            ref other => other.to_string(),
        })
        .collect()
}

/// 截断平台回包，避免详情列塞进整页报文
pub fn truncate(text: &str, limit: usize) -> String {
    let mut chars = text.chars();
    let collected: String = chars.by_ref().take(limit).collect();
    if chars.next().is_some() {
        format!("{collected}…")
    } else {
        collected
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_keeps_leading_plus() {
        assert_eq!(normalize_mobile(" +86 138-0000-0000 "), "+8613800000000");
        assert_eq!(normalize_mobile("13800000000"), "13800000000");
    }

    #[test]
    fn ordered_params_sorts_numeric_keys() {
        let params = serde_json::json!({"2":"b","1":"a","3":"c"});
        assert_eq!(ordered_params(&params), vec!["a", "b", "c"]);
    }
}
