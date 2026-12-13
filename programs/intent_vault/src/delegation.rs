//! Shared bookkeeping for delegated-mode intents (`IntentV0.funding_mode == FUNDING_MODE_DELEGATED`).
//!
//! Security model: in delegated mode the tokens stay in the owner's token account, whose delegate
//! is the owner's `OwnerSpenderV0` PDA (`["spender", owner, mint]`). This program signs as that PDA
//! in exactly one place, `execute_delegated_intent_v0`, and only for an Armed delegated intent
//! whose `owner` and `escrow_mint` are the spender's seeds, moving at most that intent's
//! `max_spend_amount` to its fixed destination owner and the fee accounts at its fixed rates.
//! `reserved_total` is the sum of `max_spend_amount` over the owner's open delegated intents on the
//! mint: every path that closes a delegated intent (execute, revoke, expire) subtracts it.
//!
//! The owner's token account is always the owner's associated token account for the mint and
//! token program (`is_owner_ata`), so the approval and the books describe one account, and a
//! keeper that derives the ATA can always find the funds.

use anchor_lang::prelude::*;
use anchor_lang::solana_program::program::invoke;
use anchor_spl::associated_token::get_associated_token_address_with_program_id;
use anchor_spl::token_2022::spl_token_2022;
use anchor_spl::token_2022::spl_token_2022::extension::cpi_guard::CpiGuard;
use anchor_spl::token_2022::spl_token_2022::extension::{
    BaseStateWithExtensions, StateWithExtensions,
};
use anchor_spl::token_2022::spl_token_2022::state::Account as Token2022Account;
use anchor_spl::token_2022::Token2022;
use anchor_spl::token_interface::{revoke, Mint, Revoke, TokenAccount, TokenInterface};

use crate::errors::IntentError;
use crate::state::{IntentV0, OwnerSpenderV0};

/// True when `token_account` is `owner`'s associated token account for `mint` under
/// `token_program`.
pub fn is_owner_ata(
    token_account: &Pubkey,
    owner: &Pubkey,
    mint: &Pubkey,
    token_program: &Pubkey,
) -> bool {
    *token_account == get_associated_token_address_with_program_id(owner, mint, token_program)
}

/// Removes a closing delegated intent from its spender's books.
pub fn release_reservation(spender: &mut OwnerSpenderV0, intent: &IntentV0) -> Result<()> {
    spender.reserved_total = spender
        .reserved_total
        .checked_sub(intent.max_spend_amount)
        .ok_or_else(|| error!(IntentError::MathOverflow))?;
    spender.open_intents = spender
        .open_intents
        .checked_sub(1)
        .ok_or_else(|| error!(IntentError::MathOverflow))?;
    Ok(())
}

/// The owner's token account, its mint, the owner (who signs this transaction) and the spender
/// PDA, for an owner-signed approval change.
pub struct OwnerApproval<'a, 'info> {
    pub token_program: &'a Interface<'info, TokenInterface>,
    pub owner_token_account: &'a InterfaceAccount<'info, TokenAccount>,
    pub mint: &'a InterfaceAccount<'info, Mint>,
    pub owner: AccountInfo<'info>,
    pub spender: AccountInfo<'info>,
}

/// Sets the owner token account's approval to exactly `amount` for the spender PDA. The owner is a
/// signer of the outer transaction, so its authority passes through the CPI (also when the owner
/// is a PDA signed for by its own program, e.g. a Squads vault).
///
/// Built with `spl_token_2022::instruction::approve_checked`, which accepts both the SPL Token and
/// the Token-2022 program id (the instruction layout is shared); anchor-spl 0.30.1 has no
/// interface wrapper for it.
pub fn approve_spender(approval: &OwnerApproval, amount: u64) -> Result<()> {
    let ix = spl_token_2022::instruction::approve_checked(
        approval.token_program.key,
        &approval.owner_token_account.key(),
        &approval.mint.key(),
        approval.spender.key,
        approval.owner.key,
        &[],
        amount,
        approval.mint.decimals,
    )?;
    invoke(
        &ix,
        &[
            approval.owner_token_account.to_account_info(),
            approval.mint.to_account_info(),
            approval.spender.clone(),
            approval.owner.clone(),
            approval.token_program.to_account_info(),
        ],
    )?;
    Ok(())
}

