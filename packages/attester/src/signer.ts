import { BN } from "@coral-xyz/anchor";
import { Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";
import {
  buildEd25519AttestationIx,
  hashAssetId,
  INTENT_VAULT_PROGRAM_ID,
  MarketAttestationInput,
  parseAssetId,
} from "@basement-protocol/sdk";
import { MarketSnapshot } from "./coingecko";
import { AttesterSequenceSource } from "./sequenceStore";

export interface SignedAttestationBundle {
  attestation: MarketAttestationInput;
  ed25519Instruction: TransactionInstruction;
  snapshot: MarketSnapshot;
}

/**
 * Converts a live CoinGecko MarketSnapshot into a signed Ed25519 attestation bundle
 * bound to a specific onchain `IntentV0` PDA and `programId`. Takes the intent's next sequence
 * from `sequences` before signing, so every signed reading consumes exactly one number.
 */
export function signSnapshotForIntent(
  attesterKeypair: Keypair,
  intentPubkey: PublicKey,
  snapshot: MarketSnapshot,
  sequences: AttesterSequenceSource,
  programId: PublicKey = INTENT_VAULT_PROGRAM_ID,
  timestampOverrideSecs?: number
): SignedAttestationBundle {
  if (snapshot.priceE8.lte(new BN(0))) {
    throw new Error("Refusing to sign zero or negative price attestation");
  }

  const ts = timestampOverrideSecs ?? snapshot.observedAtSecs;
  if (ts <= 0) {
    throw new Error("Refusing to sign invalid timestamp");
  }

  const sourceUpdatedAt = snapshot.sourceUpdatedAtSecs;
  if (!Number.isSafeInteger(sourceUpdatedAt) || sourceUpdatedAt <= 0 || sourceUpdatedAt > ts) {
    throw new Error("Refusing to sign: source_updated_at must be > 0 and <= the attestation timestamp");
  }

  // Binds the signature to sha256(asset_id), which equals `IntentV0.asset_id_hash` onchain.
  parseAssetId(snapshot.assetId);
  const assetIdHash = hashAssetId(snapshot.assetId);

  // Consumed before signing: a reading that is signed but never submitted leaves a gap, which
  // the program treats as a restart of the confirmation run (fail closed).
  const sequence = sequences.next(intentPubkey);

  const attestation: MarketAttestationInput = {
    priceE8: snapshot.priceE8,
    poolLiquidityUsdE2: snapshot.poolLiquidityUsdE2,
    top10HolderBps: snapshot.top10HolderBps,
    securityFlags: snapshot.securityFlags,
    timestamp: new BN(ts),
    sequence: new BN(sequence.toString()),
    sourceUpdatedAt: new BN(sourceUpdatedAt),
  };
  const ed25519Instruction = buildEd25519AttestationIx(
    attesterKeypair,
    programId,
    intentPubkey,
    assetIdHash,
    attestation
  );

  return {
    attestation,
    ed25519Instruction,
    snapshot,
  };
}
