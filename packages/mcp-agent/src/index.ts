import {
  CoinGeckoAttesterClient,
  decimalToScaledBN,
  HistoricalSummary,
  MarketSnapshot,
} from "@basement-protocol/attester";
import {
  coingeckoCoinAssetId,
  COIN_ASSET_NEUTRAL_GUARDS,
  hashAssetId,
  parseAssetId,
  solanaMintAssetId,
} from "@basement-protocol/sdk";

export interface KnownAsset {
  symbol: string;
  label: string;
  /** Canonical onchain asset id: `sol:<mint>` or `cg:<coingecko id>`. */
  assetId: string;
  /** CoinGecko coin id for 30d history, when one exists. */
  coingeckoId?: string;
  category: "solana_token" | "tokenized_rwa" | "tokenized_stock" | "major_crypto";
}

/**
 * Agent shortcuts for common tickers. Resolution does not depend on this list: any other name is
 * resolved through CoinGecko search, and the keeper resolves from the onchain `asset_id`.
 */
export const KNOWN_ASSETS: KnownAsset[] = [
  {
    symbol: "SOL",
    label: "Wrapped SOL (Solana)",
    assetId: "sol:So11111111111111111111111111111111111111112",
    coingeckoId: "solana",
    category: "major_crypto",
  },
  {
    symbol: "BONK",
    label: "Bonk (Solana Long-Tail)",
    assetId: "sol:DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
    coingeckoId: "bonk",
    category: "solana_token",
  },
  {
    symbol: "JUP",
    label: "Jupiter (Solana)",
    assetId: "sol:JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
    coingeckoId: "jupiter-exchange-solana",
    category: "solana_token",
  },
  {
    symbol: "CARDS",
    label: "Collector Crypt (Solana RWA)",
    assetId: "sol:CARDSccUMFKoPRZxt5vt3ksUbxEFEcnZ3H2pd3dKxYjp",
    coingeckoId: "collector-crypt",
    category: "tokenized_rwa",
  },
  {
    symbol: "NVDAX",
    label: "NVIDIA xStock (Tokenized Stock)",
    assetId: "cg:nvidia-xstock",
    coingeckoId: "nvidia-xstock",
    category: "tokenized_stock",
  },
  {
    symbol: "PAXG",
    label: "PAX Gold (Tokenized Commodity)",
    assetId: "cg:pax-gold",
    coingeckoId: "pax-gold",
    category: "tokenized_rwa",
  },
  {
    symbol: "BTC",
    label: "Bitcoin",
    assetId: "cg:bitcoin",
    coingeckoId: "bitcoin",
    category: "major_crypto",
  },
];

/** "Stock (or any asset) as trigger, slab as purchase" prompts the parser is built for. */
export const EXAMPLE_PROMPTS: string[] = [
  "If NVDAx drops below $160, spend up to 300 USDC on this PSA 10 Charizard slab",
  "When TSLAx rises above $450, spend up to 250 USDC on this PSA 9 Blastoise slab",
  "If gold (PAXG) drops below $3,900, spend up to 500 USDC on this vaulted PSA 10 Umbreon slab",
  "If BONK drops below $0.000003 with $500k liquidity, spend up to 80 USDC to buy this vaulted PSA 10 Pikachu slab",
];

export interface ResolvedAsset {
  symbol: string;
  label: string;
  assetId: string;
  kind: "sol" | "cg";
  coingeckoId?: string;
  resolvedVia:
    | "explicit_asset_id"
    | "explicit_mint"
    | "shortcut"
    | "coingecko_search"
    | "coingecko_onchain_pool_search";
}

export interface ParsedIntentRule {
  rawPrompt: string;
  asset: ResolvedAsset;
  condition: "priceAtOrBelow" | "priceAtOrAbove";
  targetPriceUsd: number;
  maxSpendUsdc: number;
  minPoolLiquidityUsd: number;
  maxTop10HolderBps: number;
  rejectMintAuthority: boolean;
  rejectFreezeAuthority: boolean;
  requiredConfirmations: number;
  confirmationCooldownSecs: number;
  targetDescription: string;
}

