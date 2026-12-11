/**
 * Initializes `ProtocolConfigV0` on devnet after `anchor deploy --provider.cluster devnet`.
 *
 * Env (all required, no fallbacks):
 * - SOLANA_RPC_URL            devnet RPC
 * - AUTHORITY_KEYPAIR_PATH    protocol authority + rent payer (the deploy wallet)
 * - ATTESTER_KEYPAIR_PATH     only its public key is stored onchain as `attester`
 * - PROTOCOL_TREASURY_OWNER   base58 owner of the treasury token accounts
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

/** 25 bps = 0.25% protocol fee (hard cap 100 bps onchain). */
const PROTOCOL_FEE_BPS = 25;
/** 10 bps = 0.10% keeper fee (hard cap 50 bps onchain). */
const KEEPER_FEE_BPS = 10;
/** 30 s max attestation age: CoinGecko onchain data refreshes well inside this window. */
const MAX_ATTESTATION_AGE_SECS = 30;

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

  const [protocolConfigPda] = deriveProtocolConfigPda(program.programId);
  if (await provider.connection.getAccountInfo(protocolConfigPda)) {
    const config = await program.account.protocolConfigV0.fetch(protocolConfigPda);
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

  const signature = await program.methods
    .initializeProtocolV0({
      treasuryTokenOwner: treasuryOwner,
      attester,
      protocolFeeBps: PROTOCOL_FEE_BPS,
      keeperFeeBps: KEEPER_FEE_BPS,
      maxAttestationAgeSecs: new BN(MAX_ATTESTATION_AGE_SECS),
    })
    .accounts({ authority: authority.publicKey })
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
