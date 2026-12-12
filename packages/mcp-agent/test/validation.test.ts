import { createHash } from "crypto";
import { expect } from "chai";
import { INTENT_V0_STATUS_OFFSET } from "@basement-protocol/sdk";
import type { Idl } from "@coral-xyz/anchor";
import { formatScaled, parseScaledDecimal, U64_MAX } from "../src/mcp/amounts";
import { loadMcpServerConfig } from "../src/mcp/config";
import { ToolRefusal } from "../src/mcp/errors";
import { idlAccountFieldOffset } from "../src/mcp/idlLayout";
import type { CreateIntentInput } from "../src/mcp/schemas";
import { runTool } from "../src/mcp/server";
import { validateAssetIdTool, validateCreateIntentInput } from "../src/mcp/tools";
import { IDL_PATH, key, NOW_SECS, RAW_IDL } from "./helpers";

function refusalCode(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    if (err instanceof ToolRefusal) return err.code;
    throw err;
  }
  throw new Error("expected a ToolRefusal");
}

describe("validate_asset_id", () => {
  // Vectors from `asset.rs` unit tests (the program's own spec of the rules).
  const rejected: Array<[string, string]> = [
    ["", "EmptyAssetId"],
    [`cg:${"a".repeat(62)}`, "AssetIdTooLong"],
    ["eth:0xabc", "UnsupportedAssetIdPrefix"],
    ["SOL:So11111111111111111111111111111111111111112", "UnsupportedAssetIdPrefix"],
    ["sol:", "InvalidSolanaMintAssetId"],
    ["sol:0OIl", "InvalidSolanaMintAssetId"],
    ["sol:11111111111111111111111111111111", "InvalidSolanaMintAssetId"],
    ["cg:", "InvalidCoinGeckoAssetId"],
    ["cg:Bitcoin", "InvalidCoinGeckoAssetId"],
    ["cg:bit coin", "InvalidCoinGeckoAssetId"],
  ];
  for (const [assetId, code] of rejected) {
    it(`rejects ${JSON.stringify(assetId.slice(0, 24))} with ${code}`, () => {
      const out = validateAssetIdTool({ asset_id: assetId });
      expect(out.data.valid).to.equal(false);
      expect(out.data.error).to.equal(code);
    });
  }

  it("accepts a sol: mint and returns its sha256 hash", () => {
    const id = "sol:DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
    const out = validateAssetIdTool({ asset_id: id });
    expect(out.data).to.deep.equal({
      valid: true,
      asset_id: id,
      kind: "sol",
      asset_id_hash_hex: createHash("sha256").update(id, "utf8").digest("hex"),
      byte_length: 48,
      max_byte_length: 64,
      mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
    });
  });

  it("accepts a 64-byte cg: id (the exact limit)", () => {
    const id = `cg:${"a".repeat(61)}`;
    const out = validateAssetIdTool({ asset_id: id });
    expect(out.data.valid).to.equal(true);
    expect(out.data.kind).to.equal("cg");
    expect(out.data.byte_length).to.equal(64);
    expect(out.data.coingecko_id).to.equal("a".repeat(61));
  });
});

