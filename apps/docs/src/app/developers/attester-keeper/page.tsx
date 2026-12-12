import type { Metadata } from "next";
import { C, Callout, Code, H2, Page, Table } from "@/components/ui";

export const metadata: Metadata = { title: "Attester and keeper" };

export default function AttesterKeeperPage() {
  return (
    <Page
      eyebrow="Developers"
      title="Attester and keeper"
      lead="The attester turns CoinGecko data into signed readings. The keeper finds Armed intents, records readings, and settles."
    >
      <H2 id="attester">Attester (@basement-protocol/attester)</H2>
      <Table
        head={["Export", "What it does"]}
        wrap
        rows={[
          [<C key="n">loadCoinGeckoConfigFromEnv(env?)</C>, "Reads the CoinGecko env vars. Throws when COINGECKO_API_KEY is unset."],
          [<C key="n">new CoinGeckoAttesterClient(config)</C>, "CoinGecko client with a 10 s response cache (max 500 entries) and a 10 s request timeout"],
          [<C key="n">client.fetchSnapshotByAssetId(assetId)</C>, "Routes sol: to fetchSolanaTokenSnapshot and cg: to fetchCoinSnapshot"],
          [<C key="n">client.fetchSolanaTokenSnapshot(mint)</C>, "Price, deepest top pool reserve, 24h volume, authorities, top 10 share, GT score"],
          [<C key="n">client.fetchCoinSnapshot(coingeckoId)</C>, "USD price, 24h volume, and last_updated_at from /simple/price (include_last_updated_at=true)"],
          [<C key="n">client.searchCoins(query)</C>, "CoinGecko /search coin hits"],
          [<C key="n">client.searchSolanaPools(query)</C>, "Solana pool hits from /onchain/search/pools"],
          [<C key="n">client.fetchHistoricalSummary(coingeckoId, days = 30)</C>, "Min, max, latest price, drawdown, and points"],
          [
            <C key="n">signSnapshotForIntent(attester, intent, snapshot, sequences, programId?, timestampOverrideSecs?)</C>,
            "Takes the intent's next sequence from sequences, then signs; returns { attestation, ed25519Instruction, snapshot }",
          ],
          [
            <C key="n">new FileSequenceStore(path)</C>,
            "Per-intent sequence counters in a JSON file: next(intent) returns last + 1 (1 for a new intent) after an atomic write (temp file, fsync, rename); current(intent) returns the last signed value or 0. A corrupt file throws",
          ],
          [
            <C key="n">loadSequenceStoreFromEnv()</C>,
            "FileSequenceStore at ATTESTER_SEQUENCE_STORE, or .attester-sequences.json in the working directory",
          ],
          [<C key="n">AttesterSequenceSource</C>, "{ next(intent: PublicKey): bigint }, the interface signSnapshotForIntent takes"],
          [<C key="n">decimalToScaledBN(value, scale)</C>, "Decimal string or number to a fixed point BN, truncating"],
        ]}
      />
      <p>
        A snapshot throws when the price is missing or rounds to zero at 1e-8, for <C>sol:</C> when no
        top pool reserve is returned, and for <C>cg:</C> when <C>last_updated_at</C> is missing. Missing
        authority or holder data is signed as the worst case.
      </p>
      <p>
        <C>MarketSnapshot.sourceUpdatedAtSecs</C> becomes the signed <C>source_updated_at</C>. For{" "}
        <C>cg:</C> it is CoinGecko&apos;s <C>last_updated_at</C> (capped at the fetch time). For{" "}
        <C>sol:</C> the onchain token endpoint has no price update time, so it is the fetch time and{" "}
        <C>sourceUpdatedAtIsFetchTime</C> is true. <C>signSnapshotForIntent</C> refuses a zero price, a
        timestamp at or below 0, and a source time that is not positive or is after the timestamp.
      </p>
      <p>
        The sequence contract: for each intent the attester&apos;s counter starts at 1 and grows by 1
        for every reading it signs, hit or miss, and no number is signed twice. Run one attester process
        per store file, and keep the file with the attester key: if it is lost, the program rejects the
        restarted counter for existing intents with <C>StaleSequence</C>. See{" "}
        <a href="/developers/attestation#sequence">attestation format</a>.
      </p>
      <Code
        lang="shell"
        code={`
npx tsx packages/attester/src/cli.ts sol:DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263
npx tsx packages/attester/src/cli.ts cg:pax-gold
`}
      />
      <p>
        The CLI takes an asset id or a bare mint (default: the BONK mint), fetches a snapshot, and signs
        it with a throwaway keypair for a random intent at sequence 1, to show the output. It sends
        nothing on chain and writes no sequence store.
      </p>

      <H2 id="keeper">Keeper (@basement-protocol/keeper)</H2>
      <Table
        head={["Export", "What it does"]}
        wrap
        rows={[
          [<C key="n">evaluateAndStepIntent(ctx & {"{ intentPubkey }"})</C>, "Advances one intent by one step and returns a KeeperStepResult"],
          [<C key="n">scanAndStepArmedIntents(ctx)</C>, "Steps every Armed intent once; one failure does not stop the others"],
          [<C key="n">fetchArmedIntents(program)</C>, "Armed intent keys via one getProgramAccounts call with a status memcmp filter"],
          [<C key="n">KeeperContext</C>, "{ provider, program, coingecko, attesterKeypair, sequenceStore, keeperKeypair }"],
          [<C key="n">tickMissReason(intent, snapshot, nowSecs)</C>, "The program's miss reason for a snapshot (SourceStale, then the guards, then the trigger), or null for a hit"],
          [
            <C key="n">KeeperStepResult</C>,
            "{ intentPubkey, assetId?, action (skipped, tick_recorded, miss_recorded, executed, refunded, failed), reason, txSignature?, snapshot? }",
          ],
        ]}
      />
      <p>One step of <C>evaluateAndStepIntent</C>:</p>
      <ol>
        <li>Skip if the intent account is closed or not Armed.</li>
        <li>Fail if the stored <C>asset_id_hash</C> is not <C>sha256(asset_id)</C>.</li>
        <li>
          If the intent has expired (by the keeper&apos;s clock), call <C>refund_expired_intent_v0</C>{" "}
          to return the escrow and rent to the owner (<C>action: &quot;refunded&quot;</C>). CoinGecko is
          not called.
        </li>
        <li>
          If confirmations have reached the requirement, call <C>execute_intent_v0</C> with{" "}
          <C>spend_amount = max_spend_amount</C>, using associated token accounts for destination, owner,
          treasury, and keeper.
        </li>
        <li>
          Fetch a snapshot for the intent&apos;s asset id and check it like the program does: source age
          (900 s), pool liquidity, top 10 holder share, mint and freeze authority flags, then the trigger.
        </li>
        <li>
          On a miss with <C>confirmations</C> at 0: skip without signing, so no sequence is used. With
          the sequence check, an unsubmitted miss no longer lets separate hits add up; the keeper still
          signs and sends a miss when <C>confirmations</C> is above 0, so the stored count reads 0 (
          <C>action: &quot;miss_recorded&quot;</C>). A miss is never held back by the cooldown.
        </li>
        <li>
          On a hit whose <C>sourceUpdatedAtSecs</C> is not newer than the intent&apos;s{" "}
          <C>last_source_updated_at</C>: skip; the program would record it without counting it.
        </li>
        <li>
          On a hit while the cooldown since the last reading has not passed: skip before signing. A
          signed but unsent hit would leave a sequence gap and restart the count.
        </li>
        <li>
          Take the next sequence, sign, and send the Ed25519 check and <C>record_tick_v1</C> in one
          transaction (<C>action: &quot;tick_recorded&quot;</C>). The reported count is read back from
          the intent account.
        </li>
      </ol>
      <Code
        lang="shell"
        code={`
set -a && source .env && set +a
npx tsx packages/keeper/src/cli.ts scan                    # step every Armed intent once
npx tsx packages/keeper/src/cli.ts step <intent pubkey>    # step one intent
`}
      />
      <p>
        The CLI runs one pass and exits, printing results as JSON. Schedule it yourself to run
        repeatedly. Because each reading must be fresh and spaced by the cooldown, an intent needs
        several passes to execute.
      </p>

      <H2 id="env">Environment variables</H2>
      <p>Names only. Keep values in your local <C>.env</C>.</p>
      <Table
        head={["Env var", "Read by", "Required"]}
        wrap
        rows={[
          [<C key="e">COINGECKO_API_KEY</C>, "Attester client (attester CLI, keeper CLI, MCP agent CLI)", "Yes"],
          [<C key="e">COINGECKO_API_BASE_URL</C>, "Attester client", "No. Defaults to the CoinGecko Pro API base URL."],
          [<C key="e">SOLANA_RPC_URL</C>, "Keeper CLI, devnet script", "Yes"],
          [<C key="e">KEEPER_KEYPAIR_PATH</C>, "Keeper CLI", "Yes"],
          [<C key="e">ATTESTER_KEYPAIR_PATH</C>, "Keeper CLI, devnet script. A dedicated key, never the authority or deploy wallet", "Yes"],
          [
            <C key="e">ATTESTER_SEQUENCE_STORE</C>,
            "Keeper CLI (attester sequence counters)",
            "No. Defaults to .attester-sequences.json in the working directory (gitignored).",
          ],
          [<C key="e">INTENT_VAULT_IDL_PATH</C>, "Keeper CLI", "No. Defaults to target/idl/intent_vault.json."],
          [<C key="e">AUTHORITY_KEYPAIR_PATH</C>, "Devnet script", "Yes"],
          [<C key="e">PROTOCOL_TREASURY_OWNER</C>, "Devnet script", "Yes"],
        ]}
      />
      <p>
        The client sends the key in <C>x-cg-pro-api-key</C> when the base URL is the Pro API host and in{" "}
        <C>x-cg-demo-api-key</C> otherwise. Keypair paths may start with <C>~/</C>.
      </p>

      <Callout title="The keeper holds the attester key">
        <p>
          In this code the keeper CLI loads both <C>KEEPER_KEYPAIR_PATH</C> and{" "}
          <C>ATTESTER_KEYPAIR_PATH</C> and signs readings itself. Anyone running it with the attester key
          can sign readings the program accepts. Keep that key, and its sequence store, on a machine
          you control. Use a separate attester key per deployment; mainnet needs a new program id and a
          new attester key.
        </p>
      </Callout>
    </Page>
  );
}
