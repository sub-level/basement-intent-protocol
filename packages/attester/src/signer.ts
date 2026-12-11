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

export interface SignedAttestationBundle {
  attestation: MarketAttestationInput;
  ed25519Instruction: TransactionInstruction;
  snapshot: MarketSnapshot;
}

/**
 * Converts a live CoinGecko MarketSnapshot into a signed Ed25519 attestation bundle
 * bound to a specific onchain `IntentV0` PDA and `programId`.
 */
export function signSnapshotForIntent(
  attesterKeypair: Keypair,
  intentPubkey: PublicKey,
  snapshot: MarketSnapshot,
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

  const attestation: MarketAttestationInput = {
    priceE8: snapshot.priceE8,
    poolLiquidityUsdE2: snapshot.poolLiquidityUsdE2,
    top10HolderBps: snapshot.top10HolderBps,
    securityFlags: snapshot.securityFlags,
    timestamp: new BN(ts),
  };

  // Binds the signature to sha256(asset_id), which equals `IntentV0.asset_id_hash` onchain.
  parseAssetId(snapshot.assetId);
  const assetIdHash = hashAssetId(snapshot.assetId);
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
