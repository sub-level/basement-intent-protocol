import { BN } from "@coral-xyz/anchor";
import {
  coingeckoCoinAssetId,
  FLAG_FREEZE_AUTHORITY_ACTIVE,
  FLAG_MINT_AUTHORITY_ACTIVE,
  parseAssetId,
  solanaMintAssetId,
} from "@basement-protocol/sdk";

export interface CoinGeckoConfig {
  apiKey: string;
  baseUrl: string;
  cacheTtlMs?: number;
}

export interface MarketSnapshot {
  /** Canonical onchain asset id: `sol:<mint>` or `cg:<coingecko id>`. */
  assetId: string;
  symbol: string;
  name: string;
  priceUsd: number;
  priceE8: BN;
  /** `sol:`: reserve of the deepest CoinGecko top pool. `cg:`: always 0 (no pool data). */
  poolLiquidityUsd: number;
  poolLiquidityUsdE2: BN;
  volume24hUsd: number;
  top10HolderBps: number;
  mintAuthorityActive: boolean;
  freezeAuthorityActive: boolean;
  securityFlags: number;
  gtScore: number | null;
  observedAtSecs: number;
  /**
   * Unix seconds when CoinGecko last updated the price. `cg:`: `/simple/price` `last_updated_at`.
   * `sol:`: the onchain token endpoint reports no price update time, so this is the fetch time
   * (`observedAtSecs`) and `sourceUpdatedAtIsFetchTime` is true.
   */
  sourceUpdatedAtSecs: number;
  sourceUpdatedAtIsFetchTime: boolean;
  source: "coingecko_onchain_solana" | "coingecko_market";
}

export interface HistoricalSummary {
  assetId: string;
  days: number;
  minPriceUsd: number;
  maxPriceUsd: number;
  latestPriceUsd: number;
  drawdownFromHighPct: number;
  points: Array<{ ts: number; price: number }>;
}

export interface CoinSearchHit {
  coingeckoId: string;
  symbol: string;
  name: string;
  marketCapRank: number | null;
}

export interface SolanaPoolSearchHit {
  poolAddress: string;
  poolName: string;
  baseTokenMint: string;
  baseTokenSymbol: string;
  reserveUsd: number;
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const PLAIN_DECIMAL_RE = /^\d+(\.\d+)?$/;

/**
 * Converts a non-negative decimal USD string/number to a fixed-point integer scaled by
 * `10^scale`, truncating extra digits. Plain decimal strings (as CoinGecko onchain returns them)
 * are converted with exact string arithmetic; numbers go through `toFixed`.
 */
export function decimalToScaledBN(value: string | number, scale: number): BN {
  if (typeof value === "string" && PLAIN_DECIMAL_RE.test(value)) {
    const [whole, frac = ""] = value.split(".");
    const digits = `${whole}${frac.padEnd(scale, "0").slice(0, scale)}`;
    return new BN(digits.replace(/^0+/, "") || "0", 10);
  }
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num) || num < 0) {
    throw new Error(`Invalid non-negative decimal value: ${value}`);
  }
  const fixed = num.toFixed(scale);
  const [whole, frac = ""] = fixed.split(".");
  const padded = `${whole}${frac.padEnd(scale, "0").slice(0, scale)}`;
  return new BN(padded.replace(/^0+/, "") || "0", 10);
}

export function loadCoinGeckoConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env
): CoinGeckoConfig {
  const apiKey = env.COINGECKO_API_KEY?.trim();
  const baseUrl = (
    env.COINGECKO_API_BASE_URL?.trim() || "https://pro-api.coingecko.com/api/v3"
  ).replace(/\/+$/, "");

  if (!apiKey) {
    throw new Error(
      "Missing COINGECKO_API_KEY environment variable. Copy .env.example to .env and set your key."
    );
  }
  return { apiKey, baseUrl, cacheTtlMs: 10_000 };
}

const MAX_CACHE_ENTRIES = 500;
const FETCH_TIMEOUT_MS = 10_000;

