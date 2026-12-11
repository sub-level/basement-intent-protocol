import { BN } from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";

export const INTENT_VAULT_PROGRAM_ID = new PublicKey(
  "7zhLiCJDxkFLab2X4sRovEBRhDMnSMU5EYG81aD6e1UQ"
);

export const PROTOCOL_CONFIG_SEED = Buffer.from("protocol_config");
export const INTENT_SEED = Buffer.from("intent");
export const ESCROW_SEED = Buffer.from("escrow");

export function deriveProtocolConfigPda(
  programId: PublicKey = INTENT_VAULT_PROGRAM_ID
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([PROTOCOL_CONFIG_SEED], programId);
}

export function deriveIntentPda(
  owner: PublicKey,
  intentId: BN | bigint,
  programId: PublicKey = INTENT_VAULT_PROGRAM_ID
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [INTENT_SEED, owner.toBuffer(), u64Le(intentId)],
    programId
  );
}

export function deriveEscrowPda(
  intent: PublicKey,
  programId: PublicKey = INTENT_VAULT_PROGRAM_ID
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [ESCROW_SEED, intent.toBuffer()],
    programId
  );
}

function u64Le(value: BN | bigint): Buffer {
  const out = Buffer.alloc(8);
  out.writeBigUInt64LE(BigInt(value.toString()));
  return out;
}
