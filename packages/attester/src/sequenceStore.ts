import { closeSync, fsyncSync, openSync, readFileSync, renameSync, writeSync } from "fs";
import { dirname, resolve } from "path";
import { PublicKey } from "@solana/web3.js";

/** Default store file, relative to the working directory (gitignored). */
export const DEFAULT_ATTESTER_SEQUENCE_STORE = ".attester-sequences.json";

/**
 * Source of the attester's per-intent sequence numbers (`MarketAttestationV1.sequence`).
 *
 * Contract: for each intent pubkey the counter starts at 1 and grows by exactly 1 for every
 * reading the attester signs for that intent, hit or miss. `next` is called once per reading,
 * before signing, and a returned value is never returned again, so the attester never signs two
 * readings with the same (intent, sequence).
 */
export interface AttesterSequenceSource {
  next(intent: PublicKey): bigint;
}

/**
 * JSON file store: `{ "<intent base58>": "<last signed sequence>" }`. Each `next` reads the file,
 * increments the intent's counter, and writes the whole file atomically (temp file, fsync, rename)
 * before returning, so a crash after `next` returns can skip a number but never reuse one.
 * One process at a time: two attesters sharing a file could reuse a sequence.
 */
export class FileSequenceStore implements AttesterSequenceSource {
  readonly path: string;

  constructor(path: string) {
    this.path = resolve(path);
  }

  /** The last sequence signed for `intent`, or 0n if none. */
  current(intent: PublicKey): bigint {
    const value = this.read()[intent.toBase58()];
    return value === undefined ? 0n : BigInt(value);
  }

  next(intent: PublicKey): bigint {
    const counters = this.read();
    const key = intent.toBase58();
    const previous = counters[key] === undefined ? 0n : BigInt(counters[key]);
    const next = previous + 1n;
    if (next > 0xffff_ffff_ffff_ffffn) {
      throw new Error(`Attester sequence for ${key} would overflow u64`);
    }
    counters[key] = next.toString();
    this.writeAtomically(counters);
    return next;
  }

  private read(): Record<string, string> {
    let raw: string;
    try {
      raw = readFileSync(this.path, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        return {};
      }
      throw err;
    }
    // Fail closed: a corrupt store could make the attester reuse a sequence.
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error(`Attester sequence store ${this.path} is not a JSON object`);
    }
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value !== "string" || !/^[0-9]+$/.test(value)) {
        throw new Error(`Attester sequence store ${this.path} has an invalid value for ${key}`);
      }
    }
    return parsed as Record<string, string>;
  }

  private writeAtomically(counters: Record<string, string>): void {
    const tmpPath = resolve(dirname(this.path), `.${process.pid}.${Date.now()}.attester-sequences.tmp`);
    const fd = openSync(tmpPath, "w", 0o600);
    try {
      writeSync(fd, JSON.stringify(counters, null, 2));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmpPath, this.path);
  }
}

/** Store at `ATTESTER_SEQUENCE_STORE`, or `.attester-sequences.json` in the working directory. */
export function loadSequenceStoreFromEnv(): FileSequenceStore {
  const configured = process.env.ATTESTER_SEQUENCE_STORE?.trim();
  return new FileSequenceStore(configured ? configured : DEFAULT_ATTESTER_SEQUENCE_STORE);
}