export interface SafetyFinding {
  code: string;
  status: "pass" | "warn" | "block";
  message: string;
}

export interface GroundedIntentProposal {
  rule: ParsedIntentRule;
  liveSnapshot: MarketSnapshot;
  history30d: HistoricalSummary | null;
  safetyFindings: SafetyFinding[];
  wouldTriggerNow: boolean;
  historicalHits30d: number;
  onchainArgs: {
    assetId: string;
    assetIdHashHex: string;
    triggerCondition: "priceAtOrBelow" | "priceAtOrAbove";
    targetPriceE8: string;
    minPoolLiquidityUsdE2: string;
    maxTop10HolderBps: number;
    rejectMintAuthority: boolean;
    rejectFreezeAuthority: boolean;
    maxSpendBaseUnits: string;
    requiredConfirmations: number;
    confirmationCooldownSecs: number;
  };
}

const EXPLICIT_ASSET_ID_RE = /\b((?:sol|cg):[A-Za-z0-9._-]+)/;
const BASE58_MINT_RE = /\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/;
const ONCHAIN_GUARD_HINT_RE = /\b(liquidity|pool|holders?|rug|mint authority|freeze authority)\b/i;
const TRIGGER_VERB =
  "drops|dips|falls|goes|rises|pumps|climbs|hits|reaches|crosses|breaks|is|trades|moves";

/**
 * Extracts the asset name from prompts like "If NVDAx drops below $160 ..." or
 * "When gold (PAXG) rises above ...". Prefers a parenthesised ticker when present.
 */
export function extractAssetQuery(prompt: string): string | null {
  const m = prompt.match(
    new RegExp(`\\b(?:if|when|once)\\s+(.+?)\\s+(?:${TRIGGER_VERB})\\b`, "i")
  );
  if (!m) return null;
  const phrase = m[1].replace(/\b(the|price of|token|stock|coin)\b/gi, " ").trim();
  const paren = phrase.match(/\(([^)]+)\)/);
  const query = (paren ? paren[1] : phrase).replace(/[^\w.\- ]/g, " ").trim();
  return query.length > 0 ? query : null;
}

function findShortcut(prompt: string): KnownAsset | undefined {
  const lower = prompt.toLowerCase();
  return KNOWN_ASSETS.find(
    (a) =>
      new RegExp(`\\b${a.symbol.toLowerCase()}\\b`).test(lower) ||
      (a.coingeckoId !== undefined && new RegExp(`\\b${a.coingeckoId}\\b`).test(lower))
  );
}

/**
 * Resolves the trigger asset of a prompt to a canonical asset id. Order:
 * 1. explicit `sol:`/`cg:` id, 2. pasted base58 mint, 3. KNOWN_ASSETS shortcut,
 * 4. CoinGecko `/search` (coins, tokenized stocks, commodities) and
 *    `/onchain/search/pools?network=solana` (long tail). When the prompt asks for pool/holder
 *    guards, a Solana pool hit is preferred because only `sol:` assets carry that data.
 * Throws when nothing resolves; never falls back to a default asset.
 */
