import { BN } from "@coral-xyz/anchor";
import {
  AccountMeta,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from "@solana/web3.js";
import { parseAssetId } from "./asset";
import {
  deriveEscrowPda,
  deriveIntentPda,
  deriveProtocolConfigPda,
  INTENT_VAULT_PROGRAM_ID,
} from "./pda";

/** Legacy SPL Token program (mainnet USDC). Pass the Token-2022 id for Token-2022 mints. */
export const TOKEN_PROGRAM_ID = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const TOKEN_2022_PROGRAM_ID = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
export const ASSOCIATED_TOKEN_PROGRAM_ID = new PublicKey(
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"
);

/** Anchor discriminator of `create_intent_v0` = sha256("global:create_intent_v0")[0..8]. */
export const CREATE_INTENT_V0_DISCRIMINATOR = Buffer.from([
  129, 222, 205, 78, 5, 137, 29, 52,
]);

/** Anchor account discriminator of `IntentV0` = sha256("account:IntentV0")[0..8]. */
export const INTENT_V0_DISCRIMINATOR = Buffer.from([156, 139, 33, 200, 52, 214, 103, 240]);

/**
 * Byte offset of `IntentV0.status` in account data (8-byte discriminator + every fixed-size
 * field before it). Every field up to `asset_id` (offset 218) has a fixed offset. `asset_id` is
 * the only variable-length field; `protocol_fee_bps`, `keeper_fee_bps` and `last_sequence` follow
 * it, so their offsets depend on its length: decode them with the IDL coder.
 */
export const INTENT_V0_STATUS_OFFSET = 215;
export const INTENT_STATUS_ARMED = 0;
export const INTENT_STATUS_EXECUTED = 1;
export const INTENT_STATUS_REVOKED = 2;

export type U64Like = BN | bigint;
export type I64Like = BN | bigint;

/** Mirrors `CreateIntentArgsV0` minus `asset_id`, which is passed separately. */
export interface CreateIntentV0Args {
  intentId: U64Like;
  destinationOwner: PublicKey;
  triggerCondition: "priceAtOrBelow" | "priceAtOrAbove";
  /** USD price scaled by 1e8. */
  targetPriceE8: U64Like;
  /** USD cents. Must be 0 for `cg:` assets. */
  minPoolLiquidityUsdE2: U64Like;
  /** 0..=10_000. Must be 10_000 for `cg:` assets. */
  maxTop10HolderBps: number;
  /** Must be false for `cg:` assets. */
  rejectMintAuthority: boolean;
  /** Must be false for `cg:` assets. */
  rejectFreezeAuthority: boolean;
  /** Escrow mint base units. */
  minSpendAmount: U64Like;
  /** Escrow mint base units; this full amount is escrowed at creation. */
  maxSpendAmount: U64Like;
  requiredConfirmations: number;
  confirmationCooldownSecs: I64Like;
  /** Unix seconds. */
  expiresAt: I64Like;
}

export interface CreateIntentV0Accounts {
  escrowMint: PublicKey;
  /** Defaults to the owner's associated token account for `escrowMint`. */
  ownerTokenAccount?: PublicKey;
  /** Defaults to the legacy SPL Token program. */
  tokenProgram?: PublicKey;
  programId?: PublicKey;
}

export interface CreateIntentV0Instruction {
  instruction: TransactionInstruction;
  intent: PublicKey;
  escrowTokenAccount: PublicKey;
}

export function deriveAssociatedTokenAddress(
  owner: PublicKey,
  mint: PublicKey,
  tokenProgram: PublicKey = TOKEN_PROGRAM_ID
): PublicKey {
  return PublicKey.findProgramAddressSync(
    [owner.toBuffer(), tokenProgram.toBuffer(), mint.toBuffer()],
    ASSOCIATED_TOKEN_PROGRAM_ID
  )[0];
}

/**
 * Builds the `create_intent_v0` instruction without an Anchor Program or IDL, so any app can
 * compose it into its own transaction. `owner` must sign and pays rent for the intent + escrow.
 * The asset id is validated locally with the same rules the program enforces.
 */
export function buildCreateIntentV0Instruction(
  owner: PublicKey,
  assetId: string,
  args: CreateIntentV0Args,
  accounts: CreateIntentV0Accounts
): CreateIntentV0Instruction {
  parseAssetId(assetId);
  const programId = accounts.programId ?? INTENT_VAULT_PROGRAM_ID;
  const tokenProgram = accounts.tokenProgram ?? TOKEN_PROGRAM_ID;
  const ownerTokenAccount =
    accounts.ownerTokenAccount ??
    deriveAssociatedTokenAddress(owner, accounts.escrowMint, tokenProgram);

  const [protocolConfig] = deriveProtocolConfigPda(programId);
  const [intent] = deriveIntentPda(owner, args.intentId, programId);
  const [escrowTokenAccount] = deriveEscrowPda(intent, programId);

  const keys: AccountMeta[] = [
    { pubkey: owner, isSigner: true, isWritable: true },
    { pubkey: protocolConfig, isSigner: false, isWritable: false },
    { pubkey: accounts.escrowMint, isSigner: false, isWritable: false },
    { pubkey: ownerTokenAccount, isSigner: false, isWritable: true },
    { pubkey: intent, isSigner: false, isWritable: true },
    { pubkey: escrowTokenAccount, isSigner: false, isWritable: true },
    { pubkey: tokenProgram, isSigner: false, isWritable: false },
    { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
  ];

  return {
    instruction: new TransactionInstruction({
      programId,
      keys,
      data: encodeCreateIntentV0Data(assetId, args),
    }),
    intent,
    escrowTokenAccount,
  };
}

/** Borsh-encodes `create_intent_v0` instruction data (discriminator + CreateIntentArgsV0). */
export function encodeCreateIntentV0Data(assetId: string, args: CreateIntentV0Args): Buffer {
  const assetBytes = Buffer.from(assetId, "utf8");
  const parts: Buffer[] = [
    CREATE_INTENT_V0_DISCRIMINATOR,
    u64(args.intentId),
    args.destinationOwner.toBuffer(),
    u32(assetBytes.length),
    assetBytes,
    u8(args.triggerCondition === "priceAtOrBelow" ? 0 : 1),
    u64(args.targetPriceE8),
    u64(args.minPoolLiquidityUsdE2),
    u16(args.maxTop10HolderBps),
    u8(args.rejectMintAuthority ? 1 : 0),
    u8(args.rejectFreezeAuthority ? 1 : 0),
    u64(args.minSpendAmount),
    u64(args.maxSpendAmount),
    u8(args.requiredConfirmations),
    i64(args.confirmationCooldownSecs),
    i64(args.expiresAt),
  ];
  return Buffer.concat(parts);
}

function u8(v: number): Buffer {
  const b = Buffer.alloc(1);
  b.writeUInt8(v);
  return b;
}
function u16(v: number): Buffer {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(v);
  return b;
}
function u32(v: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(v);
  return b;
}
function u64(v: U64Like): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(v.toString()));
  return b;
}
function i64(v: I64Like): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigInt64LE(BigInt(v.toString()));
  return b;
}
