import type { Metadata } from "next";
import { C, Callout, Code, H2, Page, Table } from "@/components/ui";

export const metadata: Metadata = { title: "Account layouts" };

type Field = readonly [offset: string, name: string, type: string, note: string];

function Layout({ fields }: { fields: readonly Field[] }) {
  return (
    <Table
      head={["Offset", "Field", "Type", "Meaning"]}
      rows={fields.map(([offset, name, type, note]) => [offset, <C key="n">{name}</C>, <C key="t">{type}</C>, note])}
    />
  );
}

export default function AccountsPage() {
  return (
    <Page
      eyebrow="Developers"
      title="Account layouts"
      lead="Borsh layouts of the four program accounts. Offsets are bytes from the start of account data, including the 8 byte Anchor discriminator."
    >
      <H2 id="protocol-config">ProtocolConfigV0</H2>
      <p>
        One per program, at PDA <C>[&quot;protocol_config&quot;]</C>. Size 118 bytes (8 +{" "}
        <C>INIT_SPACE</C>). Discriminator <C>[194,57,103,50,225,35,105,121]</C>.
      </p>
      <Layout
        fields={[
          ["0", "discriminator", "[u8; 8]", "Anchor account discriminator"],
          ["8", "authority", "Pubkey", "Signs update_protocol_v0 and attester proposals; changed only by the two-step transfer"],
          ["40", "treasury_token_owner", "Pubkey", "Owner of the treasury token account"],
          ["72", "attester", "Pubkey", "The only key whose readings are accepted; changed only by the time-locked rotation"],
          ["104", "protocol_fee_bps", "u16", "At most 100"],
          ["106", "keeper_fee_bps", "u16", "At most 50"],
          ["108", "max_attestation_age_secs", "i64", "1 to 60"],
          ["116", "paused", "bool", "Blocks create, tick, and execute (not revoke or expired refunds)"],
          ["117", "bump", "u8", "PDA bump"],
        ]}
      />

      <H2 id="intent">IntentV0</H2>
      <p>
        One per intent, at PDA <C>[&quot;intent&quot;, owner, intent_id LE]</C>. Size 370 bytes (8 +{" "}
        <C>INIT_SPACE</C>, with room for a 64 byte <C>asset_id</C>). Discriminator{" "}
        <C>[156,139,33,200,52,214,103,240]</C>. Every field up to and including <C>asset_id</C> (offset
        218) has a fixed offset. <C>asset_id</C> is the only variable length field; the fields after it
        start at <C>222 + len(asset_id)</C>, so decode them with the IDL coder rather than fixed offsets.
        Execute, revoke, and the expired refund close the account and return its rent to the owner, so a
        settled intent has no account at its address. Its outcome is in the <C>IntentExecutedV0</C>,{" "}
        <C>IntentRevokedV0</C>, or <C>IntentExpiredRefundedV0</C> event.
      </p>
      <Layout
        fields={[
          ["0", "discriminator", "[u8; 8]", "Anchor account discriminator"],
          ["8", "owner", "Pubkey", "Creator; signs revoke"],
          ["40", "intent_id", "u64", "Owner chosen id, PDA seed"],
          ["48", "escrow_mint", "Pubkey", "Mint of the escrowed tokens"],
          ["80", "destination_owner", "Pubkey", "Owner of the payout token account"],
          ["112", "asset_id_hash", "[u8; 32]", "sha256(asset_id)"],
          ["144", "trigger_condition", "enum (u8)", "0 PriceAtOrBelow, 1 PriceAtOrAbove"],
          ["145", "target_price_e8", "u64", "Trigger price, USD x 1e8"],
          ["153", "min_pool_liquidity_usd_e2", "u64", "Pool floor, USD cents"],
          ["161", "max_top10_holder_bps", "u16", "Top 10 holder cap"],
          ["163", "reject_mint_authority", "bool", "Reject if mint authority is active"],
          ["164", "reject_freeze_authority", "bool", "Reject if freeze authority is active"],
          ["165", "min_spend_amount", "u64", "Lowest spend at execution"],
          ["173", "max_spend_amount", "u64", "Highest spend; amount escrowed"],
          ["181", "required_confirmations", "u8", "1 to 5"],
          ["182", "confirmation_cooldown_secs", "i64", "Min gap between counted hits"],
          ["190", "confirmations", "u8", "Counted hits in the current run"],
          [
            "191",
            "last_attestation_ts",
            "i64",
            "Creation time until the first reading, then the last recorded reading's timestamp; replay floor and execute freshness clock",
          ],
          ["199", "last_attested_price_e8", "u64", "Price of the last reading"],
          ["207", "expires_at", "i64", "Unix seconds"],
          ["215", "status", "enum (u8)", "0 Armed, 1 Executed, 2 Revoked; this program writes only Armed"],
          ["216", "bump", "u8", "Intent PDA bump"],
          ["217", "escrow_bump", "u8", "Escrow PDA bump"],
          ["218", "asset_id", "String", "u32 LE length, then up to 64 bytes"],
          ["222 + L", "protocol_fee_bps", "u16", "Protocol fee copied from the config at create; execute charges it"],
          ["224 + L", "keeper_fee_bps", "u16", "Keeper fee copied from the config at create; execute charges it"],
          ["226 + L", "last_sequence", "u64", "Sequence of the last accepted reading; 0 until the first"],
          ["234 + L", "last_source_updated_at", "i64", "CoinGecko update time of the last counted hit; 0 until the first"],
          [
            "242 + L",
            "last_counted_ts",
            "i64",
            "Timestamp of the last counted hit (run start or +1); 0 until the first. The cooldown and stale window run from it",
          ],
          ["250 + L", "_reserved", "[u8; 56]", "Zeroed space for future fields"],
        ]}
      />
      <p>
        <C>L</C> is the byte length of <C>asset_id</C> (at most 64). Unused bytes after <C>_reserved</C>{" "}
        (when <C>L &lt; 64</C>) are zero.
      </p>
      <Callout title="Adding fields" tone="neutral">
        <p>
          A new <C>IntentV0</C>, <C>PendingAuthorityV0</C>, or <C>PendingAttesterV0</C> field must be carved out of{" "}
          <C>_reserved</C> (shrinking it by the field&apos;s size), so the account size and every
          existing offset stay the same and existing accounts keep deserializing. Growing the account
          strands every existing one: accounts created before the fee, sequence, and source fields were
          appended are 286 bytes and no longer deserialize.
        </p>
      </Callout>

      <H2 id="pending-authority">PendingAuthorityV0</H2>
      <p>
        At most one, at PDA <C>[&quot;pending_authority&quot;, protocol_config]</C>, while an authority
        transfer is pending. Created by <C>propose_authority_v0</C>, closed by{" "}
        <C>accept_authority_v0</C> or <C>cancel_authority_transfer_v0</C>. Size 105 bytes (8 +{" "}
        <C>INIT_SPACE</C>). Discriminator <C>[103,189,7,38,5,203,211,72]</C>.
      </p>
      <Layout
        fields={[
          ["0", "discriminator", "[u8; 8]", "Anchor account discriminator"],
          ["8", "config", "Pubkey", "The ProtocolConfigV0 this transfer is for"],
          ["40", "new_authority", "Pubkey", "The only key that can accept"],
          ["72", "bump", "u8", "PDA bump"],
          ["73", "_reserved", "[u8; 32]", "Zeroed space for future fields"],
        ]}
      />

      <H2 id="pending-attester">PendingAttesterV0</H2>
      <p>
        At most one, at PDA <C>[&quot;pending_attester&quot;, protocol_config]</C>, while an attester
        rotation is pending. Created by <C>propose_attester_v0</C>, closed by{" "}
        <C>apply_attester_v0</C> or <C>cancel_attester_v0</C>. Size 113 bytes (8 +{" "}
        <C>INIT_SPACE</C>). Discriminator <C>[20,254,95,159,201,122,138,38]</C>.
      </p>
      <Layout
        fields={[
          ["0", "discriminator", "[u8; 8]", "Anchor account discriminator"],
          ["8", "config", "Pubkey", "The ProtocolConfigV0 this rotation is for"],
          ["40", "new_attester", "Pubkey", "The key apply_attester_v0 sets as protocol_config.attester"],
          ["72", "eta", "i64", "Unix seconds from which apply succeeds: proposal time + 3600"],
          ["80", "bump", "u8", "PDA bump"],
          ["81", "_reserved", "[u8; 32]", "Zeroed space for future fields"],
        ]}
      />

      <H2 id="armed-filter">Finding Armed intents</H2>
      <p>
        The SDK exports <C>INTENT_V0_STATUS_OFFSET = 215</C> and <C>INTENT_STATUS_ARMED = 0</C>. The
        keeper uses them as a <C>getProgramAccounts</C> memcmp filter:
      </p>
      <Code
        code={`
import * as anchor from "@coral-xyz/anchor";
import { INTENT_STATUS_ARMED, INTENT_V0_STATUS_OFFSET } from "@basement-protocol/sdk";

const armed = await program.account.intentV0.all([
  {
    memcmp: {
      offset: INTENT_V0_STATUS_OFFSET,
      bytes: anchor.utils.bytes.bs58.encode([INTENT_STATUS_ARMED]),
    },
  },
]);
`}
      />

      <H2 id="escrow">Escrow token account</H2>
      <p>
        A standard SPL or Token-2022 token account at PDA <C>[&quot;escrow&quot;, intent]</C>, with mint{" "}
        <C>escrow_mint</C> and authority set to the intent PDA. It is closed on execute, revoke, and the
        expired refund.
      </p>

      <Callout title="Read layouts from the IDL" tone="neutral">
        <p>
          In TypeScript, decode accounts with the generated IDL (<C>program.account.intentV0.fetch</C>)
          rather than by hand. The offsets above are for filters and for clients without Anchor.
        </p>
      </Callout>
    </Page>
  );
}
