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
          ["Asset id is valid", <a key="e" href="/docs/assets">asset id errors</a>],
          ["cg: intents use neutral guards", <C key="e">CoinAssetGuardsNotNeutral</C>],
        ]}
      />

      <H2 id="tick">When a reading is recorded</H2>
      <p>
        <C>record_tick_v0</C> runs these checks in this order. They fall into five groups.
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
          ["Reading is no older than max_attestation_age_secs", <C key="e">StaleAttestation</C>],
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
      <h3>4. Market and token checks: a miss resets the count</h3>
      <p>
        A reading that passed groups 1 to 3 is genuine and current. If it fails any check below, the
        transaction still succeeds: <C>confirmations</C> goes back to 0, the reading&apos;s timestamp and
        price are stored (so it cannot be replayed), and the program emits{" "}
        <C>IntentTickMissedV0</C> with the reason. So confirmations only count readings in a row that
        all met the trigger: a keeper that submits every reading cannot add up separate dips.
      </p>
      <Table
        head={["Check", "Miss reason"]}
        rows={[
          ["Pool liquidity is at least min_pool_liquidity_usd_e2", <C key="e">InsufficientPoolLiquidity</C>],
          ["Top 10 holder share is at most max_top10_holder_bps", <C key="e">HolderConcentrationTooHigh</C>],
          ["If reject_mint_authority: mint authority flag is off", <C key="e">MintAuthorityActive</C>],
          ["If reject_freeze_authority: freeze authority flag is off", <C key="e">FreezeAuthorityActive</C>],
          ["Price meets the trigger (at or below, or at or above, the target)", <C key="e">TriggerConditionNotMet</C>],
        ]}
      />
      <p>
        These names are now <C>TickMissReasonV0</C> values in the event. The error codes with the same
        names stay in the error enum so the numbering does not change, but <C>record_tick_v0</C> no
        longer returns them.
      </p>
      <h3>5. Cooldown (hits only)</h3>
      <Table
        head={["Check", "Error"]}
        rows={[
          [
            "After the first confirmation, at least confirmation_cooldown_secs since the last reading",
            <C key="e">CooldownNotElapsed</C>,
          ],
        ]}
      />
      <p>
        If the gap since the last reading is longer than the larger of 10 times the cooldown or 60
        seconds, the count restarts: this reading becomes confirmation 1. This stops an old reading from
        pairing with a short glitch days later. A hit adds 1 and the count stops at{" "}
        <C>required_confirmations</C>.
      </p>

      <H2 id="execute">When an intent executes</H2>
      <Table
        head={["Check", "Error"]}
        rows={[
          ["Protocol is not paused", <C key="e">ProtocolPaused</C>],
          ["Intent is Armed", <C key="e">IntentNotArmed</C>],
          ["Intent has not expired", <C key="e">IntentExpired</C>],
          ["Confirmations reached required_confirmations", <C key="e">InsufficientConfirmations</C>],
          ["Last reading is no older than max_attestation_age_secs", <C key="e">StaleAttestation</C>],
          ["Spend amount is above zero", <C key="e">ZeroSpendAmount</C>],
          ["Spend amount is at least min_spend_amount", <C key="e">BelowMinSpend</C>],
          ["Spend amount is at most max_spend_amount", <C key="e">ExceedsMaxSpend</C>],
        ]}
      />
      <p>
        Fee math runs in 128 bit integers with checked operations. Any overflow fails with{" "}
        <C>MathOverflow</C>.
      </p>

      <Callout title="Execute does not read the market again">
        <p>
          Execution relies on the readings already recorded. It does not take a new price. The only
          market link at execution is that the last recorded reading is still within the maximum
          attestation age, so the trigger can be up to that old when the payout happens.
        </p>
      </Callout>
    </Page>
  );
}
