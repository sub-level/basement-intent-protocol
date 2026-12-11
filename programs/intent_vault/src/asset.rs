use std::str::FromStr;

use anchor_lang::prelude::*;
use anchor_lang::solana_program::hash::hash;

use crate::constants::{
    ASSET_ID_PREFIX_COINGECKO_COIN, ASSET_ID_PREFIX_SOLANA_MINT, MAX_ASSET_ID_LEN,
};
use crate::errors::IntentError;

/// Which CoinGecko pricing source an asset id resolves to.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum AssetKind {
    /// `sol:<base58 mint>`: CoinGecko onchain token + pool + holder/authority data.
    SolanaMint,
    /// `cg:<coingecko coin id>`: CoinGecko `/simple/price` only (no pool/holder/authority data).
    CoinGeckoCoin,
}

/// Validates a canonical asset id string and returns its kind.
///
/// - `sol:` must be followed by a base58 string that decodes to exactly 32 bytes and is not the
///   default (all-zero) pubkey. Base58 is a bijection on 32-byte values, so each mint has exactly
///   one accepted `sol:` string and therefore exactly one `asset_id_hash`.
/// - `cg:` must be followed by a non-empty CoinGecko coin id made of `[a-z0-9-_.]`.
pub fn validate_asset_id(asset_id: &str) -> Result<AssetKind> {
    require!(!asset_id.is_empty(), IntentError::EmptyAssetId);
    require_gte!(
        MAX_ASSET_ID_LEN,
        asset_id.len(),
        IntentError::AssetIdTooLong
    );

    if let Some(mint) = asset_id.strip_prefix(ASSET_ID_PREFIX_SOLANA_MINT) {
        let mint_pubkey =
            Pubkey::from_str(mint).map_err(|_| error!(IntentError::InvalidSolanaMintAssetId))?;
        require_keys_neq!(
            mint_pubkey,
            Pubkey::default(),
            IntentError::InvalidSolanaMintAssetId
        );
        return Ok(AssetKind::SolanaMint);
    }

    if let Some(coin_id) = asset_id.strip_prefix(ASSET_ID_PREFIX_COINGECKO_COIN) {
        require!(
            !coin_id.is_empty()
                && coin_id.bytes().all(|b| {
                    b.is_ascii_lowercase()
                        || b.is_ascii_digit()
                        || b == b'-'
                        || b == b'_'
                        || b == b'.'
                }),
            IntentError::InvalidCoinGeckoAssetId
        );
        return Ok(AssetKind::CoinGeckoCoin);
    }

    err!(IntentError::UnsupportedAssetIdPrefix)
}

/// SHA-256 of the exact UTF-8 asset id bytes. This is the `asset_id_hash` every Ed25519
/// attestation is bound to.
pub fn hash_asset_id(asset_id: &str) -> [u8; 32] {
    hash(asset_id.as_bytes()).to_bytes()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn err_of(asset_id: &str) -> Error {
        validate_asset_id(asset_id).unwrap_err()
    }

    #[test]
    fn accepts_both_prefixes() {
        assert_eq!(
            validate_asset_id("sol:DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263").unwrap(),
            AssetKind::SolanaMint
        );
        assert_eq!(
            validate_asset_id("cg:pax-gold").unwrap(),
            AssetKind::CoinGeckoCoin
        );
        let max = format!("cg:{}", "a".repeat(61));
        assert_eq!(validate_asset_id(&max).unwrap(), AssetKind::CoinGeckoCoin);
    }

    #[test]
    fn rejects_bad_ids_with_named_errors() {
        assert_eq!(err_of(""), error!(IntentError::EmptyAssetId));
        assert_eq!(
            err_of(&format!("cg:{}", "a".repeat(62))),
            error!(IntentError::AssetIdTooLong)
        );
        assert_eq!(
            err_of("eth:0xabc"),
            error!(IntentError::UnsupportedAssetIdPrefix)
        );
        assert_eq!(
            err_of("SOL:So11111111111111111111111111111111111111112"),
            error!(IntentError::UnsupportedAssetIdPrefix)
        );
        assert_eq!(
            err_of("sol:"),
            error!(IntentError::InvalidSolanaMintAssetId)
        );
        assert_eq!(
            err_of("sol:0OIl"),
            error!(IntentError::InvalidSolanaMintAssetId)
        );
        assert_eq!(
            err_of("sol:11111111111111111111111111111111"),
            error!(IntentError::InvalidSolanaMintAssetId)
        );
        assert_eq!(err_of("cg:"), error!(IntentError::InvalidCoinGeckoAssetId));
        assert_eq!(
            err_of("cg:Bitcoin"),
            error!(IntentError::InvalidCoinGeckoAssetId)
        );
        assert_eq!(
            err_of("cg:bit coin"),
            error!(IntentError::InvalidCoinGeckoAssetId)
        );
    }
}
