use anchor_lang::prelude::*;
use anchor_spl::token_interface::{
    close_account, transfer_checked, CloseAccount, Mint, TokenAccount, TokenInterface,
    TransferChecked,
};

use crate::constants::{ESCROW_SEED, FUNDING_MODE_ESCROW, INTENT_SEED};
use crate::errors::IntentError;
use crate::intent_seeds;
use crate::state::{IntentExpiredRefundedV0, IntentStatus, IntentV0};

/// Permissionless: once an Armed intent has expired, anyone can return its full escrow to the
/// owner's token account and close the escrow and the intent, with all rent going to the owner.
/// It works while the protocol is paused, so a pause can never trap escrowed funds. The caller
/// only pays the transaction fee and receives nothing.
#[derive(Accounts)]
pub struct RefundExpiredIntentV0<'info> {
    pub caller: Signer<'info>,

    /// CHECK: Receives the closed intent and escrow rent; verified against `intent.owner`.
    #[account(mut, address = intent.owner)]
    pub owner: UncheckedAccount<'info>,

    #[account(
        mut,
        close = owner,
        seeds = [INTENT_SEED, intent.owner.as_ref(), &intent.intent_id.to_le_bytes()],
        bump = intent.bump,
        constraint = intent.funding_mode == FUNDING_MODE_ESCROW @ IntentError::WrongFundingMode,
    )]
    pub intent: Account<'info, IntentV0>,

    #[account(address = intent.escrow_mint)]
    pub escrow_mint: InterfaceAccount<'info, Mint>,

    #[account(
        mut,
        token::mint = escrow_mint,
        token::authority = intent,
        token::token_program = token_program,
        seeds = [ESCROW_SEED, intent.key().as_ref()],
        bump = intent.escrow_bump,
    )]
    pub escrow_token_account: InterfaceAccount<'info, TokenAccount>,

    #[account(
        mut,
        token::mint = escrow_mint,
        token::authority = intent.owner,
        token::token_program = token_program,
    )]
    pub owner_token_account: InterfaceAccount<'info, TokenAccount>,

    pub token_program: Interface<'info, TokenInterface>,
}

pub fn handler(ctx: Context<RefundExpiredIntentV0>) -> Result<()> {
    let intent = &ctx.accounts.intent;
    require!(
        intent.status == IntentStatus::Armed,
        IntentError::IntentNotArmed
    );
    let now = Clock::get()?.unix_timestamp;
    require_gte!(now, intent.expires_at, IntentError::IntentNotExpired);

    let refund_amount = ctx.accounts.escrow_token_account.amount;
    let id_bytes = intent.intent_id.to_le_bytes();
    let signer_seeds: &[&[&[u8]]] = &[intent_seeds!(intent, id_bytes)];

    if refund_amount > 0 {
        transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                TransferChecked {
                    from: ctx.accounts.escrow_token_account.to_account_info(),
                    mint: ctx.accounts.escrow_mint.to_account_info(),
                    to: ctx.accounts.owner_token_account.to_account_info(),
                    authority: ctx.accounts.intent.to_account_info(),
                },
                signer_seeds,
            ),
            refund_amount,
            ctx.accounts.escrow_mint.decimals,
        )?;
    }

    // Close the escrow token account to the owner. Anchor closes `intent` to the owner on exit.
    close_account(CpiContext::new_with_signer(
        ctx.accounts.token_program.to_account_info(),
        CloseAccount {
            account: ctx.accounts.escrow_token_account.to_account_info(),
            destination: ctx.accounts.owner.to_account_info(),
            authority: ctx.accounts.intent.to_account_info(),
        },
        signer_seeds,
    ))?;

    emit!(IntentExpiredRefundedV0 {
        intent: ctx.accounts.intent.key(),
        asset_id: ctx.accounts.intent.asset_id.clone(),
        caller: ctx.accounts.caller.key(),
        refund_amount,
    });
    msg!("expired intent refunded");
    Ok(())
}
