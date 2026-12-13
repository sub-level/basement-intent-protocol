/// Seed for the global `ProtocolConfigV0` PDA.
pub const PROTOCOL_CONFIG_SEED: &[u8] = b"protocol_config";

/// Seed prefix for a user's `IntentV0` PDA: `["intent", owner, intent_id_le]`.
pub const INTENT_SEED: &[u8] = b"intent";

/// Seed prefix for the `PendingAuthorityV0` PDA: `["pending_authority", protocol_config]`.
pub const PENDING_AUTHORITY_SEED: &[u8] = b"pending_authority";

/// Seed prefix for the `PendingAttesterV0` PDA: `["pending_attester", protocol_config]`.
pub const PENDING_ATTESTER_SEED: &[u8] = b"pending_attester";

/// Delay (seconds, 3_600 = 1 hour) between `propose_attester_v0` and the earliest
/// `apply_attester_v0`. A compromised authority cannot swap in its own price signer instantly:
/// keepers, owners, and monitors get an hour to see the `AttesterRotationProposedV0` event and
/// revoke. Pausing stays instant for emergencies.
pub const ATTESTER_ROTATION_DELAY_SECS: i64 = 3_600;

/// Seed prefix for an intent's token escrow PDA: `["escrow", intent_pubkey]`.
pub const ESCROW_SEED: &[u8] = b"escrow";

/// Seed prefix for an owner's delegated-mode token delegate `OwnerSpenderV0`:
/// `["spender", owner, mint]`.
pub const SPENDER_SEED: &[u8] = b"spender";

/// `IntentV0.funding_mode`: `max_spend_amount` is escrowed in the intent's token account at create.
pub const FUNDING_MODE_ESCROW: u8 = 0;
/// `IntentV0.funding_mode`: tokens stay in the owner's token account until the order fires; the
/// owner's `OwnerSpenderV0` is the approved delegate.
pub const FUNDING_MODE_DELEGATED: u8 = 1;

/// Domain separator prefixed to every Ed25519 CoinGecko attestation message.
/// Prevents cross-protocol or cross-purpose signature reuse.
pub const ATTESTATION_DOMAIN: &[u8] = b"BASEMENT_INTENT_V1";

/// Basis points denominator (10_000 bps = 100.00%).
pub const BPS_DENOMINATOR: u128 = 10_000;

/// Hard protocol fee ceiling: 100 bps = 1.00%.
pub const MAX_PROTOCOL_FEE_BPS: u16 = 100;

/// Hard keeper fee ceiling: 50 bps = 0.50%.
pub const MAX_KEEPER_FEE_BPS: u16 = 50;

/// Hard upper bound for `max_attestation_age_secs` (60 seconds). Execute re-checks that the last
/// confirmation is no older than this, so it bounds how stale the trigger can be at settlement.
pub const MAX_ATTESTATION_AGE_LIMIT_SECS: i64 = 60;

/// Allowed forward clock skew between attester wall clock and Solana cluster clock (15 seconds).
pub const MAX_FUTURE_SKEW_SECS: i64 = 15;

/// Bounds on required consecutive oracle confirmations (anti-flash-glitch).
pub const MIN_CONFIRMATIONS: u8 = 1;
pub const MAX_CONFIRMATIONS: u8 = 5;

/// Maximum elapsed window between consecutive confirmations before stale progress resets to 1.
/// Prevents a tick from days ago combining with a 1-second flash glitch later.
pub const MAX_CONFIRMATION_WINDOW_MULTIPLIER: i64 = 10;
pub const MIN_CONFIRMATION_WINDOW_SECS: i64 = 60;

/// Minimum `confirmation_cooldown_secs` (seconds) when `required_confirmations > 1`: readings closer
/// than 10 s apart sample the same CoinGecko refresh, so they would not be independent confirmations.
pub const MIN_CONFIRMATION_COOLDOWN_SECS: i64 = 10;

/// Maximum `confirmation_cooldown_secs` (86_400 s = 1 day). Bounds `cooldown * 10` (the stale
/// window) far below `i64::MAX`.
pub const MAX_CONFIRMATION_COOLDOWN_SECS: i64 = 86_400;

/// Fixed serialized byte length of the signed Ed25519 attestation payload:
/// 18 (domain) + 32 (program_id) + 32 (intent) + 32 (asset_id_hash)
/// + 8 (price_e8) + 8 (pool_liquidity_usd_e2) + 2 (top10_holder_bps)
/// + 1 (security_flags) + 8 (timestamp) + 8 (sequence) + 8 (source_updated_at) = 157 bytes.
pub const ATTESTATION_MESSAGE_LEN: usize = 157;

/// Maximum age (seconds, 900 = 15 minutes) of CoinGecko's own update time for the attested price,
/// measured against the cluster clock. An older source is a miss (`SourceStale`): a fresh signature
/// over a price CoinGecko stopped updating is not a fresh reading.
pub const MAX_SOURCE_AGE_SECS: i64 = 900;

/// Security flag bitmasks packed into `security_flags: u8`.
pub const FLAG_MINT_AUTHORITY_ACTIVE: u8 = 0b0000_0001;
pub const FLAG_FREEZE_AUTHORITY_ACTIVE: u8 = 0b0000_0010;

/// Maximum byte length of the canonical `IntentV0.asset_id` string (UTF-8 bytes, ASCII in practice).
/// 64 bytes fits `sol:` + a 44-char base58 mint (48 bytes) and `cg:` + 61-char CoinGecko coin ids.
pub const MAX_ASSET_ID_LEN: usize = 64;

/// Asset id prefix for any Solana SPL / Token-2022 mint, priced by CoinGecko onchain (GeckoTerminal)
/// endpoints: `sol:<base58 mint>`.
pub const ASSET_ID_PREFIX_SOLANA_MINT: &str = "sol:";

/// Asset id prefix for any CoinGecko coin id (coins, tokenized stocks, commodities), priced by
/// CoinGecko `/simple/price`: `cg:<coingecko coin id>`.
pub const ASSET_ID_PREFIX_COINGECKO_COIN: &str = "cg:";

/// `cg:` assets have no single DEX pool, holder distribution, or mint/freeze authority data, so
/// their intents must disable those guards with exactly these neutral values.
/// Neutral pool liquidity floor: $0.00 (USD cents).
pub const COIN_ASSET_MIN_POOL_LIQUIDITY_USD_E2: u64 = 0;
/// Neutral top-10 holder cap: 10_000 bps = 100.00% (no cap).
pub const COIN_ASSET_MAX_TOP10_HOLDER_BPS: u16 = 10_000;
