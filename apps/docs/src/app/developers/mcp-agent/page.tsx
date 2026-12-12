import type { Metadata } from "next";
import { C, Callout, Code, H2, Page, Table } from "@/components/ui";

export const metadata: Metadata = { title: "MCP agent" };

export default function McpAgentPage() {
  return (
    <Page
      eyebrow="Developers"
      title="MCP agent"
      lead="@basement-protocol/mcp-agent turns a plain English prompt into create_intent_v0 args grounded in live CoinGecko data."
    >
      <Callout title="Library functions, not an MCP server" tone="neutral">
        <p>
          The package exports TypeScript functions and a CLI. It does not start an MCP server or register
          MCP tools. To expose it to an agent, wrap these functions as tools in your own server.
        </p>
      </Callout>

      <H2 id="functions">Functions</H2>
      <Table
        head={["Export", "What it does"]}
        wrap
        rows={[
          [
            <C key="n">buildGroundedIntentProposal(client, prompt)</C>,
            "Resolves the asset, parses the rule, fetches a live snapshot and 30 day history, runs safety findings, and returns a GroundedIntentProposal",
          ],
          [<C key="n">resolveAssetForPrompt(client, prompt)</C>, "Finds the trigger asset and returns a ResolvedAsset. Throws when nothing resolves."],
          [<C key="n">parseNaturalLanguageIntent(prompt, asset)</C>, "Parses condition, target, spend, and liquidity into a ParsedIntentRule"],
          [<C key="n">extractAssetQuery(prompt)</C>, "Pulls the asset name out of \"If <asset> drops ...\""],
          [<C key="n">KNOWN_ASSETS</C>, "Shortcut list: SOL, BONK, JUP, CARDS, NVDAX, PAXG, BTC"],
          [<C key="n">EXAMPLE_PROMPTS</C>, "Prompts the parser is built for"],
        ]}
      />
      <p>
        Types: <C>KnownAsset</C>, <C>ResolvedAsset</C>, <C>ParsedIntentRule</C>, <C>SafetyFinding</C>,{" "}
        <C>GroundedIntentProposal</C>. <C>client</C> is a <C>CoinGeckoAttesterClient</C>.
      </p>

      <H2 id="resolution">Asset resolution order</H2>
      <ol>
        <li>An explicit <C>sol:</C> or <C>cg:</C> id in the prompt.</li>
        <li>A pasted base58 mint.</li>
        <li>A <C>KNOWN_ASSETS</C> symbol or CoinGecko id.</li>
        <li>
          CoinGecko <C>/search</C> and <C>/onchain/search/pools?network=solana</C>. When the prompt
          mentions liquidity, pools, holders, rug, or mint or freeze authority, a Solana pool hit is
          preferred, because only <C>sol:</C> assets carry that data.
        </li>
      </ol>

      <H2 id="defaults">Defaults in the proposal</H2>
      <Table
        head={["Field", "sol: asset", "cg: asset"]}
        rows={[
          ["requiredConfirmations", "2", "2"],
          ["confirmationCooldownSecs", "15", "15"],
          ["minPoolLiquidityUsd", "250000 unless the prompt sets one", "0"],
          ["maxTop10HolderBps", "5000", "10000"],
          ["rejectMintAuthority / rejectFreezeAuthority", "true", "false"],
          ["maxSpendUsdc", "From the prompt, else 100", "From the prompt, else 100"],
          ["targetPriceUsd", "From the prompt, else 5% from the live price", "Same"],
        ]}
      />
      <p>
        <C>onchainArgs.maxSpendBaseUnits</C> assumes 6 decimals (USDC). The proposal does not include{" "}
        <C>intent_id</C>, <C>destination_owner</C>, <C>min_spend_amount</C>, or <C>expires_at</C>; the
        caller supplies those.
      </p>

      <H2 id="findings">Safety findings</H2>
      <p>
        Each finding has a <C>code</C>, a <C>status</C> of <C>pass</C>, <C>warn</C>, or <C>block</C>,
        and a message. Pool, authority, and holder findings apply only to <C>sol:</C> assets. These are
        advice for the user; the program enforces the real limits.
      </p>

      <H2 id="cli">CLI</H2>
      <Code
        lang="shell"
        code={`
set -a && source .env && set +a
npx tsx packages/mcp-agent/src/cli.ts "If NVDAx drops below \\$160, spend up to 300 USDC on this PSA 10 Charizard slab"
`}
      />
      <p>Prints the proposal as JSON. Needs <C>COINGECKO_API_KEY</C>.</p>
    </Page>
  );
}
