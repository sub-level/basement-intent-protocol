import type { Metadata } from "next";
import { C, Callout, Code, H2, H3, Page, Table } from "@/components/ui";

export const metadata: Metadata = { title: "MCP agent" };

export default function McpAgentPage() {
  return (
    <Page
      eyebrow="Developers"
      title="MCP agent"
      lead="@basement-protocol/mcp-agent is an MCP server over stdio. An AI agent can quote CoinGecko data, check asset ids, read intents, and prepare create and revoke transactions for its own wallet to sign."
    >
      <Callout title="Non-custodial">
        <p>
          The server never holds or reads a private key. It loads no keypair and its Anchor client has no
          wallet. <C>prepare_create_intent</C> and <C>prepare_revoke_intent</C> return an unsigned,
          base64 encoded transaction and a plain summary of what it does. The agent&apos;s own wallet
          reviews it, signs it, and sends it. The server sends nothing.
        </p>
      </Callout>

      <H2 id="run">Run it</H2>
      <p>
        From the repo root, install the workspace and build the program once so the IDL exists at{" "}
        <C>target/idl/intent_vault.json</C>. Then start the server with Node. It reads JSON-RPC on stdin
        and writes only MCP messages to stdout; logs go to stderr.
      </p>
      <Code
        lang="shell"
        code={`
pnpm install
anchor build
set -a && source .env && set +a
node packages/mcp-agent/bin/basement-intent-mcp.cjs
`}
      />
      <p>
        The package also has <C>bin</C> <C>basement-intent-mcp</C> and a <C>start</C> script. Run the
        script with <C>pnpm -s --filter @basement-protocol/mcp-agent start</C>; the <C>-s</C> flag keeps
        pnpm&apos;s banner off stdout. The <C>bin</C> file loads <C>tsx</C>, which compiles the
        workspace&apos;s TypeScript sources in process.
      </p>

      <H2 id="env">Environment</H2>
      <p>The server checks its config at startup and exits with the missing variable&apos;s name.</p>
      <Table
        head={["Variable", "Required", "Use"]}
        wrap
        rows={[
          [<C key="v">SOLANA_RPC_URL</C>, "Yes", "RPC for reads, blockhashes, and account checks. Logs show only its host."],
          [<C key="v">SOLANA_CLUSTER</C>, "Yes", "One of localnet, devnet, testnet, mainnet-beta. Returned with every result."],
          [<C key="v">COINGECKO_API_KEY</C>, "Yes", "CoinGecko key for coingecko_quote. Never logged or returned."],
          [<C key="v">COINGECKO_API_BASE_URL</C>, "No", "Defaults to https://pro-api.coingecko.com/api/v3, same as the attester."],
          [<C key="v">INTENT_VAULT_IDL_PATH</C>, "No", "Defaults to target/idl/intent_vault.json. The file must exist."],
        ]}
      />

      <H2 id="client">Client config</H2>
      <p>
        Claude Desktop and other clients that read an <C>mcpServers</C> block. Use absolute paths.
      </p>
      <Code
        lang="json"
        code={`
{
  "mcpServers": {
    "basement-intents": {
      "command": "node",
      "args": ["/absolute/path/to/basement-intent-protocol/packages/mcp-agent/bin/basement-intent-mcp.cjs"],
      "env": {
        "SOLANA_RPC_URL": "https://api.devnet.solana.com",
        "SOLANA_CLUSTER": "devnet",
        "COINGECKO_API_KEY": "<your CoinGecko key>"
      }
    }
  }
}
`}
      />
      <p>Claude Code:</p>
      <Code
        lang="shell"
        code={`
claude mcp add basement-intents \\
  -e SOLANA_RPC_URL=https://api.devnet.solana.com \\
  -e SOLANA_CLUSTER=devnet \\
  -e COINGECKO_API_KEY=<your CoinGecko key> \\
  -- node /absolute/path/to/basement-intent-protocol/packages/mcp-agent/bin/basement-intent-mcp.cjs
`}
      />

      <H2 id="tools">Tools</H2>
      <p>
        Inputs are checked with zod for type only. Range limits are checked by the tool so a refusal
        carries the program&apos;s exact error name. A refusal is an <C>isError</C> result whose text is{" "}
        <C>ErrorName: message</C> and whose structured content is <C>{"{ error, message }"}</C>. A
        success returns the summary, then the JSON data, as text and as structured content. Amounts in
        u64 and i64 come back as strings.
      </p>

      <H3 id="validate_asset_id">validate_asset_id</H3>
      <p>
        Runs the program&apos;s asset id rules locally with no network call: <C>sol:</C> plus a canonical
        base58 32-byte mint that is not the default key, or <C>cg:</C> plus a CoinGecko id of{" "}
        <C>[a-z0-9-_.]</C>, at most 64 bytes.
      </p>
      <Table
        head={["Input", "Type"]}
        rows={[[<C key="i">asset_id</C>, "string"]]}
      />
      <p>
        Returns <C>valid</C>, <C>asset_id</C>, <C>kind</C>, <C>asset_id_hash_hex</C> (sha256),{" "}
        <C>byte_length</C>, <C>max_byte_length</C>, and <C>mint</C> or <C>coingecko_id</C>. An invalid id
        returns <C>valid: false</C> with <C>error</C> set to <C>EmptyAssetId</C>, <C>AssetIdTooLong</C>,{" "}
        <C>UnsupportedAssetIdPrefix</C>, <C>InvalidSolanaMintAssetId</C>, or{" "}
        <C>InvalidCoinGeckoAssetId</C>.
      </p>

      <H3 id="coingecko_quote">coingecko_quote</H3>
      <p>
        Live CoinGecko data from the attester&apos;s client, the same data a keeper signs. Input:{" "}
        <C>asset_id</C>. Returns <C>price_usd</C>, <C>price_e8</C>, <C>volume_24h_usd</C>,{" "}
        <C>observed_at</C>, <C>source_updated_at</C> (the time the attester would sign as{" "}
        <C>source_updated_at</C>), <C>source_updated_at_is_fetch_time</C> (true for <C>sol:</C>, where
        CoinGecko reports no price update time), <C>source</C>, and <C>attribution</C>. For <C>sol:</C> assets it also returns{" "}
        <C>pool_liquidity_usd</C>, <C>pool_liquidity_usd_e2</C>, <C>top10_holder_bps</C>,{" "}
        <C>mint_authority_active</C>, <C>freeze_authority_active</C>, and <C>gt_score</C>. Missing holder
        or authority data is reported as worst case. The result text ends with &quot;Price data by
        CoinGecko (https://www.coingecko.com)&quot;. Refuses with an asset id error or{" "}
        <C>CoinGeckoRequestFailed</C>.
      </p>

      <H3 id="prepare_create_intent">prepare_create_intent</H3>
      <Table
        head={["Input", "Type", "Notes"]}
        wrap
        rows={[
          [<C key="i">owner</C>, "pubkey", "Signs, pays fees and rent, funds the order"],
          [<C key="i">escrow_mint</C>, "pubkey", "SPL Token or Token-2022 mint, for example USDC"],
          [<C key="i">destination_owner</C>, "pubkey", "Wallet paid on execution"],
          [<C key="i">asset_id</C>, "string", "sol: or cg: asset id"],
          [<C key="i">trigger_condition</C>, "priceAtOrBelow | priceAtOrAbove", ""],
          [<C key="i">target_price_usd</C>, "decimal string", "At most 8 decimals"],
          [<C key="i">min_spend</C>, "decimal string", "Whole tokens; scaled with the mint's real decimals"],
          [<C key="i">max_spend</C>, "decimal string", "Whole tokens; escrowed now (escrow) or added to the wallet approval (delegated). The owner's balance must cover it in both modes"],
          [<C key="i">required_confirmations</C>, "integer", "1 to 5"],
          [
            <C key="i">confirmation_cooldown_secs</C>,
            "integer",
            "0 to 86400; at least 10 when required_confirmations > 1; cooldown x (required_confirmations - 1) shorter than the lifetime",
          ],
          [<C key="i">expires_at</C> , "integer, optional", "Unix seconds. Give this or expires_in_secs"],
          [<C key="i">expires_in_secs</C>, "integer, optional", "Seconds from now"],
          [<C key="i">min_pool_liquidity_usd</C>, "decimal string, optional", "sol: default 250000; cg: must be 0 or omitted"],
          [<C key="i">max_top10_holder_bps</C>, "integer, optional", "0 to 10000. sol: default 5000; cg: must be 10000 or omitted"],
          [<C key="i">reject_mint_authority</C>, "boolean, optional", "sol: default true; cg: must be false or omitted"],
          [<C key="i">reject_freeze_authority</C>, "boolean, optional", "sol: default true; cg: must be false or omitted"],
          [<C key="i">intent_id</C>, "u64 string, optional", "Seeds the intent PDA. Random when omitted"],
          [<C key="i">owner_token_account</C>, "pubkey, optional", "Defaults to the owner's associated token account"],
          [
            <C key="i">funding_mode</C>,
            "escrow | delegated, optional",
            "Default escrow (create_intent_v0). delegated builds create_delegated_intent_v0: tokens stay in the wallet, which approves the owner's spender PDA",
          ],
        ]}
      />
      <p>
        Before it builds anything the tool applies the program&apos;s checks. Then it reads the protocol
        config, the mint, the owner&apos;s token account, and the intent PDA. It builds{" "}
        <C>create_intent_v0</C> with the program IDL through Anchor and returns{" "}
        <C>transaction_base64</C> (a legacy transaction, unsigned, fee payer the owner),{" "}
        <C>required_signers</C>, <C>recent_blockhash</C>, <C>last_valid_block_height</C>, <C>intent</C>,{" "}
        <C>intent_id</C>, <C>funding_mode</C>, <C>escrow_token_account</C>, <C>owner_spender</C>,{" "}
        <C>approved_amount_after</C>, <C>owner_token_account</C>, <C>token_program</C>,{" "}
        <C>mint_decimals</C>, and the exact onchain <C>args</C>. For escrow, <C>owner_spender</C> and{" "}
        <C>approved_amount_after</C> are null. For delegated, <C>escrow_token_account</C> is null and{" "}
        <C>approved_amount_after</C> is the owner spender&apos;s current <C>reserved_total</C> (0 when
        it does not exist yet) plus this order&apos;s <C>max_spend</C>; the summary says the approval
        replaces any other approval on that token account and that the order only fires while the
        wallet holds the funds and the approval. The summary states the escrow amount,
        trigger, confirmations, expiry, payout range, and the current fee bps, which the intent stores
        at creation and execution charges. Sign before the blockhash
        expires, or call the tool again.
      </p>

      <H3 id="get_intent">get_intent</H3>
      <p>
        Input: <C>intent</C> (pubkey). Decodes the account with the program&apos;s Anchor coder after
        checking that the program owns it. Returns the <C>IntentV0</C> fields with their Rust names
        (including <C>protocol_fee_bps</C>, <C>keeper_fee_bps</C>, <C>last_sequence</C>, and{" "}
        <C>last_source_updated_at</C>; not the bumps or <C>_reserved</C>), plus{" "}
        <C>funding_mode</C> (<C>escrow</C> or <C>delegated</C>), <C>escrow_token_account</C> (null for
        delegated), <C>owner_spender</C> (null for escrow), <C>target_price_usd</C>, and{" "}
        <C>expires_at_iso</C>. The summary names the funding mode. Execute,
        revoke, and the expired refund close the intent account, so a missing account refuses with{" "}
        <C>IntentNotFound: intent &lt;address&gt; not found, it may have been executed or revoked
        (closed)</C>.
      </p>

      <H3 id="list_intents">list_intents</H3>
      <p>
        Input: <C>owner</C> (pubkey). One <C>getProgramAccounts</C> call with a memcmp on{" "}
        <C>IntentV0.owner</C> at offset 8, computed from the IDL layout. Returns <C>count</C>,{" "}
        <C>owner_memcmp_offset</C>, and <C>intents</C> sorted by <C>intent_id</C>, each in the{" "}
        <C>get_intent</C> format. The summary counts intents by status and by funding mode.
      </p>

      <H3 id="prepare_revoke_intent">prepare_revoke_intent</H3>
      <Table
        head={["Input", "Type", "Notes"]}
        wrap
        rows={[
          [<C key="i">intent</C>, "pubkey", "Intent to revoke"],
          [<C key="i">owner</C>, "pubkey, optional", "Refuses if the intent belongs to someone else"],
          [<C key="i">owner_token_account</C>, "pubkey, optional", "Refund account. Defaults to the owner's associated token account"],
        ]}
      />
      <p>
        Picks the instruction from the intent&apos;s <C>funding_mode</C>. Escrow: builds{" "}
        <C>revoke_intent_v0</C>, which refunds the escrow to the owner and closes the escrow and intent
        accounts. Delegated: builds <C>revoke_delegated_intent_v0</C>, which closes the intent and sets
        the wallet approval to what the owner&apos;s other open delegated orders still reserve (clearing
        it at 0) when the owner spender is the current delegate; it refuses with{" "}
        <C>OwnerSpenderNotFound</C> if the spender account is missing. When the owner&apos;s associated
        token account is missing, the transaction creates it first. Returns the same transaction fields
        as create, plus <C>funding_mode</C>, <C>escrow_token_account</C>, <C>owner_spender</C>,{" "}
        <C>approved_amount_after</C>, <C>refund_amount</C> (0 for delegated), and{" "}
        <C>creates_owner_token_account</C>.
      </p>

      <H2 id="errors">Refusals</H2>
      <Table
        head={["Source", "Names"]}
        wrap
        rows={[
          [
            "Program (IntentError)",
            "EmptyAssetId, AssetIdTooLong, UnsupportedAssetIdPrefix, InvalidSolanaMintAssetId, InvalidCoinGeckoAssetId, InvalidPubkey, ZeroTargetPrice, ZeroSpendAmount, InvalidSpendBounds, InvalidRequiredConfirmations, InvalidCooldown, CooldownTooShort, CooldownTooLong, CooldownExceedsExpiry, InvalidHolderBps, InvalidExpiry, CoinAssetGuardsNotNeutral, ProtocolPaused, IntentNotArmed",
          ],
          [
            "Server",
            "MalformedPublicKey, InvalidDecimalAmount, ExcessDecimalPrecision, AmountExceedsU64, InvalidExpiryInput, ProtocolConfigNotFound, EscrowMintNotFound, UnsupportedTokenProgram, OwnerTokenAccountNotFound, OwnerTokenAccountMismatch, OwnerTokenAccountNotAta, InsufficientOwnerBalance, IntentIdInUse, IntentNotFound, IntentOwnerMismatch, AccountNotOwnedByProgram, AccountNotIntentV0, EscrowTokenAccountNotFound, OwnerSpenderNotFound, CoinGeckoRequestFailed, InternalError",
          ],
        ]}
      />
      <p>
        Amounts never get truncated: a value with more decimals than its scale refuses with{" "}
        <C>ExcessDecimalPrecision</C>. Error text has the RPC URL and CoinGecko key removed.
      </p>

      <H2 id="library">Library and CLI</H2>
      <p>
        The package still exports the prompt helpers: <C>buildGroundedIntentProposal(client, prompt)</C>,{" "}
        <C>resolveAssetForPrompt</C>, <C>parseNaturalLanguageIntent</C>, <C>extractAssetQuery</C>,{" "}
        <C>KNOWN_ASSETS</C>, and <C>EXAMPLE_PROMPTS</C>. It also exports <C>createBasementMcpServer</C>,{" "}
        <C>createToolDeps</C>, and <C>loadMcpServerConfig</C> to embed the server in your own process.
        The prompt CLI prints a grounded proposal as JSON:
      </p>
      <Code
        lang="shell"
        code={`
set -a && source .env && set +a
npx tsx packages/mcp-agent/src/cli.ts "If NVDAx drops below \\$160, spend up to 300 USDC on this PSA 10 Charizard slab"
`}
      />

      <H2 id="tests">Tests</H2>
      <Code
        lang="shell"
        code={`
pnpm --filter @basement-protocol/mcp-agent test
pnpm --filter @basement-protocol/mcp-agent typecheck
`}
      />
      <p>
        The unit tests use an in-memory connection and make no network calls. The end to end test starts
        the server over stdio, lists the tools, and calls <C>validate_asset_id</C>.
      </p>
    </Page>
  );
}
