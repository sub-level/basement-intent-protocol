import type { Metadata } from "next";
import { C, H2, Page } from "@/components/ui";

export const metadata: Metadata = { title: "Safety model" };

export default function SafetyPage() {
  return (
    <Page
      eyebrow="Docs"
      title="Safety model"
      lead="What the program enforces on its own, what it trusts, and what it does not protect against."
    >
      <H2 id="enforced">What the program enforces</H2>
      <ul>
        <li>
          <strong>Keep-in-wallet orders spend only what each order allows (default mode).</strong> In
          delegated mode the owner&apos;s token account approves the owner&apos;s spender PDA (
          <C>[&quot;spender&quot;, owner, mint]</C>). The program signs as that PDA only in{" "}
          <C>execute_delegated_intent_v0</C>, for an Armed delegated intent whose owner and mint are the
          spender&apos;s seeds, moving at most that intent&apos;s <C>max_spend_amount</C> from that
          owner&apos;s associated token account (any other account fails with{" "}
          <C>OwnerTokenAccountNotAta</C>), to the intent&apos;s fixed destination owner and the fee
          accounts at the intent&apos;s fixed rates. The spender tracks the sum of open delegated orders
          (<C>reserved_total</C>), and every path that closes one (execute, revoke, expire) subtracts
          it. Delegated and optional escrow instructions each refuse the other mode (
          <C>WrongFundingMode</C>). Execute screens the mint&apos;s Token-2022 extensions again, so a
          mint re-created with a transfer fee, hook, or permanent delegate cannot be filled from. Revoke
          always closes the order, also when the account is frozen or has CPI Guard on.
        </li>
        <li>
          <strong>Optional non-custodial escrow.</strong> In optional escrow mode (not used by Basement
          Buy When), escrowed tokens sit in a token account whose authority is the intent PDA. Only this
          program can move them, and only to the accounts each instruction checks.
        </li>
        <li>
          <strong>Exact destination.</strong> The net payout goes to a token account owned by the{" "}
          <C>destination_owner</C> stored in the intent, for the escrow mint.
        </li>
        <li>
          <strong>Spend ceiling.</strong> No execution can spend more than <C>max_spend_amount</C>, and
          only that amount is ever escrowed.
        </li>
        <li>
          <strong>Signed, fresh, bound readings.</strong> Each reading must be signed by the configured
          attester, be no older than the maximum attestation age, be at most 15 s in the future, and be
          bound to this program, this intent, and this asset. CoinGecko&apos;s own update time for the
          price must be within 900 s, or the reading is a miss. Because a reading&apos;s timestamp may
          be up to 15 s ahead of the cluster clock (<C>MAX_FUTURE_SKEW_SECS</C>), its effective
          freshness can stretch to <C>max_attestation_age_secs</C> + 15 s.
        </li>
        <li>
          <strong>No replay.</strong> Each reading&apos;s timestamp must be strictly after the last one
          recorded for the intent, and the first must be strictly after the intent&apos;s creation time.
          Each reading also carries the attester&apos;s per-intent sequence, which must be strictly
          greater than the last one recorded, so a signed reading counts at most once. Execute, revoke,
          and the expired refund close the intent account, and the owner can create a new intent at the
          same address with the same <C>intent_id</C>. The new intent restarts at sequence 0, so the
          sequence alone would not stop old readings; the creation-time rule does: a reading signed for
          the old intent, even one still within the maximum attestation age, is not newer than the new
          intent and cannot count toward it.
        </li>
        <li>
          <strong>Spaced confirmations.</strong> Several readings in a row that meet the trigger, at least
          10 s apart when more than one is required, and a restart at 1 if they are too far apart (more
          than <C>max(cooldown x 10, 60 s)</C>). Both gaps are measured from the last hit that counted (
          <C>last_counted_ts</C>), so readings that are recorded without counting never move them. A signed
          reading that misses the trigger or a market guard resets the count to 0. A hit counts only
          when it directly follows the last recorded reading in the attester&apos;s sequence, so a
          keeper that withholds a signed miss leaves a gap and the count restarts at 1. A reading on the
          same CoinGecko update as the last confirmation does not count again. The spacing must fit
          before the intent expires.
        </li>
        <li>
          <strong>Safe escrow mints.</strong> Token-2022 mints with a transfer fee, a transfer hook, or a
          permanent delegate are rejected at create, and so is a mint whose extension data the program
          cannot parse. A fee would leave the escrow short and block its
          close, a hook could block every payout and refund, and a permanent delegate could move the
          escrowed tokens.
        </li>
        <li>
          <strong>Protected setup.</strong> Only the program&apos;s upgrade authority can call{" "}
          <C>initialize_protocol_v0</C>, so nobody can install their own attester between deploy and
          initialize.
        </li>
        <li>
          <strong>Owner exit.</strong> The owner can revoke an Armed intent at any time with{" "}
          <C>revoke_delegated_intent_v0</C>, including while the protocol is paused, closing the intent
          and releasing its reservation; tokens never left the wallet. After expiry anyone can call{" "}
          <C>expire_delegated_intent_v0</C> (also while paused). Optional escrow intents have{" "}
          <C>revoke_intent_v0</C> and permissionless <C>refund_expired_intent_v0</C>, both returning the
          escrow balance to the owner.
        </li>
        <li>
          <strong>Smart-wallet owners.</strong> An intent&apos;s owner can be a program-derived address,
          such as a Squads v4 vault: both funding modes are tested on localnet with a 1-of-1 Squads v4
          multisig whose vault creates, revokes, and owns orders that fire. See{" "}
          <a href="/docs/funding-modes#smart-wallets">smart wallets</a>.
        </li>
        <li>
          <strong>Fees fixed at create.</strong> Each intent stores the fee rates in force when it was
          created, and execution charges those. A later config change applies only to new intents.
        </li>
        <li>
          <strong>Two-step authority transfer.</strong> The authority proposes a new key, and the
          change happens only when that key signs <C>accept_authority_v0</C>, so a typo cannot hand the
          protocol to a key nobody holds.
        </li>
        <li>
          <strong>Time-locked attester rotation.</strong> The attester changes only through{" "}
          <C>propose_attester_v0</C> and, at least one hour later, <C>apply_attester_v0</C>. The proposal
          emits <C>AttesterRotationProposedV0</C>, so owners and keepers have that hour to see it and
          revoke. The attester can never be the authority&apos;s key. Pausing stays instant.
        </li>
        <li>
          <strong>Every config change is logged.</strong> <C>update_protocol_v0</C> emits{" "}
          <C>ProtocolConfigUpdatedV0</C> with each field before and after, and every authority transfer
          and attester rotation step emits its own event.
        </li>
        <li>
          <strong>Checked math.</strong> Fee math widens to 128 bits and fails on overflow.
        </li>
      </ul>

      <H2 id="trusts">What it trusts</H2>
      <ul>
        <li>
          <strong>One attester key.</strong> The program accepts readings signed by the single key stored
          as <C>attester</C>. Anyone holding that key can sign any price for any intent. The program
          cannot tell a true reading from a false one.
        </li>
        <li>
          <strong>CoinGecko data.</strong> The guards check the numbers in the signed reading. If
          CoinGecko reports a wrong price, pool size, or holder share, the program acts on it.
        </li>
        <li>
          <strong>The authority key.</strong> The authority can rotate the attester (with a one-hour
          delay), change the treasury
          owner, change fees within the caps (for new intents only), change the maximum attestation age
          within 1 to 60 s, pause the protocol, and transfer the authority. Attester, treasury, age, and
          pause changes apply to existing intents. Before mainnet, transfer the authority to a multisig
          (for example a Squads vault) with the two-step transfer.
        </li>
        <li>
          <strong>The attester&apos;s sequence store.</strong> The attester must never sign two readings
          with the same sequence for one intent. The reference attester keeps its counters in a file (
          <C>ATTESTER_SEQUENCE_STORE</C>); losing it makes the program reject that attester&apos;s
          readings for existing intents (<C>StaleSequence</C>). One process per store file is enforced
          by a lock file next to it (<C>&lt;store&gt;.lock</C>); two attesters each with their own copy
          of the store could still reuse a number.
        </li>
      </ul>

      <H2 id="not-protected">What it does not protect against</H2>
      <ul>
        <li>
          <strong>Delivery of what you are paying for.</strong> Execution is a token transfer to the
          destination owner. The program does not check that a seller ships an item or that you receive
          anything in return.
        </li>
        <li>
          <strong>A compromised attester or authority key.</strong> See above.
        </li>
        <li>
          <strong>A price that moves back after the last confirmation.</strong> Execution does not read
          the market again. See the known limitations below.
        </li>
        <li>
          <strong>Funds in a keep-in-wallet order.</strong> In delegated mode the tokens stay in the
          owner&apos;s wallet. The program checks the balance only at create, against that one order,
          and sets nothing aside: the owner&apos;s open orders on a mint can add up to more than the
          wallet holds, and the first to fire wins. If the owner spends the tokens, another order
          spends them first, another app replaces the approval (a token account has one delegate), or
          the account is frozen, the order cannot fire (<C>DelegatedFundsUnavailable</C>,{" "}
          <C>DelegationMissing</C>, or the token program&apos;s frozen-account error) and stays Armed
          until that changes or it expires. Expiry, partial fills, and a revoke on a frozen or CPI
          Guard account can leave an allowance above what open orders reserve; the program only uses
          it for the owner&apos;s remaining open delegated orders. A revoke that can change the
          approval sets it to what the remaining orders reserve, which can raise an allowance the
          owner lowered by hand. See{" "}
          <a href="/docs/funding-modes">funding modes</a>.
        </li>
        <li>
          <strong>Keeper choice of amount.</strong> The keeper picks <C>spend_amount</C> anywhere from{" "}
          <C>min_spend_amount</C> to <C>max_spend_amount</C>. Set <C>min_spend_amount</C> to the least you
          want spent; the rest of the escrow is refunded to the owner. The reference keeper always
          spends <C>max_spend_amount</C>.
        </li>
        <li>
          <strong>Market risk on cg: assets.</strong> <C>cg:</C> intents have no pool, holder, or
          authority checks. Only the price trigger applies.
        </li>
        <li>
          <strong>Liveness.</strong> Nothing forces a keeper to run. If no keeper acts, the intent never
          executes. The reference keeper settles in the same transaction as the tick that completes the
          run, so a complete run never waits on a stale last tick while a keeper is running. Expired intents keep their funds in escrow until someone calls{" "}
          <C>refund_expired_intent_v0</C> (anyone can, including the owner) or the owner revokes.
        </li>
        <li>
          <strong>Program upgrades.</strong> The devnet program is deployed with the upgradeable loader.
          Whoever holds its upgrade authority can change the code.
        </li>
      </ul>

      <H2 id="known-limitations">Known limitations</H2>
      <ul>
        <li>
          <strong>Unaudited.</strong> The program has not had a professional security audit. It needs one
          before mainnet.
        </li>
        <li>
          <strong>Freeze authority on the escrow mint.</strong> If the escrow mint has a freeze authority,
          it can freeze the escrow and lock the funds, including the owner&apos;s refund. The program does
          not reject such mints, because USDC has a freeze authority.
        </li>
        <li>
          <strong>The trigger is not re-checked at execute.</strong> The last confirmation can be up to{" "}
          <C>max_attestation_age_secs</C> old when the payout runs, plus up to 15 s of allowed future
          skew. The program caps the age at 60 s (30 s on devnet). The reference keeper narrows this by
          sending execute in the same transaction as the tick that completes the run; a different keeper
          may execute later, within the age limit.
        </li>
        <li>
          <strong>sol: source time is the fetch time.</strong> CoinGecko&apos;s onchain token endpoint
          reports no price update time, so for <C>sol:</C> assets the attester sends its own fetch time
          as <C>source_updated_at</C>. The source age check and the same-update rule only have full
          effect for <C>cg:</C> assets, whose time comes from CoinGecko&apos;s{" "}
          <C>last_updated_at</C>.
        </li>
        <li>
          <strong>One attester key.</strong> Every reading is trusted on the strength of a single key.
          Signatures bind the program id, not the cluster: use a separate attester key per deployment,
          never the authority or deploy wallet (the program refuses the authority&apos;s key with{" "}
          <C>AttesterIsAuthority</C>, and <C>scripts/devnet-init.ts</C> refuses both), and deploy
          mainnet under a new program id with a new attester key. A stolen attester key can sign
          readings at once; a compromised authority needs at least an hour to swap in its own attester,
          and the proposal is public for that hour. Pausing is instant.
        </li>
        <li>
          <strong>One process per sequence store.</strong> The reference attester&apos;s counters live
          in one file on one machine, guarded by a pid lock file. It does not coordinate several
          attester hosts; running more than one needs a shared, transactional store.
        </li>
      </ul>

      <H2 id="post-quantum">Quantum computers</H2>
      <p>
        Attestations are signed with Ed25519, which a large enough quantum computer could break. So could
        everything else on Solana: wallets, transaction signatures, and the program&apos;s upgrade authority
        all use Ed25519. An attacker with that capability could take funds from the owner wallets
        directly, without forging a market reading. Hardening the attestation alone would not make the
        system quantum safe.
      </p>
      <p>
        The attestation is versioned (<C>MarketAttestationV1</C>), and the program checks it against one
        configured <C>attester</C> key, so the signature scheme can be replaced without changing how
        intents work. The plan for a quantum-safe version is a hash-based signature (one-time Winternitz
        keys under a Merkle root stored in the protocol config), which the program can verify with SHA-256
        alone. Two costs are known:
      </p>
      <ul>
        <li>
          <strong>Size.</strong> A signature is about 2.1 KB, larger than a Solana transaction (1,232
          bytes). It would be written to an account over several transactions before a tick reads it.
        </li>
        <li>
          <strong>Freshness.</strong> Spreading a reading over several transactions makes the maximum
          attestation age and the confirmation spacing harder to meet.
        </li>
      </ul>
      <p>This is not built. The program uses Ed25519 only.</p>
    </Page>
  );
}
