import { readFileSync } from "fs";
import { resolve } from "path";
import { BN, Program, utils } from "@coral-xyz/anchor";
import {
  ACCOUNT_SIZE,
  AccountLayout,
  AccountState,
  MINT_SIZE,
  MintLayout,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { AccountInfo, Connection, Keypair, PublicKey } from "@solana/web3.js";
import {
  deriveEscrowPda,
  deriveIntentPda,
  deriveOwnerSpenderPda,
  deriveProtocolConfigPda,
  hashAssetId,
} from "@basement-protocol/sdk";
import type { IntentVault } from "../../../target/types/intent_vault";
import type { ToolDeps } from "../src/mcp/tools";

export const IDL_PATH = resolve(__dirname, "../../../target/idl/intent_vault.json");
export const RAW_IDL = JSON.parse(readFileSync(IDL_PATH, "utf8")) as IntentVault;

/** Fixed clock for every test: 2027-01-15T08:00:00Z. */
export const NOW_SECS = 1_800_000_000;
export const BLOCKHASH = "GHtXQBsoZHVnNFa9YevAzFr17DJjgHXk3ycTKD5xD3Zi";
export const LAST_VALID_BLOCK_HEIGHT = 424_242;

export function key(seed: number): PublicKey {
  return Keypair.fromSeed(new Uint8Array(32).fill(seed)).publicKey;
}

type StoredAccount = AccountInfo<Buffer>;

interface GpaFilter {
  memcmp?: { offset: number; bytes: string };
  dataSize?: number;
}

/**
 * In-memory stand-in for `Connection`, covering only the RPC methods Anchor and spl-token call.
 * `getProgramAccounts` applies memcmp/dataSize filters the way the RPC node does, so a wrong
 * filter returns wrong accounts instead of passing silently.
 */
export class MockConnection {
  readonly commitment = "confirmed" as const;
  readonly accounts = new Map<string, StoredAccount>();
  readonly gpaCalls: Array<{ programId: string; filters: GpaFilter[] }> = [];

  set(address: PublicKey, owner: PublicKey, data: Buffer, lamports = 1_000_000): void {
    this.accounts.set(address.toBase58(), { data, owner, lamports, executable: false, rentEpoch: 0 });
  }

  async getAccountInfo(address: PublicKey): Promise<StoredAccount | null> {
    return this.accounts.get(address.toBase58()) ?? null;
  }

  async getAccountInfoAndContext(address: PublicKey) {
    return { context: { slot: 1 }, value: await this.getAccountInfo(address) };
  }

  async getMultipleAccountsInfo(addresses: PublicKey[]) {
    return Promise.all(addresses.map((a) => this.getAccountInfo(a)));
  }

  async getLatestBlockhash() {
    return { blockhash: BLOCKHASH, lastValidBlockHeight: LAST_VALID_BLOCK_HEIGHT };
  }

  async getProgramAccounts(programId: PublicKey, config: { filters?: GpaFilter[] }) {
    const filters = config.filters ?? [];
    this.gpaCalls.push({ programId: programId.toBase58(), filters });
    const out: Array<{ pubkey: PublicKey; account: StoredAccount }> = [];
    for (const [address, account] of this.accounts) {
      if (!account.owner.equals(programId)) continue;
      const ok = filters.every((f) => {
        if (f.dataSize !== undefined) return account.data.length === f.dataSize;
        if (f.memcmp) {
          const want = Buffer.from(utils.bytes.bs58.decode(f.memcmp.bytes));
          return account.data.subarray(f.memcmp.offset, f.memcmp.offset + want.length).equals(want);
        }
        return true;
      });
      if (ok) out.push({ pubkey: new PublicKey(address), account });
    }
    return out;
  }
}

export function makeDeps(connection: MockConnection, coingecko?: ToolDeps["coingecko"]): ToolDeps {
  const program = new Program<IntentVault>(RAW_IDL, { connection: connection as unknown as Connection });
  return {
    program,
    connection: connection as unknown as Connection,
    coingecko:
      coingecko ??
      ({
        fetchSnapshotByAssetId: async () => {
          throw new Error("CoinGecko must not be called in this test");
        },
      } as ToolDeps["coingecko"]),
    cluster: "localnet",
    nowSecs: () => NOW_SECS,
    randomIntentId: () => 77n,
  };
}

export function mintData(decimals: number): Buffer {
  const data = Buffer.alloc(MINT_SIZE);
  MintLayout.encode(
    {
      mintAuthorityOption: 0,
      mintAuthority: PublicKey.default,
      supply: 1_000_000_000_000_000n,
      decimals,
      isInitialized: true,
      freezeAuthorityOption: 0,
      freezeAuthority: PublicKey.default,
    },
    data
  );
  return data;
}

export function tokenAccountData(mint: PublicKey, owner: PublicKey, amount: bigint): Buffer {
  const data = Buffer.alloc(ACCOUNT_SIZE);
  AccountLayout.encode(
    {
      mint,
      owner,
      amount,
      delegateOption: 0,
      delegate: PublicKey.default,
      state: AccountState.Initialized,
      isNativeOption: 0,
      isNative: 0n,
      delegatedAmount: 0n,
      closeAuthorityOption: 0,
      closeAuthority: PublicKey.default,
    },
    data
  );
  return data;
}

export async function setProtocolConfig(
  connection: MockConnection,
  deps: ToolDeps,
  opts: { paused: boolean; protocolFeeBps: number; keeperFeeBps: number }
): Promise<PublicKey> {
  const [pda] = deriveProtocolConfigPda(deps.program.programId);
  const data = await deps.program.coder.accounts.encode("protocolConfigV0", {
    authority: key(90),
    treasuryTokenOwner: key(91),
    attester: key(92),
    protocolFeeBps: opts.protocolFeeBps,
    keeperFeeBps: opts.keeperFeeBps,
    maxAttestationAgeSecs: new BN(120),
    paused: opts.paused,
    bump: 254,
  });
  connection.set(pda, deps.program.programId, data);
  return pda;
}

export interface IntentFixture {
  owner: PublicKey;
  intentId: bigint;
  escrowMint: PublicKey;
  destinationOwner: PublicKey;
  assetId: string;
  maxSpendAmount: bigint;
  /** Defaults to escrow (0). */
  fundingMode?: number;
}

/** Stores an Armed `IntentV0` encoded with the program's Anchor coder, plus its funded escrow. */
export async function setIntent(
  connection: MockConnection,
  deps: ToolDeps,
  f: IntentFixture
): Promise<PublicKey> {
  const programId = deps.program.programId;
  const [intent] = deriveIntentPda(f.owner, f.intentId, programId);
  const data = await deps.program.coder.accounts.encode("intentV0", {
    owner: f.owner,
    intentId: new BN(f.intentId.toString()),
    escrowMint: f.escrowMint,
    destinationOwner: f.destinationOwner,
    assetIdHash: Array.from(hashAssetId(f.assetId)),
    triggerCondition: { priceAtOrBelow: {} },
    targetPriceE8: new BN("16000000000"),
    minPoolLiquidityUsdE2: new BN(0),
    maxTop10HolderBps: 10_000,
    rejectMintAuthority: false,
    rejectFreezeAuthority: false,
    minSpendAmount: new BN("250000000"),
    maxSpendAmount: new BN(f.maxSpendAmount.toString()),
    requiredConfirmations: 2,
    confirmationCooldownSecs: new BN(15),
    confirmations: 1,
    lastAttestationTs: new BN(NOW_SECS - 30),
    lastAttestedPriceE8: new BN("15950000000"),
    expiresAt: new BN(NOW_SECS + 86_400),
    status: { armed: {} },
    bump: 255,
    escrowBump: 253,
    assetId: f.assetId,
    protocolFeeBps: 50,
    keeperFeeBps: 25,
    lastSequence: new BN(4),
    lastSourceUpdatedAt: new BN(NOW_SECS - 45),
    lastCountedTs: new BN(NOW_SECS - 30),
    fundingMode: f.fundingMode ?? 0,
    reserved: new Array(55).fill(0),
  });
  connection.set(intent, programId, data);
  if ((f.fundingMode ?? 0) === 0) {
    const [escrow] = deriveEscrowPda(intent, programId);
    connection.set(escrow, TOKEN_PROGRAM_ID, tokenAccountData(f.escrowMint, intent, f.maxSpendAmount));
  }
  return intent;
}

/** Stores an `OwnerSpenderV0` (the delegated-mode token delegate) for `owner` + `mint`. */
export async function setOwnerSpender(
  connection: MockConnection,
  deps: ToolDeps,
  owner: PublicKey,
  mint: PublicKey,
  reservedTotal: bigint,
  openIntents: number
): Promise<PublicKey> {
  const [pda, bump] = deriveOwnerSpenderPda(owner, mint, deps.program.programId);
  const data = await deps.program.coder.accounts.encode("ownerSpenderV0", {
    owner,
    mint,
    reservedTotal: new BN(reservedTotal.toString()),
    openIntents,
    bump,
    reserved: new Array(32).fill(0),
  });
  connection.set(pda, deps.program.programId, data);
  return pda;
}
