use anchor_lang::prelude::*;

use crate::constants::{PENDING_AUTHORITY_SEED, PROTOCOL_CONFIG_SEED};
use crate::errors::IntentError;
use crate::state::{PendingAuthorityV0, ProtocolAuthorityTransferredV0, ProtocolConfigV0};

/// Step 2 of 2 of an authority transfer: the proposed key signs, becomes `protocol_config.authority`,
/// and the `PendingAuthorityV0` rent goes back to the previous authority (who paid it on propose).
#[derive(Accounts)]
pub struct AcceptAuthorityV0<'info> {
    pub new_authority: Signer<'info>,

    /// CHECK: Receives the closed `PendingAuthorityV0` rent; verified against the current
    /// `protocol_config.authority`, which proposed (and paid for) the transfer.
    #[account(mut, address = protocol_config.authority)]
    pub previous_authority: UncheckedAccount<'info>,

    #[account(
        mut,
        seeds = [PROTOCOL_CONFIG_SEED],
        bump = protocol_config.bump,
    )]
    pub protocol_config: Account<'info, ProtocolConfigV0>,

    #[account(
        mut,
        close = previous_authority,
        seeds = [PENDING_AUTHORITY_SEED, protocol_config.key().as_ref()],
        bump = pending_authority.bump,
        has_one = new_authority @ IntentError::UnauthorizedPendingAuthority,
        constraint = pending_authority.config == protocol_config.key() @ IntentError::InvalidPubkey,
    )]
    pub pending_authority: Account<'info, PendingAuthorityV0>,
}

pub fn handler(ctx: Context<AcceptAuthorityV0>) -> Result<()> {
    let previous_authority = ctx.accounts.protocol_config.authority;
    let new_authority = ctx.accounts.new_authority.key();
    ctx.accounts.protocol_config.authority = new_authority;

    emit!(ProtocolAuthorityTransferredV0 {
        protocol_config: ctx.accounts.protocol_config.key(),
        previous_authority,
        new_authority,
    });
    msg!("authority transferred");
    Ok(())
}
