import type { Metadata } from "next";
import { C, Callout, H2, Page, Table } from "@/components/ui";
import { PROGRAM_ID } from "@/lib/constants";

export const metadata: Metadata = { title: "Devnet status" };

export default function DevnetPage() {
  return (
    <Page
      eyebrow="Docs"
      title="Devnet status"
      lead="The protocol runs on Solana devnet. Anchor.toml has no mainnet entry."
    >
      <H2 id="program">Program</H2>
      <Table
        head={["Item", "Value"]}
        rows={[
          ["Program", <C key="v">intent_vault</C>],
          ["Program id", <C key="v">{PROGRAM_ID}</C>],
          ["Clusters in Anchor.toml", "localnet and devnet, same program id"],
          ["Default provider cluster", "localnet"],
          ["Anchor version", "0.30.1"],
        ]}
      />

      <H2 id="config">Protocol config on devnet</H2>
      <p>
        <C>scripts/devnet-init.ts</C> creates <C>ProtocolConfigV0</C> with these values:
      </p>
      <Table
        head={["Field", "Value"]}
        rows={[
          [<C key="f">protocol_fee_bps</C>, "25 (0.25%)"],
          [<C key="f">keeper_fee_bps</C>, "10 (0.10%)"],
          [<C key="f">max_attestation_age_secs</C>, "30"],
          [<C key="f">paused</C>, "false"],
        ]}
      />

      <Callout title="Checked on 12 December 2026" tone="neutral">
        <p>
          On that date the program account on devnet was executable and owned by the upgradeable BPF
          loader, and the protocol config account held 25 bps, 10 bps, 30 s, and not paused. Check the
          cluster yourself before you rely on this.
        </p>
        <p>
          That devnet build predates the upgrade-authority check on <C>initialize_protocol_v0</C>, the
          miss reset in <C>record_tick_v0</C>, the Token-2022 extension checks, and the cooldown bounds.
          They apply on devnet only after the program is redeployed.
        </p>
      </Callout>

      <H2 id="tests">Tests</H2>
      <p>
        The repo has Rust unit tests for asset id validation and confirmation counting, and a localnet
        suite in <C>tests/intent_vault.ts</C> (10 cases) and <C>tests/security.ts</C> (10 cases). See
        the{" "}
        <a href="/developers">quickstart</a> to run them.
      </p>
    </Page>
  );
}
