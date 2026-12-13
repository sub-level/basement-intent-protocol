use anchor_lang::prelude::*;

use crate::attester_rotation::apply_pending_attester;
use crate::constants::{PENDING_ATTESTER_SEED, PROTOCOL_CONFIG_SEED};
use crate::state::{AttesterRotationAppliedV0, PendingAttesterV0, ProtocolConfigV0};

/// Step 2 of a time-locked attester rotation. Permissionless once `pending_attester.eta` has
/// passed: sets `protocol_config.attester` and returns the `PendingAttesterV0` rent to the current
/// authority (the proposer, unless the authority was transferred since).
#[derive(Accounts)]
pub struct ApplyAttesterV0<'info> {
    pub caller: Signer<'info>,

    /// CHECK: Receives the closed `PendingAttesterV0` rent; verified against the current
    /// `protocol_config.authority`.
    #[account(mut, address = protocol_config.authority)]
    pub authority: UncheckedAccount<'info>,

    #[account(
        mut,
        seeds = [PROTOCOL_CONFIG_SEED],
        bump = protocol_config.bump,
    )]
    pub protocol_config: Account<'info, ProtocolConfigV0>,

    /// The seeds bind this PDA to `protocol_config`.
    #[account(
        mut,
        close = authority,
        seeds = [PENDING_ATTESTER_SEED, protocol_config.key().as_ref()],
        bump = pending_attester.bump,
    )]
    pub pending_attester: Account<'info, PendingAttesterV0>,
}

pub fn handler(ctx: Context<ApplyAttesterV0>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let new_attester = ctx.accounts.pending_attester.new_attester;
    let previous_attester = apply_pending_attester(
        &mut ctx.accounts.protocol_config,
        &ctx.accounts.pending_attester,
        now,
    )?;

    emit!(AttesterRotationAppliedV0 {
        protocol_config: ctx.accounts.protocol_config.key(),
        caller: ctx.accounts.caller.key(),
        previous_attester,
        new_attester,
    });
    msg!("attester rotated");
    Ok(())
}
