import { createHash } from "crypto";
import { BN } from "@coral-xyz/anchor";
import {
  Ed25519Program,
  Keypair,
  PublicKey,
  TransactionInstruction,
} from "@solana/web3.js";

export const ATTESTATION_DOMAIN = Buffer.from("BASEMENT_INTENT_V0");

export const FLAG_MINT_AUTHORITY_ACTIVE = 0b0000_0001;
export const FLAG_FREEZE_AUTHORITY_ACTIVE = 0b0000_0010;

export interface MarketAttestationInput {
  priceE8: BN;
  poolLiquidityUsdE2: BN;
  top10HolderBps: number;
  securityFlags: number;
  timestamp: BN;
}

/** SHA-256 of the exact UTF-8 asset id bytes; equals `IntentV0.asset_id_hash` onchain. */
export function hashAssetId(assetId: string): Buffer {
  return createHash("sha256").update(assetId, "utf8").digest();
}

/**
 * Serializes the exact 141-byte domain-separated message verified onchain by `oracle.rs`.
 */
export function serializeAttestationMessage(
  programId: PublicKey,
  intentPubkey: PublicKey,
  assetIdHash: Buffer,
  attestation: MarketAttestationInput
): Buffer {
  if (assetIdHash.length !== 32) {
    throw new Error("assetIdHash must be exactly 32 bytes");
  }

  const out = Buffer.alloc(141);
  let offset = 0;

  ATTESTATION_DOMAIN.copy(out, offset);
  offset += ATTESTATION_DOMAIN.length;

  programId.toBuffer().copy(out, offset);
  offset += 32;

  intentPubkey.toBuffer().copy(out, offset);
  offset += 32;

  assetIdHash.copy(out, offset);
  offset += 32;

  attestation.priceE8.toArrayLike(Buffer, "le", 8).copy(out, offset);
  offset += 8;

  attestation.poolLiquidityUsdE2.toArrayLike(Buffer, "le", 8).copy(out, offset);
  offset += 8;

  out.writeUInt16LE(attestation.top10HolderBps, offset);
  offset += 2;

  out.writeUInt8(attestation.securityFlags, offset);
  offset += 1;

  // Signed 64-bit little-endian unix timestamp
  out.writeBigInt64LE(BigInt(attestation.timestamp.toString()), offset);

  return out;
}

/**
 * Builds the Solana Ed25519 precompile verification instruction that must immediately
 * precede `record_tick_v0` in the same transaction.
 */
export function buildEd25519AttestationIx(
  attester: Keypair,
  programId: PublicKey,
  intentPubkey: PublicKey,
  assetIdHash: Buffer,
  attestation: MarketAttestationInput
): TransactionInstruction {
  const message = serializeAttestationMessage(
    programId,
    intentPubkey,
    assetIdHash,
    attestation
  );
  return Ed25519Program.createInstructionWithPrivateKey({
    privateKey: attester.secretKey,
    message,
  });
}

export * from "./pda";
export * from "./asset";
export * from "./createIntent";
