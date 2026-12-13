use anchor_lang::prelude::*;
use anchor_lang::solana_program::sysvar::instructions::ID as INSTRUCTIONS_SYSVAR_ID;

use crate::constants::{
    FLAG_FREEZE_AUTHORITY_ACTIVE, FLAG_MINT_AUTHORITY_ACTIVE, INTENT_SEED,
    MAX_CONFIRMATION_WINDOW_MULTIPLIER, MAX_FUTURE_SKEW_SECS, MAX_SOURCE_AGE_SECS,
    MIN_CONFIRMATION_WINDOW_SECS, PROTOCOL_CONFIG_SEED,
};
use crate::errors::IntentError;
use crate::oracle::{serialize_attestation_message, verify_ed25519_attestation};
use crate::state::{
    IntentStatus, IntentTickMissedV0, IntentTickRecordedV0, IntentV0, MarketAttestationV1,
    ProtocolConfigV0, TickMissReasonV0, TriggerCondition,
};

#[derive(Accounts)]
pub struct RecordTickV1<'info> {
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

/// Returns the first check the attestation fails (source freshness, guards, trigger), or `None`
/// when it is a hit.
fn tick_miss_reason(
    intent: &IntentV0,
    attestation: &MarketAttestationV1,
    now: i64,
) -> Result<Option<TickMissReasonV0>> {
    let source_age_secs = now
        .checked_sub(attestation.source_updated_at)
        .ok_or_else(|| error!(IntentError::MathOverflow))?;
    if source_age_secs > MAX_SOURCE_AGE_SECS {
        return Ok(Some(TickMissReasonV0::SourceStale));
    }
    Ok(guard_or_trigger_miss(intent, attestation))
}

fn guard_or_trigger_miss(
    intent: &IntentV0,
    attestation: &MarketAttestationV1,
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

/// What a hit does to the run of confirmations.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HitOutcome {
    /// Next sequence of a run in progress with a newer CoinGecko update: +1 (cooldown applies).
    Continue,
    /// No run in progress, or a sequence gap (a signed reading was skipped or withheld): the run
    /// restarts at 1. A gap restarts even when the source is unchanged (fail closed).
    Restart,
    /// No gap, but CoinGecko has not updated the price since the last counted hit: the same
    /// underlying reading, so `confirmations` stays as it is.
    SameSource,
}

pub fn hit_outcome(
    confirmations: u8,
    last_sequence: u64,
    sequence: u64,
    last_source_updated_at: i64,
    source_updated_at: i64,
) -> Result<HitOutcome> {
    let continues = hit_continues_run(confirmations, last_sequence, sequence)?;
    if confirmations > 0 && !continues {
        return Ok(HitOutcome::Restart);
    }
    if source_updated_at <= last_source_updated_at {
        return Ok(HitOutcome::SameSource);
    }
    Ok(if continues {
        HitOutcome::Continue
    } else {
        HitOutcome::Restart
    })
}

/// Whether a hit extends the current run of confirmations: only when a run is in progress and the
/// hit's sequence directly follows the last accepted one. Anything else (no run yet, or a gap that
/// means a signed reading was skipped or withheld) restarts the run at 1.
pub fn hit_continues_run(confirmations: u8, last_sequence: u64, sequence: u64) -> Result<bool> {
    if confirmations == 0 {
        return Ok(false);
    }
    let next_sequence = last_sequence
        .checked_add(1)
        .ok_or_else(|| error!(IntentError::MathOverflow))?;
    Ok(sequence == next_sequence)
}

/// Confirmation count after a `Continue` hit at `timestamp`. The cooldown and the stale window
/// (`max(cooldown * 10, 60 s)`) are measured from `last_counted_ts`, the last hit that counted:
/// a hit inside the cooldown fails `CooldownNotElapsed`; one past the window restarts at 1.
pub fn continued_confirmations(
    current: u8,
    required: u8,
    cooldown_secs: i64,
    last_counted_ts: i64,
    timestamp: i64,
) -> Result<u8> {
    let elapsed = timestamp
        .checked_sub(last_counted_ts)
        .ok_or_else(|| error!(IntentError::MathOverflow))?;
    require_gte!(elapsed, cooldown_secs, IntentError::CooldownNotElapsed);
    let scaled_window = cooldown_secs
        .checked_mul(MAX_CONFIRMATION_WINDOW_MULTIPLIER)
        .ok_or_else(|| error!(IntentError::MathOverflow))?;
    let max_window = scaled_window.max(MIN_CONFIRMATION_WINDOW_SECS);
    next_confirmations(current, required, elapsed > max_window)
}

