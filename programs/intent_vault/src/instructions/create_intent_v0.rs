use anchor_lang::prelude::*;
use anchor_spl::token_2022::spl_token_2022::extension::{
    BaseStateWithExtensions, ExtensionType, StateWithExtensions,
};
use anchor_spl::token_2022::spl_token_2022::state::Mint as Token2022Mint;
use anchor_spl::token_2022::Token2022;
use anchor_spl::token_interface::{
    transfer_checked, Mint, TokenAccount, TokenInterface, TransferChecked,
};

use crate::asset::{hash_asset_id, validate_asset_id, AssetKind};
use crate::constants::{
    COIN_ASSET_MAX_TOP10_HOLDER_BPS, COIN_ASSET_MIN_POOL_LIQUIDITY_USD_E2, ESCROW_SEED,
    FUNDING_MODE_ESCROW, INTENT_SEED, MAX_CONFIRMATIONS, MAX_CONFIRMATION_COOLDOWN_SECS,
    MIN_CONFIRMATIONS, MIN_CONFIRMATION_COOLDOWN_SECS, PROTOCOL_CONFIG_SEED,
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

/// Rejects Token-2022 mints whose extensions break either funding mode:
/// - `TransferFeeConfig`: the escrow receives less than `max_spend_amount`, and withheld fees make
///   `close_account` fail on execute and revoke.
/// - `TransferHook`: the hook can be set after deposit, and this program passes no extra accounts,
///   so every outgoing transfer (including revoke) would fail.
/// - `PermanentDelegate`: the delegate can move escrowed tokens without the intent's signature.
///
/// The same screen runs for delegated intents (`create_delegated_intent_v0`): a fee or hook breaks
/// the execute transfers, and a permanent delegate can drain the reserved funds.
///
/// Legacy SPL Token mints have no extensions.
pub(crate) fn require_supported_escrow_mint(escrow_mint: &AccountInfo) -> Result<()> {
    if *escrow_mint.owner != Token2022::id() {
        return Ok(());
    }
    let mint_data = escrow_mint.try_borrow_data()?;
    let mint_state = StateWithExtensions::<Token2022Mint>::unpack(&mint_data)?;
    // An extension area this program cannot parse is rejected by name: it could hold any of the
    // extensions below.
    let extension_types = mint_state
        .get_extension_types()
        .map_err(|_| error!(IntentError::UnsupportedMintExtension))?;
    for extension in extension_types {
        match extension {
            ExtensionType::TransferFeeConfig => {
                return err!(IntentError::MintTransferFeeNotSupported)
            }
            ExtensionType::TransferHook => return err!(IntentError::MintTransferHookNotSupported),
            ExtensionType::PermanentDelegate => {
                return err!(IntentError::MintPermanentDelegateNotSupported)
            }
            _ => {}
        }
    }
    Ok(())
}

/// Every guard `create_intent_v0` and `create_delegated_intent_v0` share, in order: pause, mint
/// extensions, then the argument bounds. Returns `sha256(asset_id)`.
pub(crate) fn validate_create_intent_args(
    protocol_config: &ProtocolConfigV0,
    escrow_mint: &AccountInfo,
    args: &CreateIntentArgsV0,
    now: i64,
) -> Result<[u8; 32]> {
    require!(!protocol_config.paused, IntentError::ProtocolPaused);
    require_supported_escrow_mint(escrow_mint)?;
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
        MAX_CONFIRMATION_COOLDOWN_SECS,
        args.confirmation_cooldown_secs,
        IntentError::CooldownTooLong
    );
    if args.required_confirmations > 1 {
        require_gte!(
            args.confirmation_cooldown_secs,
            MIN_CONFIRMATION_COOLDOWN_SECS,
            IntentError::CooldownTooShort
        );
    }
    require_gte!(
        10_000u16,
        args.max_top10_holder_bps,
        IntentError::InvalidHolderBps
    );

    require_gt!(args.expires_at, now, IntentError::InvalidExpiry);

    // The spaced confirmations must all fit before expiry, or the intent could never execute.
    let lifetime_secs = args
        .expires_at
        .checked_sub(now)
        .ok_or_else(|| error!(IntentError::MathOverflow))?;
    let cooldown_gaps = args
        .required_confirmations
        .checked_sub(1)
        .ok_or_else(|| error!(IntentError::MathOverflow))?;
    let min_confirmation_span_secs = args
        .confirmation_cooldown_secs
        .checked_mul(i64::from(cooldown_gaps))
        .ok_or_else(|| error!(IntentError::MathOverflow))?;
    require_gt!(
        lifetime_secs,
        min_confirmation_span_secs,
        IntentError::CooldownExceedsExpiry
    );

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
    Ok(hash_asset_id(&args.asset_id))
}

/// The fields of a freshly armed intent, shared by both funding modes.
pub(crate) struct NewIntentV0<'a> {
    pub owner: Pubkey,
    pub escrow_mint: Pubkey,
    pub protocol_config: &'a ProtocolConfigV0,
    pub args: &'a CreateIntentArgsV0,
    pub asset_id_hash: [u8; 32],
    pub now: i64,
    pub bump: u8,
    /// The escrow token account's bump (0 for delegated intents, which have no escrow).
    pub escrow_bump: u8,
    pub funding_mode: u8,
}

pub(crate) fn new_intent(fields: NewIntentV0) -> IntentV0 {
    let args = fields.args;
    IntentV0 {
        owner: fields.owner,
        intent_id: args.intent_id,
        escrow_mint: fields.escrow_mint,
        destination_owner: args.destination_owner,
        asset_id_hash: fields.asset_id_hash,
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
        last_attestation_ts: fields.now,
        last_attested_price_e8: 0,
        expires_at: args.expires_at,
        status: IntentStatus::Armed,
        bump: fields.bump,
        escrow_bump: fields.escrow_bump,
        asset_id: args.asset_id.clone(),
        // Fees are fixed at create: execute charges these rates, never the config's current ones.
        protocol_fee_bps: fields.protocol_config.protocol_fee_bps,
        keeper_fee_bps: fields.protocol_config.keeper_fee_bps,
        // The attester's per-intent sequence starts at 1, so every first reading is > 0.
        last_sequence: 0,
        last_source_updated_at: 0,
        last_counted_ts: 0,
        funding_mode: fields.funding_mode,
        _reserved: [0u8; 55],
    }
}

pub fn handler(ctx: Context<CreateIntentV0>, args: CreateIntentArgsV0) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let asset_id_hash = validate_create_intent_args(
        &ctx.accounts.protocol_config,
        &ctx.accounts.escrow_mint.to_account_info(),
        &args,
        now,
    )?;

    ctx.accounts.intent.set_inner(new_intent(NewIntentV0 {
        owner: ctx.accounts.owner.key(),
        escrow_mint: ctx.accounts.escrow_mint.key(),
        protocol_config: &ctx.accounts.protocol_config,
        args: &args,
        asset_id_hash,
        now,
        bump: ctx.bumps.intent,
        escrow_bump: ctx.bumps.escrow_token_account,
        funding_mode: FUNDING_MODE_ESCROW,
    }));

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