export async function resolveAssetForPrompt(
  client: CoinGeckoAttesterClient,
  prompt: string
): Promise<ResolvedAsset> {
  const explicit = prompt.match(EXPLICIT_ASSET_ID_RE);
  if (explicit) {
    const parsed = parseAssetId(explicit[1]);
    const ref = parsed.kind === "sol" ? parsed.mint.toBase58() : parsed.coingeckoId;
    return {
      symbol: ref.slice(0, 10).toUpperCase(),
      label: parsed.assetId,
      assetId: parsed.assetId,
      kind: parsed.kind,
      coingeckoId: parsed.kind === "cg" ? parsed.coingeckoId : undefined,
      resolvedVia: "explicit_asset_id",
    };
  }

  const mint = prompt.match(BASE58_MINT_RE);
  if (mint) {
    const parsed = parseAssetId(solanaMintAssetId(mint[0]));
    return {
      symbol: mint[0].slice(0, 6),
      label: `Solana Token (${mint[0].slice(0, 8)}...)`,
      assetId: parsed.assetId,
      kind: "sol",
      resolvedVia: "explicit_mint",
    };
  }

  const shortcut = findShortcut(prompt);
  if (shortcut) {
    return {
      symbol: shortcut.symbol,
      label: shortcut.label,
      assetId: shortcut.assetId,
      kind: shortcut.assetId.startsWith("sol:") ? "sol" : "cg",
      coingeckoId: shortcut.coingeckoId,
      resolvedVia: "shortcut",
    };
  }

  const query = extractAssetQuery(prompt);
  if (!query) {
    throw new Error(
      "Could not find a trigger asset in the prompt. Try: 'If <asset> drops below $<price>, ...'"
    );
  }

  const [coins, pools] = await Promise.all([
    client.searchCoins(query),
    client.searchSolanaPools(query),
  ]);
  const q = query.toLowerCase();
  const coin =
    coins.find((c) => c.symbol.toLowerCase() === q) ??
    coins.find((c) => c.name.toLowerCase() === q) ??
    coins[0];
  const symbolPools = pools.filter((p) => p.baseTokenSymbol.toLowerCase() === q);
  const pool = (symbolPools.length > 0 ? symbolPools : pools).reduce<
    (typeof pools)[number] | undefined
  >((best, p) => (!best || p.reserveUsd > best.reserveUsd ? p : best), undefined);

  const coinAsset = (): ResolvedAsset => ({
    symbol: coin!.symbol.toUpperCase(),
    label: coin!.name,
    assetId: coingeckoCoinAssetId(coin!.coingeckoId),
    kind: "cg",
    coingeckoId: coin!.coingeckoId,
    resolvedVia: "coingecko_search",
  });
  const poolAsset = (): ResolvedAsset => ({
    symbol: pool!.baseTokenSymbol.toUpperCase(),
    label: `${pool!.baseTokenSymbol} (top pool ${pool!.poolName})`,
    assetId: parseAssetId(solanaMintAssetId(pool!.baseTokenMint)).assetId,
    kind: "sol",
    resolvedVia: "coingecko_onchain_pool_search",
  });

  const wantsOnchainGuards = ONCHAIN_GUARD_HINT_RE.test(prompt);
  if (pool && (wantsOnchainGuards || !coin)) return poolAsset();
  if (coin) return coinAsset();
  throw new Error(`CoinGecko search found no coin or Solana pool for "${query}"`);
}

/**
 * Parses the numeric terms of a plain-English intent prompt for an already-resolved asset.
 * `cg:` assets get the neutral guards `create_intent_v0` requires for them.
 */
