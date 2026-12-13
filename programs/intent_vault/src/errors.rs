use anchor_lang::prelude::*;

#[error_code]
pub enum IntentError {
    #[msg("Protocol is paused")]
    ProtocolPaused,
    #[msg("Fee exceeds protocol hard cap")]
    FeeTooHigh,
    #[msg("Max attestation age out of allowed range")]
    InvalidAttestationAge,
    #[msg("Target price must be greater than zero")]
    ZeroTargetPrice,
    #[msg("Max spend amount must be greater than zero")]
    ZeroSpendAmount,
    #[msg("Required confirmations must be between 1 and 5")]
    InvalidRequiredConfirmations,
    #[msg("Confirmation cooldown cannot be negative")]
    InvalidCooldown,
    #[msg("Max top-10 holder bps must be <= 10000")]
    InvalidHolderBps,
    #[msg("Intent expiration must be in the future")]
    InvalidExpiry,
    #[msg("Intent is not in Armed status")]
    IntentNotArmed,
    #[msg("Intent has expired")]
    IntentExpired,
    #[msg("Attested price must be greater than zero")]
    ZeroPrice,
    #[msg("Attestation timestamp is stale")]
    StaleAttestation,
    #[msg("Attestation timestamp is too far in the future")]
    FutureAttestation,
    #[msg("Attestation timestamp must be strictly greater than the last tick or the intent creation time")]
    ReplayAttestation,
    #[msg("Confirmation cooldown has not elapsed since last tick")]
    CooldownNotElapsed,
    #[msg("DEX pool liquidity is below intent minimum")]
    InsufficientPoolLiquidity,
    #[msg("Token top-10 holder concentration exceeds intent limit")]
    HolderConcentrationTooHigh,
    #[msg("Token mint authority is still active")]
    MintAuthorityActive,
    #[msg("Token freeze authority is still active")]
    FreezeAuthorityActive,
    #[msg("Market price has not satisfied intent trigger condition")]
    TriggerConditionNotMet,
    #[msg("Missing or invalid Ed25519 signature verification instruction")]
    InvalidEd25519Instruction,
    #[msg("Ed25519 signer does not match configured protocol attester")]
    InvalidAttester,
    #[msg("Ed25519 signed message does not match attested payload")]
    AttestationPayloadMismatch,
    #[msg("Intent has not reached required oracle confirmations")]
    InsufficientConfirmations,
    #[msg("Spend amount exceeds intent hard ceiling")]
    ExceedsMaxSpend,
    #[msg("Arithmetic overflow or conversion failure")]
    MathOverflow,
    #[msg("Pubkey cannot be the default zero address")]
    InvalidPubkey,
    #[msg("Min spend amount must be > 0 and <= max spend amount")]
    InvalidSpendBounds,
    #[msg("Spend amount is below intent minimum floor (anti-grief)")]
    BelowMinSpend,
    #[msg("Asset id must not be empty")]
    EmptyAssetId,
    #[msg("Asset id exceeds 64 bytes")]
    AssetIdTooLong,
    #[msg("Asset id prefix must be 'sol:' or 'cg:'")]
    UnsupportedAssetIdPrefix,
    #[msg("sol: asset id must be followed by a base58 32-byte Solana mint address")]
    InvalidSolanaMintAssetId,
    #[msg("cg: asset id must be followed by a CoinGecko coin id [a-z0-9-_.]")]
    InvalidCoinGeckoAssetId,
    #[msg("cg: intents must set min_pool_liquidity_usd_e2=0, max_top10_holder_bps=10000, reject_mint_authority=false, reject_freeze_authority=false")]
    CoinAssetGuardsNotNeutral,
    #[msg("Only the program upgrade authority can initialize the protocol")]
    UnauthorizedInitializer,
    #[msg("Escrow mint has the Token-2022 TransferFeeConfig extension")]
    MintTransferFeeNotSupported,
    #[msg("Escrow mint has the Token-2022 TransferHook extension")]
    MintTransferHookNotSupported,
    #[msg("Escrow mint has the Token-2022 PermanentDelegate extension")]
    MintPermanentDelegateNotSupported,
    #[msg("Confirmation cooldown must be >= 10 seconds when more than 1 confirmation is required")]
    CooldownTooShort,
    #[msg("Confirmation cooldown must be <= 86400 seconds")]
    CooldownTooLong,
    #[msg("Spaced confirmations cannot all fit before the intent expires")]
    CooldownExceedsExpiry,
    #[msg("Attestation sequence must be greater than the intent's last sequence")]
    StaleSequence,
    #[msg("Signer is not the protocol authority")]
    UnauthorizedAuthority,
    #[msg("Signer is not the proposed new authority")]
    UnauthorizedPendingAuthority,
    #[msg("Attestation source_updated_at must be <= its timestamp")]
    InvalidSourceTimestamp,
    #[msg("Intent has not expired yet")]
    IntentNotExpired,
    #[msg("Escrow mint Token-2022 extension data could not be parsed")]
    UnsupportedMintExtension,
    #[msg("Attester rotation delay has not elapsed")]
    AttesterRotationNotReady,
    #[msg("Attester must not be the protocol authority")]
    AttesterIsAuthority,
    #[msg("Intent's funding mode does not match this instruction (escrow vs delegated)")]
    WrongFundingMode,
    #[msg("Owner token account balance is below the intent's max spend amount")]
    InsufficientOwnerBalance,
    #[msg("Owner token account does not approve the owner spender PDA for the spend amount")]
    DelegationMissing,
    #[msg("Owner token account balance is below the spend amount")]
    DelegatedFundsUnavailable,
    #[msg("Owner token account is not the owner's associated token account for this mint and token program")]
    OwnerTokenAccountNotAta,
}
