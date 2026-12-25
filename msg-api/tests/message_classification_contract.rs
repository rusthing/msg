use msg_api::msg::MessageMsg;

#[test]
fn legacy_message_without_classification_fields_deserializes() {
    let message: MessageMsg = serde_json::from_str(
        r#"{
            "eventCode": "legacy.event",
            "title": "旧消息",
            "content": "没有级别和分类字段"
        }"#,
    )
    .expect("旧发布方报文必须保持兼容");

    assert_eq!(message.event_code, "legacy.event");
    assert_eq!(message.level_group_code, None);
    assert_eq!(message.level_code, None);
    assert_eq!(message.level_value, None);
}

#[test]
fn level_snapshot_uses_camel_case_and_round_trips() {
    let message: MessageMsg = serde_json::from_str(
        r#"{
            "eventCode": "alarm.dtw.region",
            "levelGroupCode": "default_alarm_level",
            "levelCode": "default_severe",
            "levelValue": 2,
            "title": "区域报警",
            "content": "内容"
        }"#,
    )
    .expect("新报文应可反序列化");

    assert_eq!(message.level_group_code.as_deref(), Some("default_alarm_level"));
    assert_eq!(message.level_code.as_deref(), Some("default_severe"));
    assert_eq!(message.level_value, Some(2));

    let value = serde_json::to_value(&message).expect("消息应可重新序列化");
    assert_eq!(value["levelGroupCode"], "default_alarm_level");
}
