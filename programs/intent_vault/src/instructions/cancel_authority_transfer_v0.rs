use anchor_lang::prelude::*;

use crate::constants::{PENDING_AUTHORITY_SEED, PROTOCOL_CONFIG_SEED};
use crate::errors::IntentError;
use crate::state::{AuthorityTransferCancelledV0, PendingAuthorityV0, ProtocolConfigV0};

/// The current authority withdraws a pending transfer and gets the `PendingAuthorityV0` rent back.
#[derive(Accounts)]
pub struct CancelAuthorityTransferV0<'info> {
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
        seeds = [PENDING_AUTHORITY_SEED, protocol_config.key().as_ref()],
        bump = pending_authority.bump,
    )]
    pub pending_authority: Account<'info, PendingAuthorityV0>,
}

pub fn handler(ctx: Context<CancelAuthorityTransferV0>) -> Result<()> {
    emit!(AuthorityTransferCancelledV0 {
        protocol_config: ctx.accounts.protocol_config.key(),
        authority: ctx.accounts.authority.key(),
        cancelled_new_authority: ctx.accounts.pending_authority.new_authority,
    });
    msg!("authority transfer cancelled");
    Ok(())
}
