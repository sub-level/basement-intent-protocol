import { createHash } from "crypto";
import { expect } from "chai";
import { BN } from "@coral-xyz/anchor";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { deriveEscrowPda, deriveOwnerSpenderPda } from "@basement-protocol/sdk";
import type { MarketSnapshot } from "@basement-protocol/attester";
import { runTool } from "../src/mcp/server";
import { coingeckoQuoteTool, getIntentTool, listIntentsTool, ToolDeps } from "../src/mcp/tools";
import { key, makeDeps, MockConnection, NOW_SECS, setIntent } from "./helpers";

const OWNER = key(1);
const OTHER_OWNER = key(5);
const USDC_MINT = key(2);
const DESTINATION_OWNER = key(3);

describe("get_intent", () => {
  let connection: MockConnection;
  let deps: ToolDeps;

  beforeEach(() => {
    connection = new MockConnection();
    deps = makeDeps(connection);
  });

  it("decodes every stored field via the Anchor coder", async () => {
    const intent = await setIntent(connection, deps, {
      owner: OWNER,
      intentId: 7n,
      escrowMint: USDC_MINT,
      destinationOwner: DESTINATION_OWNER,
      assetId: "cg:nvidia-xstock",
      maxSpendAmount: 300_000_000n,
    });
    const out = await getIntentTool(deps, { intent: intent.toBase58() });
    const [escrow] = deriveEscrowPda(intent, deps.program.programId);
    expect(out.data).to.deep.equal({
      cluster: "localnet",
      intent: intent.toBase58(),
      owner: OWNER.toBase58(),
      intent_id: "7",
      escrow_mint: USDC_MINT.toBase58(),
      funding_mode: "escrow",
      escrow_token_account: escrow.toBase58(),
      owner_spender: null,
      destination_owner: DESTINATION_OWNER.toBase58(),
      asset_id: "cg:nvidia-xstock",
      asset_id_hash_hex: createHash("sha256").update("cg:nvidia-xstock").digest("hex"),
      trigger_condition: "priceAtOrBelow",
      target_price_e8: "16000000000",
      target_price_usd: "160",
      min_pool_liquidity_usd_e2: "0",
      max_top10_holder_bps: 10_000,
      reject_mint_authority: false,
      reject_freeze_authority: false,
      min_spend_amount: "250000000",
      max_spend_amount: "300000000",
      required_confirmations: 2,
      confirmation_cooldown_secs: "15",
      confirmations: 1,
      last_attestation_ts: String(NOW_SECS - 30),
      last_attested_price_e8: "15950000000",
      last_sequence: "4",
      last_source_updated_at: String(NOW_SECS - 45),
      protocol_fee_bps: 50,
      keeper_fee_bps: 25,
      expires_at: String(NOW_SECS + 86_400),
      expires_at_iso: "2027-01-16T08:00:00.000Z",
      status: "armed",
    });
  });

  it("shows a delegated intent's funding mode and spender PDA instead of an escrow", async () => {
    const intent = await setIntent(connection, deps, {
      owner: OWNER,
      intentId: 8n,
      escrowMint: USDC_MINT,
      destinationOwner: DESTINATION_OWNER,
      assetId: "cg:nvidia-xstock",
      maxSpendAmount: 300_000_000n,
      fundingMode: 1,
    });
    const out = await getIntentTool(deps, { intent: intent.toBase58() });
    const [spender] = deriveOwnerSpenderPda(OWNER, USDC_MINT, deps.program.programId);
    expect(out.data).to.deep.include({
      funding_mode: "delegated",
      escrow_token_account: null,
      owner_spender: spender.toBase58(),
      max_spend_amount: "300000000",
    });
    expect(out.summary).to.equal(
      `Intent ${intent.toBase58()} (delegated funding) is armed: priceAtOrBelow $160 on cg:nvidia-xstock, 1/2 confirmations, expires 2027-01-16T08:00:00.000Z.`
    );
  });

  it("reports a closed (missing) intent with the exact message", async () => {
    const missing = key(40);
    const res = await runTool(() => getIntentTool(deps, { intent: missing.toBase58() }));
    expect(res.isError).to.equal(true);
    expect(res.content).to.deep.equal([
      {
        type: "text",
        text: `IntentNotFound: intent ${missing.toBase58()} not found, it may have been executed or revoked (closed)`,
      },
    ]);
  });

  it("refuses accounts owned by another program or with another layout", async () => {
    connection.set(key(41), TOKEN_PROGRAM_ID, Buffer.alloc(300));
    connection.set(key(42), deps.program.programId, Buffer.alloc(300));
    const a = await runTool(() => getIntentTool(deps, { intent: key(41).toBase58() }));
    const b = await runTool(() => getIntentTool(deps, { intent: key(42).toBase58() }));
    const c = await runTool(() => getIntentTool(deps, { intent: "xyz" }));
    expect((a.structuredContent as { error: string }).error).to.equal("AccountNotOwnedByProgram");
    expect((b.structuredContent as { error: string }).error).to.equal("AccountNotIntentV0");
    expect((c.structuredContent as { error: string }).error).to.equal("MalformedPublicKey");
  });
});