describe("prepare_create_intent input validation", () => {
  const base: CreateIntentInput = {
    owner: key(1).toBase58(),
    escrow_mint: key(2).toBase58(),
    destination_owner: key(3).toBase58(),
    asset_id: "cg:nvidia-xstock",
    trigger_condition: "priceAtOrBelow",
    target_price_usd: "160",
    min_spend: "250",
    max_spend: "300",
    required_confirmations: 2,
    confirmation_cooldown_secs: 15,
    expires_in_secs: 86_400,
  };
  const check = (patch: Partial<CreateIntentInput>) => refusalCode(() => validateCreateIntentInput({ ...base, ...patch }, NOW_SECS));

  it("resolves cg: guards to the neutral values and exact scaled args", () => {
    const v = validateCreateIntentInput(base, NOW_SECS);
    expect(v.targetPriceE8).to.equal(16_000_000_000n); // $160 * 1e8
    expect(v.minPoolLiquidityUsdE2).to.equal(0n);
    expect(v.maxTop10HolderBps).to.equal(10_000);
    expect(v.rejectMintAuthority).to.equal(false);
    expect(v.rejectFreezeAuthority).to.equal(false);
    expect(v.expiresAt).to.equal(BigInt(NOW_SECS + 86_400));
    expect(v.confirmationCooldownSecs).to.equal(15n);
  });

  it("defaults sol: guards to $250,000.00, 5000 bps, and rejecting live authorities", () => {
    const v = validateCreateIntentInput(
      { ...base, asset_id: "sol:DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" },
      NOW_SECS
    );
    expect(v.minPoolLiquidityUsdE2).to.equal(25_000_000n); // $250,000.00 in cents
    expect(v.maxTop10HolderBps).to.equal(5_000);
    expect(v.rejectMintAuthority).to.equal(true);
    expect(v.rejectFreezeAuthority).to.equal(true);
  });

  const cases: Array<[string, Partial<CreateIntentInput>, string]> = [
    ["malformed owner", { owner: "not-a-key" }, "MalformedPublicKey"],
    ["default destination owner", { destination_owner: "11111111111111111111111111111111" }, "InvalidPubkey"],
    ["bad asset id", { asset_id: "cg:Bitcoin" }, "InvalidCoinGeckoAssetId"],
    ["zero target price", { target_price_usd: "0.00000000" }, "ZeroTargetPrice"],
    ["target price with 9 decimals", { target_price_usd: "0.000000001" }, "ExcessDecimalPrecision"],
    ["negative target price", { target_price_usd: "-1" }, "InvalidDecimalAmount"],
    ["zero max spend", { max_spend: "0", min_spend: "0" }, "ZeroSpendAmount"],
    ["zero min spend", { min_spend: "0.0" }, "InvalidSpendBounds"],
    ["min spend above max spend", { min_spend: "300.000001" }, "InvalidSpendBounds"],
    ["0 confirmations", { required_confirmations: 0 }, "InvalidRequiredConfirmations"],
    ["6 confirmations", { required_confirmations: 6 }, "InvalidRequiredConfirmations"],
    ["negative cooldown", { confirmation_cooldown_secs: -1 }, "InvalidCooldown"],
    ["cooldown above 86400", { required_confirmations: 1, confirmation_cooldown_secs: 86_401 }, "CooldownTooLong"],
    ["cooldown 9s with 2 confirmations", { confirmation_cooldown_secs: 9 }, "CooldownTooShort"],
    ["cooldown 0s with 5 confirmations", { required_confirmations: 5, confirmation_cooldown_secs: 0 }, "CooldownTooShort"],
    [
      "4 x 1000s cooldowns in a 3600s lifetime",
      { required_confirmations: 5, confirmation_cooldown_secs: 1000, expires_in_secs: 3600 },
      "CooldownExceedsExpiry",
    ],
    [
      "a 3600s cooldown in a 3600s lifetime",
      { required_confirmations: 2, confirmation_cooldown_secs: 3600, expires_in_secs: 3600 },
      "CooldownExceedsExpiry",
    ],
    ["holder bps above 10000", { asset_id: "sol:DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", max_top10_holder_bps: 10_001 }, "InvalidHolderBps"],
    ["both expiry fields", { expires_at: NOW_SECS + 60 }, "InvalidExpiryInput"],
    ["no expiry field", { expires_in_secs: undefined }, "InvalidExpiryInput"],
    ["expiry equal to now", { expires_in_secs: undefined, expires_at: NOW_SECS }, "InvalidExpiry"],
    ["expiry in the past", { expires_in_secs: -1 }, "InvalidExpiry"],
    ["cg: with a liquidity floor", { min_pool_liquidity_usd: "1" }, "CoinAssetGuardsNotNeutral"],
    ["cg: with a holder cap", { max_top10_holder_bps: 5_000 }, "CoinAssetGuardsNotNeutral"],
    ["cg: rejecting mint authority", { reject_mint_authority: true }, "CoinAssetGuardsNotNeutral"],
    ["cg: rejecting freeze authority", { reject_freeze_authority: true }, "CoinAssetGuardsNotNeutral"],
    ["intent_id above u64", { intent_id: "18446744073709551616" }, "AmountExceedsU64"],
  ];
  for (const [name, patch, code] of cases) {
    it(`refuses ${name} with ${code}`, () => {
      expect(check(patch)).to.equal(code);
    });
  }

  it("accepts cooldown boundaries: 10s with 2 confirmations, 86400s with room before expiry, 0s with 1 confirmation", () => {
    expect(validateCreateIntentInput({ ...base, confirmation_cooldown_secs: 10 }, NOW_SECS).confirmationCooldownSecs).to.equal(10n);
    expect(
      validateCreateIntentInput({ ...base, confirmation_cooldown_secs: 86_400, expires_in_secs: 86_401 }, NOW_SECS)
        .confirmationCooldownSecs
    ).to.equal(86_400n);
    expect(
      validateCreateIntentInput({ ...base, required_confirmations: 1, confirmation_cooldown_secs: 0 }, NOW_SECS)
        .confirmationCooldownSecs
    ).to.equal(0n);
  });

  it("accepts the boundary values 1 and 5 confirmations, 0 cooldown, 10000 bps", () => {
    expect(validateCreateIntentInput({ ...base, required_confirmations: 1, confirmation_cooldown_secs: 0 }, NOW_SECS).requiredConfirmations).to.equal(1);
    expect(validateCreateIntentInput({ ...base, required_confirmations: 5 }, NOW_SECS).requiredConfirmations).to.equal(5);
    expect(validateCreateIntentInput({ ...base, max_top10_holder_bps: 10_000 }, NOW_SECS).maxTop10HolderBps).to.equal(10_000);
  });
});

