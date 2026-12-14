import type { Metadata } from "next";
import { C, Callout, H2, Page, Table } from "@/components/ui";

export const metadata: Metadata = { title: "Guardrails" };

export default function GuardrailsPage() {
  return (
    <Page
      eyebrow="Docs"
      title="Guardrails"
      lead="The program checks these limits itself, in Rust. A request that breaks one is rejected with a named error and nothing changes. A signed reading that misses the trigger or a market guard is recorded as a miss and resets the confirmation count."
    >
      <H2 id="create">When an intent is created</H2>
      <Table
        head={["Check", "Error"]}
        rows={[
          ["Protocol is not paused", <C key="e">ProtocolPaused</C>],
          ["Token-2022 escrow mint has no transfer fee extension", <C key="e">MintTransferFeeNotSupported</C>],
          ["Token-2022 escrow mint has no transfer hook extension", <C key="e">MintTransferHookNotSupported</C>],
          ["Token-2022 escrow mint has no permanent delegate extension", <C key="e">MintPermanentDelegateNotSupported</C>],
          ["Token-2022 escrow mint extension data can be parsed", <C key="e">UnsupportedMintExtension</C>],
          ["Destination owner is not the all-zero key", <C key="e">InvalidPubkey</C>],
          ["Target price is above zero", <C key="e">ZeroTargetPrice</C>],
          ["Max spend is above zero", <C key="e">ZeroSpendAmount</C>],
          ["Min spend is above zero and not above max spend", <C key="e">InvalidSpendBounds</C>],
          ["Required confirmations is 1 to 5", <C key="e">InvalidRequiredConfirmations</C>],
          ["Confirmation cooldown is not negative", <C key="e">InvalidCooldown</C>],
          ["Confirmation cooldown is at most 86400 s (1 day)", <C key="e">CooldownTooLong</C>],
          ["With more than 1 required confirmation, the cooldown is at least 10 s", <C key="e">CooldownTooShort</C>],
          ["Max top 10 holder share is at most 10000 bps", <C key="e">InvalidHolderBps</C>],
          ["Expiry is in the future", <C key="e">InvalidExpiry</C>],
          [
            "cooldown x (required_confirmations - 1) is shorter than the time left until expiry",
            <C key="e">CooldownExceedsExpiry</C>,
          ],
          ["Owner's associated token account (ATA) is used (keep-in-wallet)", <C key="e">OwnerTokenAccountNotAta</C>],
          ["Owner's ATA holds at least max_spend_amount at create (keep-in-wallet)", <C key="e">InsufficientOwnerBalance</C>],
          ["Asset id is valid", <a key="e" href="/docs/assets">asset id errors</a>],
          ["cg: intents use neutral guards", <C key="e">CoinAssetGuardsNotNeutral</C>],
        ]}
      />

      <H2 id="tick">When a reading is recorded</H2>
      <p>
        <C>record_tick_v1</C> runs these checks in this order. They fall into six groups.
      </p>
      <h3>1. Sanity and freshness</h3>
      <Table
        head={["Check", "Error"]}
        rows={[
          ["Protocol is not paused", <C key="e">ProtocolPaused</C>],
          ["Intent is Armed", <C key="e">IntentNotArmed</C>],
          ["Intent has not expired", <C key="e">IntentExpired</C>],
          ["Attested price is above zero", <C key="e">ZeroPrice</C>],
          ["Timestamp is at most 15 s ahead of the cluster clock", <C key="e">FutureAttestation</C>],
          ["Reading is no older than max_attestation_age_secs (1 to 60 s; 30 s on devnet)", <C key="e">StaleAttestation</C>],
        ]}
      />
      <h3>2. Replay</h3>
      <Table
        head={["Check", "Error"]}
        rows={[
          ["Timestamp is strictly after the last recorded reading (for the first reading: after the intent was created)", <C key="e">ReplayAttestation</C>],
        ]}
      />
      <h3>3. Signature</h3>
      <Table
        head={["Check", "Error"]}
        rows={[
          [
            "The instruction just before is a valid single signature Ed25519 check with inline data",
            <C key="e">InvalidEd25519Instruction</C>,
          ],
          ["It was signed by the configured attester", <C key="e">InvalidAttester</C>],
          [
            "The signed bytes equal the message the program rebuilds for this intent",
            <C key="e">AttestationPayloadMismatch</C>,
          ],
        ]}
      />
      <h3>4. Sequence and source time</h3>
      <Table
        head={["Check", "Error"]}
        rows={[
          ["The attester's sequence is strictly greater than the intent's last_sequence", <C key="e">StaleSequence</C>],
          ["CoinGecko's source_updated_at is at or before the reading's timestamp", <C key="e">InvalidSourceTimestamp</C>],
        ]}
      />
      <p>
        The attester numbers every reading it signs for an intent, hit or miss, starting at 1. Each
        signed reading can therefore be recorded at most once, and never after a later one.
      </p>
      <h3>5. Market and token checks: a miss resets the count</h3>
      <p>
        A reading that passed groups 1 to 4 is genuine and current. If it fails any check below, the
        transaction still succeeds: <C>confirmations</C> goes back to 0, the reading&apos;s timestamp and
        price are stored (so it cannot be replayed), and the program emits{" "}
        <C>IntentTickMissedV0</C> with the reason. So confirmations only count readings in a row that
        all met the trigger: a keeper that submits every reading cannot add up separate dips.
      </p>
      <Table
        head={["Check", "Miss reason"]}
        rows={[
          ["CoinGecko updated the price no more than 900 s before the cluster clock", <C key="e">SourceStale</C>],
          ["Pool liquidity is at least min_pool_liquidity_usd_e2", <C key="e">InsufficientPoolLiquidity</C>],
          ["Top 10 holder share is at most max_top10_holder_bps", <C key="e">HolderConcentrationTooHigh</C>],
          ["If reject_mint_authority: mint authority flag is off", <C key="e">MintAuthorityActive</C>],
          ["If reject_freeze_authority: freeze authority flag is off", <C key="e">FreezeAuthorityActive</C>],
          ["Price meets the trigger (at or below, or at or above, the target)", <C key="e">TriggerConditionNotMet</C>],
        ]}
      />
      <p>
        These names are <C>TickMissReasonV0</C> values in the event. The error codes with the same names
        (except <C>SourceStale</C>, which is only a miss reason) stay in the error enum so the numbering
        does not change, but <C>record_tick_v1</C> does not return them.
      </p>
      <h3>6. Counting a hit</h3>
      <ul>
        <li>
          <strong>Sequence gap.</strong> A confirmation counts only when its sequence is exactly the last
          one plus 1. If a run is in progress and the sequence skips a number, a signed reading was not
          submitted (possibly a miss a keeper withheld), so the count restarts at 1. This holds even when
          the source time is unchanged (fail closed). A restart is not subject to the cooldown.
        </li>
        <li>
          <strong>Same CoinGecko update.</strong> If the reading&apos;s <C>source_updated_at</C> is not
          newer than the last counted hit&apos;s, it is the same price seen again: it is recorded (its
          timestamp and sequence become the new floor) but the count does not change, the cooldown and
          stale window clocks do not move, and the event has <C>same_source = true</C>.
        </li>
        <li>
          <strong>No run yet</strong> (count 0): the hit becomes confirmation 1, with no cooldown. Its
          timestamp is stored as <C>last_counted_ts</C>.
        </li>
        <li>
          <strong>Next reading of a run:</strong> the cooldown below applies, then +1, and its timestamp
          becomes <C>last_counted_ts</C>.
        </li>
      </ul>
      <Table
        head={["Check", "Error"]}
        rows={[
          [
            "After the first confirmation, at least confirmation_cooldown_secs since the last counted hit (last_counted_ts)",
            <C key="e">CooldownNotElapsed</C>,
          ],
        ]}
      />
      <p>
        If the time since the last counted hit is longer than the larger of 10 times the cooldown or 60
        seconds, the count restarts: this reading becomes confirmation 1. This stops an old reading from
        pairing with a short glitch days later. A hit adds 1 and the count stops at{" "}
        <C>required_confirmations</C>. Same-source hits and misses never move{" "}
        <C>last_counted_ts</C>; every recorded reading moves <C>last_attestation_ts</C>, the replay floor
        and the clock execute checks.
      </p>

      <H2 id="execute">When an intent executes</H2>
      <Table
        head={["Check", "Error"]}
        rows={[
          ["Protocol is not paused", <C key="e">ProtocolPaused</C>],
          ["Intent is Armed", <C key="e">IntentNotArmed</C>],
          ["Intent has not expired", <C key="e">IntentExpired</C>],
          ["Confirmations reached required_confirmations", <C key="e">InsufficientConfirmations</C>],
          ["Last reading is no older than max_attestation_age_secs (at most 60 s)", <C key="e">StaleAttestation</C>],
          ["Spend amount is above zero", <C key="e">ZeroSpendAmount</C>],
          ["Spend amount is at least min_spend_amount", <C key="e">BelowMinSpend</C>],
          ["Spend amount is at most max_spend_amount", <C key="e">ExceedsMaxSpend</C>],
          ["Owner's ATA holds at least spend_amount (keep-in-wallet)", <C key="e">DelegatedFundsUnavailable</C>],
          ["Owner's ATA still approves the spender PDA for spend_amount (keep-in-wallet)", <C key="e">DelegationMissing</C>],
        ]}
      />
      <p>
        Fees use the rates stored on the intent at creation. Fee math runs in 128 bit integers with
        checked operations. Any overflow fails with{" "}
        <C>MathOverflow</C>.
      </p>

      <Callout title="Execute does not read the market again">
        <p>
          Execution relies on the readings already recorded. It does not take a new price. The only
          market link at execution is that the last recorded reading is still within the maximum
          attestation age (at most 60 s by the program&apos;s cap, 30 s on devnet), so the trigger can
          be up to that old when the payout happens, plus up to 15 s because a reading&apos;s timestamp
          may be that far ahead of the cluster clock. The reference keeper sends execute in the same
          transaction as the tick that completes the run.
        </p>
      </Callout>

      <H2 id="expiry">After expiry</H2>
      <Table
        head={["Check", "Error"]}
        rows={[
          ["expire_delegated_intent_v0: the intent is Armed", <C key="e">IntentNotArmed</C>],
          ["The cluster time is at or after expires_at", <C key="e">IntentNotExpired</C>],
        ]}
      />
      <p>
        Anyone can call <C>expire_delegated_intent_v0</C>, and it is not blocked by pause. It closes the{" "}
        <C>IntentV0</C> account (rent to the owner) and releases its reservation on{" "}
        <C>OwnerSpenderV0</C>. Because tokens never left the wallet, nothing needs to be refunded. (In
        optional escrow mode, <C>refund_expired_intent_v0</C> returns the escrowed tokens to a token
        account owned by <C>intent.owner</C> and closes both accounts.)
      </p>
    </Page>
  );
}
