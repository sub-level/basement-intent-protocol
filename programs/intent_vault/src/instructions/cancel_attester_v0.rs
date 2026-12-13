use anchor_lang::prelude::*;

use crate::constants::{PENDING_ATTESTER_SEED, PROTOCOL_CONFIG_SEED};
use crate::errors::IntentError;
use crate::state::{AttesterRotationCancelledV0, PendingAttesterV0, ProtocolConfigV0};

/// The authority withdraws a pending attester rotation (before or after its eta) and gets the
/// `PendingAttesterV0` rent back.
#[derive(Accounts)]
pub struct CancelAttesterV0<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,

    #[account(
        seeds = [PROTOCOL_CONFIG_SEED],
        bump = protocol_config.bump,
        has_one = authority @ IntentError::UnauthorizedAuthority,
    )]
    pub protocol_config: Account<'info, ProtocolConfigV0>,

    #[account(
        mut,
        close = authority,
        seeds = [PENDING_ATTESTER_SEED, protocol_config.key().as_ref()],
        bump = pending_attester.bump,
    )]
    pub pending_attester: Account<'info, PendingAttesterV0>,
}

pub fn handler(ctx: Context<CancelAttesterV0>) -> Result<()> {
    emit!(AttesterRotationCancelledV0 {
        protocol_config: ctx.accounts.protocol_config.key(),
        authority: ctx.accounts.authority.key(),
        cancelled_new_attester: ctx.accounts.pending_attester.new_attester,
    });
    msg!("attester rotation cancelled");
    Ok(())
}
