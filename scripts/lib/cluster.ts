/**
 * Which cluster an RPC really serves, by genesis hash (never by the URL's text: a proxy or a
 * custom RPC host name says nothing about the chain behind it).
 */
import { Connection } from "@solana/web3.js";

export const GENESIS_HASH = {
  "mainnet-beta": "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
  devnet: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
} as const;

export type ClusterName = keyof typeof GENESIS_HASH;

/** Throws unless the RPC's genesis hash is `expected`'s. Returns the hash. */
export async function assertCluster(connection: Connection, expected: ClusterName): Promise<string> {
  const genesis = await connection.getGenesisHash();
  if (genesis !== GENESIS_HASH[expected]) {
    const actual =
      (Object.keys(GENESIS_HASH) as ClusterName[]).find((c) => GENESIS_HASH[c] === genesis) ?? "unknown";
    throw new Error(
      `RPC genesis hash ${genesis} is ${actual}, expected ${expected} (${GENESIS_HASH[expected]}); refusing to run`
    );
  }
  return genesis;
}
