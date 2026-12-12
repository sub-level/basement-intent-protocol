import * as anchor from "@coral-xyz/anchor";
import { BN, Program } from "@coral-xyz/anchor";
import {
  createAssociatedTokenAccount,
  createInitializeMint2Instruction,
  createInitializePermanentDelegateInstruction,
  createInitializeTransferFeeConfigInstruction,
  createInitializeTransferHookInstruction,
  createMint,
  ExtensionType,
  getAccount,
  getMintLen,
  mintTo,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import {
  Keypair,
  PublicKey,
  SystemProgram,
  SYSVAR_INSTRUCTIONS_PUBKEY,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import { expect } from "chai";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

import { IntentVault } from "../target/types/intent_vault";
import { FileSequenceStore } from "../packages/attester/src";
import type { CoinGeckoAttesterClient, MarketSnapshot } from "../packages/attester/src";
import { evaluateAndStepIntent } from "../packages/keeper/src";
import {
  buildEd25519AttestationIx,
  deriveEscrowPda,
  deriveIntentPda,
  derivePendingAuthorityPda,
  deriveProtocolConfigPda,
  hashAssetId,
  MarketAttestationInput,
  parseAssetId,
} from "../packages/sdk/src";

async function expectFailure(
  promise: Promise<unknown>,
  expectedSubstr?: string
): Promise<void> {
  let succeeded = false;
  try {
    await promise;
    succeeded = true;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    if (expectedSubstr) {
      expect(message).to.include(expectedSubstr);
    }
  }
  // Outside the try: the "succeeded" failure must not be caught and matched against the substring.
  if (succeeded) {
    expect.fail(
      `Expected failure${expectedSubstr ? ` containing ${expectedSubstr}` : ""}, but transaction succeeded`
    );
  }
}

describe("intent_vault — adversarial security test suite", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);

  const program = anchor.workspace.IntentVault as Program<IntentVault>;
  const authority = (provider.wallet as anchor.Wallet).payer;

  const attacker = Keypair.generate();
  const secAttester = Keypair.generate();
  const destinationOwner = Keypair.generate();
  const treasuryOwner = Keypair.generate();
  const keeper = Keypair.generate();

  let mint: PublicKey;
  let ownerAta: PublicKey;
  let attackerAta: PublicKey;
  let destAta: PublicKey;
  let treasuryAta: PublicKey;
  let keeperAta: PublicKey;
  let protocolConfigPda: PublicKey;

  /** The attester's per-intent counter, persisted like the production attester's store. */
  const sequenceStore = new FileSequenceStore(
    join(mkdtempSync(join(tmpdir(), "basement-seq-")), "attester-sequences.json")
  );

  /** A reading before the attester assigns its sequence; `sourceUpdatedAt` defaults to `timestamp`. */
  type Reading = Omit<MarketAttestationInput, "sequence" | "sourceUpdatedAt"> &
    Partial<Pick<MarketAttestationInput, "sequence" | "sourceUpdatedAt">>;

  async function clusterNow(): Promise<number> {
    const slot = await provider.connection.getSlot();
    const blockTime = await provider.connection.getBlockTime(slot);
    return blockTime ?? Math.floor(Date.now() / 1000);
  }

  /** Cluster `Clock::unix_timestamp` of the slot that confirmed `signature` (its block time). */
  async function blockTimeOf(signature: string): Promise<number> {
    for (let attempt = 0; attempt < 20; attempt++) {
      const tx = await provider.connection.getTransaction(signature, {
        commitment: "confirmed",
        maxSupportedTransactionVersion: 0,
      });
      if (tx?.blockTime != null) {
        return tx.blockTime;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error(`Block time for ${signature} not found at confirmed commitment`);
  }

  /** Polls until the cluster clock is strictly past `ts`. */
  async function waitForClusterAfter(ts: number): Promise<void> {
    for (let attempt = 0; attempt < 40; attempt++) {
      if ((await clusterNow()) > ts) {
        return;
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error(`Cluster clock did not pass ${ts}`);
  }

  interface ParsedEvent {
    name: string;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    data: any;
  }

  /** Reads the confirmed transaction logs and decodes every `emit!` event with the IDL coder. */
  async function eventsOf(signature: string): Promise<ParsedEvent[]> {
    for (let attempt = 0; attempt < 20; attempt++) {
      const tx = await provider.connection.getTransaction(signature, {
        commitment: "confirmed",
        maxSupportedTransactionVersion: 0,
      });
      if (tx?.meta?.logMessages) {
        const parser = new anchor.EventParser(program.programId, program.coder);
        return Array.from(parser.parseLogs(tx.meta.logMessages));
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error(`Transaction ${signature} not found at confirmed commitment`);
  }

  /** Completes a reading the way the attester does: the intent's next sequence, unless given. */
  function attest(intent: PublicKey, reading: Reading): MarketAttestationInput {
    return {
      ...reading,
      sequence: reading.sequence ?? new BN(sequenceStore.next(intent).toString()),
      sourceUpdatedAt: reading.sourceUpdatedAt ?? reading.timestamp,
    };
  }

  /** Signs `reading` for `intent` with the configured attester and records it in one transaction. */
  async function recordTick(
    intent: PublicKey,
    assetHash: Buffer,
    reading: Reading
  ): Promise<string> {
    const att = attest(intent, reading);
    const tickIx = await program.methods
      .recordTickV1(att)
      .accounts({
        keeper: keeper.publicKey,
        intent,
        instructionsSysvar: SYSVAR_INSTRUCTIONS_PUBKEY,
      })
      .instruction();
    return provider.sendAndConfirm(
      new Transaction().add(
        buildEd25519AttestationIx(secAttester, program.programId, intent, assetHash, att),
        tickIx
      ),
      [keeper]
    );
  }

  before(async () => {
    for (const kp of [attacker, keeper]) {
      const sig = await provider.connection.requestAirdrop(
        kp.publicKey,
        2 * anchor.web3.LAMPORTS_PER_SOL
      );
      await provider.connection.confirmTransaction(sig);
    }

    [protocolConfigPda] = deriveProtocolConfigPda(program.programId);

    // Ensure protocol config exists (reuses initialized config from intent_vault.ts if present)
    const existing = await provider.connection.getAccountInfo(protocolConfigPda);
    if (!existing) {
      await program.methods
        .initializeProtocolV0({
          treasuryTokenOwner: treasuryOwner.publicKey,
          attester: secAttester.publicKey,
          protocolFeeBps: 25,
          keeperFeeBps: 10,
          maxAttestationAgeSecs: new BN(30),
        })
        .accounts({
          authority: authority.publicKey,
          programData: PublicKey.findProgramAddressSync(
            [program.programId.toBuffer()],
            new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111")
          )[0],
        })
        .rpc();
    } else {
      await program.methods
        .updateProtocolV0({
          treasuryTokenOwner: treasuryOwner.publicKey,
          attester: secAttester.publicKey,
          protocolFeeBps: null,
          keeperFeeBps: null,
          maxAttestationAgeSecs: null,
          paused: false,
        })
        .accounts({ authority: authority.publicKey })
        .rpc();
    }

    mint = await createMint(
      provider.connection,
      authority,
      authority.publicKey,
      null,
      6
    );
    ownerAta = await createAssociatedTokenAccount(
      provider.connection,
      authority,
      mint,
      authority.publicKey
    );
    attackerAta = await createAssociatedTokenAccount(
      provider.connection,
      authority,
      mint,
      attacker.publicKey
    );
    destAta = await createAssociatedTokenAccount(
      provider.connection,
      authority,
      mint,
      destinationOwner.publicKey
    );
    treasuryAta = await createAssociatedTokenAccount(
      provider.connection,
      authority,
      mint,
      treasuryOwner.publicKey
    );
    keeperAta = await createAssociatedTokenAccount(
      provider.connection,
      authority,
      mint,
      keeper.publicKey
    );

    await mintTo(
      provider.connection,
      authority,
      mint,
      ownerAta,
      authority,
      500_000_000
    );
  });

  it("blocks non-authority from rotating attester or pausing protocol, and blocks zero pubkeys", async () => {
    await expectFailure(
      program.methods
        .updateProtocolV0({
          treasuryTokenOwner: null,
          attester: attacker.publicKey,
          protocolFeeBps: null,
          keeperFeeBps: null,
          maxAttestationAgeSecs: null,
          paused: true,
        })
        .accounts({ authority: attacker.publicKey })
        .signers([attacker])
        .rpc()
    );

    await expectFailure(
      program.methods
        .updateProtocolV0({
          treasuryTokenOwner: null,
          attester: PublicKey.default,
          protocolFeeBps: null,
          keeperFeeBps: null,
          maxAttestationAgeSecs: null,
          paused: null,
        })
        .accounts({ authority: authority.publicKey })
        .rpc(),
      "InvalidPubkey"
    );
  });

  it("blocks cross-intent Ed25519 signature replay, dust griefing, account substitution, and unauthorized revoke", async () => {
    const now = await clusterNow();
    // JUP mint.
    const secAssetId = "sol:JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
    const assetHash = hashAssetId(secAssetId);
    const idA = new BN(101);
    const idB = new BN(102);
    const [intentA] = deriveIntentPda(authority.publicKey, idA, program.programId);
    const [intentB] = deriveIntentPda(authority.publicKey, idB, program.programId);

    let latestCreatedAt = 0;
    for (const id of [idA, idB]) {
      const createSig = await program.methods
        .createIntentV0({
          intentId: id,
          destinationOwner: destinationOwner.publicKey,
          assetId: secAssetId,
          triggerCondition: { priceAtOrBelow: {} },
          targetPriceE8: new BN("10000000000"), // $100
          minPoolLiquidityUsdE2: new BN(10_000_000),
          maxTop10HolderBps: 5000,
          rejectMintAuthority: true,
          rejectFreezeAuthority: true,
          minSpendAmount: new BN(50_000_000), // 50 USDC anti-grief floor
          maxSpendAmount: new BN(100_000_000), // 100 USDC ceiling
          requiredConfirmations: 1,
          confirmationCooldownSecs: new BN(1),
          expiresAt: new BN(now + 3600),
        })
        .accounts({
          owner: authority.publicKey,
          escrowMint: mint,
          ownerTokenAccount: ownerAta,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .rpc();
      latestCreatedAt = Math.max(latestCreatedAt, await blockTimeOf(createSig));
    }

    // 1. Cross-intent replay: sign valid attestation for Intent A, try submitting to Intent B
    const att: MarketAttestationInput = {
      priceE8: new BN("9500000000"),
      poolLiquidityUsdE2: new BN(50_000_000),
      top10HolderBps: 1500,
      securityFlags: 0,
      // Strictly after both intents' creation (their replay floor).
      timestamp: new BN(Math.max(await clusterNow(), latestCreatedAt + 1)),
      sequence: new BN(1),
      sourceUpdatedAt: new BN(latestCreatedAt),
    };
    const edIxForA = buildEd25519AttestationIx(
      secAttester,
      program.programId,
      intentA,
      assetHash,
      att
    );
    const tickOnBIx = await program.methods
      .recordTickV1(att)
      .accounts({
        keeper: keeper.publicKey,
        intent: intentB,
        instructionsSysvar: SYSVAR_INSTRUCTIONS_PUBKEY,
      })
      .instruction();

    await expectFailure(
      provider.sendAndConfirm(new Transaction().add(edIxForA, tickOnBIx), [keeper]),
      "AttestationPayloadMismatch"
    );

    // Record valid tick on Intent A so we can test execution attacks
    const tickOnAIx = await program.methods
      .recordTickV1(att)
      .accounts({
        keeper: keeper.publicKey,
        intent: intentA,
        instructionsSysvar: SYSVAR_INSTRUCTIONS_PUBKEY,
      })
      .instruction();
    await provider.sendAndConfirm(new Transaction().add(edIxForA, tickOnAIx), [keeper]);

    // 2. Dust-griefing attack: keeper tries spendAmount = 1 (below 50 USDC floor)
    await expectFailure(
      program.methods
        .executeIntentV0({ spendAmount: new BN(1) })
        .accounts({
          keeper: keeper.publicKey,
          owner: authority.publicKey,
          intent: intentA,
          escrowMint: mint,
          destinationTokenAccount: destAta,
          ownerTokenAccount: ownerAta,
          treasuryTokenAccount: treasuryAta,
          keeperTokenAccount: keeperAta,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .signers([keeper])
        .rpc(),
      "BelowMinSpend"
    );

    // 3. Destination substitution attack: attacker swaps destinationTokenAccount for attackerAta
    await expectFailure(
      program.methods
        .executeIntentV0({ spendAmount: new BN(80_000_000) })
        .accounts({
          keeper: keeper.publicKey,
          owner: authority.publicKey,
          intent: intentA,
          escrowMint: mint,
          destinationTokenAccount: attackerAta,
          ownerTokenAccount: ownerAta,
          treasuryTokenAccount: treasuryAta,
          keeperTokenAccount: keeperAta,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .signers([keeper])
        .rpc()
    );

    // 4. Treasury substitution attack: attacker swaps treasuryTokenAccount for attackerAta
    await expectFailure(
      program.methods
        .executeIntentV0({ spendAmount: new BN(80_000_000) })
        .accounts({
          keeper: keeper.publicKey,
          owner: authority.publicKey,
          intent: intentA,
          escrowMint: mint,
          destinationTokenAccount: destAta,
          ownerTokenAccount: ownerAta,
          treasuryTokenAccount: attackerAta,
          keeperTokenAccount: keeperAta,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .signers([keeper])
        .rpc()
    );

    // 5. Unauthorized revoke: attacker tries to revoke owner's Intent B
    await expectFailure(
      program.methods
        .revokeIntentV0()
        .accounts({
          owner: attacker.publicKey,
          intent: intentB,
          escrowMint: mint,
          ownerTokenAccount: attackerAta,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .signers([attacker])
        .rpc()
    );

    // 6. Pause kill-switch: pause blocks new intents/ticks, but owner can STILL revoke & recover funds
    await program.methods
      .updateProtocolV0({
        treasuryTokenOwner: null,
        attester: null,
        protocolFeeBps: null,
        keeperFeeBps: null,
        maxAttestationAgeSecs: null,
        paused: true,
      })
      .accounts({ authority: authority.publicKey })
      .rpc();

    await expectFailure(
      program.methods
        .executeIntentV0({ spendAmount: new BN(80_000_000) })
        .accounts({
          keeper: keeper.publicKey,
          owner: authority.publicKey,
          intent: intentA,
          escrowMint: mint,
          destinationTokenAccount: destAta,
          ownerTokenAccount: ownerAta,
          treasuryTokenAccount: treasuryAta,
          keeperTokenAccount: keeperAta,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .signers([keeper])
        .rpc(),
      "ProtocolPaused"
    );

    // Owner rescue succeeds even while paused
    const ownerBefore = (await getAccount(provider.connection, ownerAta)).amount;
    await program.methods
      .revokeIntentV0()
      .accounts({
        owner: authority.publicKey,
        intent: intentB,
        escrowMint: mint,
        ownerTokenAccount: ownerAta,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .rpc();
    const ownerAfter = (await getAccount(provider.connection, ownerAta)).amount;
    expect((ownerAfter - ownerBefore).toString()).to.equal("100000000");

    // Unpause for cleanliness
    await program.methods
      .updateProtocolV0({
        treasuryTokenOwner: null,
        attester: null,
        protocolFeeBps: null,
        keeperFeeBps: null,
        maxAttestationAgeSecs: null,
        paused: false,
      })
      .accounts({ authority: authority.publicKey })
      .rpc();
  });
  it("rejects attestations not newer than intent creation, including a fresh one signed for a closed intent re-created at the same PDA", async () => {
    // JUP mint.
    const assetId = "sol:JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
    const assetHash = hashAssetId(assetId);
    const intentId = new BN(301);
    const [intentPda] = deriveIntentPda(authority.publicKey, intentId, program.programId);
    const [escrowPda] = deriveEscrowPda(intentPda, program.programId);
    const config = await program.account.protocolConfigV0.fetch(protocolConfigPda);
    const maxAgeSecs = Number(config.maxAttestationAgeSecs.toString());

    const create = async (): Promise<string> =>
      program.methods
        .createIntentV0({
          intentId,
          destinationOwner: destinationOwner.publicKey,
          assetId,
          triggerCondition: { priceAtOrBelow: {} },
          targetPriceE8: new BN("10000000000"), // $100
          minPoolLiquidityUsdE2: new BN(10_000_000),
          maxTop10HolderBps: 5000,
          rejectMintAuthority: true,
          rejectFreezeAuthority: true,
          minSpendAmount: new BN(1_000_000),
          maxSpendAmount: new BN(1_000_000),
          requiredConfirmations: 1,
          confirmationCooldownSecs: new BN(0),
          expiresAt: new BN((await clusterNow()) + 3600),
        })
        .accounts({
          owner: authority.publicKey,
          escrowMint: mint,
          ownerTokenAccount: ownerAta,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .rpc();
    const revoke = () =>
      program.methods
        .revokeIntentV0()
        .accounts({
          owner: authority.publicKey,
          intent: intentPda,
          escrowMint: mint,
          ownerTokenAccount: ownerAta,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .rpc();
    // The attester's counter is per intent pubkey, so it keeps counting across re-creation.
    const attestationAt = (ts: number, sequence: number): MarketAttestationInput => ({
      priceE8: new BN("9500000000"), // $95 <= $100 target
      poolLiquidityUsdE2: new BN(50_000_000),
      top10HolderBps: 1500,
      securityFlags: 0,
      timestamp: new BN(ts),
      sequence: new BN(sequence),
      sourceUpdatedAt: new BN(ts),
    });
    const signFor = (att: MarketAttestationInput) =>
      buildEd25519AttestationIx(secAttester, program.programId, intentPda, assetHash, att);
    const tickTx = async (
      att: MarketAttestationInput,
      edIx = signFor(att)
    ): Promise<Transaction> =>
      new Transaction().add(
        edIx,
        await program.methods
          .recordTickV1(att)
          .accounts({
            keeper: keeper.publicKey,
            intent: intentPda,
            instructionsSysvar: SYSVAR_INSTRUCTIONS_PUBKEY,
          })
          .instruction()
      );

    // 1. First incarnation: the replay floor is the creation slot's clock time.
    const createdA = await blockTimeOf(await create());
    let intent = await program.account.intentV0.fetch(intentPda);
    expect(intent.lastAttestationTs.toString()).to.equal(createdA.toString());
    expect(intent.confirmations).to.equal(0);

    // An attestation from 1s before creation is fresh (within max age) but predates the intent.
    expect(maxAgeSecs).to.be.greaterThan(1);
    await expectFailure(
      provider.sendAndConfirm(await tickTx(attestationAt(createdA - 1, 1)), [keeper]),
      "ReplayAttestation"
    );
    // An attestation from the creation second itself is not strictly newer.
    await expectFailure(
      provider.sendAndConfirm(await tickTx(attestationAt(createdA, 1)), [keeper]),
      "ReplayAttestation"
    );
    intent = await program.account.intentV0.fetch(intentPda);
    expect(intent.lastAttestationTs.toString()).to.equal(createdA.toString());
    expect(intent.confirmations).to.equal(0);

    // The attester signs a valid attestation 1s after creation; it is accepted on this intent.
    const oldAtt = attestationAt(createdA + 1, 1);
    const oldEdIx = signFor(oldAtt);
    await provider.sendAndConfirm(await tickTx(oldAtt, oldEdIx), [keeper]);
    intent = await program.account.intentV0.fetch(intentPda);
    expect(intent.confirmations).to.equal(1);
    expect(intent.lastAttestationTs.toString()).to.equal(oldAtt.timestamp.toString());

    // 2. Close the intent, then re-create the same PDA (same owner + intent_id) after oldAtt's time.
    await waitForClusterAfter(createdA + 1);
    await revoke();
    expect(await provider.connection.getAccountInfo(intentPda)).to.equal(null);
    expect(await provider.connection.getAccountInfo(escrowPda)).to.equal(null);

    const createdB = await blockTimeOf(await create());
    expect(createdB).to.be.greaterThan(createdA + 1); // polled past oldAtt's timestamp
    intent = await program.account.intentV0.fetch(intentPda);
    expect(intent.lastAttestationTs.toString()).to.equal(createdB.toString());
    expect(intent.confirmations).to.equal(0);
    expect(intent.lastSequence.toString()).to.equal("0");

    // 3. The old signature still binds this program, PDA, and asset hash, and is still fresh
    // (its age is within max_attestation_age_secs), so only the creation floor rejects it.
    const oldAge = (await clusterNow()) - (createdA + 1);
    expect(oldAge).to.be.at.most(maxAgeSecs);
    await expectFailure(
      provider.sendAndConfirm(await tickTx(oldAtt, oldEdIx), [keeper]),
      "ReplayAttestation"
    );
    intent = await program.account.intentV0.fetch(intentPda);
    expect(intent.confirmations).to.equal(0);
    expect(intent.lastAttestationTs.toString()).to.equal(createdB.toString());

    // 4. A new attestation strictly after re-creation is accepted.
    const newAtt = attestationAt(Math.max(await clusterNow(), createdB + 1), 2);
    await provider.sendAndConfirm(await tickTx(newAtt), [keeper]);
    intent = await program.account.intentV0.fetch(intentPda);
    expect(intent.confirmations).to.equal(1);
    expect(intent.lastAttestationTs.toString()).to.equal(newAtt.timestamp.toString());
    expect(intent.lastSequence.toString()).to.equal("2");

    await revoke();
    expect(await provider.connection.getAccountInfo(intentPda)).to.equal(null);
  });

  it("rejects malformed asset ids and non-neutral cg: guards onchain with named errors", async () => {
    const now = await clusterNow();
    let nextId = 200;
    const base = () => ({
      intentId: new BN(nextId++),
      destinationOwner: destinationOwner.publicKey,
      triggerCondition: { priceAtOrBelow: {} },
      targetPriceE8: new BN("16000000000"),
      minPoolLiquidityUsdE2: new BN(0),
      maxTop10HolderBps: 10_000,
      rejectMintAuthority: false,
      rejectFreezeAuthority: false,
      minSpendAmount: new BN(1_000_000),
      maxSpendAmount: new BN(1_000_000),
      requiredConfirmations: 1,
      confirmationCooldownSecs: new BN(0),
      expiresAt: new BN(now + 3600),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const create = (args: any) =>
      program.methods
        .createIntentV0(args)
        .accounts({
          owner: authority.publicKey,
          escrowMint: mint,
          ownerTokenAccount: ownerAta,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .rpc();

    const badIds: Array<{ assetId: string; err: string }> = [
      { assetId: "", err: "EmptyAssetId" },
      { assetId: `cg:${"a".repeat(62)}`, err: "AssetIdTooLong" }, // 65 bytes
      { assetId: "solana:DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", err: "UnsupportedAssetIdPrefix" },
      { assetId: "eth:0xdac17f958d2ee523a2206206994597c13d831ec7", err: "UnsupportedAssetIdPrefix" },
      { assetId: "sol:", err: "InvalidSolanaMintAssetId" },
      { assetId: "sol:not-base58-0OIl", err: "InvalidSolanaMintAssetId" },
      { assetId: "sol:11111111111111111111111111111111", err: "InvalidSolanaMintAssetId" },
      { assetId: "cg:", err: "InvalidCoinGeckoAssetId" },
      { assetId: "cg:Bitcoin", err: "InvalidCoinGeckoAssetId" },
      { assetId: "cg:bit coin", err: "InvalidCoinGeckoAssetId" },
    ];
    for (const c of badIds) {
      // The SDK validator mirrors the program and reports the same error name.
      expect(() => parseAssetId(c.assetId)).to.throw(c.err);
      await expectFailure(create({ ...base(), assetId: c.assetId }), c.err);
    }

    const nonNeutral: Array<Record<string, unknown>> = [
      { minPoolLiquidityUsdE2: new BN(1) },
      { maxTop10HolderBps: 9_999 },
      { rejectMintAuthority: true },
      { rejectFreezeAuthority: true },
    ];
    for (const override of nonNeutral) {
      await expectFailure(
        create({ ...base(), assetId: "cg:nvidia-xstock", ...override }),
        "CoinAssetGuardsNotNeutral"
      );
    }

    // Boundary: exactly 64 bytes is accepted and stored verbatim; then revoke to clean up.
    const maxId = `cg:${"a".repeat(61)}`;
    expect(Buffer.byteLength(maxId)).to.equal(64);
    const args = { ...base(), assetId: maxId };
    await create(args);
    const [maxPda] = deriveIntentPda(authority.publicKey, args.intentId, program.programId);
    const stored = await program.account.intentV0.fetch(maxPda);
    expect(stored.assetId).to.equal(maxId);
    expect(Buffer.from(stored.assetIdHash).toString("hex")).to.equal(
      hashAssetId(maxId).toString("hex")
    );
    await program.methods
      .revokeIntentV0()
      .accounts({
        owner: authority.publicKey,
        intent: maxPda,
        escrowMint: mint,
        ownerTokenAccount: ownerAta,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .rpc();
    const [maxEscrow] = deriveEscrowPda(maxPda, program.programId);
    expect(await provider.connection.getAccountInfo(maxEscrow)).to.equal(null);

    // Failed creations allocated nothing: no intent PDA exists for any rejected id.
    for (let id = 200; id < nextId - 1; id++) {
      const [pda] = deriveIntentPda(authority.publicKey, new BN(id), program.programId);
      expect(await provider.connection.getAccountInfo(pda)).to.equal(null);
    }
  });
  describe("Token-2022 escrow mints", () => {
    const DECIMALS = 6;
    const AMOUNT = 1_000_000; // 1.000000 tokens
    let nextIntentId = 400;

    /** Creates a Token-2022 mint with `extensions` initialized by `extensionIxs` before the mint. */
    async function createToken2022Mint(
      extensions: ExtensionType[],
      extensionIxs: (mint: PublicKey) => TransactionInstruction[]
    ): Promise<PublicKey> {
      const mintKp = Keypair.generate();
      const space = getMintLen(extensions);
      const lamports = await provider.connection.getMinimumBalanceForRentExemption(space);
      await provider.sendAndConfirm(
        new Transaction().add(
          SystemProgram.createAccount({
            fromPubkey: authority.publicKey,
            newAccountPubkey: mintKp.publicKey,
            space,
            lamports,
            programId: TOKEN_2022_PROGRAM_ID,
          }),
          ...extensionIxs(mintKp.publicKey),
          createInitializeMint2Instruction(
            mintKp.publicKey,
            DECIMALS,
            authority.publicKey,
            null,
            TOKEN_2022_PROGRAM_ID
          )
        ),
        [mintKp]
      );
      return mintKp.publicKey;
    }

    /** Owner token account for `t22Mint` holding exactly AMOUNT. */
    async function fundedOwnerAccount(t22Mint: PublicKey): Promise<PublicKey> {
      const ata = await createAssociatedTokenAccount(
        provider.connection,
        authority,
        t22Mint,
        authority.publicKey,
        undefined,
        TOKEN_2022_PROGRAM_ID
      );
      await mintTo(
        provider.connection,
        authority,
        t22Mint,
        ata,
        authority,
        AMOUNT,
        [],
        undefined,
        TOKEN_2022_PROGRAM_ID
      );
      return ata;
    }

    async function createWith(t22Mint: PublicKey, ownerTokenAccount: PublicKey) {
      const intentId = new BN(nextIntentId++);
      const sig = await program.methods
        .createIntentV0({
          intentId,
          destinationOwner: destinationOwner.publicKey,
          assetId: "cg:bitcoin",
          triggerCondition: { priceAtOrBelow: {} },
          targetPriceE8: new BN("5000000000000"), // $50,000.00
          minPoolLiquidityUsdE2: new BN(0),
          maxTop10HolderBps: 10_000,
          rejectMintAuthority: false,
          rejectFreezeAuthority: false,
          minSpendAmount: new BN(AMOUNT),
          maxSpendAmount: new BN(AMOUNT),
          requiredConfirmations: 1,
          confirmationCooldownSecs: new BN(0),
          expiresAt: new BN((await clusterNow()) + 3600),
        })
        .accounts({
          owner: authority.publicKey,
          escrowMint: t22Mint,
          ownerTokenAccount,
          tokenProgram: TOKEN_2022_PROGRAM_ID,
        })
        .rpc();
      const [intent] = deriveIntentPda(authority.publicKey, intentId, program.programId);
      return { sig, intentId, intent };
    }

    it("rejects Token-2022 escrow mints with a transfer fee, transfer hook, or permanent delegate at create", async () => {
      const cases: Array<{
        name: string;
        extension: ExtensionType;
        ix: (mint: PublicKey) => TransactionInstruction;
        err: string;
      }> = [
        {
          name: "transfer fee",
          extension: ExtensionType.TransferFeeConfig,
          ix: (m) =>
            createInitializeTransferFeeConfigInstruction(
              m,
              authority.publicKey,
              authority.publicKey,
              100, // 1.00%
              BigInt(1_000_000),
              TOKEN_2022_PROGRAM_ID
            ),
          err: "MintTransferFeeNotSupported",
        },
        {
          name: "transfer hook",
          extension: ExtensionType.TransferHook,
          ix: (m) =>
            createInitializeTransferHookInstruction(
              m,
              authority.publicKey,
              Keypair.generate().publicKey,
              TOKEN_2022_PROGRAM_ID
            ),
          err: "MintTransferHookNotSupported",
        },
        {
          name: "permanent delegate",
          extension: ExtensionType.PermanentDelegate,
          ix: (m) =>
            createInitializePermanentDelegateInstruction(
              m,
              attacker.publicKey,
              TOKEN_2022_PROGRAM_ID
            ),
          err: "MintPermanentDelegateNotSupported",
        },
      ];

      for (const c of cases) {
        const t22Mint = await createToken2022Mint([c.extension], (m) => [c.ix(m)]);
        const ownerTokenAccount = await fundedOwnerAccount(t22Mint);
        const intentId = new BN(nextIntentId);
        await expectFailure(createWith(t22Mint, ownerTokenAccount), c.err);
        nextIntentId++;
        // Nothing was created and nothing left the owner.
        const [intent] = deriveIntentPda(authority.publicKey, intentId, program.programId);
        const [escrow] = deriveEscrowPda(intent, program.programId);
        expect(await provider.connection.getAccountInfo(intent), c.name).to.equal(null);
        expect(await provider.connection.getAccountInfo(escrow), c.name).to.equal(null);
        const ownerAccount = await getAccount(
          provider.connection,
          ownerTokenAccount,
          undefined,
          TOKEN_2022_PROGRAM_ID
        );
        expect(ownerAccount.amount.toString(), c.name).to.equal(AMOUNT.toString());
      }
    });

    it("escrows and refunds a plain Token-2022 mint end to end (create -> revoke)", async () => {
      const t22Mint = await createToken2022Mint([], () => []);
      const ownerTokenAccount = await fundedOwnerAccount(t22Mint);
      const { intent } = await createWith(t22Mint, ownerTokenAccount);
      const [escrow] = deriveEscrowPda(intent, program.programId);

      const stored = await program.account.intentV0.fetch(intent);
      expect(stored.escrowMint.toBase58()).to.equal(t22Mint.toBase58());
      expect(stored.maxSpendAmount.toString()).to.equal(AMOUNT.toString());
      const escrowInfo = await provider.connection.getAccountInfo(escrow);
      expect(escrowInfo?.owner.toBase58()).to.equal(TOKEN_2022_PROGRAM_ID.toBase58());
      const escrowAccount = await getAccount(
        provider.connection,
        escrow,
        undefined,
        TOKEN_2022_PROGRAM_ID
      );
      expect(escrowAccount.amount.toString()).to.equal(AMOUNT.toString());
      expect(escrowAccount.owner.toBase58()).to.equal(intent.toBase58());
      expect(
        (
          await getAccount(provider.connection, ownerTokenAccount, undefined, TOKEN_2022_PROGRAM_ID)
        ).amount.toString()
      ).to.equal("0");

      await program.methods
        .revokeIntentV0()
        .accounts({
          owner: authority.publicKey,
          intent,
          escrowMint: t22Mint,
          ownerTokenAccount,
          tokenProgram: TOKEN_2022_PROGRAM_ID,
        })
        .rpc();
      expect(await provider.connection.getAccountInfo(intent)).to.equal(null);
      expect(await provider.connection.getAccountInfo(escrow)).to.equal(null);
      expect(
        (
          await getAccount(provider.connection, ownerTokenAccount, undefined, TOKEN_2022_PROGRAM_ID)
        ).amount.toString()
      ).to.equal(AMOUNT.toString());
    });
  });

  describe("confirmation counting", () => {
    // JUP mint: sol: asset with pool/holder guards on.
    const assetId = "sol:JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
    const assetHash = hashAssetId(assetId);
    const hit = (ts: number): Reading => ({
      priceE8: new BN("9500000000"), // $95 <= $100 target
      poolLiquidityUsdE2: new BN(50_000_000), // $500k >= $100k floor
      top10HolderBps: 1500,
      securityFlags: 0,
      timestamp: new BN(ts),
    });

    async function createGuarded(
      intentId: BN,
      requiredConfirmations: number,
      confirmationCooldownSecs: number
    ): Promise<{ intent: PublicKey; createdAt: number }> {
      const sig = await program.methods
        .createIntentV0({
          intentId,
          destinationOwner: destinationOwner.publicKey,
          assetId,
          triggerCondition: { priceAtOrBelow: {} },
          targetPriceE8: new BN("10000000000"), // $100
          minPoolLiquidityUsdE2: new BN(10_000_000), // $100k
          maxTop10HolderBps: 5000,
          rejectMintAuthority: true,
          rejectFreezeAuthority: true,
          minSpendAmount: new BN(1_000_000),
          maxSpendAmount: new BN(1_000_000),
          requiredConfirmations,
          confirmationCooldownSecs: new BN(confirmationCooldownSecs),
          expiresAt: new BN((await clusterNow()) + 3600),
        })
        .accounts({
          owner: authority.publicKey,
          escrowMint: mint,
          ownerTokenAccount: ownerAta,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .rpc();
      const [intent] = deriveIntentPda(authority.publicKey, intentId, program.programId);
      return { intent, createdAt: await blockTimeOf(sig) };
    }

    const revoke = (intent: PublicKey) =>
      program.methods
        .revokeIntentV0()
        .accounts({
          owner: authority.publicKey,
          intent,
          escrowMint: mint,
          ownerTokenAccount: ownerAta,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .rpc();

    const execute = (intent: PublicKey) =>
      program.methods
        .executeIntentV0({ spendAmount: new BN(1_000_000) })
        .accounts({
          keeper: keeper.publicKey,
          owner: authority.publicKey,
          intent,
          escrowMint: mint,
          destinationTokenAccount: destAta,
          ownerTokenAccount: ownerAta,
          treasuryTokenAccount: treasuryAta,
          keeperTokenAccount: keeperAta,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .signers([keeper])
        .rpc();

    it("a signed miss between two hits resets confirmations (hit, miss, hit with required=2 ends at 1), and a guard-failing tick resets too", async () => {
      const { intent, createdAt } = await createGuarded(new BN(501), 2, 10);
      const t = Math.max(await clusterNow(), createdAt + 1);

      // Hit 1.
      await recordTick(intent, assetHash, hit(t));
      let stored = await program.account.intentV0.fetch(intent);
      expect(stored.confirmations).to.equal(1);

      // Miss: $105 > $100 target. Accepted (no cooldown applies to a miss) and resets to 0.
      const missAtt = { ...hit(t + 1), priceE8: new BN("10500000000") };
      const missSig = await recordTick(intent, assetHash, missAtt);
      stored = await program.account.intentV0.fetch(intent);
      expect(stored.confirmations).to.equal(0);
      expect(stored.lastAttestationTs.toString()).to.equal((t + 1).toString());
      expect(stored.lastAttestedPriceE8.toString()).to.equal("10500000000");
      const missEvents = await eventsOf(missSig);
      expect(missEvents.length).to.equal(1);
      expect(missEvents[0].name).to.equal("intentTickMissedV0");
      expect(missEvents[0].data.reason).to.deep.equal({ triggerConditionNotMet: {} });
      expect(missEvents[0].data.previousConfirmations).to.equal(1);

      // Hit 2 starts a new run at 1 (no cooldown: the count was 0).
      await recordTick(intent, assetHash, hit(t + 2));
      stored = await program.account.intentV0.fetch(intent);
      expect(stored.confirmations).to.equal(1);
      expect(stored.lastAttestationTs.toString()).to.equal((t + 2).toString());

      await expectFailure(execute(intent), "InsufficientConfirmations");

      // A tick that meets the price but fails the liquidity guard ($50k < $100k) also resets.
      const guardSig = await recordTick(intent, assetHash, {
        ...hit(t + 3),
        poolLiquidityUsdE2: new BN(5_000_000),
      });
      stored = await program.account.intentV0.fetch(intent);
      expect(stored.confirmations).to.equal(0);
      expect(stored.lastAttestationTs.toString()).to.equal((t + 3).toString());
      const guardEvents = await eventsOf(guardSig);
      expect(guardEvents[0].name).to.equal("intentTickMissedV0");
      expect(guardEvents[0].data.reason).to.deep.equal({ insufficientPoolLiquidity: {} });
      expect(guardEvents[0].data.previousConfirmations).to.equal(1);

      // A hit, then a tick with the freeze authority active, also resets.
      await recordTick(intent, assetHash, hit(t + 4));
      expect((await program.account.intentV0.fetch(intent)).confirmations).to.equal(1);
      const flagSig = await recordTick(intent, assetHash, {
        ...hit(t + 5),
        securityFlags: 0b10, // FLAG_FREEZE_AUTHORITY_ACTIVE
      });
      expect((await program.account.intentV0.fetch(intent)).confirmations).to.equal(0);
      expect((await eventsOf(flagSig))[0].data.reason).to.deep.equal({
        freezeAuthorityActive: {},
      });

      await revoke(intent);
      expect(await provider.connection.getAccountInfo(intent)).to.equal(null);
    });

    it("keeper submits a signed miss to reset confirmations > 0, and skips a miss when confirmations == 0", async () => {
      const { intent, createdAt } = await createGuarded(new BN(503), 2, 10);
      const t = Math.max(await clusterNow(), createdAt + 1);
      await recordTick(intent, assetHash, hit(t));
      expect((await program.account.intentV0.fetch(intent)).confirmations).to.equal(1);

      // CoinGecko is the only stub: it reports $105 against the $100 at-or-below target.
      let observedAtSecs = t + 1;
      const missSnapshot = (): MarketSnapshot => ({
        assetId,
        symbol: "JUP",
        name: "Jupiter",
        priceUsd: 105,
        priceE8: new BN("10500000000"),
        poolLiquidityUsd: 500_000,
        poolLiquidityUsdE2: new BN(50_000_000),
        volume24hUsd: 0,
        top10HolderBps: 1500,
        mintAuthorityActive: false,
        freezeAuthorityActive: false,
        securityFlags: 0,
        gtScore: null,
        observedAtSecs,
        sourceUpdatedAtSecs: observedAtSecs,
        sourceUpdatedAtIsFetchTime: true,
        source: "coingecko_onchain_solana",
      });
      const coingecko = {
        fetchSnapshotByAssetId: async (id: string) => {
          expect(id).to.equal(assetId);
          return missSnapshot();
        },
      } as unknown as CoinGeckoAttesterClient;
      const ctx = {
        provider,
        program,
        coingecko,
        attesterKeypair: secAttester,
        sequenceStore,
        keeperKeypair: keeper,
        intentPubkey: intent,
      };

      // confirmations == 1: the keeper records the miss (within the cooldown) and resets to 0.
      const reset = await evaluateAndStepIntent(ctx);
      expect(reset.action).to.equal("miss_recorded");
      expect(reset.reason).to.equal(
        "TriggerConditionNotMet at $105; reset 1/2 confirmations to 0"
      );
      let stored = await program.account.intentV0.fetch(intent);
      expect(stored.confirmations).to.equal(0);
      expect(stored.lastAttestationTs.toString()).to.equal((t + 1).toString());
      // The keeper took the attester's next sequence for this intent (the hit above used 1).
      expect(stored.lastSequence.toString()).to.equal("2");
      expect(sequenceStore.current(intent)).to.equal(2n);
      const events = await eventsOf(reset.txSignature!);
      expect(events[0].name).to.equal("intentTickMissedV0");
      expect(events[0].data.previousConfirmations).to.equal(1);
      expect(events[0].data.sequence.toString()).to.equal("2");

      // confirmations == 0: another miss sends nothing.
      observedAtSecs = t + 2;
      const skipped = await evaluateAndStepIntent(ctx);
      expect(skipped.action).to.equal("skipped");
      expect(skipped.txSignature).to.equal(undefined);
      expect(skipped.reason).to.equal(
        "TriggerConditionNotMet at $105; no confirmations to reset"
      );
      stored = await program.account.intentV0.fetch(intent);
      expect(stored.confirmations).to.equal(0);
      expect(stored.lastAttestationTs.toString()).to.equal((t + 1).toString());
      // A skipped miss is never signed, so it consumes no sequence.
      expect(sequenceStore.current(intent)).to.equal(2n);

      await revoke(intent);
    });

    it("a withheld signed miss leaves a sequence gap: hit(1), [miss 2 withheld], hit(3) restarts at 1 without the cooldown, so execute fails; replays are StaleSequence", async () => {
      const { intent, createdAt } = await createGuarded(new BN(504), 2, 10);
      const t = Math.max(await clusterNow(), createdAt + 1);

      await recordTick(intent, assetHash, hit(t));
      let stored = await program.account.intentV0.fetch(intent);
      expect(stored.confirmations).to.equal(1);
      expect(stored.lastSequence.toString()).to.equal("1");

      // The attester signs a miss ($105) with sequence 2; the keeper withholds it.
      const withheldMiss = attest(intent, { ...hit(t + 1), priceE8: new BN("10500000000") });
      expect(withheldMiss.sequence.toString()).to.equal("2");

      // Hit 3, only 1 s after hit 1 (inside the 10 s cooldown): a restart, so no cooldown error.
      const hit3Sig = await recordTick(intent, assetHash, hit(t + 2));
      stored = await program.account.intentV0.fetch(intent);
      expect(stored.confirmations).to.equal(1); // not 2
      expect(stored.lastSequence.toString()).to.equal("3");
      expect(stored.lastAttestationTs.toString()).to.equal((t + 2).toString());
      const hit3Events = await eventsOf(hit3Sig);
      expect(hit3Events[0].name).to.equal("intentTickRecordedV0");
      expect(hit3Events[0].data.confirmations).to.equal(1);
      expect(hit3Events[0].data.sequence.toString()).to.equal("3");

      await expectFailure(execute(intent), "InsufficientConfirmations");

      // The withheld miss cannot be submitted late, and hit 3 cannot be replayed at a newer time.
      await expectFailure(
        recordTick(intent, assetHash, { ...withheldMiss, timestamp: new BN(t + 3), sourceUpdatedAt: new BN(t + 3) }),
        "StaleSequence"
      );
      await expectFailure(
        recordTick(intent, assetHash, { ...hit(t + 3), sequence: new BN(3) }),
        "StaleSequence"
      );
      stored = await program.account.intentV0.fetch(intent);
      expect(stored.confirmations).to.equal(1);
      expect(stored.lastSequence.toString()).to.equal("3");

      await revoke(intent);
      expect(await provider.connection.getAccountInfo(intent)).to.equal(null);
    });

    it("hit(1), hit(2) spaced by the cooldown reach 2 and execute at the fees fixed at create, after the authority raised the config fees", async () => {
      const setFees = (protocolFeeBps: number, keeperFeeBps: number) =>
        program.methods
          .updateProtocolV0({
            treasuryTokenOwner: null,
            attester: null,
            protocolFeeBps,
            keeperFeeBps,
            maxAttestationAgeSecs: null,
            paused: null,
          })
          .accounts({ authority: authority.publicKey })
          .rpc();
      await setFees(25, 10);
      const { intent, createdAt } = await createGuarded(new BN(505), 2, 10);
      let stored = await program.account.intentV0.fetch(intent);
      expect(stored.protocolFeeBps).to.equal(25);
      expect(stored.keeperFeeBps).to.equal(10);

      const t = Math.max(await clusterNow(), createdAt + 1);
      await recordTick(intent, assetHash, hit(t));
      await waitForClusterAfter(t + 9);
      const t2 = Math.max(await clusterNow(), t + 10);
      await recordTick(intent, assetHash, hit(t2));
      stored = await program.account.intentV0.fetch(intent);
      expect(stored.confirmations).to.equal(2);
      expect(stored.lastSequence.toString()).to.equal("2");
      expect(stored.lastSourceUpdatedAt.toString()).to.equal(t2.toString());

      // The authority raises both fees to their caps after the intent was created.
      await setFees(100, 50);
      const config = await program.account.protocolConfigV0.fetch(protocolConfigPda);
      expect(config.protocolFeeBps).to.equal(100);
      expect(config.keeperFeeBps).to.equal(50);

      const before = {
        dest: (await getAccount(provider.connection, destAta)).amount,
        treasury: (await getAccount(provider.connection, treasuryAta)).amount,
        keeper: (await getAccount(provider.connection, keeperAta)).amount,
      };
      const sig = await execute(intent);
      // Fees from the intent (25 / 10 bps), not the config (100 / 50 bps):
      // protocol = 1_000_000 * 25 / 10_000 = 2_500; keeper = 1_000_000 * 10 / 10_000 = 1_000;
      // net = 1_000_000 - 3_500 = 996_500.
      expect(((await getAccount(provider.connection, destAta)).amount - before.dest).toString()).to.equal("996500");
      expect(((await getAccount(provider.connection, treasuryAta)).amount - before.treasury).toString()).to.equal("2500");
      expect(((await getAccount(provider.connection, keeperAta)).amount - before.keeper).toString()).to.equal("1000");
      const events = await eventsOf(sig);
      expect(events[0].name).to.equal("intentExecutedV0");
      expect(events[0].data.protocolFee.toString()).to.equal("2500");
      expect(events[0].data.keeperFee.toString()).to.equal("1000");
      expect(await provider.connection.getAccountInfo(intent)).to.equal(null);

      // A new intent copies the raised fees.
      const { intent: later } = await createGuarded(new BN(506), 1, 0);
      stored = await program.account.intentV0.fetch(later);
      expect(stored.protocolFeeBps).to.equal(100);
      expect(stored.keeperFeeBps).to.equal(50);
      await revoke(later);
      await setFees(25, 10);
    });

    it("a hit on the same CoinGecko update is recorded but not counted (sameSource); a newer update then counts", async () => {
      const { intent, createdAt } = await createGuarded(new BN(507), 3, 10);
      const t = Math.max(await clusterNow(), createdAt + 1);
      const source = t;

      await recordTick(intent, assetHash, { ...hit(t), sourceUpdatedAt: new BN(source) });
      expect((await program.account.intentV0.fetch(intent)).confirmations).to.equal(1);

      // 10 s later CoinGecko still reports the same update: recorded, confirmations stay at 1,
      // and no cooldown applies (nothing is counted).
      await waitForClusterAfter(t + 9);
      const t2 = Math.max(await clusterNow(), t + 10);
      const sameSig = await recordTick(intent, assetHash, { ...hit(t2), sourceUpdatedAt: new BN(source) });
      let stored = await program.account.intentV0.fetch(intent);
      expect(stored.confirmations).to.equal(1);
      expect(stored.lastSequence.toString()).to.equal("2");
      expect(stored.lastAttestationTs.toString()).to.equal(t2.toString());
      expect(stored.lastSourceUpdatedAt.toString()).to.equal(source.toString());
      const sameEvents = await eventsOf(sameSig);
      expect(sameEvents[0].name).to.equal("intentTickRecordedV0");
      expect(sameEvents[0].data.confirmations).to.equal(1);
      expect(sameEvents[0].data.sameSource).to.equal(true);
      expect(sameEvents[0].data.sequence.toString()).to.equal("2");

      // A newer CoinGecko update, one cooldown after the last recorded reading, counts.
      await waitForClusterAfter(t2 + 9);
      const t3 = Math.max(await clusterNow(), t2 + 10);
      const newSig = await recordTick(intent, assetHash, { ...hit(t3), sourceUpdatedAt: new BN(t3 - 1) });
      stored = await program.account.intentV0.fetch(intent);
      expect(stored.confirmations).to.equal(2);
      expect(stored.lastSequence.toString()).to.equal("3");
      expect(stored.lastSourceUpdatedAt.toString()).to.equal((t3 - 1).toString());
      expect((await eventsOf(newSig))[0].data.sameSource).to.equal(false);

      await revoke(intent);
    });

    it("saturates confirmations at required_confirmations instead of counting past it", async () => {
      const { intent, createdAt } = await createGuarded(new BN(502), 1, 0);
      const t = Math.max(await clusterNow(), createdAt + 1);
      for (let i = 0; i < 3; i++) {
        const sig = await recordTick(intent, assetHash, hit(t + i));
        const stored = await program.account.intentV0.fetch(intent);
        expect(stored.confirmations).to.equal(1);
        const events = await eventsOf(sig);
        expect(events[0].name).to.equal("intentTickRecordedV0");
        expect(events[0].data.confirmations).to.equal(1);
        expect(events[0].data.requiredConfirmations).to.equal(1);
      }
      await revoke(intent);
    });
  });

  it("bounds confirmation_cooldown_secs at create (CooldownTooShort, CooldownTooLong, CooldownExceedsExpiry)", async () => {
    let nextId = 600;
    const now = await clusterNow();
    const createArgs = (over: {
      requiredConfirmations: number;
      confirmationCooldownSecs: number;
      lifetimeSecs: number;
    }) => ({
      intentId: new BN(nextId++),
      destinationOwner: destinationOwner.publicKey,
      assetId: "cg:bitcoin",
      triggerCondition: { priceAtOrBelow: {} },
      targetPriceE8: new BN("5000000000000"), // $50,000.00
      minPoolLiquidityUsdE2: new BN(0),
      maxTop10HolderBps: 10_000,
      rejectMintAuthority: false,
      rejectFreezeAuthority: false,
      minSpendAmount: new BN(1_000_000),
      maxSpendAmount: new BN(1_000_000),
      requiredConfirmations: over.requiredConfirmations,
      confirmationCooldownSecs: new BN(over.confirmationCooldownSecs),
      expiresAt: new BN(now + over.lifetimeSecs),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const create = (args: any) =>
      program.methods
        .createIntentV0(args)
        .accounts({
          owner: authority.publicKey,
          escrowMint: mint,
          ownerTokenAccount: ownerAta,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .rpc();

    const rejected: Array<{
      requiredConfirmations: number;
      confirmationCooldownSecs: number;
      lifetimeSecs: number;
      err: string;
    }> = [
      // Below the 10 s minimum when more than one confirmation is required.
      { requiredConfirmations: 2, confirmationCooldownSecs: 0, lifetimeSecs: 3600, err: "CooldownTooShort" },
      { requiredConfirmations: 2, confirmationCooldownSecs: 9, lifetimeSecs: 3600, err: "CooldownTooShort" },
      { requiredConfirmations: 5, confirmationCooldownSecs: 1, lifetimeSecs: 3600, err: "CooldownTooShort" },
      // Above the 86_400 s maximum, for any confirmation count.
      { requiredConfirmations: 1, confirmationCooldownSecs: 86_401, lifetimeSecs: 3600, err: "CooldownTooLong" },
      { requiredConfirmations: 2, confirmationCooldownSecs: 86_401, lifetimeSecs: 400_000, err: "CooldownTooLong" },
      // 4 gaps x 1000 s = 4000 s cannot fit in a 3600 s lifetime.
      { requiredConfirmations: 5, confirmationCooldownSecs: 1000, lifetimeSecs: 3600, err: "CooldownExceedsExpiry" },
      // 1 gap x 3600 s: the last confirmation would land at or after expiry.
      { requiredConfirmations: 2, confirmationCooldownSecs: 3600, lifetimeSecs: 3600, err: "CooldownExceedsExpiry" },
    ];
    const firstRejectedId = nextId;
    for (const c of rejected) {
      await expectFailure(create(createArgs(c)), c.err);
    }
    for (let id = firstRejectedId; id < nextId; id++) {
      const [pda] = deriveIntentPda(authority.publicKey, new BN(id), program.programId);
      expect(await provider.connection.getAccountInfo(pda)).to.equal(null);
    }

    // Accepted boundaries: the 10 s minimum, the downstream app's required=2 / cooldown=15,
    // required=1 with no cooldown, and the 86_400 s maximum with room before expiry.
    const accepted = [
      { requiredConfirmations: 2, confirmationCooldownSecs: 10, lifetimeSecs: 3600 },
      { requiredConfirmations: 2, confirmationCooldownSecs: 15, lifetimeSecs: 3600 },
      { requiredConfirmations: 1, confirmationCooldownSecs: 0, lifetimeSecs: 3600 },
      { requiredConfirmations: 2, confirmationCooldownSecs: 86_400, lifetimeSecs: 90_000 },
    ];
    for (const c of accepted) {
      const args = createArgs(c);
      await create(args);
      const [pda] = deriveIntentPda(authority.publicKey, args.intentId, program.programId);
      const stored = await program.account.intentV0.fetch(pda);
      expect(stored.requiredConfirmations).to.equal(c.requiredConfirmations);
      expect(stored.confirmationCooldownSecs.toString()).to.equal(
        c.confirmationCooldownSecs.toString()
      );
      await program.methods
        .revokeIntentV0()
        .accounts({
          owner: authority.publicKey,
          intent: pda,
          escrowMint: mint,
          ownerTokenAccount: ownerAta,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .rpc();
    }
  });

  it("bounds max_attestation_age_secs to 1..=60 at update (InvalidAttestationAge)", async () => {
    const setMaxAge = (maxAttestationAgeSecs: number) =>
      program.methods
        .updateProtocolV0({
          treasuryTokenOwner: null,
          attester: null,
          protocolFeeBps: null,
          keeperFeeBps: null,
          maxAttestationAgeSecs: new BN(maxAttestationAgeSecs),
          paused: null,
        })
        .accounts({ authority: authority.publicKey })
        .rpc();
    for (const rejected of [0, 61, 300]) {
      await expectFailure(setMaxAge(rejected), "InvalidAttestationAge");
    }
    await setMaxAge(60);
    let config = await program.account.protocolConfigV0.fetch(protocolConfigPda);
    expect(config.maxAttestationAgeSecs.toString()).to.equal("60");
    await setMaxAge(30); // devnet's stored value stays valid
    config = await program.account.protocolConfigV0.fetch(protocolConfigPda);
    expect(config.maxAttestationAgeSecs.toString()).to.equal("30");
  });

  describe("refund_expired_intent_v0", () => {
    /** `8 + IntentV0::INIT_SPACE`: every intent allocates the 64-byte asset id maximum. */
    const INTENT_RENT_SIZE = 370;
    const SPL_TOKEN_ACCOUNT_SIZE = 165;

    it("refunds an expired intent to its owner from any caller, even while paused; rejects before expiry and a non-owner token account", async () => {
      // A dedicated owner with a small balance so its lamport delta can be read exactly.
      const expiringOwner = Keypair.generate();
      await provider.connection.confirmTransaction(
        await provider.connection.requestAirdrop(expiringOwner.publicKey, anchor.web3.LAMPORTS_PER_SOL)
      );
      const expiringOwnerAta = await createAssociatedTokenAccount(
        provider.connection,
        authority,
        mint,
        expiringOwner.publicKey
      );
      await mintTo(provider.connection, authority, mint, expiringOwnerAta, authority, 3_000_000);

      const createExpiring = async (intentId: BN, lifetimeSecs: number) => {
        const sig = await program.methods
          .createIntentV0({
            intentId,
            destinationOwner: destinationOwner.publicKey,
            assetId: "cg:bitcoin",
            triggerCondition: { priceAtOrBelow: {} },
            targetPriceE8: new BN("5000000000000"), // $50,000.00
            minPoolLiquidityUsdE2: new BN(0),
            maxTop10HolderBps: 10_000,
            rejectMintAuthority: false,
            rejectFreezeAuthority: false,
            minSpendAmount: new BN(1_000_000),
            maxSpendAmount: new BN(1_500_000),
            requiredConfirmations: 1,
            confirmationCooldownSecs: new BN(0),
            expiresAt: new BN((await clusterNow()) + lifetimeSecs),
          })
          .accounts({
            owner: expiringOwner.publicKey,
            escrowMint: mint,
            ownerTokenAccount: expiringOwnerAta,
            tokenProgram: TOKEN_PROGRAM_ID,
          })
          .signers([expiringOwner])
          .rpc();
        const [intent] = deriveIntentPda(expiringOwner.publicKey, intentId, program.programId);
        const [escrow] = deriveEscrowPda(intent, program.programId);
        await blockTimeOf(sig);
        return { intent, escrow };
      };
      const refundIx = (intent: PublicKey, ownerTokenAccount: PublicKey) =>
        program.methods
          .refundExpiredIntentV0()
          .accounts({
            caller: attacker.publicKey,
            owner: expiringOwner.publicKey,
            intent,
            escrowMint: mint,
            ownerTokenAccount,
            tokenProgram: TOKEN_PROGRAM_ID,
          })
          .instruction();

      const direct = await createExpiring(new BN(701), 6);
      const viaKeeper = await createExpiring(new BN(702), 6);
      const stored = await program.account.intentV0.fetch(direct.intent);
      const expiresAt = Number(stored.expiresAt.toString());

      // Before expiry: a named error, nothing moves.
      await expectFailure(
        provider.sendAndConfirm(
          new Transaction().add(await refundIx(direct.intent, expiringOwnerAta)),
          [attacker]
        ),
        "IntentNotExpired"
      );

      await waitForClusterAfter(expiresAt);

      // Pausing never traps escrow: refunds still work.
      const setPaused = (paused: boolean) =>
        program.methods
          .updateProtocolV0({
            treasuryTokenOwner: null,
            attester: null,
            protocolFeeBps: null,
            keeperFeeBps: null,
            maxAttestationAgeSecs: null,
            paused,
          })
          .accounts({ authority: authority.publicKey })
          .rpc();
      await setPaused(true);
      try {
        // The caller cannot redirect the refund to its own token account.
        await expectFailure(
          provider.sendAndConfirm(
            new Transaction().add(await refundIx(direct.intent, attackerAta)),
            [attacker]
          ),
          "ConstraintTokenOwner"
        );

        // A third party (attacker pays the fee) refunds: the owner gets every token and all rent.
        const intentRent = await provider.connection.getMinimumBalanceForRentExemption(INTENT_RENT_SIZE);
        const escrowRent = await provider.connection.getMinimumBalanceForRentExemption(SPL_TOKEN_ACCOUNT_SIZE);
        const lamportsBefore = await provider.connection.getBalance(expiringOwner.publicKey);
        const tokensBefore = (await getAccount(provider.connection, expiringOwnerAta)).amount;
        const attackerTokensBefore = (await getAccount(provider.connection, attackerAta)).amount;
        const sig = await provider.sendAndConfirm(
          new Transaction().add(await refundIx(direct.intent, expiringOwnerAta)),
          [attacker]
        );
        expect(await provider.connection.getAccountInfo(direct.intent)).to.equal(null);
        expect(await provider.connection.getAccountInfo(direct.escrow)).to.equal(null);
        expect((await provider.connection.getBalance(expiringOwner.publicKey)) - lamportsBefore).to.equal(
          intentRent + escrowRent
        );
        expect(((await getAccount(provider.connection, expiringOwnerAta)).amount - tokensBefore).toString()).to.equal(
          "1500000"
        );
        expect((await getAccount(provider.connection, attackerAta)).amount.toString()).to.equal(
          attackerTokensBefore.toString()
        );
        const events = await eventsOf(sig);
        expect(events.length).to.equal(1);
        expect(events[0].name).to.equal("intentExpiredRefundedV0");
        expect(events[0].data.intent.toBase58()).to.equal(direct.intent.toBase58());
        expect(events[0].data.assetId).to.equal("cg:bitcoin");
        expect(events[0].data.caller.toBase58()).to.equal(attacker.publicKey.toBase58());
        expect(events[0].data.refundAmount.toString()).to.equal("1500000");

        // The keeper refunds expired Armed intents it steps (CoinGecko is never called).
        const keeperTokensBefore = (await getAccount(provider.connection, expiringOwnerAta)).amount;
        const step = await evaluateAndStepIntent({
          provider,
          program,
          coingecko: {
            fetchSnapshotByAssetId: async () => {
              throw new Error("CoinGecko must not be called for an expired intent");
            },
          } as unknown as CoinGeckoAttesterClient,
          attesterKeypair: secAttester,
          sequenceStore,
          keeperKeypair: keeper,
          intentPubkey: viaKeeper.intent,
        });
        expect(step.action).to.equal("refunded");
        expect(step.reason).to.equal("Intent expired; refunded the escrow and rent to the owner");
        expect(await provider.connection.getAccountInfo(viaKeeper.intent)).to.equal(null);
        expect(await provider.connection.getAccountInfo(viaKeeper.escrow)).to.equal(null);
        expect(((await getAccount(provider.connection, expiringOwnerAta)).amount - keeperTokensBefore).toString()).to.equal(
          "1500000"
        );
      } finally {
        await setPaused(false);
      }
    });
  });

  describe("two-step authority transfer", () => {
    const newAuthority = Keypair.generate();
    let pendingPda: PublicKey;

    const propose = (signer: Keypair, proposed: PublicKey) =>
      program.methods
        .proposeAuthorityV0({ newAuthority: proposed })
        .accounts({ authority: signer.publicKey })
        .signers([signer])
        .rpc();
    const accept = (signer: Keypair, previousAuthority: PublicKey) =>
      program.methods
        .acceptAuthorityV0()
        .accounts({ newAuthority: signer.publicKey, previousAuthority })
        .signers([signer])
        .rpc();
    const cancel = (signer: Keypair) =>
      program.methods
        .cancelAuthorityTransferV0()
        .accounts({ authority: signer.publicKey })
        .signers([signer])
        .rpc();
    const unpause = (signer: Keypair) =>
      program.methods
        .updateProtocolV0({
          treasuryTokenOwner: null,
          attester: null,
          protocolFeeBps: null,
          keeperFeeBps: null,
          maxAttestationAgeSecs: null,
          paused: false,
        })
        .accounts({ authority: signer.publicKey })
        .signers([signer])
        .rpc();

    before(async () => {
      [pendingPda] = derivePendingAuthorityPda(program.programId);
      await provider.connection.confirmTransaction(
        await provider.connection.requestAirdrop(newAuthority.publicKey, anchor.web3.LAMPORTS_PER_SOL)
      );
    });

    it("rejects a non-authority proposal, the default pubkey, a wrong acceptor, and a non-authority cancel", async () => {
      await expectFailure(propose(attacker, attacker.publicKey), "UnauthorizedAuthority");
      await expectFailure(propose(authority, PublicKey.default), "InvalidPubkey");
      expect(await provider.connection.getAccountInfo(pendingPda)).to.equal(null);

      await propose(authority, newAuthority.publicKey);
      const pending = await program.account.pendingAuthorityV0.fetch(pendingPda);
      expect(pending.config.toBase58()).to.equal(protocolConfigPda.toBase58());
      expect(pending.newAuthority.toBase58()).to.equal(newAuthority.publicKey.toBase58());
      expect(pending.reserved).to.deep.equal(new Array(32).fill(0));

      // One transfer at a time: a second proposal fails until the first is cancelled.
      await expectFailure(propose(authority, attacker.publicKey), "already in use");
      await expectFailure(accept(attacker, authority.publicKey), "UnauthorizedPendingAuthority");
      await expectFailure(cancel(attacker), "UnauthorizedAuthority");

      await cancel(authority);
      expect(await provider.connection.getAccountInfo(pendingPda)).to.equal(null);
      await expectFailure(accept(newAuthority, authority.publicKey), "AccountNotInitialized");
      const config = await program.account.protocolConfigV0.fetch(protocolConfigPda);
      expect(config.authority.toBase58()).to.equal(authority.publicKey.toBase58());
    });

    it("rotates the authority: the old authority loses control, the new one can update and hand it back", async () => {
      await propose(authority, newAuthority.publicKey);
      // The previous-authority account must be the current authority (it receives the rent).
      await expectFailure(accept(newAuthority, attacker.publicKey), "ConstraintAddress");
      const sig = await accept(newAuthority, authority.publicKey);
      let config = await program.account.protocolConfigV0.fetch(protocolConfigPda);
      expect(config.authority.toBase58()).to.equal(newAuthority.publicKey.toBase58());
      expect(await provider.connection.getAccountInfo(pendingPda)).to.equal(null);
      const events = await eventsOf(sig);
      expect(events.length).to.equal(1);
      expect(events[0].name).to.equal("protocolAuthorityTransferredV0");
      expect(events[0].data.previousAuthority.toBase58()).to.equal(authority.publicKey.toBase58());
      expect(events[0].data.newAuthority.toBase58()).to.equal(newAuthority.publicKey.toBase58());

      // The old authority can no longer update or propose.
      await expectFailure(unpause(authority), "UnauthorizedAuthority");
      await expectFailure(propose(authority, authority.publicKey), "UnauthorizedAuthority");
      // The new one can.
      await unpause(newAuthority);

      // Hand it back so the rest of the suite keeps the provider wallet as authority.
      await propose(newAuthority, authority.publicKey);
      await accept(authority, newAuthority.publicKey);
      config = await program.account.protocolConfigV0.fetch(protocolConfigPda);
      expect(config.authority.toBase58()).to.equal(authority.publicKey.toBase58());
      expect(await provider.connection.getAccountInfo(pendingPda)).to.equal(null);
    });
  });
});
