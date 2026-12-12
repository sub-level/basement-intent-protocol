import { expect } from "chai";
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
    // Atomic write: only the store file remains (the temp file was renamed over it).
    expect(readdirSync(dir)).to.deep.equal(["seq.json"]);
  });

  it("persists across instances (a restarted attester never reuses a number)", () => {
    const path = join(freshDir(), "seq.json");
    const intent = Keypair.generate().publicKey;
    expect(new FileSequenceStore(path).next(intent)).to.equal(1n);
    expect(new FileSequenceStore(path).next(intent)).to.equal(2n);
    expect(new FileSequenceStore(path).current(intent)).to.equal(2n);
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
});
