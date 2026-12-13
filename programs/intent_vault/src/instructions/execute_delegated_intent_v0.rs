use anchor_lang::prelude::*;
use anchor_lang::solana_program::program_option::COption;
use anchor_spl::token_interface::{
    transfer_checked, Mint, TokenAccount, TokenInterface, TransferChecked,
};

use crate::constants::{FUNDING_MODE_DELEGATED, INTENT_SEED, PROTOCOL_CONFIG_SEED, SPENDER_SEED};
use crate::delegation::{is_owner_ata, release_reservation};
use crate::errors::IntentError;
use crate::instructions::create_intent_v0::require_supported_escrow_mint;
use crate::instructions::execute_intent_v0::{
    require_executable, settlement_amounts, ExecuteIntentArgsV0,
};
use crate::owner_spender_seeds;
use crate::state::{
    IntentExecutedV0, IntentV0, OwnerSpenderUpdatedV0, OwnerSpenderV0, ProtocolConfigV0,
};

/// Settles an Armed delegated intent: the same freshness, confirmation, spend-bound, destination
/// and fee rules as `execute_intent_v0`, but the tokens move straight from the owner's token
/// account, signed by the owner's `OwnerSpenderV0` PDA as its approved delegate.
///
/// The spender PDA signs only here, and only for this intent: its seeds are the intent's own
/// `owner` and `escrow_mint`, the source must be the associated token account of `intent.owner`
/// for that mint (`OwnerTokenAccountNotAta`), the amount is bounded by the intent's
/// `max_spend_amount`, and the receivers are the intent's fixed destination owner, the configured
/// treasury, and the keeper.
///
/// The mint's Token-2022 extensions are screened again here, as at create: in delegated mode no
/// tokens are held by the program, so a mint could be closed at supply 0 and re-created at the
/// same address with a transfer fee, transfer hook or permanent delegate.
///
/// When the funds or the approval are gone, the transaction fails with `DelegatedFundsUnavailable`
/// or `DelegationMissing` and the intent stays Armed, so it can still fire once the owner tops up
/// or re-approves.
#[derive(Accounts)]
pub struct ExecuteDelegatedIntentV0<'info> {
    pub keeper: Signer<'info>,

    #[account(
        seeds = [PROTOCOL_CONFIG_SEED],
        bump = protocol_config.bump,
    )]
    pub protocol_config: Box<Account<'info, ProtocolConfigV0>>,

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

    #[account(address = intent.escrow_mint)]
    pub escrow_mint: Box<InterfaceAccount<'info, Mint>>,

    #[account(
        mut,
        token::mint = escrow_mint,
        token::authority = intent.owner,
        token::token_program = token_program,
        constraint = is_owner_ata(
            &owner_token_account.key(),
            &intent.owner,
            &escrow_mint.key(),
            &token_program.key(),
        ) @ IntentError::OwnerTokenAccountNotAta,
    )]
    pub owner_token_account: Box<InterfaceAccount<'info, TokenAccount>>,

    #[account(
        mut,
        token::mint = escrow_mint,
        token::authority = intent.destination_owner,
        token::token_program = token_program,
    )]
    pub destination_token_account: Box<InterfaceAccount<'info, TokenAccount>>,

    #[account(
        mut,
        token::mint = escrow_mint,
        token::authority = protocol_config.treasury_token_owner,
        token::token_program = token_program,
    )]
    pub treasury_token_account: Box<InterfaceAccount<'info, TokenAccount>>,

    #[account(
        mut,
        token::mint = escrow_mint,
        token::authority = keeper,
        token::token_program = token_program,
    )]
    pub keeper_token_account: Box<InterfaceAccount<'info, TokenAccount>>,

    pub token_program: Interface<'info, TokenInterface>,
}

pub fn handler(ctx: Context<ExecuteDelegatedIntentV0>, args: ExecuteIntentArgsV0) -> Result<()> {
    require_supported_escrow_mint(&ctx.accounts.escrow_mint.to_account_info())?;
    let now = Clock::get()?.unix_timestamp;
    require_executable(
        &ctx.accounts.protocol_config,
        &ctx.accounts.intent,
        args.spend_amount,
        now,
    )?;
    let (protocol_fee, keeper_fee, net_destination_amount) =
        settlement_amounts(&ctx.accounts.intent, args.spend_amount)?;

    // The owner's approval must name the spender PDA for at least this spend, and the balance
    // must cover it. Checked here so the keeper gets a named error instead of a token-program one.
    let source = &ctx.accounts.owner_token_account;
    require!(
        source.delegate == COption::Some(ctx.accounts.owner_spender.key()),
        IntentError::DelegationMissing
    );
    require_gte!(
        source.delegated_amount,
        args.spend_amount,
        IntentError::DelegationMissing
    );
    require_gte!(
        source.amount,
        args.spend_amount,
        IntentError::DelegatedFundsUnavailable
    );

    let spender = &ctx.accounts.owner_spender;
    let signer_seeds: &[&[&[u8]]] = &[owner_spender_seeds!(spender)];
    let decimals = ctx.accounts.escrow_mint.decimals;
    let transfers = [
        (
            net_destination_amount,
            ctx.accounts.destination_token_account.to_account_info(),
        ),
        (
            protocol_fee,
            ctx.accounts.treasury_token_account.to_account_info(),
        ),
        (
            keeper_fee,
            ctx.accounts.keeper_token_account.to_account_info(),
        ),
    ];
    for (amount, to) in transfers {
        if amount > 0 {
            transfer_checked(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.to_account_info(),
                    TransferChecked {
                        from: ctx.accounts.owner_token_account.to_account_info(),
                        mint: ctx.accounts.escrow_mint.to_account_info(),
                        to,
                        authority: ctx.accounts.owner_spender.to_account_info(),
                    },
                    signer_seeds,
                ),
                amount,
                decimals,
            )?;
        }
    }

    // The leftover allowance (`max_spend_amount - spend_amount` above `reserved_total`) is
    // harmless: the spender only signs for open delegated intents, each bounded by its own max
    // spend. The owner's next delegated create, or a revoke the token program accepts (see
    // `resync_spender_approval`), sets the approval back to `reserved_total`.
    release_reservation(&mut ctx.accounts.owner_spender, &ctx.accounts.intent)?;

    emit!(IntentExecutedV0 {
        intent: ctx.accounts.intent.key(),
        asset_id: ctx.accounts.intent.asset_id.clone(),
        keeper: ctx.accounts.keeper.key(),
        spend_amount: args.spend_amount,
        net_destination_amount,
        protocol_fee,
        keeper_fee,
        // Nothing was escrowed, so nothing is refunded: the unspent part never left the wallet.
        refund_amount: 0,
    });
    emit!(OwnerSpenderUpdatedV0 {
        owner_spender: ctx.accounts.owner_spender.key(),
        owner: ctx.accounts.owner_spender.owner,
        mint: ctx.accounts.owner_spender.mint,
        reserved_total: ctx.accounts.owner_spender.reserved_total,
        open_intents: ctx.accounts.owner_spender.open_intents,
        approved_amount: None,
    });
    msg!("delegated intent executed");
    Ok(())
}
