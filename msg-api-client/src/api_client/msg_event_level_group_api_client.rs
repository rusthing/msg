use crate::dto::*;
use crate::vo::{MsgEventLevelGroupExVo, MsgEventLevelGroupVo};
use robotech::macros::feign;
use robotech::micro_svc::FeignApiClient;

#[feign]
pub struct MsgEventLevelGroupApiClient {
    client: FeignApiClient,
}

impl MsgEventLevelGroupApiClient {
    pub fn new(client: FeignApiClient) -> Self {
        Self { client }
    }
}
