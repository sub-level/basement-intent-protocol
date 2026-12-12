import type { Metadata } from "next";
import { C, Callout, Code, H2, Page, Table } from "@/components/ui";

export const metadata: Metadata = { title: "Attestation format" };

export default function AttestationPage() {
  return (
    <Page
      eyebrow="Developers"
      title="Attestation format"
      lead="A market reading is a fixed 141 byte message signed with Ed25519 by the configured attester and checked by the Solana Ed25519 precompile."
    >
      <H2 id="domain">Signing domain</H2>
      <p>
        Every message starts with the ASCII bytes <C>BASEMENT_INTENT_V0</C> (18 bytes,{" "}
        <C>ATTESTATION_DOMAIN</C>). It then binds the program id, the intent account, and the asset id
        hash, so a signature for one program, intent, or asset fails on any other.
      </p>

      <H2 id="layout">Message layout</H2>
      <p>All integers are little endian.</p>
      <Table
        head={["Offset", "Size", "Field", "Type"]}
        rows={[
          ["0", "18", <C key="f">domain = &quot;BASEMENT_INTENT_V0&quot;</C>, "bytes"],
          ["18", "32", <C key="f">program_id</C>, "Pubkey"],
          ["50", "32", <C key="f">intent</C>, "Pubkey"],
          ["82", "32", <C key="f">asset_id_hash = sha256(asset_id)</C>, "[u8; 32]"],
          ["114", "8", <C key="f">price_e8</C>, "u64"],
          ["122", "8", <C key="f">pool_liquidity_usd_e2</C>, "u64"],
          ["130", "2", <C key="f">top10_holder_bps</C>, "u16"],
          ["132", "1", <C key="f">security_flags</C>, "u8"],
          ["133", "8", <C key="f">timestamp</C>, "i64"],
        ]}
      />
      <p>
        <C>security_flags</C>: bit 0 (<C>0b01</C>) mint authority active, bit 1 (<C>0b10</C>) freeze
        authority active.
      </p>

      <H2 id="ed25519">The Ed25519 instruction</H2>
      <p>
        The program does not verify the signature itself. It reads the instruction directly before{" "}
        <C>record_tick_v0</C> through the instructions sysvar and requires that:
      </p>
      <ul>
        <li>its program id is the Ed25519 precompile and it has no accounts;</li>
        <li>it carries exactly one signature, with padding byte 0;</li>
        <li>
          signature, public key, and message all live inline in that instruction (each instruction index
          is <C>u16::MAX</C>);
        </li>
        <li>the message size is 141 and all offsets are within the data;</li>
        <li>
          the public key equals <C>protocol_config.attester</C> (else <C>InvalidAttester</C>);
        </li>
        <li>
          the message bytes equal the message the program rebuilds from the program id, the intent
          account, the stored <C>asset_id_hash</C>, and the <C>MarketAttestationV0</C> arg (else{" "}
          <C>AttestationPayloadMismatch</C>).
        </li>
      </ul>
      <p>
        The precompile itself rejects the transaction if the signature is invalid, so a transaction that
        reaches <C>record_tick_v0</C> carries a valid signature.
      </p>

      <H2 id="build">Building it in TypeScript</H2>
      <p>
        The SDK serializes the same bytes and builds the precompile instruction with{" "}
        <C>Ed25519Program.createInstructionWithPrivateKey</C>:
      </p>
      <Code
        code={`
import { BN } from "@coral-xyz/anchor";
import { SYSVAR_INSTRUCTIONS_PUBKEY, Transaction } from "@solana/web3.js";
import { buildEd25519AttestationIx, hashAssetId } from "@basement-protocol/sdk";

const attestation = {
  priceE8: new BN("15950000000"),     // $159.50
  poolLiquidityUsdE2: new BN(0),
  top10HolderBps: 0,
  securityFlags: 0,
  timestamp: new BN(Math.floor(Date.now() / 1000)),
};

const ed25519Ix = buildEd25519AttestationIx(
  attesterKeypair,
  program.programId,
  intentPubkey,
  hashAssetId("cg:nvidia-xstock"),
  attestation
);

const recordTickIx = await program.methods
  .recordTickV0(attestation)
  .accountsPartial({
    keeper: keeper.publicKey,
    intent: intentPubkey,
    instructionsSysvar: SYSVAR_INSTRUCTIONS_PUBKEY,
  })
  .instruction();

// The Ed25519 check must come immediately before record_tick_v0.
const tx = new Transaction().add(ed25519Ix, recordTickIx);
`}
      />
      <p>
        <C>signSnapshotForIntent</C> in <C>@basement-protocol/attester</C> wraps this for a CoinGecko{" "}
        <C>MarketSnapshot</C>. It refuses to sign a zero price or a timestamp at or below 0.
      </p>

      <Callout title="Freshness at the program">
        <p>
          A reading is accepted only if <C>timestamp</C> is no more than 15 s after the cluster clock, no
          older than <C>max_attestation_age_secs</C> (30 s on devnet), and strictly after the intent&apos;s{" "}
          <C>last_attestation_ts</C>.
        </p>
      </Callout>
    </Page>
  );
}
