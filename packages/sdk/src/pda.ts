import { BN } from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";

/** Devnet deployment (the default `declare_id!`). */
export const INTENT_VAULT_PROGRAM_ID_DEVNET = new PublicKey(
  "7zhLiCJDxkFLab2X4sRovEBRhDMnSMU5EYG81aD6e1UQ"
);

/**
 * Mainnet-beta deployment (`--features mainnet`). A different id from devnet on purpose:
 * attestations bind the program id, not the cluster.
 */
export const INTENT_VAULT_PROGRAM_ID_MAINNET = new PublicKey(
  "Ec4DivaDiwGGTtnvkivTVswknNaGuuGC7dnhturQYrWZ"
);

/** Default program id for the SDK helpers: devnet. Pass the mainnet id explicitly on mainnet. */
export const INTENT_VAULT_PROGRAM_ID = INTENT_VAULT_PROGRAM_ID_DEVNET;

export const PROTOCOL_CONFIG_SEED = Buffer.from("protocol_config");
export const INTENT_SEED = Buffer.from("intent");
export const ESCROW_SEED = Buffer.from("escrow");
export const PENDING_AUTHORITY_SEED = Buffer.from("pending_authority");
export const PENDING_ATTESTER_SEED = Buffer.from("pending_attester");
export const SPENDER_SEED = Buffer.from("spender");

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

/**
 * `OwnerSpenderV0` PDA: `["spender", owner, mint]`. The token delegate shared by all of `owner`'s
 * delegated-mode intents on `mint`; the owner's token account approves it for `reserved_total`.
 */
export function deriveOwnerSpenderPda(
  owner: PublicKey,
  mint: PublicKey,
  programId: PublicKey = INTENT_VAULT_PROGRAM_ID
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [SPENDER_SEED, owner.toBuffer(), mint.toBuffer()],
    programId
  );
}

/** `PendingAuthorityV0` PDA: `["pending_authority", protocol_config]`. */
export function derivePendingAuthorityPda(
  programId: PublicKey = INTENT_VAULT_PROGRAM_ID
): [PublicKey, number] {
  const [protocolConfig] = deriveProtocolConfigPda(programId);
  return PublicKey.findProgramAddressSync(
    [PENDING_AUTHORITY_SEED, protocolConfig.toBuffer()],
    programId
  );
}

/** `PendingAttesterV0` PDA: `["pending_attester", protocol_config]`. */
export function derivePendingAttesterPda(
  programId: PublicKey = INTENT_VAULT_PROGRAM_ID
): [PublicKey, number] {
  const [protocolConfig] = deriveProtocolConfigPda(programId);
  return PublicKey.findProgramAddressSync(
    [PENDING_ATTESTER_SEED, protocolConfig.toBuffer()],
    programId
  );
}

function u64Le(value: BN | bigint): Buffer {
  const out = Buffer.alloc(8);
  out.writeBigUInt64LE(BigInt(value.toString()));
  return out;
}
