import { spawnSync } from "child_process";
import { createHash } from "crypto";
import { resolve } from "path";
import { expect } from "chai";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { IDL_PATH } from "./helpers";

const BIN = resolve(__dirname, "../bin/basement-intent-mcp.cjs");

/**
 * Offline env: the RPC URL points at a closed local port and the CoinGecko key is a test value.
 * Listing tools and validate_asset_id make no network calls.
 */
const ENV = {
  PATH: process.env.PATH ?? "",
  SOLANA_RPC_URL: "http://127.0.0.1:1",
  SOLANA_CLUSTER: "localnet",
  COINGECKO_API_KEY: "test-key-not-real",
  INTENT_VAULT_IDL_PATH: IDL_PATH,
};

describe("MCP server over stdio (end to end)", () => {
  let client: Client;

  before(async () => {
    client = new Client({ name: "basement-e2e", version: "0.0.0" });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [BIN], env: ENV, stderr: "pipe" }));
  });

  after(async () => {
    await client.close();
  });

  it("lists exactly the six tools", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).to.deep.equal([
      "coingecko_quote",
      "get_intent",
      "list_intents",
      "prepare_create_intent",
      "prepare_revoke_intent",
      "validate_asset_id",
    ]);
    const create = tools.find((t) => t.name === "prepare_create_intent")!;
    expect(create.inputSchema.required).to.deep.equal([
      "owner",
      "escrow_mint",
      "destination_owner",
      "asset_id",
      "trigger_condition",
      "target_price_usd",
      "min_spend",
      "max_spend",
      "required_confirmations",
      "confirmation_cooldown_secs",
    ]);
  });

  it("validates an asset id through the server", async () => {
    const ok = await client.callTool({ name: "validate_asset_id", arguments: { asset_id: "cg:pax-gold" } });
    expect(ok.isError).to.not.equal(true);
    expect(ok.structuredContent).to.deep.equal({
      valid: true,
      asset_id: "cg:pax-gold",
      kind: "cg",
      asset_id_hash_hex: createHash("sha256").update("cg:pax-gold").digest("hex"),
      byte_length: 11,
      max_byte_length: 64,
      coingecko_id: "pax-gold",
    });

    const bad = await client.callTool({ name: "validate_asset_id", arguments: { asset_id: "cg:Bitcoin" } });
    expect((bad.structuredContent as { error: string }).error).to.equal("InvalidCoinGeckoAssetId");
  });

  it("refuses create input with the program's error name before any network call", async () => {
    const res = await client.callTool({
      name: "prepare_create_intent",
      arguments: {
        owner: "11111111111111111111111111111112",
        escrow_mint: "11111111111111111111111111111113",
        destination_owner: "11111111111111111111111111111114",
        asset_id: "cg:bitcoin",
        trigger_condition: "priceAtOrAbove",
        target_price_usd: "150000",
        min_spend: "1",
        max_spend: "2",
        required_confirmations: 6,
        confirmation_cooldown_secs: 15,
        expires_in_secs: 3600,
      },
    });
    expect(res.isError).to.equal(true);
    expect((res.structuredContent as { error: string }).error).to.equal("InvalidRequiredConfirmations");
  });
});

describe("MCP server startup", () => {
  it("fails fast with a named variable and writes nothing to stdout", () => {
    const { COINGECKO_API_KEY: _omit, ...env } = ENV;
    const res = spawnSync(process.execPath, [BIN], { env, encoding: "utf8", timeout: 30_000 });
    expect(res.status).to.equal(1);
    expect(res.stdout).to.equal("");
    // bigint-buffer (a web3.js dependency) may print a bindings notice to stderr first.
    expect(res.stderr.trim().split("\n").pop()).to.equal(
      "basement-intent-protocol MCP server failed to start: Missing COINGECKO_API_KEY environment variable. Copy .env.example to .env and set your key."
    );
  });
});
