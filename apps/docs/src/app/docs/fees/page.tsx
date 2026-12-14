import type { Metadata } from "next";
import { C, Callout, Code, H2, Page, Table } from "@/components/ui";

export const metadata: Metadata = { title: "Fees" };

export default function FeesPage() {
  return (
    <Page
      eyebrow="Docs"
      title="Fees"
      lead="Two fees come out of the spend amount when an intent executes. Creating, recording readings, and revoking take no protocol fee."
    >
      <H2 id="caps">Fees and hard caps</H2>
      <Table
        head={["Fee", "Paid to", "Hard cap in the program", "Devnet value"]}
        rows={[
          ["Protocol fee", "Treasury token account", "100 bps (1.00%)", "25 bps (0.25%)"],
          ["Keeper fee", "The keeper that executes", "50 bps (0.50%)", "10 bps (0.10%)"],
        ]}
      />
      <p>
        The authority sets both rates in <C>ProtocolConfigV0</C>. The program rejects any value above
        its cap with <C>FeeTooHigh</C>. <C>create_delegated_intent_v0</C> (and optional escrow{" "}
        <C>create_intent_v0</C>) copies the current rates into the intent (
        <C>IntentV0.protocol_fee_bps</C>, <C>IntentV0.keeper_fee_bps</C>), and execution charges those.
        The devnet values are the ones <C>scripts/devnet-init.ts</C> passes to{" "}
        <C>initialize_protocol_v0</C>.
      </p>

      <H2 id="math">How the split works</H2>
      <Code
        lang="plaintext"
        code={`
protocol_fee = floor(spend_amount * protocol_fee_bps / 10000)
keeper_fee   = floor(spend_amount * keeper_fee_bps / 10000)
net          = spend_amount - protocol_fee - keeper_fee   -> destination owner
`}
      />
      <p>
        Fees are taken from the spend amount, not added on top. Rounding is down, in base units of the
        payment mint. In keep-in-wallet mode only <C>spend_amount</C> ever leaves your wallet, so there
        is nothing to refund.
      </p>

      <H2 id="example">Example</H2>
      <p>
        USDC has 6 decimals. With the devnet rates, an intent with a cap of 300 USDC that executes with
        a spend of 300 USDC (300000000 base units):
      </p>
      <Table
        head={["Line", "Base units", "USDC"]}
        rows={[
          ["Protocol fee (25 bps)", "750000", "0.75"],
          ["Keeper fee (10 bps)", "300000", "0.30"],
          ["Net to destination", "298950000", "298.95"],
        ]}
      />

      <H2 id="rent">Rent and transaction fees</H2>
      <ul>
        <li>
          In keep-in-wallet mode, the owner pays rent for <C>IntentV0</C> at creation (returned on
          close), plus <C>OwnerSpenderV0</C> once per owner and mint (117 bytes, never closed).
        </li>
        <li>
          On execute, revoke, or expiry, the <C>IntentV0</C> account closes and its rent returns to the
          owner. (In optional escrow mode, the escrow token account rent also returns on close.)
        </li>
        <li>
          The keeper signs and pays transaction fees for <C>record_tick_v1</C>,{" "}
          <C>execute_delegated_intent_v0</C>, and <C>expire_delegated_intent_v0</C>.
        </li>
      </ul>

      <Callout title="Rates are fixed at creation">
        <p>
          Each intent stores the fee rates in force when it was created, and execution uses those. An
          authority update to the config applies only to intents created afterwards.
        </p>
      </Callout>
    </Page>
  );
}
