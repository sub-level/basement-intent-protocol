use anchor_lang::prelude::*;
use anchor_spl::token_interface::{
    transfer_checked, Mint, TokenAccount, TokenInterface, TransferChecked,
};

use crate::asset::{hash_asset_id, validate_asset_id, AssetKind};
use crate::constants::{
    COIN_ASSET_MAX_TOP10_HOLDER_BPS, COIN_ASSET_MIN_POOL_LIQUIDITY_USD_E2, ESCROW_SEED,
    INTENT_SEED, MAX_CONFIRMATIONS, MIN_CONFIRMATIONS, PROTOCOL_CONFIG_SEED,
};
use crate::errors::IntentError;
use crate::state::{IntentCreatedV0, IntentStatus, IntentV0, ProtocolConfigV0, TriggerCondition};

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct CreateIntentArgsV0 {
    pub intent_id: u64,
    pub destination_owner: Pubkey,
    /// `sol:<base58 mint>` or `cg:<coingecko coin id>`, at most 64 bytes.
    pub asset_id: String,
    pub trigger_condition: TriggerCondition,
    pub target_price_e8: u64,
    pub min_pool_liquidity_usd_e2: u64,
    pub max_top10_holder_bps: u16,
    pub reject_mint_authority: bool,
    pub reject_freeze_authority: bool,
    pub min_spend_amount: u64,
    pub max_spend_amount: u64,
    pub required_confirmations: u8,
    pub confirmation_cooldown_secs: i64,
    pub expires_at: i64,
}

#[derive(Accounts)]
#[instruction(args: CreateIntentArgsV0)]
pub struct CreateIntentV0<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,

    #[account(
        seeds = [PROTOCOL_CONFIG_SEED],
        bump = protocol_config.bump,
    )]
    pub protocol_config: Box<Account<'info, ProtocolConfigV0>>,

    pub escrow_mint: Box<InterfaceAccount<'info, Mint>>,

    #[account(
        mut,
        token::mint = escrow_mint,
        token::authority = owner,
        token::token_program = token_program,
    )]
    pub owner_token_account: Box<InterfaceAccount<'info, TokenAccount>>,

    #[account(
        init,
        payer = owner,
        space = 8 + IntentV0::INIT_SPACE,
        seeds = [INTENT_SEED, owner.key().as_ref(), &args.intent_id.to_le_bytes()],
        bump,
    )]
    pub intent: Box<Account<'info, IntentV0>>,

    #[account(
        init,
        payer = owner,
        token::mint = escrow_mint,
        token::authority = intent,
        token::token_program = token_program,
        seeds = [ESCROW_SEED, intent.key().as_ref()],
        bump,
    )]
    pub escrow_token_account: Box<InterfaceAccount<'info, TokenAccount>>,

    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

pub fn handler(ctx: Context<CreateIntentV0>, args: CreateIntentArgsV0) -> Result<()> {
    require!(
        !ctx.accounts.protocol_config.paused,
        IntentError::ProtocolPaused
    );
    require_keys_neq!(
        args.destination_owner,
        Pubkey::default(),
        IntentError::InvalidPubkey
    );
    require_gt!(args.target_price_e8, 0, IntentError::ZeroTargetPrice);
    require_gt!(args.max_spend_amount, 0, IntentError::ZeroSpendAmount);
    require_gt!(args.min_spend_amount, 0, IntentError::InvalidSpendBounds);
    require_gte!(
        args.max_spend_amount,
        args.min_spend_amount,
        IntentError::InvalidSpendBounds
    );
    require_gte!(
        args.required_confirmations,
        MIN_CONFIRMATIONS,
        IntentError::InvalidRequiredConfirmations
    );
    require_gte!(
        MAX_CONFIRMATIONS,
        args.required_confirmations,
        IntentError::InvalidRequiredConfirmations
    );
    require_gte!(
        args.confirmation_cooldown_secs,
        0,
        IntentError::InvalidCooldown
    );
    require_gte!(
        10_000u16,
        args.max_top10_holder_bps,
        IntentError::InvalidHolderBps
    );

    let now = Clock::get()?.unix_timestamp;
    require_gt!(args.expires_at, now, IntentError::InvalidExpiry);

    // `cg:` assets carry no DEX pool, holder, or authority data, so those guards must be off.
    if validate_asset_id(&args.asset_id)? == AssetKind::CoinGeckoCoin {
        require!(
            args.min_pool_liquidity_usd_e2 == COIN_ASSET_MIN_POOL_LIQUIDITY_USD_E2
                && args.max_top10_holder_bps == COIN_ASSET_MAX_TOP10_HOLDER_BPS
                && !args.reject_mint_authority
                && !args.reject_freeze_authority,
            IntentError::CoinAssetGuardsNotNeutral
        );
    }
    let asset_id_hash = hash_asset_id(&args.asset_id);

    ctx.accounts.intent.set_inner(IntentV0 {
        owner: ctx.accounts.owner.key(),
        intent_id: args.intent_id,
        escrow_mint: ctx.accounts.escrow_mint.key(),
        destination_owner: args.destination_owner,
        asset_id_hash,
        trigger_condition: args.trigger_condition,
        target_price_e8: args.target_price_e8,
        min_pool_liquidity_usd_e2: args.min_pool_liquidity_usd_e2,
        max_top10_holder_bps: args.max_top10_holder_bps,
        reject_mint_authority: args.reject_mint_authority,
        reject_freeze_authority: args.reject_freeze_authority,
        min_spend_amount: args.min_spend_amount,
        max_spend_amount: args.max_spend_amount,
        required_confirmations: args.required_confirmations,
        confirmation_cooldown_secs: args.confirmation_cooldown_secs,
        confirmations: 0,
        // Creation time is the replay floor: every attestation must be strictly newer than the
        // intent. A closed intent's PDA can be re-created with the same `intent_id`, and this
        // floor rejects any attestation signed before the re-creation.
        last_attestation_ts: now,
        last_attested_price_e8: 0,
        expires_at: args.expires_at,
        status: IntentStatus::Armed,
        bump: ctx.bumps.intent,
        escrow_bump: ctx.bumps.escrow_token_account,
        asset_id: args.asset_id.clone(),
    });

    transfer_checked(
        CpiContext::new(
            ctx.accounts.token_program.to_account_info(),
            TransferChecked {
                from: ctx.accounts.owner_token_account.to_account_info(),
                mint: ctx.accounts.escrow_mint.to_account_info(),
                to: ctx.accounts.escrow_token_account.to_account_info(),
                authority: ctx.accounts.owner.to_account_info(),
            },
        ),
        args.max_spend_amount,
        ctx.accounts.escrow_mint.decimals,
    )?;

    emit!(IntentCreatedV0 {
        intent: ctx.accounts.intent.key(),
        owner: ctx.accounts.owner.key(),
        asset_id: args.asset_id,
        asset_id_hash,
        trigger_condition: args.trigger_condition,
        target_price_e8: args.target_price_e8,
        max_spend_amount: args.max_spend_amount,
        expires_at: args.expires_at,
    });
    msg!("intent armed");
    Ok(())
}
