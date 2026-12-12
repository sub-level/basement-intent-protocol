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
            "Per-intent sequence counters in a JSON file: next(intent) returns last + 1 (1 for a new intent) after a durable write (temp file, fsync, rename, fsync of the parent directory); current(intent) returns the last signed value or 0. A corrupt file throws",
          ],
          [
            <C key="n">store.lock() / store.close()</C>,
            "lock() takes <path>.lock, created exclusively and holding this process's pid; it is also taken on the first read. A lock held by a live pid is refused, a lock left by a dead pid is replaced, and a lock without a pid is refused. close() releases it; it is also released when the process exits",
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
        for every reading it signs, hit or miss, and no number is signed twice. One process per store
        file is enforced by the lock (the keeper CLI calls <C>lock()</C> at startup and refuses to start
        while another live process holds it). Keep the file with the attester key: if it is lost, the program rejects the
        restarted counter for existing intents with <C>StaleSequence</C>. An intent re-created at the
        same address (same owner and <C>intent_id</C>) starts again at <C>last_sequence = 0</C>; what
        rejects readings signed for the closed one is its creation-time replay floor (
        <C>last_attestation_ts</C> starts at the creation time). See{" "}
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
            <C key="n">planKeeperStep(run, missReason, sourceUpdatedAtSecs, readingTs, nowSecs, maxAttestationAgeSecs)</C>,
            "Decides the step before anything is signed: { kind: \"record\" }, { kind: \"execute\" } (execute alone), or { kind: \"skip\", why } with why miss_without_run, same_source, or cooldown (with cooldownLeftSecs)",
          ],
          [
            <C key="n">confirmationsAfterHit(run, sequence, sourceUpdatedAtSecs, timestampSecs)</C>,
            "Mirrors record_tick_v1 for a hit: the stored confirmations after it, or null when the program would reject it with CooldownNotElapsed",
          ],
          [
            <C key="n">TickRunState</C>,
            "{ confirmations, requiredConfirmations, lastSequence, lastSourceUpdatedAt, lastCountedTs, lastAttestationTs, confirmationCooldownSecs }",
          ],
          [
            <C key="n">KeeperStepResult</C>,
            "{ intentPubkey, assetId?, action (skipped, tick_recorded, miss_recorded, executed, refunded, expired, underfunded, failed), reason, txSignature?, snapshot? }",
          ],
          [
            <C key="n">delegatedFundingProblem(account, ownerSpender, spendAmount)</C>,
            "Mirrors execute_delegated_intent_v0's funding checks on the owner's token account, plus the token program's frozen-account refusal: { kind, detail } saying why spendAmount cannot be pulled now (kind missing, frozen, unapproved for another delegate or an allowance too low, or balance), or null. account is null only when the account does not exist",
          ],
          [
            <C key="n">fundingProblemAllowsTicks(kind)</C>,
            "true only for balance: the keeper keeps recording ticks for an order short only on balance, and reports missing, frozen, or unapproved accounts without recording",
          ],
          [<C key="n">DELEGATED_FUNDING_ERRORS</C>, "[\"DelegatedFundsUnavailable\", \"DelegationMissing\"]"],
          [<C key="n">UNDERFUNDED_REASON_PREFIX</C>, "\"underfunded / approval missing\""],
        ]}
      />
      <p>One step of <C>evaluateAndStepIntent</C>:</p>
      <ol>
        <li>Skip if the intent account is closed or not Armed.</li>
        <li>Fail if the stored <C>asset_id_hash</C> is not <C>sha256(asset_id)</C>.</li>
        <li>
          If the intent has expired (by the keeper&apos;s clock), call <C>refund_expired_intent_v0</C>{" "}
          to return the escrow and rent to the owner (<C>action: &quot;refunded&quot;</C>). For a
          delegated intent, call <C>expire_delegated_intent_v0</C> instead, which closes it and releases
          its reservation (<C>action: &quot;expired&quot;</C>). CoinGecko is not called.
        </li>
        <li>
          Fetch a snapshot for the intent&apos;s asset id, also when the run is already complete, and
          check it like the program does: source age (900 s), pool liquidity, top 10 holder share, mint
          and freeze authority flags, then the trigger.
        </li>
        <li>
          Plan the step with <C>planKeeperStep</C> before signing anything, since a signed but unsent
          reading would leave a sequence gap and restart the count:
          <ul>
            <li>
              Miss with <C>confirmations</C> at 0: skip, so no sequence is used. Miss with{" "}
              <C>confirmations</C> above 0 (a complete run too): record it alone, which resets the count
              to 0 (<C>action: &quot;miss_recorded&quot;</C>). A miss is never held back by the cooldown.
            </li>
            <li>
              Hit whose <C>sourceUpdatedAtSecs</C> is not newer than <C>last_source_updated_at</C>: on
              a complete run, record it (not counted, but it refreshes <C>last_attestation_ts</C>) and
              execute; otherwise skip.
            </li>
            <li>
              Hit with a newer source inside the cooldown since <C>last_counted_ts</C>: on a complete
              run whose last recorded reading is still within <C>max_attestation_age_secs</C>, send{" "}
              <C>execute_intent_v0</C> alone; otherwise skip and wait.
            </li>
            <li>Any other hit: record it.</li>
          </ul>
        </li>
        <li>
          Delegated intents only: before signing, read the owner&apos;s associated token account (
          <C>getAccountInfo</C>: <C>null</C> means it does not exist; an RPC error fails the step) and
          check it with <C>delegatedFundingProblem</C> for <C>max_spend_amount</C>. If there is a
          problem and the plan is to execute, the run is already complete, or the account is missing,
          frozen, or unapproved, return <C>action: &quot;underfunded&quot;</C> with a reason starting{" "}
          <C>underfunded / approval missing</C>, without signing or sending anything. If only the
          balance is short and the run is not complete yet, the tick is still recorded (without
          execute), so the run keeps building and the order can fire as soon as the owner tops up. The intent stays Armed and is
          stepped again on every scan until it expires, at most one report per scan. If execute still
          fails with <C>DelegatedFundsUnavailable</C> or <C>DelegationMissing</C> (the funds moved
          after the check), the step also returns <C>underfunded</C>.
        </li>
        <li>
          To record, take the next sequence, sign, and send one transaction:{" "}
          <C>[Ed25519 verify, record_tick_v1]</C>. When <C>confirmationsAfterHit</C> says the run is
          complete after the tick, <C>execute_intent_v0</C> is appended:{" "}
          <C>[Ed25519 verify, record_tick_v1, execute_intent_v0]</C>{" "}
          (<C>action: &quot;executed&quot;</C>). Execute&apos;s freshness check then always passes, since the tick in the same transaction
          just set <C>last_attestation_ts</C>. A hit the program would restart (sequence gap, or past the
          stale window) is sent without execute, so a failing execute never reverts the tick. Otherwise
          the result is <C>action: &quot;tick_recorded&quot;</C>, with the count read back from the
          intent account.
        </li>
        <li>
          Execute is called with <C>spend_amount = max_spend_amount</C>, using associated token
          accounts for destination, owner, treasury, and keeper. The program accepts any spend from{" "}
          <C>min_spend_amount</C> to <C>max_spend_amount</C> and refunds the rest of the escrow to the
          owner. For a delegated intent the keeper sends <C>execute_delegated_intent_v0</C> (with the
          owner spender PDA) in the same places, and the amount comes from the owner&apos;s associated
          token account.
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
        repeatedly. Counted hits must be spaced by the cooldown, so an intent with more than one
        required confirmation needs several passes; the pass that completes the run also settles it.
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