export function parseNaturalLanguageIntent(
  prompt: string,
  asset: ResolvedAsset
): ParsedIntentRule {
  const lower = prompt.toLowerCase();

  const isAbove =
    /\b(above|hits|reaches|pumps|rises|climbs|breaks|over|exceeds)\b/.test(lower) &&
    !/\b(below|drops|dips|under|falls)\b/.test(lower);
  const condition: "priceAtOrBelow" | "priceAtOrAbove" = isAbove
    ? "priceAtOrAbove"
    : "priceAtOrBelow";

  // Spend amount: "spend up to N", "up to $N", "budget N", or "N usdc" (never the liquidity).
  const spendMatch =
    lower.match(/(?:spend(?:\s+up\s+to)?|up\s+to|max\s+spend|budget)\s*\$?([\d,]+(?:\.\d+)?)\s*(?:usdc|\$)?/i) ||
    lower.match(/\$?([\d,]+(?:\.\d+)?)\s*usdc/i);
  const maxSpendUsdc = spendMatch ? Number(spendMatch[1].replace(/,/g, "")) : 100;

  const targetMatch =
    lower.match(
      /(?:below|under|drops to|dips to|above|over|hits|reaches|crosses|at)\s*\$?([\d,]+(?:\.\d+)?)/i
    ) || lower.match(/\$([\d,]+(?:\.\d+)?)/);
  const targetPriceUsd = targetMatch ? Number(targetMatch[1].replace(/,/g, "")) : 0; // 0 = calibrate from live price

  let minPoolLiquidityUsd = 250_000;
  const liqMatch = lower.match(/\$?([\d,]+(?:\.\d+)?)\s*(k|m)?\s*(?:liquidity|pool)/i);
  if (liqMatch) {
    const mult = liqMatch[2] === "m" ? 1_000_000 : liqMatch[2] === "k" ? 1_000 : 1;
    minPoolLiquidityUsd = Math.round(Number(liqMatch[1].replace(/,/g, "")) * mult);
  }

  const slabMatch = prompt.match(
    /(?:buy|snipe|purchase|on)\s+(?:a|this|the)?\s*([^.,]*(?:slab|psa|bgs|cgc|charizard|pikachu|pack|card)[^.,]*)/i
  );
  const targetDescription = slabMatch
    ? slabMatch[1].trim()
    : "Vaulted PSA 10 Collector Slab (USDC Settlement)";

  const isCoin = asset.kind === "cg";
  return {
    rawPrompt: prompt,
    asset,
    condition,
    targetPriceUsd,
    maxSpendUsdc: maxSpendUsdc > 0 ? maxSpendUsdc : 100,
    minPoolLiquidityUsd: isCoin ? 0 : minPoolLiquidityUsd,
    maxTop10HolderBps: isCoin ? COIN_ASSET_NEUTRAL_GUARDS.maxTop10HolderBps : 5000, // 50% anti-concentration
    rejectMintAuthority: !isCoin,
    rejectFreezeAuthority: !isCoin,
    requiredConfirmations: 2,
    confirmationCooldownSecs: 15,
    targetDescription,
  };
}

/**
 * Grounds a parsed intent in live CoinGecko market, security, and 30d historical data.
 * Every number in the returned proposal traces directly back to CoinGecko API.
 */
