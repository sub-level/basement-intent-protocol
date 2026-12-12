use anchor_lang::prelude::*;

#[account]
#[derive(InitSpace)]
pub struct ProtocolConfigV0 {
    pub authority: Pubkey,
    pub treasury_token_owner: Pubkey,
    pub attester: Pubkey,
    pub protocol_fee_bps: u16,
    pub keeper_fee_bps: u16,
    pub max_attestation_age_secs: i64,
    pub paused: bool,
    pub bump: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug, InitSpace)]
pub enum TriggerCondition {
    /// Fires when `attested_price_e8 <= target_price_e8` (buy the dip).
    PriceAtOrBelow,
    /// Fires when `attested_price_e8 >= target_price_e8` (take profit / breakout).
    PriceAtOrAbove,
}

/// Every settle, revoke and expiry instruction closes the intent account, so this program writes only
/// `Armed`. `Executed` (1) and `Revoked` (2) stay in the enum so every stored byte value decodes.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug, InitSpace)]
pub enum IntentStatus {
    Armed,
    Executed,
    Revoked,
}

#[account]
#[derive(InitSpace)]
pub struct IntentV0 {
    pub owner: Pubkey,
    pub intent_id: u64,
    pub escrow_mint: Pubkey,
    pub destination_owner: Pubkey,
    pub asset_id_hash: [u8; 32],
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
    pub confirmations: u8,
    /// Intent creation time until the first tick, then the latest accepted attestation timestamp.
    /// Every attestation must be strictly greater (replay floor).
    pub last_attestation_ts: i64,
    pub last_attested_price_e8: u64,
    pub expires_at: i64,
    pub status: IntentStatus,
    pub bump: u8,
    pub escrow_bump: u8,
    /// Canonical asset id (`sol:<base58 mint>` or `cg:<coingecko coin id>`), validated onchain.
    /// `asset_id_hash == sha256(asset_id)`. Every field above keeps a fixed byte offset for
    /// `getProgramAccounts` memcmp filters; the fields below follow the variable-length string.
    #[max_len(64)]
    pub asset_id: String,
    /// Protocol fee (bps) copied from `ProtocolConfigV0` at create; execute charges this rate, so
    /// a later config change never applies to an existing intent.
    pub protocol_fee_bps: u16,
    /// Keeper fee (bps) copied from `ProtocolConfigV0` at create; execute charges this rate.
    pub keeper_fee_bps: u16,
    /// Sequence number of the last accepted attestation (0 until the first tick). Every
    /// attestation must carry a strictly greater sequence; a hit counts toward the current run only
    /// when its sequence is exactly `last_sequence + 1`.
    pub last_sequence: u64,
    /// CoinGecko's own update time (`source_updated_at`) of the last hit that counted toward a
    /// run (0 until the first). A hit whose source time is not newer is the same underlying
    /// price and does not add a confirmation.
    pub last_source_updated_at: i64,
    /// Attestation timestamp of the last hit that counted toward a run (a run start or a +1; 0
    /// until the first). The confirmation cooldown and the stale window are measured from it, so
    /// same-source hits (recorded, not counted) never move either clock.
    pub last_counted_ts: i64,
    /// How the intent is funded: `FUNDING_MODE_ESCROW` (0: `max_spend_amount` sits in the
    /// `["escrow", intent]` token account from create until settlement) or
    /// `FUNDING_MODE_DELEGATED` (1: the tokens stay in the owner's token account, and the owner's
    /// `OwnerSpenderV0` PDA is its approved delegate). Carved out of the first byte of `_reserved`,
    /// so every intent created before this field existed reads 0 (escrow).
    pub funding_mode: u8,
    /// Zeroed space for future fields. A new field must be carved out of this array (shrinking it
    /// by the field's size) so the account size and every existing offset stay the same.
    pub _reserved: [u8; 55],
}

/// The token delegate shared by all of one owner's delegated intents on one mint. PDA
/// `["spender", owner, mint]`; the owner's token account approves it for `reserved_total`.
///
/// One spender per owner + mint, not per intent: an SPL / Token-2022 token account has a single
/// delegate slot, so a per-intent delegate would let a second order silently replace the first
/// order's approval.
///
/// This program signs as the spender only in `execute_delegated_intent_v0`, for an Armed delegated
/// intent with this `owner` and `mint`, moving at most that intent's `spend_amount` (bounded by
/// its `max_spend_amount`) to its fixed destination owner and fee accounts. A leftover allowance
/// therefore lets the spender move funds only for the owner's remaining open delegated orders.
#[account]
#[derive(InitSpace)]
pub struct OwnerSpenderV0 {
    pub owner: Pubkey,
    pub mint: Pubkey,
    /// Sum of `max_spend_amount` over this owner's open (Armed) delegated intents on `mint`. Every
    /// owner-signed delegated instruction sets the token approval to this amount.
    pub reserved_total: u64,
    /// Number of this owner's open (Armed) delegated intents on `mint`.
    pub open_intents: u32,
    pub bump: u8,
    /// Zeroed space for future fields (carve new fields out of it; never grow the account).
    pub _reserved: [u8; 32],
}

