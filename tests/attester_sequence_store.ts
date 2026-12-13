import { expect } from "chai";
import { spawnSync } from "child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";
import { Keypair } from "@solana/web3.js";

import {
  DEFAULT_ATTESTER_SEQUENCE_STORE,
  FileSequenceStore,
  loadSequenceStoreFromEnv,
} from "../packages/attester/src";

describe("attester per-intent sequence store", () => {
  const freshDir = () => mkdtempSync(join(tmpdir(), "basement-seq-test-"));

  it("starts each intent at 1, increments by 1 per signed reading, and keeps intents independent", () => {
    const dir = freshDir();
    const path = join(dir, "seq.json");
    const store = new FileSequenceStore(path);
    const a = Keypair.generate().publicKey;
    const b = Keypair.generate().publicKey;

    expect(store.current(a)).to.equal(0n);
    expect(store.next(a)).to.equal(1n);
    expect(store.next(a)).to.equal(2n);
    expect(store.next(b)).to.equal(1n);
    expect(store.next(a)).to.equal(3n);

    expect(JSON.parse(readFileSync(path, "utf8"))).to.deep.equal({
      [a.toBase58()]: "3",
      [b.toBase58()]: "1",
    });
    // Atomic write: only the store file and this process's lock remain (the temp file was renamed
    // over the store).
    expect(readdirSync(dir).sort()).to.deep.equal(["seq.json", "seq.json.lock"]);
    expect(readFileSync(join(dir, "seq.json.lock"), "utf8")).to.equal(String(process.pid));
    store.close();
    expect(readdirSync(dir)).to.deep.equal(["seq.json"]);
  });

  it("persists across instances (a restarted attester never reuses a number)", () => {
    const path = join(freshDir(), "seq.json");
    const intent = Keypair.generate().publicKey;
    const first = new FileSequenceStore(path);
    expect(first.next(intent)).to.equal(1n);
    first.close();
    const second = new FileSequenceStore(path);
    expect(second.next(intent)).to.equal(2n);
    expect(second.current(intent)).to.equal(2n);
    second.close();
  });

  it("fails closed on a corrupt store instead of restarting at 1", () => {
    const intent = Keypair.generate().publicKey;
    const cases: Array<[string, string]> = [
      ["not json", "Unexpected token"],
      ["[]", "is not a JSON object"],
      [JSON.stringify({ [intent.toBase58()]: 5 }), `has an invalid value for ${intent.toBase58()}`],
      [JSON.stringify({ [intent.toBase58()]: "-1" }), `has an invalid value for ${intent.toBase58()}`],
    ];
    for (const [content, message] of cases) {
      const path = join(freshDir(), "seq.json");
      writeFileSync(path, content);
      const store = new FileSequenceStore(path);
      expect(() => store.next(intent)).to.throw(message);
      expect(readFileSync(path, "utf8")).to.equal(content);
    }
  });

  it("reads ATTESTER_SEQUENCE_STORE, defaulting to .attester-sequences.json in the working directory", () => {
    const saved = process.env.ATTESTER_SEQUENCE_STORE;
    try {
      delete process.env.ATTESTER_SEQUENCE_STORE;
      expect(DEFAULT_ATTESTER_SEQUENCE_STORE).to.equal(".attester-sequences.json");
      expect(loadSequenceStoreFromEnv().path).to.equal(resolve(process.cwd(), ".attester-sequences.json"));
      const path = join(freshDir(), "custom.json");
      process.env.ATTESTER_SEQUENCE_STORE = path;
      const store = loadSequenceStoreFromEnv();
      expect(store.path).to.equal(path);
      expect(existsSync(path)).to.equal(false); // nothing is written until a reading is signed
    } finally {
      if (saved === undefined) delete process.env.ATTESTER_SEQUENCE_STORE;
      else process.env.ATTESTER_SEQUENCE_STORE = saved;
    }
  });

  describe("one process per store (lock file)", () => {
    const deadPid = (): number => {
      const child = spawnSync(process.execPath, ["-e", ""]);
      expect(child.status).to.equal(0);
      return child.pid!;
    };

    it("refuses a store whose lock is held by another live process, and touches nothing", () => {
      const dir = freshDir();
      const path = join(dir, "seq.json");
      writeFileSync(path, JSON.stringify({}));
      // The parent of this test process is alive for the whole test.
      writeFileSync(`${path}.lock`, String(process.ppid));
      const store = new FileSequenceStore(path);
      const intent = Keypair.generate().publicKey;
      expect(() => store.lock()).to.throw(
        `Attester sequence store ${path} is locked by live process ${process.ppid}`
      );
      expect(() => store.next(intent)).to.throw(`is locked by live process ${process.ppid}`);
      expect(readFileSync(path, "utf8")).to.equal("{}");
      expect(readFileSync(`${path}.lock`, "utf8")).to.equal(String(process.ppid));
    });

    it("replaces a stale lock left by a dead process", () => {
      const path = join(freshDir(), "seq.json");
      const pid = deadPid();
      writeFileSync(`${path}.lock`, String(pid));
      const store = new FileSequenceStore(path);
      expect(store.next(Keypair.generate().publicKey)).to.equal(1n);
      expect(readFileSync(`${path}.lock`, "utf8")).to.equal(String(process.pid));
      store.close();
      expect(existsSync(`${path}.lock`)).to.equal(false);
    });

    it("fails closed on an unreadable lock instead of guessing it is stale", () => {
      const path = join(freshDir(), "seq.json");
      writeFileSync(`${path}.lock`, "not-a-pid");
      expect(() => new FileSequenceStore(path).lock()).to.throw(
        `Attester sequence store lock ${path}.lock does not hold a pid; remove it only if no attester is running`
      );
      expect(readFileSync(`${path}.lock`, "utf8")).to.equal("not-a-pid");
    });

    it("lock() takes the lock at startup, is idempotent, and close() only removes this process's lock", () => {
      const path = join(freshDir(), "seq.json");
      const store = new FileSequenceStore(path);
      store.lock();
      store.lock();
      expect(readFileSync(`${path}.lock`, "utf8")).to.equal(String(process.pid));
      expect(existsSync(path)).to.equal(false); // locking writes no counters
      // Another process took over the lock (e.g. after an operator removed it): close leaves it.
      writeFileSync(`${path}.lock`, String(process.ppid));
      store.close();
      expect(readFileSync(`${path}.lock`, "utf8")).to.equal(String(process.ppid));
    });
  });
});
