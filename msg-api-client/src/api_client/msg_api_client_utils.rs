use crate::{
    MsgChannelApiClient, MsgDeliveryApiClient, MsgDeliveryChannelApiClient,
    MsgDeliveryChannelLogApiClient, MsgDeliveryTargetApiClient, MsgEventGroupApiClient,
    MsgEventLevelApiClient, MsgEventLevelGroupApiClient, MsgEventSourceApiClient,
    MsgMessageApiClient, MsgMessageCategoryApiClient, MsgMessageQueueApiClient,
    MsgMessageTargetApiClient, MsgMessageTargetChannelApiClient, MsgTargetCategoryApiClient,
    MsgTargetCategoryChannelApiClient,
};
use robotech::macros::api_client;

#[api_client]
pub struct MsgApiClient {
    pub channel: MsgChannelApiClient,
    pub delivery: MsgDeliveryApiClient,
    pub delivery_channel: MsgDeliveryChannelApiClient,
    pub delivery_channel_log: MsgDeliveryChannelLogApiClient,
    pub delivery_target: MsgDeliveryTargetApiClient,
    pub event_group: MsgEventGroupApiClient,
    pub event_level: MsgEventLevelApiClient,
    pub event_level_group: MsgEventLevelGroupApiClient,
    pub event_source: MsgEventSourceApiClient,
    pub message: MsgMessageApiClient,
    pub message_category: MsgMessageCategoryApiClient,
    pub message_queue: MsgMessageQueueApiClient,
    pub message_target: MsgMessageTargetApiClient,
    pub message_target_channel: MsgMessageTargetChannelApiClient,
    pub target_category: MsgTargetCategoryApiClient,
    pub target_category_channel: MsgTargetCategoryChannelApiClient,
}
