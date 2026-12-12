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
          miss reset, the Token-2022 extension checks, the cooldown bounds, attestation V1 (
          <C>record_tick_v1</C> with sequence and source time), fees fixed at create, the 60 s age cap,
          the expired refund, the two-step authority transfer, the time-locked attester rotation, the
          config and authority events, and <C>last_counted_ts</C>. They apply on devnet only after the
          program is redeployed.
        </p>
      </Callout>

      <H2 id="upgrade">Upgrading the devnet program</H2>
      <ul>
        <li>
          <strong>Existing intents stop decoding if the layout differs.</strong> The deployed devnet
          build stores 286 byte <C>IntentV0</C> accounts; this build uses 370 bytes (fee rates,{" "}
          <C>last_sequence</C>, <C>last_source_updated_at</C>, <C>last_counted_ts</C>, and 56 reserved
          bytes). Accounts of a different size will not deserialize after the upgrade, so they can no
          longer be ticked, executed, revoked, or refunded through the program. Revoke every live
          devnet intent before upgrading. There is no migration instruction.
        </li>
        <li>
          <strong>The config stays valid.</strong> <C>ProtocolConfigV0</C> keeps its layout, and its
          stored <C>max_attestation_age_secs</C> of 30 is inside the new 1 to 60 s range.
          <C>update_protocol_v0</C> takes no <C>attester</C> argument, so clients must use the IDL of
          this build.
        </li>
        <li>
          <strong>Old keepers fail loudly.</strong> <C>record_tick_v0</C> no longer exists, so a keeper
          or attester still on the V0 format gets an unknown-instruction error.
        </li>
        <li>
          <strong>Dedicated attester key.</strong> <C>ATTESTER_KEYPAIR_PATH</C> should point at a
          keypair used only for attesting (the <C>.env.example</C> default is{" "}
          <C>~/.config/basement/attester-devnet.json</C>). <C>scripts/devnet-init.ts</C> refuses an
          attester equal to the authority or the upgrade authority. Its sequence counters live in{" "}
          <C>ATTESTER_SEQUENCE_STORE</C> (default <C>.attester-sequences.json</C>); keep that file with
          the key. Only one process can use the store at a time (it holds{" "}
          <C>&lt;store&gt;.lock</C>), so stop the old keeper before starting a new one on the same file.
        </li>
        <li>
          <strong>Rotating the attester takes an hour.</strong> Run{" "}
          <C>npx tsx scripts/devnet-init.ts --rotate-attester</C> with <C>ATTESTER_KEYPAIR_PATH</C> set
          to the new key. The first run sends <C>propose_attester_v0</C> and prints the eta (proposal
          time + 3600 s). A run before the eta prints the seconds left. A run after it sends{" "}
          <C>apply_attester_v0</C> and checks that the config now holds the new key. A pending rotation
          to a different key makes the script fail: cancel it first with <C>cancel_attester_v0</C>.
          Start the rotation early in an upgrade so the hour runs while you build and deploy. Readings
          signed by the new key fail <C>InvalidAttester</C> until the apply lands, and readings signed
          by the old key fail after it. If the old key is compromised, pause first (instant), then
          rotate.
        </li>
        <li>
          <strong>Mainnet is a separate deployment.</strong> Signatures bind the program id, so mainnet
          must use a new program id and a new attester key, with the authority moved to a multisig (for
          example Squads) through <C>propose_authority_v0</C> and <C>accept_authority_v0</C>.
        </li>
      </ul>

      <H2 id="tests">Tests</H2>
      <p>
        The repo has Rust unit tests (asset id validation, confirmation counting, the V1 message
        layout, the attester rotation delay) and a localnet suite in{" "}
        <C>tests/attester_sequence_store.ts</C>, <C>tests/intent_vault.ts</C>,{" "}
        <C>tests/keeper_plan.ts</C>, and <C>tests/security.ts</C>. See the{" "}
        <a href="/developers">quickstart</a> to run them.
      </p>
    </Page>
  );
}
