use anchor_lang::prelude::*;

use crate::constants::{
    MAX_ATTESTATION_AGE_LIMIT_SECS, MAX_KEEPER_FEE_BPS, MAX_PROTOCOL_FEE_BPS, PROTOCOL_CONFIG_SEED,
};
use crate::errors::IntentError;
use crate::state::ProtocolConfigV0;

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct UpdateProtocolArgsV0 {
    pub treasury_token_owner: Option<Pubkey>,
    pub attester: Option<Pubkey>,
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
    let config = &mut ctx.accounts.protocol_config;

    if let Some(treasury) = args.treasury_token_owner {
        require_keys_neq!(treasury, Pubkey::default(), IntentError::InvalidPubkey);
        config.treasury_token_owner = treasury;
    }
    if let Some(attester) = args.attester {
        require_keys_neq!(attester, Pubkey::default(), IntentError::InvalidPubkey);
        config.attester = attester;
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

    msg!("protocol updated");
    Ok(())
}
