/**
 * Initializes `ProtocolConfigV0` on devnet after `anchor deploy --provider.cluster devnet`.
 *
 * Env (all required, no fallbacks):
 * - SOLANA_RPC_URL            devnet RPC
 * - AUTHORITY_KEYPAIR_PATH    protocol authority + rent payer; must be the program's upgrade
 *                             authority (the program rejects anyone else: UnauthorizedInitializer)
 * - ATTESTER_KEYPAIR_PATH     only its public key is stored onchain as `attester`; must be a
 *                             dedicated key, never the authority or the upgrade authority (the
 *                             script refuses either)
 * - PROTOCOL_TREASURY_OWNER   base58 owner of the treasury token accounts
 *
 * Attestations are not bound to a cluster, only to the program id. Use a dedicated attester key
 * per deployment, and a new program id and a new attester key for mainnet.
 *
 * If the config already exists, the script succeeds only when its stored authority and attester
 * equal the ones above; any difference fails (someone else initialized it, or the env is wrong).
 *
 * Prints only public keys and the transaction signature; never key material.
 */
import { readFileSync } from "fs";
import { homedir } from "os";
import { resolve } from "path";
import * as anchor from "@coral-xyz/anchor";
import { BN } from "@coral-xyz/anchor";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import type { IntentVault } from "../target/types/intent_vault";
import { deriveProtocolConfigPda } from "../packages/sdk/src";

const BPF_LOADER_UPGRADEABLE_ID = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");

/**
 * Upgrade authority stored in a ProgramData account (loader-owned, not an Anchor account):
 * u32 tag (3 = ProgramData) + u64 slot + u8 option + 32-byte authority. `null` = immutable.
 */
function programDataUpgradeAuthority(data: Buffer): PublicKey | null {
  if (data.length < 45 || data.readUInt32LE(0) !== 3) {
    throw new Error("Program data account is not a ProgramData account");
  }
  return data[12] === 1 ? new PublicKey(data.subarray(13, 45)) : null;
}

/** 25 bps = 0.25% protocol fee (hard cap 100 bps onchain). */
const PROTOCOL_FEE_BPS = 25;
/** 10 bps = 0.10% keeper fee (hard cap 50 bps onchain). */
const KEEPER_FEE_BPS = 10;
/**
 * 30 s max attestation age (onchain cap 60 s): CoinGecko onchain data refreshes well inside this
 * window, and execute requires the last confirmation to be no older than this.
 */
const MAX_ATTESTATION_AGE_SECS = 30;

/**
 * The attester key signs market readings from a hot service; the authority (and the upgrade
 * authority) controls the protocol. Refuses to run when they are the same key.
 */
function assertDedicatedAttester(attester: PublicKey, role: string, key: PublicKey): void {
  if (attester.equals(key)) {
    throw new Error(
      `ATTESTER_KEYPAIR_PATH (${attester.toBase58()}) is the ${role}; use a dedicated attester key`
    );
  }
}

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing ${name} environment variable`);
  return value;
}

function loadKeypair(envName: string): Keypair {
  const raw = requireEnv(envName);
  const path = raw.startsWith("~/") ? resolve(homedir(), raw.slice(2)) : resolve(raw);
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, "utf8"))));
}

async function main() {
  const rpcUrl = requireEnv("SOLANA_RPC_URL");
  if (!rpcUrl.includes("devnet")) {
    throw new Error("SOLANA_RPC_URL must point at devnet for this script");
  }
  const authority = loadKeypair("AUTHORITY_KEYPAIR_PATH");
  const attester = loadKeypair("ATTESTER_KEYPAIR_PATH").publicKey;
  const treasuryOwner = new PublicKey(requireEnv("PROTOCOL_TREASURY_OWNER"));
  assertDedicatedAttester(attester, "protocol authority (AUTHORITY_KEYPAIR_PATH)", authority.publicKey);

  const provider = new anchor.AnchorProvider(
    new Connection(rpcUrl, "confirmed"),
    new anchor.Wallet(authority),
    { commitment: "confirmed" }
  );
  const idl = JSON.parse(
    readFileSync(resolve(__dirname, "../target/idl/intent_vault.json"), "utf8")
  ) as IntentVault;
  const program = new anchor.Program<IntentVault>(idl, provider);

  const programAccount = await provider.connection.getAccountInfo(program.programId);
  if (!programAccount?.executable) {
    throw new Error(`Program ${program.programId.toBase58()} is not deployed on this cluster`);
  }

  const [programData] = PublicKey.findProgramAddressSync(
    [program.programId.toBuffer()],
    BPF_LOADER_UPGRADEABLE_ID
  );
  const programDataAccount = await provider.connection.getAccountInfo(programData);
  if (!programDataAccount?.owner.equals(BPF_LOADER_UPGRADEABLE_ID)) {
    throw new Error(`Program data account ${programData.toBase58()} not found`);
  }
  const upgradeAuthority = programDataUpgradeAuthority(programDataAccount.data);
  if (upgradeAuthority) {
    assertDedicatedAttester(attester, "program upgrade authority (deploy wallet)", upgradeAuthority);
  }

  const [protocolConfigPda] = deriveProtocolConfigPda(program.programId);
  if (await provider.connection.getAccountInfo(protocolConfigPda)) {
    const config = await program.account.protocolConfigV0.fetch(protocolConfigPda);
    if (!config.authority.equals(authority.publicKey)) {
      throw new Error(
        `ProtocolConfigV0 already exists with authority ${config.authority.toBase58()}, expected ${authority.publicKey.toBase58()}`
      );
    }
    if (!config.attester.equals(attester)) {
      throw new Error(
        `ProtocolConfigV0 already exists with attester ${config.attester.toBase58()}, expected ${attester.toBase58()}`
      );
    }
    console.log(
      JSON.stringify(
        {
          status: "already_initialized",
          programId: program.programId.toBase58(),
          protocolConfig: protocolConfigPda.toBase58(),
          authority: config.authority.toBase58(),
          attester: config.attester.toBase58(),
        },
        null,
        2
      )
    );
    return;
  }

  if (!upgradeAuthority?.equals(authority.publicKey)) {
    throw new Error(
      `AUTHORITY_KEYPAIR_PATH (${authority.publicKey.toBase58()}) is not the program upgrade authority (${upgradeAuthority?.toBase58() ?? "none: program is immutable"})`
    );
  }

  const signature = await program.methods
    .initializeProtocolV0({
      treasuryTokenOwner: treasuryOwner,
      attester,
      protocolFeeBps: PROTOCOL_FEE_BPS,
      keeperFeeBps: KEEPER_FEE_BPS,
      maxAttestationAgeSecs: new BN(MAX_ATTESTATION_AGE_SECS),
    })
    .accounts({ authority: authority.publicKey, programData })
    .rpc();

  const config = await program.account.protocolConfigV0.fetch(protocolConfigPda);
  if (!config.attester.equals(attester) || !config.authority.equals(authority.publicKey)) {
    throw new Error("ProtocolConfigV0 stored values do not match the submitted arguments");
  }
  console.log(
    JSON.stringify(
      {
        status: "initialized",
        programId: program.programId.toBase58(),
        protocolConfig: protocolConfigPda.toBase58(),
        authority: authority.publicKey.toBase58(),
        attester: attester.toBase58(),
        treasuryTokenOwner: treasuryOwner.toBase58(),
        signature,
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
