import { existsSync } from "fs";
import { homedir } from "os";
import { resolve } from "path";
import { CoinGeckoConfig, loadCoinGeckoConfigFromEnv } from "@basement-protocol/attester";

/** Clusters the server accepts in `SOLANA_CLUSTER`. Reported in every prepared transaction. */
export const SUPPORTED_CLUSTERS = ["localnet", "devnet", "testnet", "mainnet-beta"] as const;
export type SolanaCluster = (typeof SUPPORTED_CLUSTERS)[number];

export interface McpServerConfig {
  rpcUrl: string;
  cluster: SolanaCluster;
  idlPath: string;
  coingecko: CoinGeckoConfig;
}

function requireEnv(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();
  if (!value) {
    throw new Error(`Missing ${name} environment variable`);
  }
  return value;
}

function expandHome(path: string): string {
  return path.startsWith("~/") ? resolve(homedir(), path.slice(2)) : resolve(path);
}

/** Default IDL location: the repo's `anchor build` output, same as the keeper CLI. */
export const DEFAULT_IDL_PATH = resolve(__dirname, "../../../../target/idl/intent_vault.json");

/**
 * Reads server config from env and fails on the first missing or invalid value.
 * Required: `SOLANA_RPC_URL`, `SOLANA_CLUSTER`, `COINGECKO_API_KEY`.
 * Optional: `COINGECKO_API_BASE_URL` (attester default), `INTENT_VAULT_IDL_PATH`
 * (defaults to `target/idl/intent_vault.json`; the file must exist).
 */
export function loadMcpServerConfig(env: NodeJS.ProcessEnv = process.env): McpServerConfig {
  const rpcUrl = requireEnv(env, "SOLANA_RPC_URL");
  try {
    new URL(rpcUrl);
  } catch {
    throw new Error("SOLANA_RPC_URL is not a valid URL");
  }

  const cluster = requireEnv(env, "SOLANA_CLUSTER");
  if (!(SUPPORTED_CLUSTERS as readonly string[]).includes(cluster)) {
    throw new Error(`SOLANA_CLUSTER must be one of ${SUPPORTED_CLUSTERS.join(", ")}`);
  }

  const coingecko = loadCoinGeckoConfigFromEnv(env);

  const idlOverride = env.INTENT_VAULT_IDL_PATH?.trim();
  const idlPath = idlOverride ? expandHome(idlOverride) : DEFAULT_IDL_PATH;
  if (!existsSync(idlPath)) {
    throw new Error(
      `Intent vault IDL not found at ${idlPath}. Run \`anchor build\` or set INTENT_VAULT_IDL_PATH.`
    );
  }

  return { rpcUrl, cluster: cluster as SolanaCluster, idlPath, coingecko };
}

/** The RPC host only: provider URLs often carry an API key in the path or query string. */
export function redactRpcUrl(rpcUrl: string): string {
  return new URL(rpcUrl).host;
}
