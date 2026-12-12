use anchor_lang::prelude::*;
use anchor_spl::token_interface::{Mint, TokenAccount, TokenInterface};

use crate::constants::{FUNDING_MODE_DELEGATED, INTENT_SEED, SPENDER_SEED};
use crate::delegation::{release_reservation, resync_spender_approval, OwnerApproval};
use crate::errors::IntentError;
use crate::state::{
    IntentRevokedV0, IntentStatus, IntentV0, OwnerSpenderUpdatedV0, OwnerSpenderV0,
};

/// The owner cancels an Armed delegated intent: the intent closes (rent to the owner), its
/// `max_spend_amount` leaves `reserved_total`, and the approval drops to the new `reserved_total`
/// (or is revoked at 0). Works while the protocol is paused. If the owner's token account
/// currently approves some other delegate, that approval is left as it is.
#[derive(Accounts)]
pub struct RevokeDelegatedIntentV0<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,

    #[account(
        mut,
        close = owner,
        seeds = [INTENT_SEED, owner.key().as_ref(), &intent.intent_id.to_le_bytes()],
        bump = intent.bump,
        has_one = owner,
        constraint = intent.funding_mode == FUNDING_MODE_DELEGATED @ IntentError::WrongFundingMode,
    )]
    pub intent: Box<Account<'info, IntentV0>>,

    #[account(
        mut,
        seeds = [SPENDER_SEED, owner.key().as_ref(), intent.escrow_mint.as_ref()],
        bump = owner_spender.bump,
    )]
    pub owner_spender: Box<Account<'info, OwnerSpenderV0>>,

    #[account(address = intent.escrow_mint)]
    pub escrow_mint: Box<InterfaceAccount<'info, Mint>>,

    #[account(
        mut,
        token::mint = escrow_mint,
        token::authority = owner,
        token::token_program = token_program,
    )]
    pub owner_token_account: Box<InterfaceAccount<'info, TokenAccount>>,

    pub token_program: Interface<'info, TokenInterface>,
}

pub fn handler(ctx: Context<RevokeDelegatedIntentV0>) -> Result<()> {
    require!(
        ctx.accounts.intent.status == IntentStatus::Armed,
        IntentError::IntentNotArmed
    );
    release_reservation(&mut ctx.accounts.owner_spender, &ctx.accounts.intent)?;
    let reserved_total = ctx.accounts.owner_spender.reserved_total;

    let approved_amount = resync_spender_approval(
        &OwnerApproval {
            token_program: &ctx.accounts.token_program,
            owner_token_account: &ctx.accounts.owner_token_account,
            mint: &ctx.accounts.escrow_mint,
            owner: ctx.accounts.owner.to_account_info(),
            spender: ctx.accounts.owner_spender.to_account_info(),
        },
        reserved_total,
    )?;

    emit!(IntentRevokedV0 {
        intent: ctx.accounts.intent.key(),
        asset_id: ctx.accounts.intent.asset_id.clone(),
        // Nothing was escrowed: the tokens never left the owner's wallet.
        refund_amount: 0,
    });
    emit!(OwnerSpenderUpdatedV0 {
        owner_spender: ctx.accounts.owner_spender.key(),
        owner: ctx.accounts.owner.key(),
        mint: ctx.accounts.owner_spender.mint,
        reserved_total,
        open_intents: ctx.accounts.owner_spender.open_intents,
        approved_amount,
    });
    msg!("delegated intent revoked");
    Ok(())
}
