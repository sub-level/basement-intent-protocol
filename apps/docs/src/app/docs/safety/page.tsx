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
          <strong>Non-custodial escrow.</strong> Escrowed tokens sit in a token account whose authority
          is the intent PDA. Only this program can move them, and only to the accounts each instruction
          checks.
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
          bound to this program, this intent, and this asset.
        </li>
        <li>
          <strong>No replay.</strong> Each reading&apos;s timestamp must be strictly after the last one
          recorded for the intent, and the first must be strictly after the intent&apos;s creation time.
          Execute and revoke close the intent account, and the owner can create a new intent at the same
          address with the same <C>intent_id</C>. The creation-time rule means a reading signed for the
          old intent, even one still within the maximum attestation age, cannot count toward the new
          one.
        </li>
        <li>
          <strong>Spaced confirmations.</strong> Several readings, a cooldown between them, and a reset
          if they are too far apart.
        </li>
        <li>
          <strong>Owner exit.</strong> The owner can revoke an Armed intent at any time, including while
          the protocol is paused, and get the full escrow balance back.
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
          <strong>The authority key.</strong> The authority can rotate the attester, change the treasury
          owner, change fees within the caps, change the maximum attestation age within 1 to 300 s, and
          pause the protocol. These changes apply to existing intents.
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
          <strong>A price that moves back.</strong> Execution does not read the market again. A failed
          reading does not reset the count either: only a long gap does. If the price meets the trigger,
          moves away, and meets it again within the window, the count keeps going.
        </li>
        <li>
          <strong>Keeper choice of amount.</strong> The keeper picks <C>spend_amount</C> anywhere from{" "}
          <C>min_spend_amount</C> to <C>max_spend_amount</C>. Set <C>min_spend_amount</C> to the least you
          want spent. The reference keeper always spends <C>max_spend_amount</C>.
        </li>
        <li>
          <strong>Market risk on cg: assets.</strong> <C>cg:</C> intents have no pool, holder, or
          authority checks. Only the price trigger applies.
        </li>
        <li>
          <strong>Liveness.</strong> Nothing forces a keeper to run. If no keeper acts, the intent never
          executes. Expired intents keep their funds in escrow until the owner revokes.
        </li>
        <li>
          <strong>Program upgrades.</strong> The devnet program is deployed with the upgradeable loader.
          Whoever holds its upgrade authority can change the code.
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
        The attestation is versioned (<C>MarketAttestationV0</C>), and the program checks it against one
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
      <p>This is not built. Version 0 uses Ed25519 only.</p>
    </Page>
  );
}
