use anchor_lang::prelude::*;
use anchor_spl::token_interface::{
    close_account, transfer_checked, CloseAccount, Mint, TokenAccount, TokenInterface,
    TransferChecked,
};

use crate::constants::{
    BPS_DENOMINATOR, ESCROW_SEED, FUNDING_MODE_ESCROW, INTENT_SEED, PROTOCOL_CONFIG_SEED,
};
use crate::errors::IntentError;
use crate::intent_seeds;
use crate::state::{IntentExecutedV0, IntentStatus, IntentV0, ProtocolConfigV0};

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct ExecuteIntentArgsV0 {
    pub spend_amount: u64,
}

#[derive(Accounts)]
pub struct ExecuteIntentV0<'info> {
    pub keeper: Signer<'info>,

    #[account(
        seeds = [PROTOCOL_CONFIG_SEED],
        bump = protocol_config.bump,
    )]
    pub protocol_config: Box<Account<'info, ProtocolConfigV0>>,

    /// CHECK: Receives the closed intent and escrow token account rent; verified against `intent.owner`.
    #[account(mut, address = intent.owner)]
    pub owner: UncheckedAccount<'info>,

    #[account(
        mut,
        close = owner,
        seeds = [INTENT_SEED, intent.owner.as_ref(), &intent.intent_id.to_le_bytes()],
        bump = intent.bump,
        constraint = intent.funding_mode == FUNDING_MODE_ESCROW @ IntentError::WrongFundingMode,
    )]
    pub intent: Box<Account<'info, IntentV0>>,

    #[account(address = intent.escrow_mint)]
    pub escrow_mint: Box<InterfaceAccount<'info, Mint>>,

    #[account(
        mut,
        token::mint = escrow_mint,
        token::authority = intent,
        token::token_program = token_program,
        seeds = [ESCROW_SEED, intent.key().as_ref()],
        bump = intent.escrow_bump,
    )]
    pub escrow_token_account: Box<InterfaceAccount<'info, TokenAccount>>,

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
        token::authority = intent.owner,
        token::token_program = token_program,
    )]
    pub owner_token_account: Box<InterfaceAccount<'info, TokenAccount>>,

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

/// Every settlement guard `execute_intent_v0` and `execute_delegated_intent_v0` share: not paused,
/// Armed, not expired, enough confirmations, a fresh last attestation, and `spend_amount` within
/// the intent's floor and ceiling.
pub(crate) fn require_executable(
    config: &ProtocolConfigV0,
    intent: &IntentV0,
    spend_amount: u64,
    now: i64,
) -> Result<()> {
    require!(!config.paused, IntentError::ProtocolPaused);
    require!(
        intent.status == IntentStatus::Armed,
        IntentError::IntentNotArmed
    );
    require_gt!(intent.expires_at, now, IntentError::IntentExpired);

    // Require multi-read oracle confirmation threshold AND fresh final attestation.
    require_gte!(
        intent.confirmations,
        intent.required_confirmations,
        IntentError::InsufficientConfirmations
    );
    let age_secs = now
        .checked_sub(intent.last_attestation_ts)
        .ok_or_else(|| error!(IntentError::MathOverflow))?;
    require_gte!(
        config.max_attestation_age_secs,
        age_secs,
        IntentError::StaleAttestation
    );

    // Enforce hard spend floor (anti-grief) and ceiling.
    require_gt!(spend_amount, 0, IntentError::ZeroSpendAmount);
    require_gte!(
        spend_amount,
        intent.min_spend_amount,
        IntentError::BelowMinSpend
    );
    require_gte!(
        intent.max_spend_amount,
        spend_amount,
        IntentError::ExceedsMaxSpend
    );
    Ok(())
}

