use anchor_lang::prelude::*;

pub mod asset;
pub mod attester_rotation;
pub mod constants;
pub mod delegation;
pub mod errors;
pub mod instructions;
pub mod oracle;
pub mod state;

use instructions::*;
use state::MarketAttestationV1;

// Program ids. Signatures bind the program id, not the cluster, so mainnet has its own id (and its
// own attester key). Default build = devnet; `--features mainnet` = mainnet (scripts/build-program.sh).
// The mainnet program keypair is kept out of git (docs/runbooks/mainnet-launch.md).
#[cfg(feature = "mainnet")]
declare_id!("Ec4DivaDiwGGTtnvkivTVswknNaGuuGC7dnhturQYrWZ");
#[cfg(not(feature = "mainnet"))]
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

    pub fn record_tick_v1(
        ctx: Context<RecordTickV1>,
        attestation: MarketAttestationV1,
    ) -> Result<()> {
        instructions::record_tick_v1::handler(ctx, attestation)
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

    pub fn refund_expired_intent_v0(ctx: Context<RefundExpiredIntentV0>) -> Result<()> {
        instructions::refund_expired_intent_v0::handler(ctx)
    }

    pub fn create_delegated_intent_v0(
        ctx: Context<CreateDelegatedIntentV0>,
        args: CreateIntentArgsV0,
    ) -> Result<()> {
        instructions::create_delegated_intent_v0::handler(ctx, args)
    }

    pub fn execute_delegated_intent_v0(
        ctx: Context<ExecuteDelegatedIntentV0>,
        args: ExecuteIntentArgsV0,
    ) -> Result<()> {
        instructions::execute_delegated_intent_v0::handler(ctx, args)
    }

    pub fn revoke_delegated_intent_v0(ctx: Context<RevokeDelegatedIntentV0>) -> Result<()> {
        instructions::revoke_delegated_intent_v0::handler(ctx)
    }

    pub fn expire_delegated_intent_v0(ctx: Context<ExpireDelegatedIntentV0>) -> Result<()> {
        instructions::expire_delegated_intent_v0::handler(ctx)
    }

    pub fn propose_authority_v0(
        ctx: Context<ProposeAuthorityV0>,
        args: ProposeAuthorityArgsV0,
    ) -> Result<()> {
        instructions::propose_authority_v0::handler(ctx, args)
    }

    pub fn accept_authority_v0(ctx: Context<AcceptAuthorityV0>) -> Result<()> {
        instructions::accept_authority_v0::handler(ctx)
    }

    pub fn cancel_authority_transfer_v0(ctx: Context<CancelAuthorityTransferV0>) -> Result<()> {
        instructions::cancel_authority_transfer_v0::handler(ctx)
    }

    pub fn propose_attester_v0(
        ctx: Context<ProposeAttesterV0>,
        args: ProposeAttesterArgsV0,
    ) -> Result<()> {
        instructions::propose_attester_v0::handler(ctx, args)
    }

    pub fn apply_attester_v0(ctx: Context<ApplyAttesterV0>) -> Result<()> {
        instructions::apply_attester_v0::handler(ctx)
    }

    pub fn cancel_attester_v0(ctx: Context<CancelAttesterV0>) -> Result<()> {
        instructions::cancel_attester_v0::handler(ctx)
    }
}
