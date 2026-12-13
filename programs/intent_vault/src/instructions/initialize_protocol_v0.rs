use anchor_lang::prelude::*;

use crate::constants::{
    MAX_ATTESTATION_AGE_LIMIT_SECS, MAX_KEEPER_FEE_BPS, MAX_PROTOCOL_FEE_BPS, PROTOCOL_CONFIG_SEED,
};
use crate::errors::IntentError;
use crate::program::IntentVault;
use crate::state::ProtocolConfigV0;

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct InitializeProtocolArgsV0 {
    pub treasury_token_owner: Pubkey,
    pub attester: Pubkey,
    pub protocol_fee_bps: u16,
    pub keeper_fee_bps: u16,
    pub max_attestation_age_secs: i64,
}

/// Only the program's upgrade authority can create `ProtocolConfigV0`, so nobody can front-run the
/// deployer between deploy and initialize and install their own attester.
#[derive(Accounts)]
pub struct InitializeProtocolV0<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,

    #[account(
        init,
        payer = authority,
        space = 8 + ProtocolConfigV0::INIT_SPACE,
        seeds = [PROTOCOL_CONFIG_SEED],
        bump,
    )]
    pub protocol_config: Account<'info, ProtocolConfigV0>,

    #[account(constraint = program.programdata_address()? == Some(program_data.key()))]
    pub program: Program<'info, IntentVault>,

    #[account(
        constraint = program_data.upgrade_authority_address == Some(authority.key())
            @ IntentError::UnauthorizedInitializer
    )]
    pub program_data: Account<'info, ProgramData>,

    pub system_program: Program<'info, System>,
}

pub fn handler(ctx: Context<InitializeProtocolV0>, args: InitializeProtocolArgsV0) -> Result<()> {
    require_keys_neq!(
        args.treasury_token_owner,
        Pubkey::default(),
        IntentError::InvalidPubkey
    );
    require_keys_neq!(args.attester, Pubkey::default(), IntentError::InvalidPubkey);
    require_gte!(
        MAX_PROTOCOL_FEE_BPS,
        args.protocol_fee_bps,
        IntentError::FeeTooHigh
    );
    require_gte!(
        MAX_KEEPER_FEE_BPS,
        args.keeper_fee_bps,
        IntentError::FeeTooHigh
    );
    require_gt!(
        args.max_attestation_age_secs,
        0,
        IntentError::InvalidAttestationAge
    );
    require_gte!(
        MAX_ATTESTATION_AGE_LIMIT_SECS,
        args.max_attestation_age_secs,
        IntentError::InvalidAttestationAge
    );

    ctx.accounts.protocol_config.set_inner(ProtocolConfigV0 {
        authority: ctx.accounts.authority.key(),
        treasury_token_owner: args.treasury_token_owner,
        attester: args.attester,
        protocol_fee_bps: args.protocol_fee_bps,
        keeper_fee_bps: args.keeper_fee_bps,
        max_attestation_age_secs: args.max_attestation_age_secs,
        paused: false,
        bump: ctx.bumps.protocol_config,
    });

    msg!("protocol initialized");
    Ok(())
}