export class CoinGeckoAttesterClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly cacheTtlMs: number;
  private readonly cache = new Map<string, CacheEntry<unknown>>();

  constructor(config: CoinGeckoConfig) {
    if (!config.apiKey) {
      throw new Error("CoinGeckoAttesterClient requires a non-empty apiKey");
    }
    this.apiKey = config.apiKey;
    this.baseUrl = config.baseUrl.replace(/\/+$/, "");
    this.cacheTtlMs = config.cacheTtlMs ?? 10_000;
  }

  private async getJson<T>(path: string): Promise<T> {
    const now = Date.now();
    const cached = this.cache.get(path);
    if (cached && cached.expiresAt > now) {
      return cached.value as T;
    }

    const headerName = this.baseUrl.includes("pro-api.coingecko.com")
      ? "x-cg-pro-api-key"
      : "x-cg-demo-api-key";

    const res = await fetch(`${this.baseUrl}${path}`, {
      headers: {
        [headerName]: this.apiKey,
        accept: "application/json",
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });

    if (!res.ok) {
      throw new Error(`CoinGecko API error ${res.status} on ${path}`);
    }

    const json = (await res.json()) as T;
    if (this.cache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey !== undefined) {
        this.cache.delete(oldestKey);
      }
    }
    this.cache.set(path, { value: json, expiresAt: now + this.cacheTtlMs });
    return json;
  }

  /**
   * Resolves any canonical asset id to a live snapshot:
   * - `sol:<mint>` -> `/onchain/networks/solana/tokens/{mint}?include=top_pools` + `/info`
   * - `cg:<id>`    -> `/simple/price`
   */
  async fetchSnapshotByAssetId(assetId: string): Promise<MarketSnapshot> {
    const parsed = parseAssetId(assetId);
    return parsed.kind === "sol"
      ? this.fetchSolanaTokenSnapshot(parsed.mint.toBase58())
      : this.fetchCoinSnapshot(parsed.coingeckoId);
  }

  /**
   * Fetches live price, deepest top-pool reserve, 24h volume, mint/freeze authority, and
   * top-10 holder concentration for any Solana SPL / Token-2022 mint via CoinGecko Onchain API.
   *
   * Fails closed: throws when price or pool data is missing. Missing authority or holder data is
   * attested as worst case (authority active, top-10 = 100%), so any intent that checks it is
   * rejected onchain.
   */
  async fetchSolanaTokenSnapshot(mintAddress: string): Promise<MarketSnapshot> {
    const assetId = solanaMintAssetId(mintAddress);
    parseAssetId(assetId);
    const [tokenRes, infoRes] = await Promise.all([
      this.getJson<{
        data?: {
          attributes?: {
            address: string;
            name: string;
            symbol: string;
            price_usd: string | null;
            volume_usd?: { h24?: string | null };
          };
        };
        included?: Array<{
          type: string;
          attributes?: { reserve_in_usd?: string | null };
        }>;
      }>(`/onchain/networks/solana/tokens/${encodeURIComponent(mintAddress)}?include=top_pools`),
      this.getJson<{
        data?: {
          attributes?: {
            mint_authority?: string | null;
            freeze_authority?: string | null;
            holders?: {
              distribution_percentage?: { top_10?: string | null };
            } | null;
            gt_score?: number | null;
          };
        };
      }>(`/onchain/networks/solana/tokens/${encodeURIComponent(mintAddress)}/info`),
    ]);

    const t = tokenRes.data?.attributes;
    if (!t || !t.price_usd || !PLAIN_DECIMAL_RE.test(t.price_usd)) {
      throw new Error(`CoinGecko returned no USD price for ${assetId}`);
    }
    const priceE8 = decimalToScaledBN(t.price_usd, 8);
    if (priceE8.isZero()) {
      throw new Error(`CoinGecko USD price for ${assetId} rounds to zero at 1e-8`);
    }

    const poolReserves = (tokenRes.included ?? [])
      .filter((item) => item.type === "pool")
      .map((pool) => pool.attributes?.reserve_in_usd)
      .filter((r): r is string => typeof r === "string" && PLAIN_DECIMAL_RE.test(r));
    if (poolReserves.length === 0) {
      throw new Error(`CoinGecko returned no top pool reserve for ${assetId}`);
    }
    const topPoolReserve = poolReserves.reduce((best, r) =>
      decimalToScaledBN(r, 2).gt(decimalToScaledBN(best, 2)) ? r : best
    );

    const info = infoRes.data?.attributes ?? {};
    const mintAuthorityActive = (info.mint_authority ?? "yes").toLowerCase() !== "no";
    const freezeAuthorityActive = (info.freeze_authority ?? "yes").toLowerCase() !== "no";

    const top10Raw = info.holders?.distribution_percentage?.top_10;
    const top10Pct = top10Raw != null && Number.isFinite(Number(top10Raw)) ? Number(top10Raw) : 100;
    const top10HolderBps = Math.min(10_000, Math.max(0, Math.round(top10Pct * 100)));

    // The onchain token endpoint carries no price update time: the fetch time stands in for it.
    const observedAtSecs = Math.floor(Date.now() / 1000);

    let securityFlags = 0;
    if (mintAuthorityActive) securityFlags |= FLAG_MINT_AUTHORITY_ACTIVE;
    if (freezeAuthorityActive) securityFlags |= FLAG_FREEZE_AUTHORITY_ACTIVE;

    return {
      assetId,
      symbol: t.symbol,
      name: t.name,
      priceUsd: Number(t.price_usd),
      priceE8,
      poolLiquidityUsd: Number(topPoolReserve),
      poolLiquidityUsdE2: decimalToScaledBN(topPoolReserve, 2),
      volume24hUsd: Number(t.volume_usd?.h24 ?? 0),
      top10HolderBps,
      mintAuthorityActive,
      freezeAuthorityActive,
      securityFlags,
      gtScore: info.gt_score ?? null,
      observedAtSecs,
      sourceUpdatedAtSecs: observedAtSecs,
      sourceUpdatedAtIsFetchTime: true,
      source: "coingecko_onchain_solana",
    };
  }

  /**
   * Fetches the live USD price for any CoinGecko coin id (BTC, tokenized stocks such as
   * xStocks, commodities such as PAX Gold) via `/simple/price`.
   *
   * `cg:` assets have no single DEX pool, holder distribution, or mint/freeze authority data.
   * Their intents are forced onchain to neutral guards, and this snapshot attests
   * pool liquidity 0, top-10 0 bps, and security flags 0. Throws when the price is missing.
   */
  async fetchCoinSnapshot(coingeckoId: string): Promise<MarketSnapshot> {
    const assetId = coingeckoCoinAssetId(coingeckoId);
    parseAssetId(assetId);
    const res = await this.getJson<
      Record<string, { usd?: number; usd_24h_vol?: number; last_updated_at?: number }>
    >(
      `/simple/price?ids=${encodeURIComponent(coingeckoId)}&vs_currencies=usd&include_24hr_vol=true&include_last_updated_at=true&precision=full`
    );

    const entry = Object.hasOwn(res, coingeckoId) ? res[coingeckoId] : undefined;
    if (!entry || typeof entry.usd !== "number" || !(entry.usd > 0)) {
      throw new Error(`CoinGecko returned no USD price for ${assetId}`);
    }
    const priceE8 = decimalToScaledBN(entry.usd, 8);
    if (priceE8.isZero()) {
      throw new Error(`CoinGecko USD price for ${assetId} rounds to zero at 1e-8`);
    }
    // Fail closed: without CoinGecko's update time the program cannot tell a stale price.
    if (
      typeof entry.last_updated_at !== "number" ||
      !Number.isSafeInteger(entry.last_updated_at) ||
      entry.last_updated_at <= 0
    ) {
      throw new Error(`CoinGecko returned no last_updated_at for ${assetId}`);
    }
    const observedAtSecs = Math.floor(Date.now() / 1000);

    return {
      assetId,
      symbol: coingeckoId.toUpperCase(),
      name: coingeckoId,
      priceUsd: entry.usd,
      priceE8,
      poolLiquidityUsd: 0,
      poolLiquidityUsdE2: new BN(0),
      volume24hUsd: entry.usd_24h_vol ?? 0,
      top10HolderBps: 0,
      mintAuthorityActive: false,
      freezeAuthorityActive: false,
      securityFlags: 0,
      gtScore: null,
      observedAtSecs,
      // CoinGecko's clock can run a little ahead of ours; never attest an update after the
      // observation (the program requires source_updated_at <= timestamp).
      sourceUpdatedAtSecs: Math.min(entry.last_updated_at, observedAtSecs),
      sourceUpdatedAtIsFetchTime: false,
      source: "coingecko_market",
    };
  }

  /** CoinGecko `/search?query=`: coins (incl. tokenized stocks and commodities). */
  async searchCoins(query: string): Promise<CoinSearchHit[]> {
    const res = await this.getJson<{
      coins?: Array<{ id: string; symbol: string; name: string; market_cap_rank?: number | null }>;
    }>(`/search?query=${encodeURIComponent(query)}`);
    return (res.coins ?? []).map((c) => ({
      coingeckoId: c.id,
      symbol: c.symbol,
      name: c.name,
      marketCapRank: c.market_cap_rank ?? null,
    }));
  }

  /** CoinGecko `/onchain/search/pools?network=solana`: long-tail Solana tokens by pool. */
  async searchSolanaPools(query: string): Promise<SolanaPoolSearchHit[]> {
    const res = await this.getJson<{
      data?: Array<{
        attributes?: { address?: string; name?: string; reserve_in_usd?: string | null };
        relationships?: { base_token?: { data?: { id?: string } } };
      }>;
    }>(`/onchain/search/pools?query=${encodeURIComponent(query)}&network=solana`);
    const hits: SolanaPoolSearchHit[] = [];
    for (const pool of res.data ?? []) {
      const baseId = pool.relationships?.base_token?.data?.id ?? "";
      const name = pool.attributes?.name ?? "";
      if (!baseId.startsWith("solana_") || !pool.attributes?.address) continue;
      hits.push({
        poolAddress: pool.attributes.address,
        poolName: name,
        baseTokenMint: baseId.slice("solana_".length),
        baseTokenSymbol: name.split(" / ")[0]?.trim() ?? "",
        reserveUsd: Number(pool.attributes.reserve_in_usd ?? 0),
      });
    }
    return hits;
  }

  /**
   * Fetches historical USD prices for backtesting & drawdown context.
   */
  async fetchHistoricalSummary(
    coingeckoId: string,
    days = 30
  ): Promise<HistoricalSummary> {
    const res = await this.getJson<{ prices: Array<[number, number]> }>(
      `/coins/${encodeURIComponent(coingeckoId)}/market_chart?vs_currency=usd&days=${days}`
    );

    if (!res.prices || res.prices.length === 0) {
      throw new Error(`No historical prices returned for ${coingeckoId}`);
    }

    let minPriceUsd = Infinity;
    let maxPriceUsd = -Infinity;
    const points = res.prices.map(([ts, price]) => {
      if (price < minPriceUsd) minPriceUsd = price;
      if (price > maxPriceUsd) maxPriceUsd = price;
      return { ts, price };
    });

    const latestPriceUsd = points[points.length - 1].price;
    const drawdownFromHighPct =
      maxPriceUsd > 0 ? ((maxPriceUsd - latestPriceUsd) / maxPriceUsd) * 100 : 0;

    return {
      assetId: `cg:${coingeckoId}`,
      days,
      minPriceUsd,
      maxPriceUsd,
      latestPriceUsd,
      drawdownFromHighPct: Number(drawdownFromHighPct.toFixed(2)),
      points,
    };
  }
}
