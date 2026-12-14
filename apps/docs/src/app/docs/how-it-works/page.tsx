import type { Metadata } from "next";
import { C, Callout, H2, Page, Step, Steps } from "@/components/ui";

export const metadata: Metadata = { title: "How an intent works" };

export default function HowItWorksPage() {
  return (
    <Page
      eyebrow="Docs"
      title="How an intent works"
      lead="One intent is created Armed while your tokens stay in your wallet behind a capped approval, and ends when it is executed, revoked, or expired. Every step below is an instruction in the intent_vault program, or the keeper that calls it."
    >
      <Callout title="Keep-in-wallet is the default mode" tone="neutral">
        <p>
          Basement launches with <strong>keep-in-wallet (delegated) mode</strong>: your tokens never
          leave your wallet until the order fires. The program also includes an optional escrow mode
          (not used by Basement Buy When) where ticks, confirmations, and freshness rules work the
          same. See <a href="#escrow">Optional escrow mode</a> below and{" "}
          <a href="/docs/funding-modes">funding modes</a>.
        </p>
      </Callout>

      <H2 id="lifecycle">The lifecycle</H2>
      <Steps>
        <Step title="Create and approve">
          <p>
            The owner signs <C>create_delegated_intent_v0</C>. The program checks the rule, verifies the
            owner&apos;s associated token account (ATA) for the mint holds at least{" "}
            <C>max_spend_amount</C>, stores the rule in a new <C>IntentV0</C> account, and approves the
            owner&apos;s spender PDA (<C>[&quot;spender&quot;, owner, mint]</C>) for the sum of{" "}
            <C>max_spend_amount</C> across all open delegated orders on that mint. No tokens move. The
            owner pays rent for <C>IntentV0</C> (returned on close) and, on the first delegated order
            for that mint, for <C>OwnerSpenderV0</C> (117 bytes). The intent starts in status{" "}
            <C>Armed</C>, its creation time is stored as <C>last_attestation_ts</C>, and the current
            protocol and keeper fee rates are copied into it, so later config changes do not apply to it.
          </p>
        </Step>
        <Step title="The keeper watches CoinGecko">
          <p>
            The keeper reads the intent&apos;s <C>asset_id</C> from chain and fetches a live snapshot from
            CoinGecko: onchain token data for <C>sol:</C> assets, <C>/simple/price</C> for <C>cg:</C>{" "}
            assets. If the reading misses and no confirmation is pending, it skips the intent and signs
            nothing; if a confirmation is pending, it records the miss so the count reads 0.
          </p>
        </Step>
        <Step title="Signed attestation">
          <p>
            The attester key signs a 157 byte message with Ed25519. The message binds the price, pool
            liquidity, top 10 holder share, security flags, timestamp, the attester&apos;s per-intent{" "}
            <C>sequence</C> (1, 2, 3, ... for every reading it signs for this intent, hit or miss), and
            CoinGecko&apos;s own update time for the price (<C>source_updated_at</C>) to this program and
            this exact intent. See{" "}
            <a href="/developers/attestation">attestation format</a>.
          </p>
        </Step>
        <Step title="Record a confirmation">
          <p>
            The keeper sends one transaction with the Ed25519 signature check, then{" "}
            <C>record_tick_v1</C> (and <C>execute_intent_v0</C> when this reading completes the run;
            see Execute below). The program verifies the signature and runs every{" "}
            <a href="/docs/guardrails">guardrail</a>. The reading&apos;s timestamp must be strictly after{" "}
            <C>last_attestation_ts</C>: the intent&apos;s creation time for the first reading, the
            previous reading after that, and its sequence must be greater than the last one recorded.
            If the signature, freshness, replay, or sequence check fails, the whole transaction fails
            and nothing changes. If the reading is genuine but misses the trigger or a market guard, or
            CoinGecko has not updated the price for more than 900 s, it is a miss: the count goes back
            to 0, the timestamp, price, and sequence are stored, and the program emits{" "}
            <C>IntentTickMissedV0</C>. If it meets everything, it adds one confirmation (up to{" "}
            <C>required_confirmations</C>) when it directly follows the last recorded reading
            (sequence + 1) with a newer CoinGecko update, and its timestamp is stored as{" "}
            <C>last_counted_ts</C>.
          </p>
        </Step>
        <Step title="Wait, then confirm again">
          <p>
            An intent needs <C>required_confirmations</C> readings in a row that meet the trigger (1 to
            5). Each one after the first must be at least <C>confirmation_cooldown_secs</C> after the
            last one that counted (<C>last_counted_ts</C>; at least 10 s when more than one is
            required, at most 1 day). If the gap is longer than the larger of 10 times the cooldown or 60 seconds, the count restarts at 1. A
            miss in between sets it to 0. A gap in the sequence (a signed reading that was never
            recorded, such as a withheld miss) restarts it at 1, so hiding misses cannot add hits up.
            A reading on the same CoinGecko update as the last confirmation is recorded but not
            counted, and does not move <C>last_counted_ts</C>.
          </p>
        </Step>
        <Step title="Execute">
          <p>
            Once the count is reached, a keeper calls <C>execute_delegated_intent_v0</C> with a{" "}
            <C>spend_amount</C> between <C>min_spend_amount</C> and <C>max_spend_amount</C>; the
            reference keeper always spends <C>max_spend_amount</C>. The last recorded reading (
            <C>last_attestation_ts</C>) must still be within the protocol&apos;s maximum attestation age
            (at most 60 s; 30 s on devnet). Because a reading&apos;s timestamp may be up to 15 s ahead
            of the cluster clock, that window can stretch to the maximum age plus 15 s. The reference
            keeper sends execute in the same transaction as the tick that completes the run:{" "}
            <C>[Ed25519 verify, record_tick_v1, execute_delegated_intent_v0]</C>, so the freshness check
            always passes. On a run that is already complete, it records the next reading (a same-source
            hit too, which refreshes the timestamp without counting) and executes in the same
            transaction; if that reading is a miss, it is recorded alone and resets the count.
          </p>
          <p>
            If the owner&apos;s ATA still holds <C>spend_amount</C> and still approves the spender PDA
            for it, the program moves the net amount to the destination owner&apos;s token account, the
            protocol fee to the treasury, and the keeper fee to the keeper (at the fee rates stored on
            the intent), closes the <C>IntentV0</C> account (rent to the owner), and emits{" "}
            <C>IntentExecutedV0</C>. Nothing needs to be refunded because nothing left the wallet until
            this moment. If the balance or approval is short, execute fails with{" "}
            <C>DelegatedFundsUnavailable</C> or <C>DelegationMissing</C> and the intent stays{" "}
            <C>Armed</C>, so it can still fire after the owner tops up or re-approves.
          </p>
        </Step>
      </Steps>

      <H2 id="revoke">Revoke</H2>
      <p>
        While an intent is <C>Armed</C>, the owner can sign <C>revoke_delegated_intent_v0</C> at any
        time, including when the protocol is paused and after expiry. The program always closes the{" "}
        <C>IntentV0</C> account (rent to the owner), subtracts the order from{" "}
        <C>OwnerSpenderV0.reserved_total</C>, lowers the token approval to what remaining open delegated
        orders still reserve (or clears it at 0, unless another app holds the delegate slot, the account
        is frozen, or Token-2022 CPI Guard blocks it — see{" "}
        <a href="/docs/funding-modes#revoke-approval">funding modes</a>), and emits{" "}
        <C>IntentRevokedV0</C>.
      </p>

      <H2 id="expiry">Expiry</H2>
      <p>
        Every intent has an <C>expires_at</C> unix timestamp, which must be in the future at creation.
        Once the cluster clock reaches it, <C>record_tick_v1</C> and{" "}
        <C>execute_delegated_intent_v0</C> fail with <C>IntentExpired</C>. From then on anyone can call{" "}
        <C>expire_delegated_intent_v0</C>: it closes the <C>IntentV0</C> account (rent to the owner),
        releases its reservation on <C>OwnerSpenderV0</C>, and emits <C>IntentExpiredRefundedV0</C>. It
        works while the protocol is paused; it cannot change the token approval without the owner&apos;s
        signature. The reference keeper calls it for every expired Armed intent it steps. The owner can
        still revoke instead.
      </p>

      <Callout title="No intent account stays open">
        <p>
          Execute, revoke, and expiry all close the <C>IntentV0</C> account and return its rent to the
          owner. After that the intent address holds no account. The <C>IntentExecutedV0</C>,{" "}
          <C>IntentRevokedV0</C>, and <C>IntentExpiredRefundedV0</C> events in the transaction logs are
          the record of how it ended.
        </p>
        <p>
          The owner can create a new intent with the same <C>intent_id</C>, which reuses the same
          address. Readings signed for the old intent are rejected, because every reading must be
          strictly newer than the new intent&apos;s creation time. The new intent&apos;s{" "}
          <C>last_sequence</C> starts at 0, so this creation-time floor, not the sequence, is what
          rejects them. The attester&apos;s own sequence counter is per intent address, so it keeps
          counting up across the re-creation.
        </p>
      </Callout>

      <H2 id="escrow">Optional escrow mode</H2>
      <p>
        Basement Buy When uses keep-in-wallet mode only. For integrators who want funds locked up front,
        the program also exposes escrow instructions (<C>create_intent_v0</C>, <C>execute_intent_v0</C>,{" "}
        <C>revoke_intent_v0</C>, <C>refund_expired_intent_v0</C>) where <C>max_spend_amount</C> moves
        into a program-owned escrow token account at creation and any unspent remainder is refunded on
        execute, revoke, or expiry. See <a href="/docs/funding-modes">funding modes</a> for the full
        comparison.
      </p>

      <H2 id="who-signs">Who signs what</H2>
      <ul>
        <li>
          <strong>Owner</strong> signs <C>create_intent_v0</C>, <C>revoke_intent_v0</C>,{" "}
          <C>create_delegated_intent_v0</C>, and <C>revoke_delegated_intent_v0</C>. The owner can be a
          program-derived address, such as a Squads vault, which signs through its own program (see{" "}
          <a href="/docs/funding-modes#smart-wallets">smart wallets</a>).
        </li>
        <li>
          <strong>Keeper</strong> signs <C>record_tick_v1</C>, <C>execute_intent_v0</C>,{" "}
          <C>execute_delegated_intent_v0</C>, <C>refund_expired_intent_v0</C>, and{" "}
          <C>expire_delegated_intent_v0</C>. Any key can act as keeper; the program does not keep a
          keeper list.
        </li>
        <li>
          <strong>Attester</strong> signs the market reading. Only the key stored as{" "}
          <C>attester</C> in <C>ProtocolConfigV0</C> is accepted.
        </li>
        <li>
          <strong>Authority</strong> signs <C>initialize_protocol_v0</C>, <C>update_protocol_v0</C>,{" "}
          <C>propose_authority_v0</C>, <C>cancel_authority_transfer_v0</C>,{" "}
          <C>propose_attester_v0</C>, and <C>cancel_attester_v0</C>. Only the program&apos;s
          upgrade authority can sign <C>initialize_protocol_v0</C>. The proposed new authority signs{" "}
          <C>accept_authority_v0</C>. Any key can sign <C>apply_attester_v0</C> once the one-hour
          rotation delay has passed.
        </li>
      </ul>
    </Page>
  );
}
