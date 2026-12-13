use anchor_lang::prelude::*;
use anchor_spl::token_interface::{Mint, TokenAccount, TokenInterface};

use crate::constants::{FUNDING_MODE_DELEGATED, INTENT_SEED, PROTOCOL_CONFIG_SEED, SPENDER_SEED};
use crate::delegation::{approve_spender, is_owner_ata, OwnerApproval};
use crate::errors::IntentError;
use crate::instructions::create_intent_v0::{
    new_intent, validate_create_intent_args, CreateIntentArgsV0, NewIntentV0,
};
use crate::state::{
    IntentCreatedV0, IntentV0, OwnerSpenderUpdatedV0, OwnerSpenderV0, ProtocolConfigV0,
};

/// Arms a delegated-mode intent: the tokens stay in the owner's token account, which approves the
/// owner's `OwnerSpenderV0` PDA for the sum of all the owner's open delegated orders on this mint.
/// Same arguments and guards as `create_intent_v0`, plus: the owner token account must be the
/// owner's associated token account for the mint and token program (`OwnerTokenAccountNotAta`),
/// and its balance must cover `max_spend_amount` now (`InsufficientOwnerBalance`). The balance
/// can drop later; execute then fails with `DelegatedFundsUnavailable` and the order stays Armed.
/// The balance is not reserved across orders: the sum of open orders may exceed it, and the first
/// to fire wins.
///
/// The approval is made through CPI, so Token-2022 refuses it while the account has CPI Guard on.
///
/// `owner_spender` uses `init_if_needed`: the first delegated intent of an owner on a mint creates
/// it, later ones load it. Re-initialization cannot reset it: Anchor only runs the create path
/// when the PDA is still owned by the system program, this program never closes an
/// `OwnerSpenderV0`, and the handler writes the identity fields only when `owner` is still the
/// zero key (a freshly allocated account). Its seeds bind it to `owner` and `escrow_mint`.
#[derive(Accounts)]
#[instruction(args: CreateIntentArgsV0)]
pub struct CreateDelegatedIntentV0<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,

    #[account(
        seeds = [PROTOCOL_CONFIG_SEED],
        bump = protocol_config.bump,
    )]
    pub protocol_config: Box<Account<'info, ProtocolConfigV0>>,

    /// The mint the order spends (stored as `IntentV0.escrow_mint` in both modes).
    pub escrow_mint: Box<InterfaceAccount<'info, Mint>>,

    #[account(
        mut,
        token::mint = escrow_mint,
        token::authority = owner,
        token::token_program = token_program,
        constraint = is_owner_ata(
            &owner_token_account.key(),
            &owner.key(),
            &escrow_mint.key(),
            &token_program.key(),
        ) @ IntentError::OwnerTokenAccountNotAta,
    )]
    pub owner_token_account: Box<InterfaceAccount<'info, TokenAccount>>,

    #[account(
        init_if_needed,
        payer = owner,
        space = 8 + OwnerSpenderV0::INIT_SPACE,
        seeds = [SPENDER_SEED, owner.key().as_ref(), escrow_mint.key().as_ref()],
        bump,
    )]
    pub owner_spender: Box<Account<'info, OwnerSpenderV0>>,

    #[account(
        init,
        payer = owner,
        space = 8 + IntentV0::INIT_SPACE,
        seeds = [INTENT_SEED, owner.key().as_ref(), &args.intent_id.to_le_bytes()],
        bump,
    )]
    pub intent: Box<Account<'info, IntentV0>>,

    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

pub fn handler(ctx: Context<CreateDelegatedIntentV0>, args: CreateIntentArgsV0) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let asset_id_hash = validate_create_intent_args(
        &ctx.accounts.protocol_config,
        &ctx.accounts.escrow_mint.to_account_info(),
        &args,
        now,
    )?;
    require_gte!(
        ctx.accounts.owner_token_account.amount,
        args.max_spend_amount,
        IntentError::InsufficientOwnerBalance
    );

    let owner = ctx.accounts.owner.key();
    let escrow_mint = ctx.accounts.escrow_mint.key();
    let spender = &mut ctx.accounts.owner_spender;
    if spender.owner == Pubkey::default() {
        // First delegated intent of this owner on this mint: the account was just allocated.
        spender.set_inner(OwnerSpenderV0 {
            owner,
            mint: escrow_mint,
            reserved_total: 0,
            open_intents: 0,
            bump: ctx.bumps.owner_spender,
            _reserved: [0u8; 32],
        });
    }
    require_keys_eq!(spender.owner, owner, IntentError::InvalidPubkey);
    require_keys_eq!(spender.mint, escrow_mint, IntentError::InvalidPubkey);
    spender.reserved_total = spender
        .reserved_total
        .checked_add(args.max_spend_amount)
        .ok_or_else(|| error!(IntentError::MathOverflow))?;
    spender.open_intents = spender
        .open_intents
        .checked_add(1)
        .ok_or_else(|| error!(IntentError::MathOverflow))?;
    let reserved_total = spender.reserved_total;
    let open_intents = spender.open_intents;

    ctx.accounts.intent.set_inner(new_intent(NewIntentV0 {
        owner,
        escrow_mint,
        protocol_config: &ctx.accounts.protocol_config,
        args: &args,
        asset_id_hash,
        now,
        bump: ctx.bumps.intent,
        escrow_bump: 0,
        funding_mode: FUNDING_MODE_DELEGATED,
    }));

    // Approve the spender for every open delegated order on this mint, not just this one: the
    // token account has one delegate slot, and this replaces whatever approval it held.
    approve_spender(
        &OwnerApproval {
            token_program: &ctx.accounts.token_program,
            owner_token_account: &ctx.accounts.owner_token_account,
            mint: &ctx.accounts.escrow_mint,
            owner: ctx.accounts.owner.to_account_info(),
            spender: ctx.accounts.owner_spender.to_account_info(),
        },
        reserved_total,
    )?;

    emit!(IntentCreatedV0 {
        intent: ctx.accounts.intent.key(),
        owner,
        asset_id: args.asset_id,
        asset_id_hash,
        trigger_condition: args.trigger_condition,
        target_price_e8: args.target_price_e8,
        max_spend_amount: args.max_spend_amount,
        expires_at: args.expires_at,
    });
    emit!(OwnerSpenderUpdatedV0 {
        owner_spender: ctx.accounts.owner_spender.key(),
        owner,
        mint: escrow_mint,
        reserved_total,
        open_intents,
        approved_amount: Some(reserved_total),
    });
    msg!("delegated intent armed");
    Ok(())
}
