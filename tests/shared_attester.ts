import { Keypair } from "@solana/web3.js";

/**
 * The attester key every localnet suite signs with. The protocol config is shared across suites
 * and the attester only rotates through the one-hour `propose_attester_v0` / `apply_attester_v0`
 * delay, so all suites use this one key instead of rotating to their own.
 */
export const TEST_ATTESTER = Keypair.generate();
