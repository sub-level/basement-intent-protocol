use anchor_lang::prelude::*;

pub mod asset;
pub mod constants;
pub mod errors;
pub mod instructions;
pub mod oracle;
pub mod state;

use instructions::*;
use state::MarketAttestationV0;

declare_id!("7zhLiCJDxkFLab2X4sRovEBRhDMnSMU5EYG81aD6e1UQ");

#[program]
pub mod intent_vault {
    use super::*;

    pub fn initialize_protocol_v0(
        ctx: Context<InitializeProtocolV0>,
        args: InitializeProtocolArgsV0,
    ) -> Result<()> {
        instructions::initialize_protocol_v0::handler(ctx, args)
    }

    pub fn update_protocol_v0(
        ctx: Context<UpdateProtocolV0>,
        args: UpdateProtocolArgsV0,
    ) -> Result<()> {
        instructions::update_protocol_v0::handler(ctx, args)
    }

    pub fn create_intent_v0(ctx: Context<CreateIntentV0>, args: CreateIntentArgsV0) -> Result<()> {
        instructions::create_intent_v0::handler(ctx, args)
    }

    pub fn record_tick_v0(
        ctx: Context<RecordTickV0>,
        attestation: MarketAttestationV0,
    ) -> Result<()> {
        instructions::record_tick_v0::handler(ctx, attestation)
    }

    pub fn execute_intent_v0(
        ctx: Context<ExecuteIntentV0>,
        args: ExecuteIntentArgsV0,
    ) -> Result<()> {
        instructions::execute_intent_v0::handler(ctx, args)
    }

    pub fn revoke_intent_v0(ctx: Context<RevokeIntentV0>) -> Result<()> {
        instructions::revoke_intent_v0::handler(ctx)
    }
}
