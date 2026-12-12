import type { Metadata } from "next";
import { C, Callout, Code, H2, Page, Table } from "@/components/ui";

export const metadata: Metadata = { title: "Attestation format" };

export default function AttestationPage() {
  return (
    <Page
      eyebrow="Developers"
      title="Attestation format"
      lead="A market reading is a fixed 157 byte message (MarketAttestationV1) signed with Ed25519 by the configured attester and checked by the Solana Ed25519 precompile."
    >
      <H2 id="domain">Signing domain</H2>
      <p>
        Every message starts with the ASCII bytes <C>BASEMENT_INTENT_V1</C> (18 bytes,{" "}
        <C>ATTESTATION_DOMAIN</C>). It then binds the program id, the intent account, and the asset id
        hash, so a signature for one program, intent, or asset fails on any other. The program id is in
        the signed bytes, so a deployment under a new program id never accepts a signature made for
        another one.
      </p>
      <p>
        V1 replaced V0 (141 bytes, domain <C>BASEMENT_INTENT_V0</C>) entirely. The instruction is{" "}
        <C>record_tick_v1</C>; a client still sending <C>record_tick_v0</C> gets an unknown-instruction
        error instead of a mis-encoded reading.
      </p>

      <H2 id="layout">Message layout</H2>
      <p>All integers are little endian. Total length 157 bytes (<C>ATTESTATION_MESSAGE_LEN</C>).</p>
      <Table
        head={["Offset", "Size", "Field", "Type"]}
        rows={[
          ["0", "18", <C key="f">domain = &quot;BASEMENT_INTENT_V1&quot;</C>, "bytes"],
          ["18", "32", <C key="f">program_id</C>, "Pubkey"],
          ["50", "32", <C key="f">intent</C>, "Pubkey"],
          ["82", "32", <C key="f">asset_id_hash = sha256(asset_id)</C>, "[u8; 32]"],
          ["114", "8", <C key="f">price_e8</C>, "u64"],
          ["122", "8", <C key="f">pool_liquidity_usd_e2</C>, "u64"],
          ["130", "2", <C key="f">top10_holder_bps</C>, "u16"],
          ["132", "1", <C key="f">security_flags</C>, "u8"],
          ["133", "8", <C key="f">timestamp</C>, "i64"],
          ["141", "8", <C key="f">sequence</C>, "u64"],
          ["149", "8", <C key="f">source_updated_at</C>, "i64"],
        ]}
      />
      <p>
        <C>security_flags</C>: bit 0 (<C>0b01</C>) mint authority active, bit 1 (<C>0b10</C>) freeze
        authority active. <C>timestamp</C> is when the attester observed the data (unix seconds).
      </p>

      <H2 id="sequence">The attester&apos;s sequence contract</H2>
      <p>
        <C>sequence</C> is a persistent counter the attester keeps for each intent pubkey. It starts at
        1 and grows by 1 for <strong>every</strong> reading the attester signs for that intent, hit or
        miss. The attester never signs two readings with the same <C>(intent, sequence)</C>.
      </p>
      <p>
        The program stores the last accepted value in <C>IntentV0.last_sequence</C> (0 at create) and
        requires every reading to carry a strictly greater one (else <C>StaleSequence</C>). A hit counts
        toward the current run only when its sequence is exactly <C>last_sequence + 1</C>. If a keeper
        withholds a signed miss, the next hit arrives with a gap and the run restarts at 1, so hiding
        misses cannot add hits up to a trigger. An intent closed and re-created at the same address
        starts again at <C>last_sequence = 0</C>; readings signed for the closed one are rejected by the
        creation-time replay floor (<C>last_attestation_ts</C> starts at the creation time), not by the
        sequence.
      </p>
      <p>
        In <C>@basement-protocol/attester</C>, <C>FileSequenceStore</C> keeps the counters in a JSON file
        (<C>ATTESTER_SEQUENCE_STORE</C>, default <C>.attester-sequences.json</C> in the working directory,
        gitignored). <C>signSnapshotForIntent</C> takes the next number before signing, and the store
        writes durably (temp file, fsync, rename, fsync of the parent directory) before returning it, so
        a crash can skip a number but never reuse one. A corrupt file throws. Keep the store with the
        attester key: if it is lost the attester restarts at 1, and the program rejects those readings
        for existing intents with <C>StaleSequence</C>. One process per store file: the store takes{" "}
        <C>&lt;path&gt;.lock</C> (created exclusively, holding the pid) and refuses to run while a live
        process holds it.
      </p>

      <H2 id="source-updated-at">source_updated_at</H2>
      <p>
        Unix seconds when CoinGecko last updated the attested price. For <C>cg:</C> assets it is{" "}
        <C>last_updated_at</C> from <C>/simple/price</C> (requested with{" "}
        <C>include_last_updated_at=true</C>; a missing value throws, so nothing is signed). For{" "}
        <C>sol:</C> assets the onchain token endpoint reports no price update time, so the attester uses
        its fetch time and marks the snapshot <C>sourceUpdatedAtIsFetchTime: true</C>; for those assets
        the two source checks below only see the attester&apos;s own clock.
      </p>
      <ul>
        <li>
          It must be at or before <C>timestamp</C> (else <C>InvalidSourceTimestamp</C>).
        </li>
        <li>
          If it is more than 900 s (<C>MAX_SOURCE_AGE_SECS</C>) older than the cluster clock, the reading
          is a miss with reason <C>SourceStale</C>: confirmations reset to 0.
        </li>
        <li>
          A hit whose <C>source_updated_at</C> is not newer than <C>IntentV0.last_source_updated_at</C>{" "}
          (the source of the last counted hit) is the same underlying price seen again. It is recorded
          (timestamp, price, sequence) but does not change <C>confirmations</C>;{" "}
          <C>IntentTickRecordedV0.same_source</C> is <C>true</C>.
        </li>
      </ul>

      <H2 id="rules">What record_tick_v1 checks, in order</H2>
      <ol>
        <li>Not paused, intent Armed, not expired.</li>
        <li>
          <C>price_e8 &gt; 0</C> (<C>ZeroPrice</C>), <C>timestamp</C> at most 15 s ahead of the cluster
          clock (<C>FutureAttestation</C>), no older than <C>max_attestation_age_secs</C> (
          <C>StaleAttestation</C>).
        </li>
        <li>
          <C>timestamp</C> strictly after <C>last_attestation_ts</C> (<C>ReplayAttestation</C>).
        </li>
        <li>The Ed25519 instruction and message (below).</li>
        <li>
          <C>sequence &gt; last_sequence</C> (<C>StaleSequence</C>), then{" "}
          <C>source_updated_at &lt;= timestamp</C> (<C>InvalidSourceTimestamp</C>).
        </li>
        <li>
          Miss checks: source age, pool liquidity, top-10 holders, mint authority, freeze authority,
          trigger. The first that fails makes the reading a miss: <C>confirmations = 0</C>, timestamp,
          price, and <C>last_sequence</C> stored, <C>IntentTickMissedV0</C> emitted.
        </li>
        <li>
          A hit:
          <ul>
            <li>
              run in progress (<C>confirmations &gt; 0</C>) and a sequence gap: restart at 1, without the
              cooldown check. A gap restarts even when the source is unchanged (fail closed);
            </li>
            <li>source not newer than <C>last_source_updated_at</C>: recorded, not counted;</li>
            <li>
              no run in progress: restart at 1 (no cooldown);
            </li>
            <li>
              next sequence of a run: the cooldown applies (<C>CooldownNotElapsed</C>), a gap longer than
              the stale window (<C>max(cooldown x 10, 60 s)</C>) restarts at 1, otherwise +1, capped at{" "}
              <C>required_confirmations</C>. Both are measured from <C>last_counted_ts</C>.
            </li>
          </ul>
          Timestamp (<C>last_attestation_ts</C>), price, and <C>last_sequence</C> are stored;{" "}
          <C>last_source_updated_at</C> and <C>last_counted_ts</C> are stored when the hit counted.
        </li>
      </ol>

      <H2 id="ed25519">The Ed25519 instruction</H2>
      <p>
        The program does not verify the signature itself. It reads the instruction directly before{" "}
        <C>record_tick_v1</C> through the instructions sysvar and requires that:
      </p>
      <ul>
        <li>its program id is the Ed25519 precompile and it has no accounts;</li>
        <li>it carries exactly one signature, with padding byte 0;</li>
        <li>
          signature, public key, and message all live inline in that instruction (each instruction index
          is <C>u16::MAX</C>);
        </li>
        <li>the message size is 157 and all offsets are within the data;</li>
        <li>
          the public key equals <C>protocol_config.attester</C> (else <C>InvalidAttester</C>);
        </li>
        <li>
          the message bytes equal the message the program rebuilds from the program id, the intent
          account, the stored <C>asset_id_hash</C>, and the <C>MarketAttestationV1</C> arg (else{" "}
          <C>AttestationPayloadMismatch</C>).
        </li>
      </ul>
      <p>
        The precompile itself rejects the transaction if the signature is invalid, so a transaction that
        reaches <C>record_tick_v1</C> carries a valid signature.
      </p>

      <H2 id="build">Building it in TypeScript</H2>
      <p>
        The SDK serializes the same bytes, builds the precompile instruction with{" "}
        <C>Ed25519Program.createInstructionWithPrivateKey</C>, and builds <C>record_tick_v1</C> without
        Anchor or the IDL:
      </p>
      <Code
        code={`
import { BN } from "@coral-xyz/anchor";
import { Transaction } from "@solana/web3.js";
import {
  buildEd25519AttestationIx,
  buildRecordTickV1Instruction,
  hashAssetId,
} from "@basement-protocol/sdk";
import { loadSequenceStoreFromEnv } from "@basement-protocol/attester";

const sequences = loadSequenceStoreFromEnv();
const now = Math.floor(Date.now() / 1000);

const attestation = {
  priceE8: new BN("15950000000"),          // $159.50
  poolLiquidityUsdE2: new BN(0),
  top10HolderBps: 0,
  securityFlags: 0,
  timestamp: new BN(now),
  sequence: new BN(sequences.next(intentPubkey).toString()), // taken before signing
  sourceUpdatedAt: new BN(coingeckoLastUpdatedAt),           // <= timestamp
};

const ed25519Ix = buildEd25519AttestationIx(
  attesterKeypair,
  programId,
  intentPubkey,
  hashAssetId("cg:nvidia-xstock"),
  attestation
);
const recordTickIx = buildRecordTickV1Instruction(keeper.publicKey, intentPubkey, attestation, programId);

// The Ed25519 check must come immediately before record_tick_v1.
const tx = new Transaction().add(ed25519Ix, recordTickIx);
`}
      />
      <p>
        <C>signSnapshotForIntent(attester, intent, snapshot, sequences)</C> in{" "}
        <C>@basement-protocol/attester</C> wraps this for a CoinGecko <C>MarketSnapshot</C>. It refuses to
        sign a zero price, a timestamp at or below 0, or a <C>source_updated_at</C> that is not positive
        or is after the timestamp.
      </p>

      <Callout title="Freshness at the program">
        <p>
          A reading is accepted only if <C>timestamp</C> is no more than 15 s after the cluster clock, no
          older than <C>max_attestation_age_secs</C> (1 to 60 s; 30 s on devnet), and strictly after the
          intent&apos;s <C>last_attestation_ts</C>. Its CoinGecko <C>source_updated_at</C> must be within
          900 s of the cluster clock or the reading is a <C>SourceStale</C> miss. Because the timestamp
          may be up to 15 s ahead (<C>MAX_FUTURE_SKEW_SECS</C>), a reading&apos;s effective freshness
          can stretch to <C>max_attestation_age_secs</C> + 15 s.
        </p>
      </Callout>
    </Page>
  );
}
