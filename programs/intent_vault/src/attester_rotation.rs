use anchor_lang::prelude::*;

use crate::constants::ATTESTER_ROTATION_DELAY_SECS;
use crate::errors::IntentError;
use crate::state::{PendingAttesterV0, ProtocolConfigV0};

/// Earliest time a rotation proposed at `now` can be applied.
pub fn attester_rotation_eta(now: i64) -> Result<i64> {
    now.checked_add(ATTESTER_ROTATION_DELAY_SECS)
        .ok_or_else(|| error!(IntentError::MathOverflow))
}

/// Rejects the zero key and the authority as an attester: the price signer is a hot key and must
/// never share a key with the account that controls the protocol.
pub fn require_valid_attester(new_attester: &Pubkey, authority: &Pubkey) -> Result<()> {
    require_keys_neq!(*new_attester, Pubkey::default(), IntentError::InvalidPubkey);
    require_keys_neq!(*new_attester, *authority, IntentError::AttesterIsAuthority);
    Ok(())
}

/// Sets `config.attester` to the pending key once `now >= pending.eta`; returns the previous key.
/// Re-checks the key against the current authority, which may have changed since the proposal.
pub fn apply_pending_attester(
    config: &mut ProtocolConfigV0,
    pending: &PendingAttesterV0,
    now: i64,
) -> Result<Pubkey> {
    require_gte!(now, pending.eta, IntentError::AttesterRotationNotReady);
    require_valid_attester(&pending.new_attester, &config.authority)?;
    let previous_attester = config.attester;
    config.attester = pending.new_attester;
    Ok(previous_attester)
}

#[cfg(test)]
mod tests {
    use super::{apply_pending_attester, attester_rotation_eta};
    use crate::constants::ATTESTER_ROTATION_DELAY_SECS;
    use crate::errors::IntentError;
    use crate::state::{PendingAttesterV0, ProtocolConfigV0};
    use anchor_lang::prelude::Pubkey;

    fn config() -> ProtocolConfigV0 {
        ProtocolConfigV0 {
            authority: Pubkey::new_from_array([1u8; 32]),
            treasury_token_owner: Pubkey::new_from_array([2u8; 32]),
            attester: Pubkey::new_from_array([3u8; 32]),
            protocol_fee_bps: 25,
            keeper_fee_bps: 10,
            max_attestation_age_secs: 30,
            paused: false,
            bump: 255,
        }
    }

    fn pending(new_attester: Pubkey, eta: i64) -> PendingAttesterV0 {
        PendingAttesterV0 {
            config: Pubkey::new_from_array([9u8; 32]),
            new_attester,
            eta,
            bump: 254,
            _reserved: [0u8; 32],
        }
    }

    #[test]
    fn eta_is_one_hour_after_proposal() {
        assert_eq!(ATTESTER_ROTATION_DELAY_SECS, 3_600);
        assert_eq!(attester_rotation_eta(1_000).unwrap(), 4_600);
        assert_eq!(
            attester_rotation_eta(i64::MAX - 3_599).unwrap_err(),
            IntentError::MathOverflow.into()
        );
    }

    #[test]
    fn apply_before_eta_fails_and_leaves_the_attester() {
        let mut cfg = config();
        let new_attester = Pubkey::new_from_array([4u8; 32]);
        assert_eq!(
            apply_pending_attester(&mut cfg, &pending(new_attester, 4_600), 4_599).unwrap_err(),
            IntentError::AttesterRotationNotReady.into()
        );
        assert_eq!(cfg.attester, Pubkey::new_from_array([3u8; 32]));
    }

    #[test]
    fn apply_at_or_after_eta_sets_the_attester_and_returns_the_previous_one() {
        let new_attester = Pubkey::new_from_array([4u8; 32]);
        let mut at_eta = config();
        assert_eq!(
            apply_pending_attester(&mut at_eta, &pending(new_attester, 4_600), 4_600).unwrap(),
            Pubkey::new_from_array([3u8; 32])
        );
        assert_eq!(at_eta.attester, new_attester);

        let mut later = config();
        apply_pending_attester(&mut later, &pending(new_attester, 4_600), 90_000).unwrap();
        assert_eq!(later.attester, new_attester);
        // Nothing else in the config changes.
        assert_eq!(later.authority, Pubkey::new_from_array([1u8; 32]));
        assert_eq!(
            later.treasury_token_owner,
            Pubkey::new_from_array([2u8; 32])
        );
        assert_eq!(later.protocol_fee_bps, 25);
        assert_eq!(later.keeper_fee_bps, 10);
        assert_eq!(later.max_attestation_age_secs, 30);
        assert!(!later.paused);
    }

    #[test]
    fn apply_rejects_an_attester_that_became_the_authority() {
        // The authority was transferred to the proposed attester key after the proposal.
        let mut cfg = config();
        let new_attester = cfg.authority;
        assert_eq!(
            apply_pending_attester(&mut cfg, &pending(new_attester, 4_600), 5_000).unwrap_err(),
            IntentError::AttesterIsAuthority.into()
        );
        assert_eq!(cfg.attester, Pubkey::new_from_array([3u8; 32]));
    }
}
