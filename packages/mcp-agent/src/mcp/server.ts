import { readFileSync } from "fs";
import { Program } from "@coral-xyz/anchor";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { Connection } from "@solana/web3.js";
import { CoinGeckoAttesterClient } from "@basement-protocol/attester";
import type { IntentVault } from "../../../../target/types/intent_vault";
import type { McpServerConfig } from "./config";
import { ToolRefusal } from "./errors";
import {
  coingeckoQuoteShape,
  createIntentShape,
  getIntentShape,
  listIntentsShape,
  revokeIntentShape,
  validateAssetIdShape,
} from "./schemas";
import {
  coingeckoQuoteTool,
  getIntentTool,
  listIntentsTool,
  prepareCreateIntentTool,
  prepareRevokeIntentTool,
  randomU64,
  ToolDeps,
  ToolOutput,
  validateAssetIdTool,
} from "./tools";

export const SERVER_NAME = "basement-intent-protocol";
export const SERVER_VERSION = "0.1.0";

const NON_CUSTODIAL_NOTE =
  "Non-custodial: returns an unsigned base64 transaction for the owner's own wallet to sign and send. This server never holds or reads a private key.";

/** Builds tool dependencies from config: a read-only Anchor Program with no wallet. */
export function createToolDeps(config: McpServerConfig): ToolDeps {
  const connection = new Connection(config.rpcUrl, "confirmed");
  const idl = JSON.parse(readFileSync(config.idlPath, "utf8")) as IntentVault;
  // A provider with only a connection: the server can read and build, never sign.
  const program = new Program<IntentVault>(idl, { connection });
  return {
    program,
    connection,
    coingecko: new CoinGeckoAttesterClient(config.coingecko),
    cluster: config.cluster,
    nowSecs: () => Math.floor(Date.now() / 1000),
    randomIntentId: randomU64,
  };
}

/** Strings that must never reach a tool result: the full RPC URL and the CoinGecko key. */
export function secretsFromConfig(config: McpServerConfig): string[] {
  return [config.rpcUrl, config.coingecko.apiKey].filter((s) => s.length > 0);
}

function redact(text: string, secrets: readonly string[]): string {
  return secrets.reduce((out, s) => out.split(s).join("[redacted]"), text);
}

/** Runs a tool and maps its output or refusal onto an MCP `CallToolResult`. */
export async function runTool(
  fn: () => ToolOutput | Promise<ToolOutput>,
  secrets: readonly string[] = []
): Promise<CallToolResult> {
  try {
    const out = await fn();
    return {
      content: [{ type: "text", text: `${out.summary}\n\n${JSON.stringify(out.data, null, 2)}` }],
      structuredContent: out.data,
    };
  } catch (err) {
    const code = err instanceof ToolRefusal ? err.code : "InternalError";
    const raw = err instanceof Error ? err.message : String(err);
    const message = redact(err instanceof ToolRefusal ? raw : `${code}: ${raw}`, secrets);
    return {
      isError: true,
      content: [{ type: "text", text: message }],
      structuredContent: { error: code, message },
    };
  }
}

