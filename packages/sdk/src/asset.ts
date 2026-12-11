import { PublicKey } from "@solana/web3.js";

/** Max UTF-8 byte length of `IntentV0.asset_id` (mirrors `MAX_ASSET_ID_LEN` onchain). */
export const MAX_ASSET_ID_LEN = 64;
export const ASSET_ID_PREFIX_SOLANA_MINT = "sol:";
export const ASSET_ID_PREFIX_COINGECKO_COIN = "cg:";

const COINGECKO_COIN_ID_RE = /^[a-z0-9._-]+$/;

export type ParsedAssetId =
  | { kind: "sol"; assetId: string; mint: PublicKey }
  | { kind: "cg"; assetId: string; coingeckoId: string };

/**
 * Guard values every `cg:` intent must use: CoinGecko `/simple/price` has no DEX pool, holder
 * distribution, or mint/freeze authority data, so `create_intent_v0` rejects any other values
 * with `CoinAssetGuardsNotNeutral`.
 */
export const COIN_ASSET_NEUTRAL_GUARDS = {
  minPoolLiquidityUsdE2: 0n, // $0.00 floor
  maxTop10HolderBps: 10_000, // 100.00% (no cap)
  rejectMintAuthority: false,
  rejectFreezeAuthority: false,
} as const;

/**
 * Parses and validates an asset id with the same rules `create_intent_v0` enforces onchain.
 * Throws an Error whose message starts with the onchain error name.
 */
export function parseAssetId(assetId: string): ParsedAssetId {
  if (assetId.length === 0) {
    throw new Error("EmptyAssetId: asset id must not be empty");
  }
  if (Buffer.byteLength(assetId, "utf8") > MAX_ASSET_ID_LEN) {
    throw new Error(`AssetIdTooLong: asset id exceeds ${MAX_ASSET_ID_LEN} bytes`);
  }
  if (assetId.startsWith(ASSET_ID_PREFIX_SOLANA_MINT)) {
    const raw = assetId.slice(ASSET_ID_PREFIX_SOLANA_MINT.length);
    let mint: PublicKey;
    try {
      mint = new PublicKey(raw);
    } catch {
      throw new Error("InvalidSolanaMintAssetId: not a base58 32-byte mint");
    }
    if (mint.toBase58() !== raw || mint.equals(PublicKey.default)) {
      throw new Error("InvalidSolanaMintAssetId: not a canonical non-default mint");
    }
    return { kind: "sol", assetId, mint };
  }
  if (assetId.startsWith(ASSET_ID_PREFIX_COINGECKO_COIN)) {
    const coingeckoId = assetId.slice(ASSET_ID_PREFIX_COINGECKO_COIN.length);
    if (!COINGECKO_COIN_ID_RE.test(coingeckoId)) {
      throw new Error("InvalidCoinGeckoAssetId: coin id must match [a-z0-9-_.]+");
    }
    return { kind: "cg", assetId, coingeckoId };
  }
  throw new Error("UnsupportedAssetIdPrefix: asset id must start with 'sol:' or 'cg:'");
}

export function solanaMintAssetId(mint: PublicKey | string): string {
  return `${ASSET_ID_PREFIX_SOLANA_MINT}${typeof mint === "string" ? mint : mint.toBase58()}`;
}

export function coingeckoCoinAssetId(coingeckoId: string): string {
  return `${ASSET_ID_PREFIX_COINGECKO_COIN}${coingeckoId}`;
}
