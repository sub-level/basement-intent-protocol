use anchor_lang::prelude::*;

use crate::constants::{
    MAX_ATTESTATION_AGE_LIMIT_SECS, MAX_KEEPER_FEE_BPS, MAX_PROTOCOL_FEE_BPS, PROTOCOL_CONFIG_SEED,
};
use crate::errors::IntentError;
use crate::state::{ProtocolConfigUpdatedV0, ProtocolConfigV0};

/// `None` leaves a field unchanged. The attester is not here: it rotates only through the
/// time-locked `propose_attester_v0` / `apply_attester_v0`. Pausing stays instant.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct UpdateProtocolArgsV0 {
    pub treasury_token_owner: Option<Pubkey>,
    pub protocol_fee_bps: Option<u16>,
    pub keeper_fee_bps: Option<u16>,
    pub max_attestation_age_secs: Option<i64>,
    pub paused: Option<bool>,
}

#[derive(Accounts)]
pub struct UpdateProtocolV0<'info> {
    pub authority: Signer<'info>,

    #[account(
        mut,
        seeds = [PROTOCOL_CONFIG_SEED],
        bump = protocol_config.bump,
        has_one = authority @ IntentError::UnauthorizedAuthority,
    )]
    pub protocol_config: Account<'info, ProtocolConfigV0>,
}

pub fn handler(ctx: Context<UpdateProtocolV0>, args: UpdateProtocolArgsV0) -> Result<()> {
    let protocol_config = ctx.accounts.protocol_config.key();
    let config = &mut ctx.accounts.protocol_config;
    let previous_treasury_token_owner = config.treasury_token_owner;
    let previous_protocol_fee_bps = config.protocol_fee_bps;
    let previous_keeper_fee_bps = config.keeper_fee_bps;
    let previous_max_attestation_age_secs = config.max_attestation_age_secs;
    let previous_paused = config.paused;

    if let Some(treasury) = args.treasury_token_owner {
        require_keys_neq!(treasury, Pubkey::default(), IntentError::InvalidPubkey);
        config.treasury_token_owner = treasury;
    }
    if let Some(fee_bps) = args.protocol_fee_bps {
        require_gte!(MAX_PROTOCOL_FEE_BPS, fee_bps, IntentError::FeeTooHigh);
        config.protocol_fee_bps = fee_bps;
    }
    if let Some(fee_bps) = args.keeper_fee_bps {
        require_gte!(MAX_KEEPER_FEE_BPS, fee_bps, IntentError::FeeTooHigh);
        config.keeper_fee_bps = fee_bps;
    }
    if let Some(max_age) = args.max_attestation_age_secs {
        require_gt!(max_age, 0, IntentError::InvalidAttestationAge);
        require_gte!(
            MAX_ATTESTATION_AGE_LIMIT_SECS,
            max_age,
            IntentError::InvalidAttestationAge
        );
        config.max_attestation_age_secs = max_age;
    }
    if let Some(paused) = args.paused {
        config.paused = paused;
    }

    emit!(ProtocolConfigUpdatedV0 {
        protocol_config,
        authority: config.authority,
        previous_treasury_token_owner,
        treasury_token_owner: config.treasury_token_owner,
        previous_protocol_fee_bps,
        protocol_fee_bps: config.protocol_fee_bps,
        previous_keeper_fee_bps,
        keeper_fee_bps: config.keeper_fee_bps,
        previous_max_attestation_age_secs,
        max_attestation_age_secs: config.max_attestation_age_secs,
        previous_paused,
        paused: config.paused,
    });
    msg!("protocol updated");
    Ok(())
}
