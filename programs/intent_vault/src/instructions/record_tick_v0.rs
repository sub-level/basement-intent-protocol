use anchor_lang::prelude::*;
use anchor_lang::solana_program::sysvar::instructions::ID as INSTRUCTIONS_SYSVAR_ID;

use crate::constants::{
    FLAG_FREEZE_AUTHORITY_ACTIVE, FLAG_MINT_AUTHORITY_ACTIVE, INTENT_SEED,
    MAX_CONFIRMATION_WINDOW_MULTIPLIER, MAX_FUTURE_SKEW_SECS, MIN_CONFIRMATION_WINDOW_SECS,
    PROTOCOL_CONFIG_SEED,
};
use crate::errors::IntentError;
use crate::oracle::{serialize_attestation_message, verify_ed25519_attestation};
use crate::state::{
    IntentStatus, IntentTickRecordedV0, IntentV0, MarketAttestationV0, ProtocolConfigV0,
    TriggerCondition,
};

#[derive(Accounts)]
pub struct RecordTickV0<'info> {
    pub keeper: Signer<'info>,

    #[account(
        seeds = [PROTOCOL_CONFIG_SEED],
        bump = protocol_config.bump,
    )]
    pub protocol_config: Account<'info, ProtocolConfigV0>,

    #[account(
        mut,
        seeds = [INTENT_SEED, intent.owner.as_ref(), &intent.intent_id.to_le_bytes()],
        bump = intent.bump,
    )]
    pub intent: Account<'info, IntentV0>,

    /// CHECK: Verified by address constraint against the Solana instructions sysvar.
    #[account(address = INSTRUCTIONS_SYSVAR_ID)]
    pub instructions_sysvar: UncheckedAccount<'info>,
}

pub fn handler(ctx: Context<RecordTickV0>, attestation: MarketAttestationV0) -> Result<()> {
    let config = &ctx.accounts.protocol_config;
    let intent = &mut ctx.accounts.intent;

    require!(!config.paused, IntentError::ProtocolPaused);
    require!(
        intent.status == IntentStatus::Armed,
        IntentError::IntentNotArmed
    );

    let now = Clock::get()?.unix_timestamp;
    require_gt!(intent.expires_at, now, IntentError::IntentExpired);

    // Guardrail 1: Sanity & freshness checks (fail closed on zero, stale, or future timestamps).
    require_gt!(attestation.price_e8, 0, IntentError::ZeroPrice);

    let max_future_ts = now
        .checked_add(MAX_FUTURE_SKEW_SECS)
        .ok_or_else(|| error!(IntentError::MathOverflow))?;
    require_gte!(
        max_future_ts,
        attestation.timestamp,
        IntentError::FutureAttestation
    );

    let age_secs = now
        .checked_sub(attestation.timestamp)
        .ok_or_else(|| error!(IntentError::MathOverflow))?;
    require_gte!(
        config.max_attestation_age_secs,
        age_secs,
        IntentError::StaleAttestation
    );

    // Guardrail 2: Monotonic replay protection + cooldown between consecutive confirmations.
    require_gt!(
        attestation.timestamp,
        intent.last_attestation_ts,
        IntentError::ReplayAttestation
    );
    let mut reset_stale_confirmations = false;
    if intent.confirmations > 0 {
        let elapsed = attestation
            .timestamp
            .checked_sub(intent.last_attestation_ts)
            .ok_or_else(|| error!(IntentError::MathOverflow))?;
        require_gte!(
            elapsed,
            intent.confirmation_cooldown_secs,
            IntentError::CooldownNotElapsed
        );
        let scaled_window = intent
            .confirmation_cooldown_secs
            .checked_mul(MAX_CONFIRMATION_WINDOW_MULTIPLIER)
            .ok_or_else(|| error!(IntentError::MathOverflow))?;
        let max_window = scaled_window.max(MIN_CONFIRMATION_WINDOW_SECS);
        if elapsed > max_window {
            reset_stale_confirmations = true;
        }
    }

    // Guardrail 3: Verify domain-separated Ed25519 CoinGecko attestation onchain.
    let expected_msg = serialize_attestation_message(
        ctx.program_id,
        &intent.key(),
        &intent.asset_id_hash,
        &attestation,
    );
    verify_ed25519_attestation(
        &ctx.accounts.instructions_sysvar.to_account_info(),
        &config.attester,
        &expected_msg,
    )?;

    // Guardrail 4: CoinGecko DEX pool liquidity & token security checks.
    require_gte!(
        attestation.pool_liquidity_usd_e2,
        intent.min_pool_liquidity_usd_e2,
        IntentError::InsufficientPoolLiquidity
    );
    require_gte!(
        intent.max_top10_holder_bps,
        attestation.top10_holder_bps,
        IntentError::HolderConcentrationTooHigh
    );
    if intent.reject_mint_authority {
        require_eq!(
            attestation.security_flags & FLAG_MINT_AUTHORITY_ACTIVE,
            0u8,
            IntentError::MintAuthorityActive
        );
    }
    if intent.reject_freeze_authority {
        require_eq!(
            attestation.security_flags & FLAG_FREEZE_AUTHORITY_ACTIVE,
            0u8,
            IntentError::FreezeAuthorityActive
        );
    }

    // Verify price satisfies trigger condition.
    let condition_met = match intent.trigger_condition {
        TriggerCondition::PriceAtOrBelow => attestation.price_e8 <= intent.target_price_e8,
        TriggerCondition::PriceAtOrAbove => attestation.price_e8 >= intent.target_price_e8,
    };
    require!(condition_met, IntentError::TriggerConditionNotMet);

    intent.confirmations = if reset_stale_confirmations {
        1
    } else {
        intent
            .confirmations
            .checked_add(1)
            .ok_or_else(|| error!(IntentError::MathOverflow))?
    };
    intent.last_attestation_ts = attestation.timestamp;
    intent.last_attested_price_e8 = attestation.price_e8;

    emit!(IntentTickRecordedV0 {
        intent: intent.key(),
        asset_id: intent.asset_id.clone(),
        price_e8: attestation.price_e8,
        attestation_ts: attestation.timestamp,
        confirmations: intent.confirmations,
        required_confirmations: intent.required_confirmations,
    });
    msg!("oracle tick recorded");
    Ok(())
}
