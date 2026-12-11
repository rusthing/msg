use crate::dto::*;
use crate::vo::{MsgEventLevelExVo, MsgEventLevelVo};
use robotech::macros::feign;
use robotech::micro_svc::FeignApiClient;

#[feign]
pub struct MsgEventLevelApiClient {
    client: FeignApiClient,
}

impl MsgEventLevelApiClient {
    pub fn new(client: FeignApiClient) -> Self {
        Self { client }
    }
}
