import {
  closeSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeSync,
} from "fs";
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
 * increments the intent's counter, and writes the whole file durably (temp file, fsync, rename,
 * fsync of the directory) before returning, so a crash after `next` returns can skip a number but
 * never reuse one.
 *
 * One process per store: the first read takes `<path>.lock` (created exclusively, holding the
 * pid). A lock held by a live process is refused; one left by a dead process is replaced; a lock
 * without a pid is refused (it may be mid-write by another process). Call `lock()` at startup to
 * refuse to start early, and `close()` on shutdown.
 */
export class FileSequenceStore implements AttesterSequenceSource {
  readonly path: string;
  readonly lockPath: string;
  private locked = false;

  constructor(path: string) {
    this.path = resolve(path);
    this.lockPath = `${this.path}.lock`;
  }

  /** Takes the store's lock for this process (idempotent). Throws if another live process holds it. */
  lock(): void {
    if (this.locked) {
      return;
    }
    // Two attempts: the second follows the removal of a stale lock.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const fd = openSync(this.lockPath, "wx", 0o600);
        try {
          writeSync(fd, String(process.pid));
          fsyncSync(fd);
        } finally {
          closeSync(fd);
        }
        this.locked = true;
        lockedStores.add(this);
        return;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EEXIST") {
          throw err;
        }
      }
      const holder = this.readLockPid();
      if (holder === process.pid) {
        this.locked = true;
        return;
      }
      if (isProcessAlive(holder)) {
        throw new Error(`Attester sequence store ${this.path} is locked by live process ${holder}`);
      }
      unlinkSync(this.lockPath);
    }
    throw new Error(`Attester sequence store ${this.path}: could not take ${this.lockPath}`);
  }

  /** Releases the lock if this process holds it. */
  close(): void {
    if (!this.locked) {
      return;
    }
    this.locked = false;
    lockedStores.delete(this);
    try {
      if (this.readLockPid() === process.pid) {
        unlinkSync(this.lockPath);
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        throw err;
      }
    }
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

  private readLockPid(): number {
    const raw = readFileSync(this.lockPath, "utf8").trim();
    if (!/^[1-9][0-9]*$/.test(raw)) {
      throw new Error(
        `Attester sequence store lock ${this.lockPath} does not hold a pid; remove it only if no attester is running`
      );
    }
    return Number(raw);
  }

  private read(): Record<string, string> {
    this.lock();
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
    // The rename is durable only once the directory entry is on disk.
    const dirFd = openSync(dirname(this.path), "r");
    try {
      fsyncSync(dirFd);
    } finally {
      closeSync(dirFd);
    }
  }
}

/** Stores whose lock this process holds; released when the process exits. */
const lockedStores = new Set<FileSequenceStore>();
process.once("exit", () => {
  for (const store of lockedStores) {
    store.close();
  }
});

/** `kill(pid, 0)` probes without signalling: ESRCH means no such process; EPERM means alive. */
function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Store at `ATTESTER_SEQUENCE_STORE`, or `.attester-sequences.json` in the working directory. */
export function loadSequenceStoreFromEnv(): FileSequenceStore {
  const configured = process.env.ATTESTER_SEQUENCE_STORE?.trim();
  return new FileSequenceStore(configured ? configured : DEFAULT_ATTESTER_SEQUENCE_STORE);
}