/// True when the token account has Token-2022 CPI Guard turned on. Token-2022 then refuses an
/// approve made through CPI (it still allows a revoke). Always false for an SPL Token account.
pub fn cpi_guard_locked(approval: &OwnerApproval) -> Result<bool> {
    if approval.token_program.key() != Token2022::id() {
        return Ok(false);
    }
    let info = approval.owner_token_account.to_account_info();
    let data = info.try_borrow_data()?;
    let account = StateWithExtensions::<Token2022Account>::unpack(&data)?;
    Ok(account
        .get_extension::<CpiGuard>()
        .map(|guard| bool::from(guard.lock_cpi))
        .unwrap_or(false))
}

/// After a revoke: lowers the approval to `reserved_total`, or clears it when nothing is reserved.
/// Returns the allowance it set (`Some(0)` for a cleared approval), or `None` when it changed
/// nothing. It changes nothing, so the revoke itself never fails on the approval, when:
/// - the spender PDA is not the account's current delegate: the owner has since approved another
///   delegate, and that approval belongs to someone else;
/// - the account is frozen: the token program refuses both approve and revoke on it;
/// - `reserved_total > 0` and Token-2022 CPI Guard is on: the token program refuses an approve
///   made through CPI.
///
/// In the last two cases the allowance stays above `reserved_total`. The spender PDA signs only
/// in `execute_delegated_intent_v0`, for the owner's remaining open delegated intents, each
/// bounded by its own `max_spend_amount`, so the leftover allowance can only serve those orders.
pub fn resync_spender_approval(
    approval: &OwnerApproval,
    reserved_total: u64,
) -> Result<Option<u64>> {
    let delegate_is_spender = approval
        .owner_token_account
        .delegate
        .map(|delegate| delegate == approval.spender.key())
        .unwrap_or(false);
    if !delegate_is_spender || approval.owner_token_account.is_frozen() {
        return Ok(None);
    }
    if reserved_total == 0 {
        revoke(CpiContext::new(
            approval.token_program.to_account_info(),
            Revoke {
                source: approval.owner_token_account.to_account_info(),
                authority: approval.owner.clone(),
            },
        ))?;
    } else {
        if cpi_guard_locked(approval)? {
            return Ok(None);
        }
        approve_spender(approval, reserved_total)?;
    }
    Ok(Some(reserved_total))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::constants::{FUNDING_MODE_DELEGATED, FUNDING_MODE_ESCROW};
    use crate::state::{IntentStatus, TriggerCondition};
    use std::str::FromStr;

    fn intent(max_spend_amount: u64, funding_mode: u8, asset_id: &str) -> IntentV0 {
        IntentV0 {
            owner: Pubkey::new_from_array([1; 32]),
            intent_id: 7,
            escrow_mint: Pubkey::new_from_array([2; 32]),
            destination_owner: Pubkey::new_from_array([3; 32]),
            asset_id_hash: [4; 32],
            trigger_condition: TriggerCondition::PriceAtOrBelow,
            target_price_e8: 1,
            min_pool_liquidity_usd_e2: 0,
            max_top10_holder_bps: 10_000,
            reject_mint_authority: false,
            reject_freeze_authority: false,
            min_spend_amount: 1,
            max_spend_amount,
            required_confirmations: 1,
            confirmation_cooldown_secs: 0,
            confirmations: 0,
            last_attestation_ts: 0,
            last_attested_price_e8: 0,
            expires_at: 0,
            status: IntentStatus::Armed,
            bump: 255,
            escrow_bump: 0,
            asset_id: asset_id.to_string(),
            protocol_fee_bps: 25,
            keeper_fee_bps: 10,
            last_sequence: 0,
            last_source_updated_at: 0,
            last_counted_ts: 0,
            funding_mode,
            _reserved: [0; 55],
        }
    }

    fn spender(reserved_total: u64, open_intents: u32) -> OwnerSpenderV0 {
        OwnerSpenderV0 {
            owner: Pubkey::new_from_array([1; 32]),
            mint: Pubkey::new_from_array([2; 32]),
            reserved_total,
            open_intents,
            bump: 254,
            _reserved: [0; 32],
        }
    }

    #[test]
    fn intent_layout_keeps_370_bytes_and_funding_mode_is_the_first_reserved_byte() {
        // 8-byte discriminator + IntentV0 = 370, unchanged by carving `funding_mode` out of
        // `_reserved` (56 -> 1 + 55).
        assert_eq!(8 + IntentV0::INIT_SPACE, 370);
        // owner 32 + mint 32 + reserved_total 8 + open_intents 4 + bump 1 + _reserved 32 = 109.
        assert_eq!(OwnerSpenderV0::INIT_SPACE, 109);

        // Borsh: the byte right after `last_counted_ts` is `funding_mode`. For "cg:bitcoin"
        // (10 bytes) that is 218 (asset_id offset) + 4 + 10 + 2 + 2 + 8 + 8 + 8 = 260 in account
        // data, i.e. 252 in the struct serialization (no discriminator).
        let escrow = intent(5, FUNDING_MODE_ESCROW, "cg:bitcoin")
            .try_to_vec()
            .unwrap();
        let delegated = intent(5, FUNDING_MODE_DELEGATED, "cg:bitcoin")
            .try_to_vec()
            .unwrap();
        assert_eq!(escrow.len(), 252 + 1 + 55);
        assert_eq!(escrow[252], 0);
        assert_eq!(delegated[252], 1);
        assert_eq!(escrow[..252], delegated[..252]);
        assert_eq!(escrow[253..], delegated[253..]);
    }

    #[test]
    fn is_owner_ata_matches_only_the_associated_token_account_seeds() {
        // Spec: ATA = PDA of [owner, token_program, mint] under the associated token program.
        let associated_token_program =
            Pubkey::from_str("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL").unwrap();
        let owner = Pubkey::new_from_array([1; 32]);
        let mint = Pubkey::new_from_array([2; 32]);
        let spl_token = Pubkey::from_str("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA").unwrap();
        let token_2022 = Pubkey::from_str("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb").unwrap();
        let (spl_ata, _) = Pubkey::find_program_address(
            &[owner.as_ref(), spl_token.as_ref(), mint.as_ref()],
            &associated_token_program,
        );
        let (t22_ata, _) = Pubkey::find_program_address(
            &[owner.as_ref(), token_2022.as_ref(), mint.as_ref()],
            &associated_token_program,
        );
        assert!(is_owner_ata(&spl_ata, &owner, &mint, &spl_token));
        assert!(is_owner_ata(&t22_ata, &owner, &mint, &token_2022));
        // The other token program's ATA, another owner's, or a keypair address: rejected.
        assert!(!is_owner_ata(&t22_ata, &owner, &mint, &spl_token));
        assert!(!is_owner_ata(&spl_ata, &mint, &owner, &spl_token));
        assert!(!is_owner_ata(
            &Pubkey::new_from_array([9; 32]),
            &owner,
            &mint,
            &spl_token
        ));
    }

    #[test]
    fn release_reservation_subtracts_exactly_and_fails_closed_on_underflow() {
        let mut books = spender(300, 2);
        release_reservation(&mut books, &intent(100, FUNDING_MODE_DELEGATED, "cg:x")).unwrap();
        assert_eq!(books.reserved_total, 200);
        assert_eq!(books.open_intents, 1);

        let mut short = spender(50, 1);
        assert_eq!(
            release_reservation(&mut short, &intent(100, FUNDING_MODE_DELEGATED, "cg:x"))
                .unwrap_err(),
            error!(IntentError::MathOverflow)
        );
        let mut no_open = spender(100, 0);
        assert_eq!(
            release_reservation(&mut no_open, &intent(100, FUNDING_MODE_DELEGATED, "cg:x"))
                .unwrap_err(),
            error!(IntentError::MathOverflow)
        );
    }
}