/** Registers every Basement intent tool on a new MCP server. */
export function createBasementMcpServer(deps: ToolDeps, secrets: readonly string[] = []): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });

  server.registerTool(
    "validate_asset_id",
    {
      title: "Validate asset id",
      description:
        "Checks an asset id with the same rules create_intent_v0 enforces onchain: `sol:` + canonical base58 32-byte non-default mint, or `cg:` + CoinGecko coin id of [a-z0-9-_.], at most 64 bytes. " +
        "Returns valid=true with the kind and sha256 asset_id_hash, or valid=false with the program's error name: EmptyAssetId, AssetIdTooLong, UnsupportedAssetIdPrefix, InvalidSolanaMintAssetId, InvalidCoinGeckoAssetId. No network calls.",
      inputSchema: validateAssetIdShape,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args) => runTool(() => validateAssetIdTool(args), secrets)
  );

  server.registerTool(
    "coingecko_quote",
    {
      title: "CoinGecko quote",
      description:
        "Live CoinGecko price for an asset id, from the same client the attester signs with. For `sol:` assets it also returns the deepest pool's liquidity, top-10 holder share (bps), and whether mint and freeze authority are active. " +
        "Refuses with the asset id error name for a bad id, or CoinGeckoRequestFailed. Results carry CoinGecko attribution.",
      inputSchema: coingeckoQuoteShape,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (args) => runTool(() => coingeckoQuoteTool(deps, args), secrets)
  );

  server.registerTool(
    "prepare_create_intent",
    {
      title: "Prepare create intent",
      description:
        "Builds an unsigned transaction that arms a CoinGecko-gated intent. funding_mode \"escrow\" (default) uses create_intent_v0 and moves max_spend of escrow_mint into the intent's escrow now; " +
        "funding_mode \"delegated\" uses create_delegated_intent_v0: the tokens stay in the owner's wallet, which approves the owner's spender PDA for the sum of its open delegated orders on that mint (replacing any other app's approval on that token account), and the order can only fire while the wallet still holds the funds and that approval. " +
        "Applies the program's checks first and refuses with its error names (InvalidPubkey, ZeroTargetPrice, ZeroSpendAmount, InvalidSpendBounds, InvalidRequiredConfirmations, InvalidCooldown, CooldownTooShort, CooldownTooLong, CooldownExceedsExpiry, InvalidHolderBps, InvalidExpiry, CoinAssetGuardsNotNeutral, ProtocolPaused, asset id errors), " +
        "plus server checks (MalformedPublicKey, InvalidDecimalAmount, ExcessDecimalPrecision, AmountExceedsU64, InvalidExpiryInput, ProtocolConfigNotFound, EscrowMintNotFound, UnsupportedTokenProgram, OwnerTokenAccountNotFound, OwnerTokenAccountMismatch, OwnerTokenAccountNotAta, InsufficientOwnerBalance, IntentIdInUse). " +
        "Returns transaction_base64, the intent PDA, and a plain summary. " +
        NON_CUSTODIAL_NOTE,
      inputSchema: createIntentShape,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (args) => runTool(() => prepareCreateIntentTool(deps, args), secrets)
  );

  server.registerTool(
    "get_intent",
    {
      title: "Get intent",
      description:
        "Decodes one IntentV0 account with the program's Anchor IDL, including its funding_mode (escrow or delegated). Executed and revoked intents are closed, so a missing account refuses with IntentNotFound: \"not found, it may have been executed or revoked (closed)\". " +
        "Also refuses with MalformedPublicKey, AccountNotOwnedByProgram, or AccountNotIntentV0.",
      inputSchema: getIntentShape,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (args) => runTool(() => getIntentTool(deps, args), secrets)
  );

  server.registerTool(
    "list_intents",
    {
      title: "List intents",
      description:
        "Lists an owner's IntentV0 accounts with one getProgramAccounts call filtered by memcmp on the owner field (offset computed from the IDL layout). The current program closes executed and revoked intents, so they are not returned.",
      inputSchema: listIntentsShape,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (args) => runTool(() => listIntentsTool(deps, args), secrets)
  );

  server.registerTool(
    "prepare_revoke_intent",
    {
      title: "Prepare revoke intent",
      description:
        "Builds an unsigned revoke transaction for the intent's funding mode. Escrow: revoke_intent_v0 refunds the escrow to the owner and closes the escrow and intent accounts. " +
        "Delegated: revoke_delegated_intent_v0 closes the intent and lowers the wallet's approval to what the owner's other open delegated orders still reserve (clearing it at 0). Creates the owner's associated token account first when it is missing. " +
        "Refuses with IntentNotFound, IntentOwnerMismatch, IntentNotArmed, EscrowTokenAccountNotFound, OwnerSpenderNotFound, OwnerTokenAccountNotFound, OwnerTokenAccountNotAta, MalformedPublicKey. " +
        NON_CUSTODIAL_NOTE,
      inputSchema: revokeIntentShape,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (args) => runTool(() => prepareRevokeIntentTool(deps, args), secrets)
  );

  return server;
}