/// Two-step authority transfer: created by `propose_authority_v0`, consumed by
/// `accept_authority_v0` (or closed by `cancel_authority_transfer_v0`). PDA `["pending_authority",
/// protocol_config]`, so at most one transfer is pending at a time.
#[account]
#[derive(InitSpace)]
pub struct PendingAuthorityV0 {
    pub config: Pubkey,
    pub new_authority: Pubkey,
    pub bump: u8,
    /// Zeroed space for future fields (carve new fields out of it; never grow the account).
    pub _reserved: [u8; 32],
}

/// Time-locked attester rotation: created by `propose_attester_v0`, applied by anyone with
/// `apply_attester_v0` once `eta` has passed, or closed by `cancel_attester_v0`. PDA
/// `["pending_attester", protocol_config]`, so at most one rotation is pending at a time.
#[account]
#[derive(InitSpace)]
pub struct PendingAttesterV0 {
    pub config: Pubkey,
    pub new_attester: Pubkey,
    /// Unix seconds (cluster clock) from which `apply_attester_v0` succeeds: proposal time +
    /// `ATTESTER_ROTATION_DELAY_SECS`.
    pub eta: i64,
    pub bump: u8,
    /// Zeroed space for future fields (carve new fields out of it; never grow the account).
    pub _reserved: [u8; 32],
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug)]
pub struct MarketAttestationV1 {
    /// USD price scaled by 1e8 (e.g. $125.50 = 12_550_000_000).
    pub price_e8: u64,
    /// DEX pool liquidity in USD cents (e.g. $250,000.00 = 25_000_000).
    pub pool_liquidity_usd_e2: u64,
    /// Share of supply held by top 10 holders in bps (0..=10_000).
    pub top10_holder_bps: u16,
    /// Bit 0 = mint authority active, Bit 1 = freeze authority active.
    pub security_flags: u8,
    /// Unix timestamp (seconds) when CoinGecko data was observed and signed.
    pub timestamp: i64,
    /// Attester's per-intent counter: starts at 1 and grows by 1 for every reading the attester
    /// signs for this intent, hit or miss. A gap tells the program a signed reading was withheld.
    pub sequence: u64,
    /// Unix seconds when CoinGecko last updated the attested price (its `last_updated_at`, or the
    /// attester's fetch time when the endpoint has none). Must be <= `timestamp`.
    pub source_updated_at: i64,
}

#[macro_export]
macro_rules! owner_spender_seeds {
    ($spender:expr) => {
        &[
            $crate::constants::SPENDER_SEED,
            $spender.owner.as_ref(),
            $spender.mint.as_ref(),
            &[$spender.bump],
        ]
    };
}

#[macro_export]
macro_rules! intent_seeds {
    ($intent:expr, $id_bytes:expr) => {
        &[
            $crate::constants::INTENT_SEED,
            $intent.owner.as_ref(),
            $id_bytes.as_ref(),
            &[$intent.bump],
        ]
    };
}

/// Emitted by `create_intent_v0`.
#[event]
pub struct IntentCreatedV0 {
    pub intent: Pubkey,
    pub owner: Pubkey,
    pub asset_id: String,
    pub asset_id_hash: [u8; 32],
    pub trigger_condition: TriggerCondition,
    pub target_price_e8: u64,
    pub max_spend_amount: u64,
    pub expires_at: i64,
}

/// Why a validly signed, fresh attestation did not count as a confirmation.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub enum TickMissReasonV0 {
    InsufficientPoolLiquidity,
    HolderConcentrationTooHigh,
    MintAuthorityActive,
    FreezeAuthorityActive,
    TriggerConditionNotMet,
    /// CoinGecko's own update time is more than `MAX_SOURCE_AGE_SECS` old.
    SourceStale,
}

/// Emitted by `record_tick_v1` when a validly signed attestation misses the trigger or fails a
/// guard. The intent's `confirmations` is reset to 0.
#[event]
pub struct IntentTickMissedV0 {
    pub intent: Pubkey,
    pub asset_id: String,
    pub price_e8: u64,
    pub attestation_ts: i64,
    pub reason: TickMissReasonV0,
    /// `confirmations` before this tick reset it to 0.
    pub previous_confirmations: u8,
    pub sequence: u64,
    pub source_updated_at: i64,
}

