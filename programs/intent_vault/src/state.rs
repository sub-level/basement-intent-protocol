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

/// `execute_intent_v0` and `revoke_intent_v0` close the intent account, so this program writes only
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
    /// `asset_id_hash == sha256(asset_id)`. Stored last so every fixed-size field above keeps a
    /// fixed byte offset for `getProgramAccounts` memcmp filters.
    #[max_len(64)]
    pub asset_id: String,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug)]
pub struct MarketAttestationV0 {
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
}

/// Emitted by `record_tick_v0` when a validly signed attestation misses the trigger or fails a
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
}

/// Emitted by `record_tick_v0` after a confirmation is recorded.
#[event]
pub struct IntentTickRecordedV0 {
    pub intent: Pubkey,
    pub asset_id: String,
    pub price_e8: u64,
    pub attestation_ts: i64,
    pub confirmations: u8,
    pub required_confirmations: u8,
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

/// Emitted by `revoke_intent_v0`.
#[event]
pub struct IntentRevokedV0 {
    pub intent: Pubkey,
    pub asset_id: String,
    pub refund_amount: u64,
}
