import { readFileSync } from "fs";
import { homedir } from "os";
import { resolve } from "path";
import * as anchor from "@coral-xyz/anchor";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import {
  CoinGeckoAttesterClient,
  loadCoinGeckoConfigFromEnv,
  loadSequenceStoreFromEnv,
} from "@basement-protocol/attester";
import type { IntentVault } from "../../../target/types/intent_vault";
import { evaluateAndStepIntent, KeeperContext, scanAndStepArmedIntents } from "./index";

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing ${name} environment variable`);
  }
  return value;
}

function expandHome(path: string): string {
  return path.startsWith("~/") ? resolve(homedir(), path.slice(2)) : resolve(path);
}

function loadKeypair(envName: string): Keypair {
  const bytes = JSON.parse(readFileSync(expandHome(requireEnv(envName)), "utf8")) as number[];
  return Keypair.fromSecretKey(Uint8Array.from(bytes));
}

async function main() {
  const [mode, intentArg] = process.argv.slice(2);
  if (mode !== "scan" && mode !== "step") {
    throw new Error("Usage: keeper scan | keeper step <intent pubkey>");
  }

  const connection = new Connection(requireEnv("SOLANA_RPC_URL"), "confirmed");
  const keeperKeypair = loadKeypair("KEEPER_KEYPAIR_PATH");
  const attesterKeypair = loadKeypair("ATTESTER_KEYPAIR_PATH");
  const provider = new anchor.AnchorProvider(connection, new anchor.Wallet(keeperKeypair), {
    commitment: "confirmed",
  });
  const idlPath = process.env.INTENT_VAULT_IDL_PATH?.trim()
    ? expandHome(process.env.INTENT_VAULT_IDL_PATH.trim())
    : resolve(__dirname, "../../../target/idl/intent_vault.json");
  const idl = JSON.parse(readFileSync(idlPath, "utf8")) as IntentVault;
  const program = new anchor.Program<IntentVault>(idl, provider);

  // One process per sequence store: refuse to start while another live process holds its lock.
  const sequenceStore = loadSequenceStoreFromEnv();
  sequenceStore.lock();

  const ctx: KeeperContext = {
    provider,
    program,
    coingecko: new CoinGeckoAttesterClient(loadCoinGeckoConfigFromEnv()),
    attesterKeypair,
    sequenceStore,
    keeperKeypair,
  };

  const results =
    mode === "scan"
      ? await scanAndStepArmedIntents(ctx)
      : [
          await evaluateAndStepIntent({
            ...ctx,
            intentPubkey: new PublicKey(intentArg ?? ""),
          }),
        ];

  console.log(
    JSON.stringify(
      results.map(({ snapshot, ...rest }) => ({
        ...rest,
        priceUsd: snapshot?.priceUsd,
      })),
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