/// Splits `spend_amount` into `(protocol_fee, keeper_fee, net_destination_amount)` at the rates
/// fixed on the intent at create. Multiply before dividing in u128; narrow with try_into (never
/// `as`).
pub(crate) fn settlement_amounts(intent: &IntentV0, spend_amount: u64) -> Result<(u64, u64, u64)> {
    let spend_u128 = u128::from(spend_amount);
    let protocol_fee: u64 = spend_u128
        .checked_mul(u128::from(intent.protocol_fee_bps))
        .ok_or_else(|| error!(IntentError::MathOverflow))?
        .checked_div(BPS_DENOMINATOR)
        .ok_or_else(|| error!(IntentError::MathOverflow))?
        .try_into()
        .map_err(|_| error!(IntentError::MathOverflow))?;

    let keeper_fee: u64 = spend_u128
        .checked_mul(u128::from(intent.keeper_fee_bps))
        .ok_or_else(|| error!(IntentError::MathOverflow))?
        .checked_div(BPS_DENOMINATOR)
        .ok_or_else(|| error!(IntentError::MathOverflow))?
        .try_into()
        .map_err(|_| error!(IntentError::MathOverflow))?;

    let total_fees = protocol_fee
        .checked_add(keeper_fee)
        .ok_or_else(|| error!(IntentError::MathOverflow))?;
    let net_destination_amount = spend_amount
        .checked_sub(total_fees)
        .ok_or_else(|| error!(IntentError::MathOverflow))?;
    Ok((protocol_fee, keeper_fee, net_destination_amount))
}

pub fn handler(ctx: Context<ExecuteIntentV0>, args: ExecuteIntentArgsV0) -> Result<()> {
    let config = &ctx.accounts.protocol_config;
    let intent = &ctx.accounts.intent;

    let now = Clock::get()?.unix_timestamp;
    require_executable(config, intent, args.spend_amount, now)?;
    let (protocol_fee, keeper_fee, net_destination_amount) =
        settlement_amounts(intent, args.spend_amount)?;

    let refund_amount = ctx
        .accounts
        .escrow_token_account
        .amount
        .checked_sub(args.spend_amount)
        .ok_or_else(|| error!(IntentError::MathOverflow))?;

    let id_bytes = intent.intent_id.to_le_bytes();
    let signer_seeds: &[&[&[u8]]] = &[intent_seeds!(intent, id_bytes)];
    let decimals = ctx.accounts.escrow_mint.decimals;

    if net_destination_amount > 0 {
        transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                TransferChecked {
                    from: ctx.accounts.escrow_token_account.to_account_info(),
                    mint: ctx.accounts.escrow_mint.to_account_info(),
                    to: ctx.accounts.destination_token_account.to_account_info(),
                    authority: ctx.accounts.intent.to_account_info(),
                },
                signer_seeds,
            ),
            net_destination_amount,
            decimals,
        )?;
    }

    if protocol_fee > 0 {
        transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                TransferChecked {
                    from: ctx.accounts.escrow_token_account.to_account_info(),
                    mint: ctx.accounts.escrow_mint.to_account_info(),
                    to: ctx.accounts.treasury_token_account.to_account_info(),
                    authority: ctx.accounts.intent.to_account_info(),
                },
                signer_seeds,
            ),
            protocol_fee,
            decimals,
        )?;
    }

    if keeper_fee > 0 {
        transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                TransferChecked {
                    from: ctx.accounts.escrow_token_account.to_account_info(),
                    mint: ctx.accounts.escrow_mint.to_account_info(),
                    to: ctx.accounts.keeper_token_account.to_account_info(),
                    authority: ctx.accounts.intent.to_account_info(),
                },
                signer_seeds,
            ),
            keeper_fee,
            decimals,
        )?;
    }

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
            decimals,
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

    emit!(IntentExecutedV0 {
        intent: ctx.accounts.intent.key(),
        asset_id: ctx.accounts.intent.asset_id.clone(),
        keeper: ctx.accounts.keeper.key(),
        spend_amount: args.spend_amount,
        net_destination_amount,
        protocol_fee,
        keeper_fee,
        refund_amount,
    });
    msg!("intent executed");
    Ok(())
}
