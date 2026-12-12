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
    IntentStatus, IntentTickMissedV0, IntentTickRecordedV0, IntentV0, MarketAttestationV0,
    ProtocolConfigV0, TickMissReasonV0, TriggerCondition,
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

/// Returns the first guard or trigger the attestation fails, or `None` when it is a hit.
fn tick_miss_reason(
    intent: &IntentV0,
    attestation: &MarketAttestationV0,
) -> Option<TickMissReasonV0> {
    if attestation.pool_liquidity_usd_e2 < intent.min_pool_liquidity_usd_e2 {
        return Some(TickMissReasonV0::InsufficientPoolLiquidity);
    }
    if attestation.top10_holder_bps > intent.max_top10_holder_bps {
        return Some(TickMissReasonV0::HolderConcentrationTooHigh);
    }
    if intent.reject_mint_authority && attestation.security_flags & FLAG_MINT_AUTHORITY_ACTIVE != 0
    {
        return Some(TickMissReasonV0::MintAuthorityActive);
    }
    if intent.reject_freeze_authority
        && attestation.security_flags & FLAG_FREEZE_AUTHORITY_ACTIVE != 0
    {
        return Some(TickMissReasonV0::FreezeAuthorityActive);
    }
    let condition_met = match intent.trigger_condition {
        TriggerCondition::PriceAtOrBelow => attestation.price_e8 <= intent.target_price_e8,
        TriggerCondition::PriceAtOrAbove => attestation.price_e8 >= intent.target_price_e8,
    };
    if !condition_met {
        return Some(TickMissReasonV0::TriggerConditionNotMet);
    }
    None
}

/// Confirmation count after a hit. A stale gap restarts the count at 1; otherwise it grows by one
/// and stops at `required`, so it can never overflow `u8` however many hits arrive.
pub fn next_confirmations(current: u8, required: u8, reset_stale: bool) -> Result<u8> {
    if reset_stale {
        return Ok(1u8.min(required));
    }
    let incremented = current
        .checked_add(1)
        .ok_or_else(|| error!(IntentError::MathOverflow))?;
    Ok(incremented.min(required))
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

    // Guardrail 2: Monotonic replay protection.
    require_gt!(
        attestation.timestamp,
        intent.last_attestation_ts,
        IntentError::ReplayAttestation
    );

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

    // Guardrail 4: CoinGecko DEX pool liquidity, token security, and the trigger itself.
    // A signed, fresh reading that fails any of them is a miss: it breaks the run of consecutive
    // confirmations, so separated hits cannot add up to a trigger.
    if let Some(reason) = tick_miss_reason(intent, &attestation) {
        let previous_confirmations = intent.confirmations;
        intent.confirmations = 0;
        intent.last_attestation_ts = attestation.timestamp;
        intent.last_attested_price_e8 = attestation.price_e8;

        emit!(IntentTickMissedV0 {
            intent: intent.key(),
            asset_id: intent.asset_id.clone(),
            price_e8: attestation.price_e8,
            attestation_ts: attestation.timestamp,
            reason,
            previous_confirmations,
        });
        msg!("oracle tick missed; confirmations reset");
        return Ok(());
    }

    // Cooldown between consecutive confirmations; a gap longer than the window restarts at 1.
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

    intent.confirmations = next_confirmations(
        intent.confirmations,
        intent.required_confirmations,
        reset_stale_confirmations,
    )?;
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

#[cfg(test)]
mod tests {
    use super::next_confirmations;

    #[test]
    fn next_confirmations_counts_up_to_required() {
        assert_eq!(next_confirmations(0, 2, false).unwrap(), 1);
        assert_eq!(next_confirmations(1, 2, false).unwrap(), 2);
        assert_eq!(next_confirmations(0, 1, false).unwrap(), 1);
    }

    #[test]
    fn next_confirmations_saturates_at_required_and_never_overflows() {
        // A hit after the intent is already confirmed keeps the count at `required`.
        assert_eq!(next_confirmations(2, 2, false).unwrap(), 2);
        assert_eq!(next_confirmations(5, 5, false).unwrap(), 5);
        // 300 consecutive hits on a required=5 intent end at 5 (previously overflowed u8 at 255).
        let mut confirmations = 0u8;
        for _ in 0..300 {
            confirmations = next_confirmations(confirmations, 5, false).unwrap();
        }
        assert_eq!(confirmations, 5);
    }

    #[test]
    fn next_confirmations_stale_gap_restarts_at_one() {
        assert_eq!(next_confirmations(1, 3, true).unwrap(), 1);
        assert_eq!(next_confirmations(2, 3, true).unwrap(), 1);
    }
}