describe("list_intents", () => {
  it("filters getProgramAccounts by memcmp on owner at offset 8 and sorts by intent_id", async () => {
    const connection = new MockConnection();
    const deps = makeDeps(connection);
    const fixture = { escrowMint: USDC_MINT, destinationOwner: DESTINATION_OWNER, assetId: "cg:pax-gold", maxSpendAmount: 1n };
    const nine = await setIntent(connection, deps, { ...fixture, owner: OWNER, intentId: 9n });
    const three = await setIntent(connection, deps, { ...fixture, owner: OWNER, intentId: 3n });
    await setIntent(connection, deps, { ...fixture, owner: OTHER_OWNER, intentId: 4n });
    const five = await setIntent(connection, deps, { ...fixture, owner: OWNER, intentId: 5n, fundingMode: 1 });

    const out = await listIntentsTool(deps, { owner: OWNER.toBase58() });
    expect(out.data.count).to.equal(3);
    expect(out.summary).to.equal(
      `${OWNER.toBase58()} has 3 intent account(s) on localnet (3 armed, 2 escrow, 1 delegated). The current program closes an intent when it is executed or revoked, so those no longer appear.`
    );
    expect(out.data.owner_memcmp_offset).to.equal(8);
    expect(
      (out.data.intents as Array<{ intent: string; intent_id: string; funding_mode: string }>).map((i) => [
        i.intent_id,
        i.intent,
        i.funding_mode,
      ])
    ).to.deep.equal([
      ["3", three.toBase58(), "escrow"],
      ["5", five.toBase58(), "delegated"],
      ["9", nine.toBase58(), "escrow"],
    ]);

    expect(connection.gpaCalls).to.have.length(1);
    expect(connection.gpaCalls[0].programId).to.equal(deps.program.programId.toBase58());
    expect(connection.gpaCalls[0].filters).to.deep.include({ memcmp: { offset: 8, bytes: OWNER.toBase58() } });
  });
});

describe("coingecko_quote", () => {
  const snapshot = (assetId: string, source: MarketSnapshot["source"]): MarketSnapshot => ({
    assetId,
    symbol: "BONK",
    name: "Bonk",
    priceUsd: 0.0000312,
    priceE8: new BN(3120),
    poolLiquidityUsd: 812345.67,
    poolLiquidityUsdE2: new BN(81234567),
    volume24hUsd: 1000,
    top10HolderBps: 3150,
    mintAuthorityActive: false,
    freezeAuthorityActive: true,
    securityFlags: 2,
    gtScore: 88.5,
    observedAtSecs: NOW_SECS,
    sourceUpdatedAtSecs: NOW_SECS - 20,
    sourceUpdatedAtIsFetchTime: false,
    source,
  });

  it("returns sol: pool, holder, and authority data with CoinGecko attribution", async () => {
    const id = "sol:DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
    const calls: string[] = [];
    const deps = makeDeps(new MockConnection(), {
      fetchSnapshotByAssetId: async (a: string) => {
        calls.push(a);
        return snapshot(a, "coingecko_onchain_solana");
      },
    });
    const out = await coingeckoQuoteTool(deps, { asset_id: id });
    expect(calls).to.deep.equal([id]);
    expect(out.data).to.deep.include({
      asset_id: id,
      price_e8: "3120",
      pool_liquidity_usd_e2: "81234567",
      top10_holder_bps: 3150,
      mint_authority_active: false,
      freeze_authority_active: true,
      source_updated_at: NOW_SECS - 20,
      source_updated_at_is_fetch_time: false,
      attribution: "Price data by CoinGecko (https://www.coingecko.com)",
    });
    expect(out.summary).to.contain("Top 10 holders own 31.5%");
    expect(out.summary.endsWith("Price data by CoinGecko (https://www.coingecko.com)")).to.equal(true);
  });

  it("refuses a bad asset id before calling CoinGecko, and names CoinGecko failures", async () => {
    const deps = makeDeps(new MockConnection(), {
      fetchSnapshotByAssetId: async () => {
        throw new Error("CoinGecko API error 404 on /simple/price");
      },
    });
    const bad = await runTool(() => coingeckoQuoteTool(deps, { asset_id: "btc" }));
    expect((bad.structuredContent as { error: string }).error).to.equal("UnsupportedAssetIdPrefix");
    const failed = await runTool(() => coingeckoQuoteTool(deps, { asset_id: "cg:bitcoin" }));
    expect(failed.structuredContent).to.deep.equal({
      error: "CoinGeckoRequestFailed",
      message: "CoinGeckoRequestFailed: CoinGecko API error 404 on /simple/price",
    });
  });
});