export async function buildGroundedIntentProposal(
  client: CoinGeckoAttesterClient,
  prompt: string
): Promise<GroundedIntentProposal> {
  const asset = await resolveAssetForPrompt(client, prompt);
  const rule = parseNaturalLanguageIntent(prompt, asset);
  const liveSnapshot = await client.fetchSnapshotByAssetId(asset.assetId);

  // If user didn't specify an explicit target price, propose a realistic 5% offset from live price
  if (rule.targetPriceUsd <= 0) {
    const factor = rule.condition === "priceAtOrBelow" ? 0.95 : 1.05;
    rule.targetPriceUsd = Number((liveSnapshot.priceUsd * factor).toPrecision(5));
  }

  let history30d: HistoricalSummary | null = null;
  if (rule.asset.coingeckoId) {
    try {
      history30d = await client.fetchHistoricalSummary(rule.asset.coingeckoId, 30);
    } catch {
      // Historical chart optional for ultra-long-tail mints without a CoinGecko coin ID
      history30d = null;
    }
  }

  const safetyFindings: SafetyFinding[] = [
    {
      code: "AssetResolved",
      status: "pass",
      message: `Trigger asset ${rule.asset.assetId} (${rule.asset.label}) via ${rule.asset.resolvedVia}.`,
    },
  ];
  if (rule.asset.kind === "cg") {
    safetyFindings.push({
      code: "CoinAssetGuards",
      status: "warn",
      message:
        "cg: assets are priced by CoinGecko /simple/price only; pool liquidity, holder, and mint/freeze guards are disabled onchain for this intent.",
    });
  }
  if (liveSnapshot.priceUsd <= 0) {
    safetyFindings.push({
      code: "ZeroPrice",
      status: "block",
      message: "CoinGecko returned a zero price — onchain program will reject.",
    });
  } else {
    safetyFindings.push({
      code: "LivePrice",
      status: "pass",
      message: `Live CoinGecko price: $${liveSnapshot.priceUsd.toLocaleString("en-US", { maximumSignificantDigits: 6 })}`,
    });
  }

  // Pool, authority, and holder findings apply only to sol: assets (cg: guards are neutral).
  if (rule.asset.kind === "sol") {
    if (liveSnapshot.poolLiquidityUsd < rule.minPoolLiquidityUsd) {
      safetyFindings.push({
        code: "InsufficientPoolLiquidity",
        status: "block",
        message: `Pool liquidity ($${Math.round(liveSnapshot.poolLiquidityUsd).toLocaleString()}) is below intent minimum ($${rule.minPoolLiquidityUsd.toLocaleString()}).`,
      });
    } else {
      safetyFindings.push({
        code: "PoolLiquidity",
        status: "pass",
        message: `Pool liquidity ($${Math.round(liveSnapshot.poolLiquidityUsd).toLocaleString()}) clears minimum ($${rule.minPoolLiquidityUsd.toLocaleString()}).`,
      });
    }

    if (rule.rejectMintAuthority && liveSnapshot.mintAuthorityActive) {
      safetyFindings.push({
        code: "MintAuthorityActive",
        status: "block",
        message: "Mint authority is still active — onchain program will block execution.",
      });
    } else {
      safetyFindings.push({
        code: "MintAuthority",
        status: "pass",
        message: "Mint authority check passed.",
      });
    }

    if (rule.rejectFreezeAuthority && liveSnapshot.freezeAuthorityActive) {
      safetyFindings.push({
        code: "FreezeAuthorityActive",
        status: "block",
        message: "Freeze authority is still active — onchain program will block execution.",
      });
    } else {
      safetyFindings.push({
        code: "FreezeAuthority",
        status: "pass",
        message: "Freeze authority check passed.",
      });
    }

    if (liveSnapshot.top10HolderBps > rule.maxTop10HolderBps) {
      safetyFindings.push({
        code: "HolderConcentrationTooHigh",
        status: "block",
        message: `Top-10 holders own ${(liveSnapshot.top10HolderBps / 100).toFixed(2)}% (limit ${(rule.maxTop10HolderBps / 100).toFixed(2)}%).`,
      });
    } else {
      safetyFindings.push({
        code: "HolderDistribution",
        status: "pass",
        message: `Top-10 holder share is ${(liveSnapshot.top10HolderBps / 100).toFixed(2)}% (under ${(rule.maxTop10HolderBps / 100).toFixed(2)}% cap).`,
      });
    }
  }

  const wouldTriggerNow =
    rule.condition === "priceAtOrBelow"
      ? liveSnapshot.priceUsd <= rule.targetPriceUsd
      : liveSnapshot.priceUsd >= rule.targetPriceUsd;

  const historicalHits30d = history30d
    ? history30d.points.filter((p) =>
        rule.condition === "priceAtOrBelow"
          ? p.price <= rule.targetPriceUsd
          : p.price >= rule.targetPriceUsd
      ).length
    : 0;

  return {
    rule,
    liveSnapshot,
    history30d,
    safetyFindings,
    wouldTriggerNow,
    historicalHits30d,
    onchainArgs: {
      assetId: rule.asset.assetId,
      assetIdHashHex: hashAssetId(rule.asset.assetId).toString("hex"),
      triggerCondition: rule.condition,
      targetPriceE8: decimalToScaledBN(rule.targetPriceUsd, 8).toString(),
      minPoolLiquidityUsdE2: decimalToScaledBN(rule.minPoolLiquidityUsd, 2).toString(),
      maxTop10HolderBps: rule.maxTop10HolderBps,
      rejectMintAuthority: rule.rejectMintAuthority,
      rejectFreezeAuthority: rule.rejectFreezeAuthority,
      maxSpendBaseUnits: decimalToScaledBN(rule.maxSpendUsdc, 6).toString(),
      requiredConfirmations: rule.requiredConfirmations,
      confirmationCooldownSecs: rule.confirmationCooldownSecs,
    },
  };
}

export { loadMcpServerConfig, SUPPORTED_CLUSTERS } from "./mcp/config";
export type { McpServerConfig, SolanaCluster } from "./mcp/config";
export { ToolRefusal } from "./mcp/errors";
export { createBasementMcpServer, createToolDeps, runTool } from "./mcp/server";
export type { ToolDeps, ToolOutput } from "./mcp/tools";
