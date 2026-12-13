use anchor_lang::prelude::*;

use crate::constants::{FUNDING_MODE_DELEGATED, INTENT_SEED, SPENDER_SEED};
use crate::delegation::release_reservation;
use crate::errors::IntentError;
use crate::state::{
    DelegatedIntentExpiredV0, IntentStatus, IntentV0, OwnerSpenderUpdatedV0, OwnerSpenderV0,
};

/// Permissionless: once an Armed delegated intent has expired, anyone can close it (rent to the
/// owner) and remove its `max_spend_amount` from the owner's `reserved_total`. It works while the
/// protocol is paused. The caller only pays the transaction fee and receives nothing.
///
/// Without the owner's signature the token approval cannot change, so the owner's token account
/// may keep an allowance above `reserved_total`. That allowance only lets the spender PDA move
/// funds for the owner's remaining open delegated intents, which `execute_delegated_intent_v0`
/// bounds to each intent's spend; the owner's next delegated create, or a revoke the token program
/// accepts (see `resync_spender_approval`), resets it.
#[derive(Accounts)]
pub struct ExpireDelegatedIntentV0<'info> {
    pub caller: Signer<'info>,

    /// CHECK: Receives the closed intent's rent; verified against `intent.owner`.
    #[account(mut, address = intent.owner)]
    pub owner: UncheckedAccount<'info>,

    #[account(
        mut,
        close = owner,
        seeds = [INTENT_SEED, intent.owner.as_ref(), &intent.intent_id.to_le_bytes()],
        bump = intent.bump,
        constraint = intent.funding_mode == FUNDING_MODE_DELEGATED @ IntentError::WrongFundingMode,
    )]
    pub intent: Box<Account<'info, IntentV0>>,

    #[account(
        mut,
        seeds = [SPENDER_SEED, intent.owner.as_ref(), intent.escrow_mint.as_ref()],
        bump = owner_spender.bump,
    )]
    pub owner_spender: Box<Account<'info, OwnerSpenderV0>>,
}

pub fn handler(ctx: Context<ExpireDelegatedIntentV0>) -> Result<()> {
    require!(
        ctx.accounts.intent.status == IntentStatus::Armed,
        IntentError::IntentNotArmed
    );
    let now = Clock::get()?.unix_timestamp;
    require_gte!(
        now,
        ctx.accounts.intent.expires_at,
        IntentError::IntentNotExpired
    );
    release_reservation(&mut ctx.accounts.owner_spender, &ctx.accounts.intent)?;

    emit!(DelegatedIntentExpiredV0 {
        intent: ctx.accounts.intent.key(),
        asset_id: ctx.accounts.intent.asset_id.clone(),
        caller: ctx.accounts.caller.key(),
        released_amount: ctx.accounts.intent.max_spend_amount,
    });
    emit!(OwnerSpenderUpdatedV0 {
        owner_spender: ctx.accounts.owner_spender.key(),
        owner: ctx.accounts.owner_spender.owner,
        mint: ctx.accounts.owner_spender.mint,
        reserved_total: ctx.accounts.owner_spender.reserved_total,
        open_intents: ctx.accounts.owner_spender.open_intents,
        approved_amount: None,
    });
    msg!("expired delegated intent closed");
    Ok(())
}
