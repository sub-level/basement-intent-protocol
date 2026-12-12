import type { Metadata } from "next";
import type { ReactNode } from "react";
import { C, Callout, H2, Page, Table } from "@/components/ui";

export const metadata: Metadata = { title: "Instructions" };

type Row = readonly [string, string, ReactNode];

function Accounts({ rows }: { rows: readonly Row[] }) {
  return (
    <Table
      head={["#", "Account", "Flags", "Constraint"]}
      rows={rows.map(([name, flags, note], i) => [String(i), <C key="n">{name}</C>, flags, note])}
    />
  );
}

function Args({ rows }: { rows: readonly (readonly [string, string, ReactNode])[] }) {
  return (
    <Table
      head={["Arg", "Type", "Rule"]}
      rows={rows.map(([name, type, note]) => [<C key="n">{name}</C>, <C key="t">{type}</C>, note])}
    />
  );
}

export default function InstructionsPage() {
  return (
    <Page
      eyebrow="Developers"
      title="Instructions"
      lead="The six instructions of intent_vault, with accounts in order and args. Flags: w = writable, s = signer."
    >
      <H2 id="initialize_protocol_v0">initialize_protocol_v0</H2>
      <p>
        Creates the global <C>ProtocolConfigV0</C> once. Only the program&apos;s upgrade authority can
        sign it, so nobody can initialize first between deploy and setup. The signer becomes the
        authority. <C>paused</C> starts false. Discriminator <C>[145,172,153,142,221,15,106,230]</C>.
      </p>
      <Accounts
        rows={[
          ["authority", "w, s", "Payer; stored as authority; must be the upgrade authority (UnauthorizedInitializer)"],
          ["protocol_config", "w", "init, PDA [\"protocol_config\"]"],
          ["program", "", "This program; its programdata address must equal program_data"],
          [
            "program_data",
            "",
            "ProgramData of this program (PDA [program_id] of BPFLoaderUpgradeab1e11111111111111111111111)",
          ],
          ["system_program", "", "System program"],
        ]}
      />
      <p>
        Args: <C>InitializeProtocolArgsV0</C>
      </p>
      <Args
        rows={[
          ["treasury_token_owner", "Pubkey", "Not the all-zero key (InvalidPubkey)"],
          ["attester", "Pubkey", "Not the all-zero key (InvalidPubkey)"],
          ["protocol_fee_bps", "u16", "At most 100 (FeeTooHigh)"],
          ["keeper_fee_bps", "u16", "At most 50 (FeeTooHigh)"],
          ["max_attestation_age_secs", "i64", "Above 0 and at most 300 (InvalidAttestationAge)"],
        ]}
      />

      <H2 id="update_protocol_v0">update_protocol_v0</H2>
      <p>
        Changes any subset of config fields. <C>None</C> leaves a field as is. Only the stored authority
        can sign. Discriminator <C>[212,116,166,79,213,52,32,65]</C>.
      </p>
      <Accounts
        rows={[
          ["authority", "s", "Must equal protocol_config.authority (has_one)"],
          ["protocol_config", "w", "PDA [\"protocol_config\"]"],
        ]}
      />
      <p>
        Args: <C>UpdateProtocolArgsV0</C>
      </p>
      <Args
        rows={[
          ["treasury_token_owner", "Option<Pubkey>", "Not the all-zero key"],
          ["attester", "Option<Pubkey>", "Not the all-zero key"],
          ["protocol_fee_bps", "Option<u16>", "At most 100"],
          ["keeper_fee_bps", "Option<u16>", "At most 50"],
          ["max_attestation_age_secs", "Option<i64>", "Above 0 and at most 300"],
          ["paused", "Option<bool>", "Any"],
        ]}
      />
      <p>The authority itself cannot be changed by this instruction.</p>

      <H2 id="create_intent_v0">create_intent_v0</H2>
      <p>
        Validates the rule, creates the intent and its escrow, and moves <C>max_spend_amount</C> from the
        owner with <C>transfer_checked</C>. Emits <C>IntentCreatedV0</C>. Discriminator{" "}
        <C>[129,222,205,78,5,137,29,52]</C>.
      </p>
      <Accounts
        rows={[
          ["owner", "w, s", "Pays rent; stored as owner"],
          ["protocol_config", "", "PDA [\"protocol_config\"]"],
          [
            "escrow_mint",
            "",
            "SPL or Token-2022 mint; Token-2022 transfer fee, transfer hook, and permanent delegate extensions are rejected",
          ],
          ["owner_token_account", "w", "mint = escrow_mint, authority = owner"],
          ["intent", "w", "init, PDA [\"intent\", owner, intent_id LE]"],
          ["escrow_token_account", "w", "init, PDA [\"escrow\", intent], mint = escrow_mint, authority = intent"],
          ["token_program", "", "Token or Token-2022 program"],
          ["system_program", "", "System program"],
        ]}
      />
      <p>
        Args: <C>CreateIntentArgsV0</C>
      </p>
      <Args
        rows={[
          ["intent_id", "u64", "Any; part of the intent PDA seeds"],
          ["destination_owner", "Pubkey", "Not the all-zero key"],
          ["asset_id", "String", "sol: or cg: id, at most 64 bytes"],
          ["trigger_condition", "TriggerCondition", "PriceAtOrBelow (0) or PriceAtOrAbove (1)"],
          ["target_price_e8", "u64", "Above 0"],
          ["min_pool_liquidity_usd_e2", "u64", "0 for cg:"],
          ["max_top10_holder_bps", "u16", "At most 10000; exactly 10000 for cg:"],
          ["reject_mint_authority", "bool", "false for cg:"],
          ["reject_freeze_authority", "bool", "false for cg:"],
          ["min_spend_amount", "u64", "Above 0 and at most max_spend_amount"],
          ["max_spend_amount", "u64", "Above 0; this amount is escrowed"],
          ["required_confirmations", "u8", "1 to 5"],
          [
            "confirmation_cooldown_secs",
            "i64",
            "0 to 86400; at least 10 when required_confirmations > 1; cooldown x (required_confirmations - 1) shorter than the time until expires_at",
          ],
          ["expires_at", "i64", "After the current cluster time"],
        ]}
      />
      <p>
        The program sets <C>asset_id_hash = sha256(asset_id)</C>, <C>confirmations = 0</C>,{" "}
        <C>last_attestation_ts</C> to the current cluster time, <C>last_attested_price_e8 = 0</C>, and{" "}
        <C>status = Armed</C>. Starting <C>last_attestation_ts</C> at creation time means every reading
        must be newer than the intent, so readings signed for a closed intent at the same address (same
        owner and <C>intent_id</C>) are rejected.
      </p>

      <H2 id="record_tick_v0">record_tick_v0</H2>
      <p>
        Records one signed market reading. The instruction directly before it in the same transaction
        must be the Ed25519 signature check over the 141 byte message. A reading that meets the trigger
        and every market guard adds a confirmation (up to <C>required_confirmations</C>) and emits{" "}
        <C>IntentTickRecordedV0</C>. A reading that misses resets <C>confirmations</C> to 0, stores its
        timestamp and price, and emits <C>IntentTickMissedV0</C>. Discriminator{" "}
        <C>[66,146,176,176,194,212,72,36]</C>.
      </p>
      <Accounts
        rows={[
          ["keeper", "s", "Any key"],
          ["protocol_config", "", "PDA [\"protocol_config\"]"],
          ["intent", "w", "PDA [\"intent\", intent.owner, intent.intent_id LE]"],
          ["instructions_sysvar", "", <C key="c">Sysvar1nstructions1111111111111111111111111</C>],
        ]}
      />
      <p>
        Arg: <C>attestation: MarketAttestationV0</C>
      </p>
      <Args
        rows={[
          ["price_e8", "u64", "USD x 1e8; above 0"],
          ["pool_liquidity_usd_e2", "u64", "USD cents"],
          ["top10_holder_bps", "u16", "0 to 10000"],
          ["security_flags", "u8", "Bit 0 mint authority active, bit 1 freeze authority active"],
          ["timestamp", "i64", "Unix seconds when the data was observed and signed; strictly after intent.last_attestation_ts"],
        ]}
      />
      <p>
        See <a href="/docs/guardrails#tick">guardrails</a> for the order of checks.
      </p>

      <H2 id="execute_intent_v0">execute_intent_v0</H2>
      <p>
        Settles an intent that has its confirmations. Pays net, protocol fee, keeper fee, and refund
        (each only if above zero), then closes the escrow token account and the intent account to the
        owner, returning the rent of both. Emits <C>IntentExecutedV0</C>. Discriminator{" "}
        <C>[132,209,139,17,154,134,0,169]</C>.
      </p>
      <Accounts
        rows={[
          ["keeper", "s", "Any key"],
          ["protocol_config", "", "PDA [\"protocol_config\"]"],
          ["owner", "w", "Must equal intent.owner; receives intent and escrow rent"],
          ["intent", "w", "PDA [\"intent\", intent.owner, intent.intent_id LE]; closed to owner"],
          ["escrow_mint", "", "Must equal intent.escrow_mint"],
          ["escrow_token_account", "w", "PDA [\"escrow\", intent], authority = intent"],
          ["destination_token_account", "w", "mint = escrow_mint, authority = intent.destination_owner"],
          ["owner_token_account", "w", "mint = escrow_mint, authority = intent.owner"],
          ["treasury_token_account", "w", "mint = escrow_mint, authority = protocol_config.treasury_token_owner"],
          ["keeper_token_account", "w", "mint = escrow_mint, authority = keeper"],
          ["token_program", "", "Token or Token-2022 program"],
        ]}
      />
      <p>
        Args: <C>ExecuteIntentArgsV0</C>
      </p>
      <Args rows={[["spend_amount", "u64", "Above 0, at least min_spend_amount, at most max_spend_amount"]]} />

      <H2 id="revoke_intent_v0">revoke_intent_v0</H2>
      <p>
        Owner cancels an Armed intent. Returns the whole escrow balance, then closes the escrow token
        account and the intent account to the owner, returning the rent of both. Not blocked by pause
        or expiry. Emits <C>IntentRevokedV0</C>. Discriminator <C>[163,138,237,14,211,38,161,49]</C>.
      </p>
      <Accounts
        rows={[
          ["owner", "w, s", "Must equal intent.owner (has_one); receives intent and escrow rent"],
          ["intent", "w", "PDA [\"intent\", owner, intent.intent_id LE]; closed to owner"],
          ["escrow_mint", "", "Must equal intent.escrow_mint"],
          ["escrow_token_account", "w", "PDA [\"escrow\", intent], authority = intent"],
          ["owner_token_account", "w", "mint = escrow_mint, authority = owner"],
          ["token_program", "", "Token or Token-2022 program"],
        ]}
      />
      <p>No args.</p>

      <Callout title="Token accounts" tone="neutral">
        <p>
          The program checks mint and owner of each token account, not that it is an associated token
          account. The reference keeper passes associated token accounts and does not create them, so
          they must exist before execution.
        </p>
      </Callout>
    </Page>
  );
}
