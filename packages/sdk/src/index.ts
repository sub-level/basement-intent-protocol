import { createHash } from "crypto";
import { BN } from "@coral-xyz/anchor";
import {
  Ed25519Program,
  Keypair,
  PublicKey,
  SYSVAR_INSTRUCTIONS_PUBKEY,
  TransactionInstruction,
} from "@solana/web3.js";
import { deriveProtocolConfigPda, INTENT_VAULT_PROGRAM_ID } from "./pda";

/** 18-byte domain separator; the first bytes of every signed attestation message. */
export const ATTESTATION_DOMAIN = Buffer.from("BASEMENT_INTENT_V1");

/**
 * Signed message length: 18 domain + 32 program_id + 32 intent + 32 asset_id_hash + 8 price_e8
 * + 8 pool_liquidity_usd_e2 + 2 top10_holder_bps + 1 security_flags + 8 timestamp + 8 sequence
 * + 8 source_updated_at = 157 bytes.
 */
export const ATTESTATION_MESSAGE_LEN = 157;

/** Max age (s) of `source_updated_at` against the cluster clock before a reading is a miss. */
export const MAX_SOURCE_AGE_SECS = 900;

/** Anchor discriminator of `record_tick_v1` = sha256("global:record_tick_v1")[0..8]. */
export const RECORD_TICK_V1_DISCRIMINATOR = Buffer.from([229, 123, 90, 213, 83, 60, 241, 128]);

export const FLAG_MINT_AUTHORITY_ACTIVE = 0b0000_0001;
export const FLAG_FREEZE_AUTHORITY_ACTIVE = 0b0000_0010;

/** Mirrors `MarketAttestationV1` onchain (the `record_tick_v1` argument). */
export interface MarketAttestationInput {
  /** USD price scaled by 1e8. */
  priceE8: BN;
  /** USD cents. */
  poolLiquidityUsdE2: BN;
  top10HolderBps: number;
  securityFlags: number;
  /** Unix seconds. */
  timestamp: BN;
  /**
   * The attester's per-intent counter: 1 for the first reading it signs for an intent, then +1 for
   * every reading it signs for that intent, hit or miss. Never reused.
   */
  sequence: BN;
  /**
   * Unix seconds when CoinGecko last updated the price (its `last_updated_at`), or the attester's
   * fetch time when the endpoint reports none. Must be <= `timestamp`.
   */
  sourceUpdatedAt: BN;
}

/** SHA-256 of the exact UTF-8 asset id bytes; equals `IntentV0.asset_id_hash` onchain. */
export function hashAssetId(assetId: string): Buffer {
  return createHash("sha256").update(assetId, "utf8").digest();
}

/**
 * Serializes the exact 157-byte domain-separated message verified onchain by `oracle.rs`.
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

  const out = Buffer.alloc(ATTESTATION_MESSAGE_LEN);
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
  offset += 8;

  // Unsigned 64-bit little-endian per-intent sequence
  out.writeBigUInt64LE(BigInt(attestation.sequence.toString()), offset);
  offset += 8;

  // Signed 64-bit little-endian CoinGecko update time
  out.writeBigInt64LE(BigInt(attestation.sourceUpdatedAt.toString()), offset);

  return out;
}

/**
 * Builds the Solana Ed25519 precompile verification instruction that must immediately
 * precede `record_tick_v1` in the same transaction.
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

/** Borsh-encodes `record_tick_v1` instruction data (discriminator + MarketAttestationV1). */
export function encodeRecordTickV1Data(attestation: MarketAttestationInput): Buffer {
  const out = Buffer.alloc(8 + 8 + 8 + 2 + 1 + 8 + 8 + 8);
  let offset = 0;
  RECORD_TICK_V1_DISCRIMINATOR.copy(out, offset);
  offset += 8;
  out.writeBigUInt64LE(BigInt(attestation.priceE8.toString()), offset);
  offset += 8;
  out.writeBigUInt64LE(BigInt(attestation.poolLiquidityUsdE2.toString()), offset);
  offset += 8;
  out.writeUInt16LE(attestation.top10HolderBps, offset);
  offset += 2;
  out.writeUInt8(attestation.securityFlags, offset);
  offset += 1;
  out.writeBigInt64LE(BigInt(attestation.timestamp.toString()), offset);
  offset += 8;
  out.writeBigUInt64LE(BigInt(attestation.sequence.toString()), offset);
  offset += 8;
  out.writeBigInt64LE(BigInt(attestation.sourceUpdatedAt.toString()), offset);
  return out;
}

/**
 * Builds the `record_tick_v1` instruction without an Anchor Program or IDL. It must come
 * immediately after the Ed25519 instruction from `buildEd25519AttestationIx` for the same
 * attestation. `keeper` signs and pays the transaction fee.
 */
export function buildRecordTickV1Instruction(
  keeper: PublicKey,
  intent: PublicKey,
  attestation: MarketAttestationInput,
  programId: PublicKey = INTENT_VAULT_PROGRAM_ID
): TransactionInstruction {
  const [protocolConfig] = deriveProtocolConfigPda(programId);
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: keeper, isSigner: true, isWritable: false },
      { pubkey: protocolConfig, isSigner: false, isWritable: false },
      { pubkey: intent, isSigner: false, isWritable: true },
      { pubkey: SYSVAR_INSTRUCTIONS_PUBKEY, isSigner: false, isWritable: false },
    ],
    data: encodeRecordTickV1Data(attestation),
  });
}

export * from "./pda";
export * from "./asset";
export * from "./createIntent";