/// Emitted by `record_tick_v1` after a confirmation is recorded.
#[event]
pub struct IntentTickRecordedV0 {
    pub intent: Pubkey,
    pub asset_id: String,
    pub price_e8: u64,
    pub attestation_ts: i64,
    pub confirmations: u8,
    pub required_confirmations: u8,
    pub sequence: u64,
    pub source_updated_at: i64,
    /// True when the hit carried the same CoinGecko update as the last counted hit, so
    /// `confirmations` did not change.
    pub same_source: bool,
}

/// Emitted by `execute_intent_v0` after settlement.
#[event]
pub struct IntentExecutedV0 {
    pub intent: Pubkey,
    pub asset_id: String,
    pub keeper: Pubkey,
    pub spend_amount: u64,
    pub net_destination_amount: u64,
    pub protocol_fee: u64,
    pub keeper_fee: u64,
    pub refund_amount: u64,
}

/// Emitted by every delegated-mode instruction after it changes an `OwnerSpenderV0`:
/// `create_delegated_intent_v0`, `execute_delegated_intent_v0`, `revoke_delegated_intent_v0` and
/// `expire_delegated_intent_v0`. `approved_amount` is the delegated allowance the instruction set
/// on the owner's token account (`None` when it did not change the approval).
#[event]
pub struct OwnerSpenderUpdatedV0 {
    pub owner_spender: Pubkey,
    pub owner: Pubkey,
    pub mint: Pubkey,
    pub reserved_total: u64,
    pub open_intents: u32,
    pub approved_amount: Option<u64>,
}

/// Emitted by `expire_delegated_intent_v0` (permissionless close of an expired delegated intent).
#[event]
pub struct DelegatedIntentExpiredV0 {
    pub intent: Pubkey,
    pub asset_id: String,
    pub caller: Pubkey,
    /// The intent's `max_spend_amount`, removed from its spender's `reserved_total`.
    pub released_amount: u64,
}

/// Emitted by `refund_expired_intent_v0` (permissionless refund after expiry).
#[event]
pub struct IntentExpiredRefundedV0 {
    pub intent: Pubkey,
    pub asset_id: String,
    pub caller: Pubkey,
    pub refund_amount: u64,
}

/// Emitted by `revoke_intent_v0`.
#[event]
pub struct IntentRevokedV0 {
    pub intent: Pubkey,
    pub asset_id: String,
    pub refund_amount: u64,
}

/// Emitted by `accept_authority_v0` when `protocol_config.authority` changes.
#[event]
pub struct ProtocolAuthorityTransferredV0 {
    pub protocol_config: Pubkey,
    pub previous_authority: Pubkey,
    pub new_authority: Pubkey,
}

/// Emitted by `update_protocol_v0`: every updatable field before and after the call (equal when
/// the call left it unchanged).
#[event]
pub struct ProtocolConfigUpdatedV0 {
    pub protocol_config: Pubkey,
    pub authority: Pubkey,
    pub previous_treasury_token_owner: Pubkey,
    pub treasury_token_owner: Pubkey,
    pub previous_protocol_fee_bps: u16,
    pub protocol_fee_bps: u16,
    pub previous_keeper_fee_bps: u16,
    pub keeper_fee_bps: u16,
    pub previous_max_attestation_age_secs: i64,
    pub max_attestation_age_secs: i64,
    pub previous_paused: bool,
    pub paused: bool,
}

/// Emitted by `propose_authority_v0`.
#[event]
pub struct AuthorityTransferProposedV0 {
    pub protocol_config: Pubkey,
    pub authority: Pubkey,
    pub new_authority: Pubkey,
}

/// Emitted by `cancel_authority_transfer_v0`.
#[event]
pub struct AuthorityTransferCancelledV0 {
    pub protocol_config: Pubkey,
    pub authority: Pubkey,
    pub cancelled_new_authority: Pubkey,
}

/// Emitted by `propose_attester_v0`.
#[event]
pub struct AttesterRotationProposedV0 {
    pub protocol_config: Pubkey,
    pub authority: Pubkey,
    pub current_attester: Pubkey,
    pub new_attester: Pubkey,
    pub eta: i64,
}

/// Emitted by `apply_attester_v0` when `protocol_config.attester` changes.
#[event]
pub struct AttesterRotationAppliedV0 {
    pub protocol_config: Pubkey,
    pub caller: Pubkey,
    pub previous_attester: Pubkey,
    pub new_attester: Pubkey,
}

/// Emitted by `cancel_attester_v0`.
#[event]
pub struct AttesterRotationCancelledV0 {
    pub protocol_config: Pubkey,
    pub authority: Pubkey,
    pub cancelled_new_attester: Pubkey,
}