/// Confirmation count after a hit. A restart (new run, sequence gap, or stale gap) sets it to 1; otherwise it grows by one
/// and stops at `required`, so it can never overflow `u8` however many hits arrive.
pub fn next_confirmations(current: u8, required: u8, restart_run: bool) -> Result<u8> {
    if restart_run {
        return Ok(1u8.min(required));
    }
    let incremented = current
        .checked_add(1)
        .ok_or_else(|| error!(IntentError::MathOverflow))?;
    Ok(incremented.min(required))
}

pub fn handler(ctx: Context<RecordTickV1>, attestation: MarketAttestationV1) -> Result<()> {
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

    // Guardrail 4: The attester's per-intent sequence must strictly increase, so a signed reading
    // can be submitted at most once and never after a later one.
    require_gt!(
        attestation.sequence,
        intent.last_sequence,
        IntentError::StaleSequence
    );
    // CoinGecko's update time cannot be after the time the attester observed it.
    require_gte!(
        attestation.timestamp,
        attestation.source_updated_at,
        IntentError::InvalidSourceTimestamp
    );

    // Guardrail 5: CoinGecko source freshness, DEX pool liquidity, token security, and the
    // trigger itself. A signed, fresh reading that fails any of them is a miss: it breaks the run
    // of consecutive confirmations, so separated hits cannot add up to a trigger.
    if let Some(reason) = tick_miss_reason(intent, &attestation, now)? {
        let previous_confirmations = intent.confirmations;
        intent.confirmations = 0;
        intent.last_attestation_ts = attestation.timestamp;
        intent.last_attested_price_e8 = attestation.price_e8;
        intent.last_sequence = attestation.sequence;

        emit!(IntentTickMissedV0 {
            intent: intent.key(),
            asset_id: intent.asset_id.clone(),
            price_e8: attestation.price_e8,
            attestation_ts: attestation.timestamp,
            reason,
            previous_confirmations,
            sequence: attestation.sequence,
            source_updated_at: attestation.source_updated_at,
        });
        msg!("oracle tick missed; confirmations reset");
        return Ok(());
    }

    // A hit extends the run only when it directly follows the last accepted reading
    // (`sequence == last_sequence + 1`) and carries a newer CoinGecko update. A gap means the
    // attester signed a reading that was not submitted (possibly a withheld miss), so the run
    // restarts at 1. An unchanged source is the same price seen again: recorded, not counted.
    // Within a run, the cooldown applies and a gap longer than the stale window restarts at 1;
    // both are measured from the last counted hit, so same-source hits never move either clock.
    let outcome = hit_outcome(
        intent.confirmations,
        intent.last_sequence,
        attestation.sequence,
        intent.last_source_updated_at,
        attestation.source_updated_at,
    )?;
    match outcome {
        HitOutcome::SameSource => {}
        HitOutcome::Restart => {
            intent.confirmations =
                next_confirmations(intent.confirmations, intent.required_confirmations, true)?;
            intent.last_source_updated_at = attestation.source_updated_at;
            intent.last_counted_ts = attestation.timestamp;
        }
        HitOutcome::Continue => {
            intent.confirmations = continued_confirmations(
                intent.confirmations,
                intent.required_confirmations,
                intent.confirmation_cooldown_secs,
                intent.last_counted_ts,
                attestation.timestamp,
            )?;
            intent.last_source_updated_at = attestation.source_updated_at;
            intent.last_counted_ts = attestation.timestamp;
        }
    }
    intent.last_attestation_ts = attestation.timestamp;
    intent.last_attested_price_e8 = attestation.price_e8;
    intent.last_sequence = attestation.sequence;

    emit!(IntentTickRecordedV0 {
        intent: intent.key(),
        asset_id: intent.asset_id.clone(),
        price_e8: attestation.price_e8,
        attestation_ts: attestation.timestamp,
        confirmations: intent.confirmations,
        required_confirmations: intent.required_confirmations,
        sequence: attestation.sequence,
        source_updated_at: attestation.source_updated_at,
        same_source: outcome == HitOutcome::SameSource,
    });
    msg!("oracle tick recorded");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{
        continued_confirmations, hit_continues_run, hit_outcome, next_confirmations, HitOutcome,
    };
    use crate::errors::IntentError;

    #[test]
    fn continued_confirmations_measures_cooldown_and_window_from_the_last_counted_hit() {
        // cooldown 10 s, window max(10 * 10, 60) = 100 s; last counted hit at t = 1_000.
        // Exactly one cooldown after the last counted hit: +1.
        assert_eq!(continued_confirmations(1, 3, 10, 1_000, 1_010).unwrap(), 2);
        // Inside the cooldown: named error.
        assert_eq!(
            continued_confirmations(1, 3, 10, 1_000, 1_009).unwrap_err(),
            IntentError::CooldownNotElapsed.into()
        );
        // Exactly at the window edge (elapsed == 100): still continues.
        assert_eq!(continued_confirmations(1, 3, 10, 1_000, 1_100).unwrap(), 2);
        // Past the window (elapsed 101 > 100): restarts at 1, whatever was recorded in between.
        assert_eq!(continued_confirmations(2, 3, 10, 1_000, 1_101).unwrap(), 1);
        // Short cooldowns use the 60 s floor: cooldown 0 -> window 60.
        assert_eq!(continued_confirmations(1, 1, 0, 1_000, 1_060).unwrap(), 1);
        assert_eq!(continued_confirmations(1, 2, 0, 1_000, 1_060).unwrap(), 2);
        assert_eq!(continued_confirmations(1, 2, 0, 1_000, 1_061).unwrap(), 1);
        // A complete run stays complete on a continuing hit.
        assert_eq!(continued_confirmations(2, 2, 10, 1_000, 1_050).unwrap(), 2);
        // Overflow fails closed.
        assert_eq!(
            continued_confirmations(1, 2, 10, i64::MIN, 1).unwrap_err(),
            IntentError::MathOverflow.into()
        );
    }

    #[test]
    fn hit_outcome_counts_only_new_consecutive_coingecko_updates() {
        // First hit (no run): restart at 1.
        assert_eq!(hit_outcome(0, 0, 1, 0, 100).unwrap(), HitOutcome::Restart);
        // Next sequence, newer source: continue.
        assert_eq!(
            hit_outcome(1, 1, 2, 100, 160).unwrap(),
            HitOutcome::Continue
        );
        // Next sequence, same or older source: same underlying price, not counted.
        assert_eq!(
            hit_outcome(1, 1, 2, 100, 100).unwrap(),
            HitOutcome::SameSource
        );
        assert_eq!(
            hit_outcome(1, 1, 2, 100, 99).unwrap(),
            HitOutcome::SameSource
        );
        // No run (after a miss) and the source has not moved since the last counted hit: stays 0.
        assert_eq!(
            hit_outcome(0, 3, 4, 100, 100).unwrap(),
            HitOutcome::SameSource
        );
        // Sequence gap during a run restarts, whatever the source (fail closed).
        assert_eq!(hit_outcome(1, 1, 3, 100, 160).unwrap(), HitOutcome::Restart);
        assert_eq!(hit_outcome(2, 1, 3, 100, 100).unwrap(), HitOutcome::Restart);
    }

    #[test]
    fn hit_continues_run_only_on_the_next_sequence_of_a_run_in_progress() {
        // hit(1) then hit(2): consecutive.
        assert!(hit_continues_run(1, 1, 2).unwrap());
        assert!(hit_continues_run(2, 5, 6).unwrap());
        // hit(1), [seq 2 withheld], hit(3): gap restarts.
        assert!(!hit_continues_run(1, 1, 3).unwrap());
        // No run in progress (first hit, or after a miss): restart.
        assert!(!hit_continues_run(0, 0, 1).unwrap());
        assert!(!hit_continues_run(0, 2, 3).unwrap());
    }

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
