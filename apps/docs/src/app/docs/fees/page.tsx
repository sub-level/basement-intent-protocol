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
        its cap with <C>FeeTooHigh</C>. The devnet values are the ones <C>scripts/devnet-init.ts</C>{" "}
        passes to <C>initialize_protocol_v0</C>.
      </p>

      <H2 id="math">How the split works</H2>
      <Code
        lang="plaintext"
        code={`
protocol_fee = floor(spend_amount * protocol_fee_bps / 10000)
keeper_fee   = floor(spend_amount * keeper_fee_bps / 10000)
net          = spend_amount - protocol_fee - keeper_fee   -> destination owner
refund       = escrow balance - spend_amount              -> intent owner
`}
      />
      <p>
        Fees are taken from the spend amount, not added on top. Rounding is down, in base units of the
        escrow mint.
      </p>

      <H2 id="example">Example</H2>
      <p>
        USDC has 6 decimals. With the devnet rates, an intent that escrowed 300 USDC and executes with a
        spend of 300 USDC (300000000 base units):
      </p>
      <Table
        head={["Line", "Base units", "USDC"]}
        rows={[
          ["Protocol fee (25 bps)", "750000", "0.75"],
          ["Keeper fee (10 bps)", "300000", "0.30"],
          ["Net to destination", "298950000", "298.95"],
          ["Refund to owner", "0", "0"],
        ]}
      />

      <H2 id="rent">Rent and transaction fees</H2>
      <ul>
        <li>
          The owner pays rent for the <C>IntentV0</C> account and the escrow token account at creation.
        </li>
        <li>On execute or revoke, the escrow token account is closed and its rent goes to the owner.</li>
        <li>The <C>IntentV0</C> account is not closed, so its rent is not returned.</li>
        <li>
          The keeper signs and pays transaction fees for <C>record_tick_v0</C> and{" "}
          <C>execute_intent_v0</C>.
        </li>
      </ul>

      <Callout title="Rates are read at execution">
        <p>
          The intent does not store fee rates. Execution uses the rates in <C>ProtocolConfigV0</C> at
          that moment, so an authority update between creation and execution applies, within the caps
          above.
        </p>
      </Callout>
    </Page>
  );
}
