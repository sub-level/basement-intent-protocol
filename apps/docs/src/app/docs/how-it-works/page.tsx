import type { Metadata } from "next";
import { C, Callout, H2, Page, Step, Steps } from "@/components/ui";

export const metadata: Metadata = { title: "How an intent works" };

export default function HowItWorksPage() {
  return (
    <Page
      eyebrow="Docs"
      title="How an intent works"
      lead="One intent is created Armed and ends when it is executed or revoked, which closes its accounts. Every step below is an instruction in the intent_vault program, or the keeper that calls it."
    >
      <H2 id="lifecycle">The lifecycle</H2>
      <Steps>
        <Step title="Create and escrow">
          <p>
            The owner signs <C>create_intent_v0</C>. The program checks the rule, stores it in a new{" "}
            <C>IntentV0</C> account, and moves the full <C>max_spend_amount</C> from the owner&apos;s token
            account into an escrow token account owned by the intent. The owner pays rent for both
            accounts. The intent starts in status <C>Armed</C>, and its creation time is stored as{" "}
            <C>last_attestation_ts</C>.
          </p>
        </Step>
        <Step title="The keeper watches CoinGecko">
          <p>
            The keeper reads the intent&apos;s <C>asset_id</C> from chain and fetches a live snapshot from
            CoinGecko: onchain token data for <C>sol:</C> assets, <C>/simple/price</C> for <C>cg:</C>{" "}
            assets. If the price does not meet the trigger yet, it skips the intent and sends nothing.
          </p>
        </Step>
        <Step title="Signed attestation">
          <p>
            The attester key signs a 141 byte message with Ed25519.
            The message binds the price, pool liquidity, top 10 holder share, security flags, and
            timestamp to this program and this exact intent. See{" "}
            <a href="/developers/attestation">attestation format</a>.
          </p>
        </Step>
        <Step title="Record a confirmation">
          <p>
            The keeper sends one transaction with two instructions: the Ed25519 signature check, then{" "}
            <C>record_tick_v0</C>. The program verifies the signature and runs every{" "}
            <a href="/docs/guardrails">guardrail</a>. The reading&apos;s timestamp must be strictly after{" "}
            <C>last_attestation_ts</C>: the intent&apos;s creation time for the first reading, the
            previous reading after that. If the signature, freshness, or replay check fails, the whole
            transaction fails and nothing changes. If the reading is genuine but misses the trigger or
            a market guard, it is a miss: the count goes back to 0, the timestamp and price are stored,
            and the program emits <C>IntentTickMissedV0</C>. If it meets everything, it adds one
            confirmation (up to <C>required_confirmations</C>) and stores the timestamp and price.
          </p>
        </Step>
        <Step title="Wait, then confirm again">
          <p>
            An intent needs <C>required_confirmations</C> readings in a row that meet the trigger (1 to
            5). Each one after the first must be at least <C>confirmation_cooldown_secs</C> after the
            previous one (at least 10 s when more than one is required, at most 1 day). If the gap is
            longer than the larger of 10 times the cooldown or 60 seconds, the count restarts at 1. A
            miss in between restarts it at 0.
          </p>
        </Step>
        <Step title="Execute">
          <p>
            Once the count is reached, a keeper calls <C>execute_intent_v0</C> with a{" "}
            <C>spend_amount</C> between <C>min_spend_amount</C> and <C>max_spend_amount</C>. The last
            reading must still be within the protocol&apos;s maximum attestation age. The program pays
            the net amount to the destination owner&apos;s token account, the protocol fee to the
            treasury, and the keeper fee to the keeper.
          </p>
        </Step>
        <Step title="Refund">
          <p>
            In the same instruction, whatever is left in escrow after <C>spend_amount</C> goes back to
            the owner&apos;s token account. The escrow token account and the <C>IntentV0</C> account
            are both closed, and the rent of both goes to the owner. The program emits{" "}
            <C>IntentExecutedV0</C>.
          </p>
        </Step>
      </Steps>

      <H2 id="revoke">Revoke</H2>
      <p>
        While an intent is <C>Armed</C>, the owner can sign <C>revoke_intent_v0</C> at any time. The
        program returns the whole escrow balance to the owner&apos;s token account, closes the escrow
        token account and the <C>IntentV0</C> account (rent of both to the owner), and emits{" "}
        <C>IntentRevokedV0</C>. Revoke works when the protocol is paused and after the intent has
        expired.
      </p>

      <H2 id="expiry">Expiry</H2>
      <p>
        Every intent has an <C>expires_at</C> unix timestamp, which must be in the future at creation.
        Once the cluster clock reaches it, <C>record_tick_v0</C> and <C>execute_intent_v0</C> fail with{" "}
        <C>IntentExpired</C>, and the reference keeper skips the intent. Nothing moves the funds
        automatically: the tokens stay in escrow until the owner revokes.
      </p>

      <Callout title="No account stays open">
        <p>
          Execute and revoke close both the escrow token account and the <C>IntentV0</C> account, so
          the owner gets back all the rent paid at creation. After that the intent address holds no
          account. The <C>IntentExecutedV0</C> and <C>IntentRevokedV0</C> events in the transaction
          logs are the record of how it ended.
        </p>
        <p>
          The owner can create a new intent with the same <C>intent_id</C>, which reuses the same
          address. Readings signed for the old intent are rejected, because every reading must be
          strictly newer than the new intent&apos;s creation time.
        </p>
      </Callout>

      <H2 id="who-signs">Who signs what</H2>
      <ul>
        <li>
          <strong>Owner</strong> signs <C>create_intent_v0</C> and <C>revoke_intent_v0</C>.
        </li>
        <li>
          <strong>Keeper</strong> signs <C>record_tick_v0</C> and <C>execute_intent_v0</C>. Any key can
          act as keeper; the program does not keep a keeper list.
        </li>
        <li>
          <strong>Attester</strong> signs the market reading. Only the key stored as{" "}
          <C>attester</C> in <C>ProtocolConfigV0</C> is accepted.
        </li>
        <li>
          <strong>Authority</strong> signs <C>initialize_protocol_v0</C> and <C>update_protocol_v0</C>.
          Only the program&apos;s upgrade authority can sign <C>initialize_protocol_v0</C>.
        </li>
      </ul>
    </Page>
  );
}
