use crate::dto::*;
use crate::vo::{MsgEventGroupExVo, MsgEventGroupVo};
use robotech::macros::feign;
use robotech::micro_svc::FeignApiClient;

#[feign]
pub struct MsgEventGroupApiClient {
    client: FeignApiClient,
}

impl MsgEventGroupApiClient {
    pub fn new(client: FeignApiClient) -> Self {
        Self { client }
    }
}