describe("amounts", () => {
  it("scales decimals exactly and never truncates", () => {
    expect(parseScaledDecimal("x", "300", 6)).to.equal(300_000_000n);
    expect(parseScaledDecimal("x", "0.000003", 8)).to.equal(300n);
    expect(parseScaledDecimal("x", "18446744073709.551615", 6)).to.equal(U64_MAX);
    expect(refusalCode(() => parseScaledDecimal("x", "18446744073709.551616", 6))).to.equal("AmountExceedsU64");
    expect(refusalCode(() => parseScaledDecimal("x", "1.0000001", 6))).to.equal("ExcessDecimalPrecision");
    expect(refusalCode(() => parseScaledDecimal("x", "1e6", 6))).to.equal("InvalidDecimalAmount");
  });

  it("formats scaled integers without trailing zeros", () => {
    expect(formatScaled(16_000_000_000n, 8)).to.equal("160");
    expect(formatScaled(312n, 8)).to.equal("0.00000312");
    expect(formatScaled(1_500_000_000n, 9)).to.equal("1.5");
  });
});

describe("IDL layout offsets", () => {
  it("puts IntentV0.owner right after the 8-byte discriminator", () => {
    expect(idlAccountFieldOffset(RAW_IDL as unknown as Idl, "IntentV0", "owner")).to.equal(8);
  });

  it("matches the SDK's hand-documented status offset (215) and puts asset_id at 218", () => {
    expect(idlAccountFieldOffset(RAW_IDL as unknown as Idl, "IntentV0", "status")).to.equal(INTENT_V0_STATUS_OFFSET);
    expect(INTENT_V0_STATUS_OFFSET).to.equal(215);
    expect(idlAccountFieldOffset(RAW_IDL as unknown as Idl, "IntentV0", "asset_id")).to.equal(218);
  });

  it("throws when no fixed offset exists", () => {
    expect(() => idlAccountFieldOffset(RAW_IDL as unknown as Idl, "IntentV0", "nope")).to.throw(
      "IntentV0.asset_id is variable length, so nope has no fixed offset"
    );
    expect(() => idlAccountFieldOffset(RAW_IDL as unknown as Idl, "NoSuchAccount", "owner")).to.throw(
      "IDL has no struct account type NoSuchAccount"
    );
  });
});

describe("config", () => {
  const good = {
    SOLANA_RPC_URL: "http://127.0.0.1:8899",
    SOLANA_CLUSTER: "localnet",
    COINGECKO_API_KEY: "test-key",
    INTENT_VAULT_IDL_PATH: IDL_PATH,
  };

  it("loads a complete env", () => {
    const c = loadMcpServerConfig(good);
    expect(c.cluster).to.equal("localnet");
    expect(c.rpcUrl).to.equal("http://127.0.0.1:8899");
    expect(c.idlPath).to.equal(IDL_PATH);
    expect(c.coingecko.baseUrl).to.equal("https://pro-api.coingecko.com/api/v3");
  });

  for (const name of ["SOLANA_RPC_URL", "SOLANA_CLUSTER"]) {
    it(`fails fast without ${name}`, () => {
      expect(() => loadMcpServerConfig({ ...good, [name]: "" })).to.throw(`Missing ${name} environment variable`);
    });
  }

  it("fails fast without COINGECKO_API_KEY", () => {
    expect(() => loadMcpServerConfig({ ...good, COINGECKO_API_KEY: undefined })).to.throw(
      "Missing COINGECKO_API_KEY environment variable"
    );
  });

  it("refuses an unknown cluster and a missing IDL", () => {
    expect(() => loadMcpServerConfig({ ...good, SOLANA_CLUSTER: "mainnet" })).to.throw(
      "SOLANA_CLUSTER must be one of localnet, devnet, testnet, mainnet-beta"
    );
    expect(() => loadMcpServerConfig({ ...good, INTENT_VAULT_IDL_PATH: "/nonexistent/idl.json" })).to.throw(
      "Intent vault IDL not found at /nonexistent/idl.json"
    );
  });
});

describe("runTool", () => {
  it("redacts secrets from unexpected errors", async () => {
    const res = await runTool(() => {
      throw new Error("fetch failed for https://rpc.example/?api-key=SECRET123");
    }, ["https://rpc.example/?api-key=SECRET123"]);
    expect(res.isError).to.equal(true);
    expect(res.structuredContent).to.deep.equal({
      error: "InternalError",
      message: "InternalError: fetch failed for [redacted]",
    });
  });
});
