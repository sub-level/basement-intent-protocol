use anchor_lang::prelude::*;

use crate::attester_rotation::{attester_rotation_eta, require_valid_attester};
use crate::constants::{PENDING_ATTESTER_SEED, PROTOCOL_CONFIG_SEED};
use crate::errors::IntentError;
use crate::state::{AttesterRotationProposedV0, PendingAttesterV0, ProtocolConfigV0};

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct ProposeAttesterArgsV0 {
    pub new_attester: Pubkey,
}

/// Step 1 of a time-locked attester rotation. Only the authority can propose; it pays the
/// `PendingAttesterV0` rent and gets it back on apply or cancel. The rotation can be applied
/// `ATTESTER_ROTATION_DELAY_SECS` later. One rotation can be pending at a time: to change the
/// proposed key, cancel first (`init` fails while the PDA exists).
#[derive(Accounts)]
pub struct ProposeAttesterV0<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,

    #[account(
        seeds = [PROTOCOL_CONFIG_SEED],
        bump = protocol_config.bump,
        has_one = authority @ IntentError::UnauthorizedAuthority,
    )]
    pub protocol_config: Account<'info, ProtocolConfigV0>,

    #[account(
        init,
        payer = authority,
        space = 8 + PendingAttesterV0::INIT_SPACE,
        seeds = [PENDING_ATTESTER_SEED, protocol_config.key().as_ref()],
        bump,
    )]
    pub pending_attester: Account<'info, PendingAttesterV0>,

    pub system_program: Program<'info, System>,
}

pub fn handler(ctx: Context<ProposeAttesterV0>, args: ProposeAttesterArgsV0) -> Result<()> {
    require_valid_attester(&args.new_attester, &ctx.accounts.protocol_config.authority)?;
    let eta = attester_rotation_eta(Clock::get()?.unix_timestamp)?;

    ctx.accounts.pending_attester.set_inner(PendingAttesterV0 {
        config: ctx.accounts.protocol_config.key(),
        new_attester: args.new_attester,
        eta,
        bump: ctx.bumps.pending_attester,
        _reserved: [0u8; 32],
    });

    emit!(AttesterRotationProposedV0 {
        protocol_config: ctx.accounts.protocol_config.key(),
        authority: ctx.accounts.authority.key(),
        current_attester: ctx.accounts.protocol_config.attester,
        new_attester: args.new_attester,
        eta,
    });
    msg!("attester rotation proposed");
    Ok(())
}
