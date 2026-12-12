import * as anchor from "@coral-xyz/anchor";
import { BN, Program } from "@coral-xyz/anchor";
import {
  approveChecked,
  burnChecked,
  closeAccount,
  createAccount,
  createAssociatedTokenAccount,
  createEnableCpiGuardInstruction,
  createInitializeMintCloseAuthorityInstruction,
  createReallocateInstruction,
  createInitializeMint2Instruction,
  createInitializeTransferFeeConfigInstruction,
  createMint,
  ExtensionType,
  freezeAccount,
  getAccount,
  getCpiGuard,
  getMintLen,
  mintTo,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  transferChecked,
} from "@solana/spl-token";
import {
  Keypair,
  PublicKey,
  SystemProgram,
  SYSVAR_INSTRUCTIONS_PUBKEY,
  Transaction,
} from "@solana/web3.js";
import { expect } from "chai";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

import { IntentVault } from "../target/types/intent_vault";
import { TEST_ATTESTER } from "./shared_attester";
import { FileSequenceStore } from "../packages/attester/src";
import type { CoinGeckoAttesterClient, MarketSnapshot } from "../packages/attester/src";
import { evaluateAndStepIntent } from "../packages/keeper/src";
import {
  buildEd25519AttestationIx,
  buildReapproveOwnerSpenderInstruction,
  deriveEscrowPda,
  deriveIntentPda,
  deriveOwnerSpenderPda,
  deriveProtocolConfigPda,
  FUNDING_MODE_DELEGATED,
  FUNDING_MODE_ESCROW,
  hashAssetId,
  MarketAttestationInput,
} from "../packages/sdk/src";

/**
 * Delegated funding mode: tokens stay in the owner's wallet, which approves the owner's
 * `OwnerSpenderV0` PDA (`["spender", owner, mint]`) for the sum of its open delegated orders.
 */

async function expectFailure(promise: Promise<unknown>, expectedSubstr: string): Promise<void> {
  let succeeded = false;
  try {
    await promise;
    succeeded = true;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    const logs = (err as { logs?: string[] }).logs?.join("\n") ?? "";
    expect(`${message}\n${logs}`).to.include(expectedSubstr);
  }
  if (succeeded) {
    expect.fail(`Expected failure containing ${expectedSubstr}, but transaction succeeded`);
  }
}

/** 8 + IntentV0::INIT_SPACE. */
const INTENT_ACCOUNT_SIZE = 370;
/** 8 + OwnerSpenderV0::INIT_SPACE = 8 + 32 owner + 32 mint + 8 reserved_total + 4 open_intents + 1 bump + 32 _reserved. */
const OWNER_SPENDER_ACCOUNT_SIZE = 117;
/**
 * Account-data offset of `IntentV0.funding_mode` for a 10-byte asset id ("cg:bitcoin"): asset_id
 * starts at 218 (see INTENT_V0_STATUS_OFFSET + 3), then 4 + 10 string bytes, 2 + 2 fee bps,
 * 8 last_sequence, 8 last_source_updated_at, 8 last_counted_ts.
 */
const FUNDING_MODE_OFFSET_CG_BITCOIN = 218 + 4 + 10 + 2 + 2 + 8 + 8 + 8;

const ASSET_ID = "cg:bitcoin";
/** Fetch the blockhash, simulate, and confirm at one commitment ("Blockhash not found" otherwise). */
const CONFIRMED = { commitment: "confirmed", preflightCommitment: "confirmed" } as const;
const ASSET_HASH = hashAssetId(ASSET_ID);
const DECIMALS = 6;
const PROTOCOL_FEE_BPS = 25; // 0.25%
const KEEPER_FEE_BPS = 10; // 0.10%

describe("intent_vault — delegated funding mode", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = anchor.workspace.IntentVault as Program<IntentVault>;
  const authority = (provider.wallet as anchor.Wallet).payer;
  const keeper = Keypair.generate();
  const attacker = Keypair.generate();
  const destinationOwner = Keypair.generate();
  const treasuryOwner = Keypair.generate();
  let protocolConfigPda: PublicKey;
  let nextIntentId = 9_000;

  const sequenceStore = new FileSequenceStore(
    join(mkdtempSync(join(tmpdir(), "basement-seq-")), "attester-sequences.json")
  );

  async function clusterNow(): Promise<number> {
    const slot = await provider.connection.getSlot();
    return (await provider.connection.getBlockTime(slot)) ?? Math.floor(Date.now() / 1000);
  }

  async function waitForClusterAfter(ts: number): Promise<void> {
    for (let attempt = 0; attempt < 60; attempt++) {
      if ((await clusterNow()) > ts) return;
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error(`Cluster clock did not pass ${ts}`);
  }

  async function eventsOf(signature: string): Promise<Array<{ name: string; data: any }>> {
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
    throw new Error(`Transaction ${signature} not found`);
  }

  async function fund(...kps: Keypair[]): Promise<void> {
    for (const kp of kps) {
      await provider.connection.confirmTransaction(
        await provider.connection.requestAirdrop(kp.publicKey, 2 * anchor.web3.LAMPORTS_PER_SOL),
        "confirmed"
      );
    }
  }

  const setConfig = (patch: { paused?: boolean }) =>
    program.methods
      .updateProtocolV0({
        treasuryTokenOwner: null,
        protocolFeeBps: null,
        keeperFeeBps: null,
        maxAttestationAgeSecs: null,
        paused: patch.paused ?? null,
      })
      .accounts({ authority: authority.publicKey })
      .rpc();

  before(async () => {
    await fund(keeper, attacker);
    [protocolConfigPda] = deriveProtocolConfigPda(program.programId);
    // The earlier suites initialize the config; pin the values this suite's exact amounts use.
    await program.methods
      .updateProtocolV0({
        treasuryTokenOwner: treasuryOwner.publicKey,
        protocolFeeBps: PROTOCOL_FEE_BPS,
        keeperFeeBps: KEEPER_FEE_BPS,
        maxAttestationAgeSecs: new BN(30),
        paused: false,
      })
      .accounts({ authority: authority.publicKey })
      .rpc();
  });

  /** One mint (SPL Token or Token-2022) with destination, treasury, and keeper token accounts. */
  interface MintCtx {
    mint: PublicKey;
    tokenProgram: PublicKey;
    destAta: PublicKey;
    treasuryAta: PublicKey;
    keeperAta: PublicKey;
    attackerAta: PublicKey;
  }

  async function ata(mint: PublicKey, owner: PublicKey, tokenProgram: PublicKey): Promise<PublicKey> {
    return createAssociatedTokenAccount(provider.connection, authority, mint, owner, CONFIRMED, tokenProgram);
  }

  /** The fee, destination and attacker token accounts of `mint`. */
  async function mintCtx(mint: PublicKey, tokenProgram: PublicKey): Promise<MintCtx> {
    return {
      mint,
      tokenProgram,
      destAta: await ata(mint, destinationOwner.publicKey, tokenProgram),
      treasuryAta: await ata(mint, treasuryOwner.publicKey, tokenProgram),
      keeperAta: await ata(mint, keeper.publicKey, tokenProgram),
      attackerAta: await ata(mint, attacker.publicKey, tokenProgram),
    };
  }

  async function setupMint(tokenProgram: PublicKey, freezeAuthority: PublicKey | null = null): Promise<MintCtx> {
    const mint = await createMint(
      provider.connection,
      authority,
      authority.publicKey,
      freezeAuthority,
      DECIMALS,
      undefined,
      CONFIRMED,
      tokenProgram
    );
    return mintCtx(mint, tokenProgram);
  }

  /** A fresh owner keypair with SOL and a token account holding `amount` base units. */
  async function newOwner(m: MintCtx, amount: number): Promise<{ owner: Keypair; ownerAta: PublicKey }> {
    const owner = Keypair.generate();
    await fund(owner);
    const ownerAta = await ata(m.mint, owner.publicKey, m.tokenProgram);
    if (amount > 0) {
      await mintTo(provider.connection, authority, m.mint, ownerAta, authority, amount, [], CONFIRMED, m.tokenProgram);
    }
    return { owner, ownerAta };
  }

  const tokenAccount = (m: MintCtx, address: PublicKey) =>
    getAccount(provider.connection, address, "processed", m.tokenProgram);

  const createArgs = (intentId: BN, maxSpend: number, minSpend: number, lifetimeSecs: number, now: number) => ({
    intentId,
    destinationOwner: destinationOwner.publicKey,
    assetId: ASSET_ID,
    triggerCondition: { priceAtOrBelow: {} },
    targetPriceE8: new BN("5000000000000"), // $50,000.00
    minPoolLiquidityUsdE2: new BN(0),
    maxTop10HolderBps: 10_000,
    rejectMintAuthority: false,
    rejectFreezeAuthority: false,
    minSpendAmount: new BN(minSpend),
    maxSpendAmount: new BN(maxSpend),
    requiredConfirmations: 1,
    confirmationCooldownSecs: new BN(0),
    expiresAt: new BN(now + lifetimeSecs),
  });

  async function createDelegated(
    m: MintCtx,
    owner: Keypair,
    ownerAta: PublicKey,
    maxSpend: number,
    minSpend = maxSpend,
    lifetimeSecs = 3600
  ): Promise<{ intent: PublicKey; sig: string }> {
    const intentId = new BN(nextIntentId++);
    const sig = await program.methods
      .createDelegatedIntentV0(createArgs(intentId, maxSpend, minSpend, lifetimeSecs, await clusterNow()))
      .accounts({
        owner: owner.publicKey,
        escrowMint: m.mint,
        ownerTokenAccount: ownerAta,
        tokenProgram: m.tokenProgram,
      })
      .signers([owner])
      .rpc(CONFIRMED);
    return { intent: deriveIntentPda(owner.publicKey, intentId, program.programId)[0], sig };
  }

  /** Signs a CoinGecko hit (BTC $49,000 <= $50,000) for `intent` and records it. */
  async function recordHit(intent: PublicKey): Promise<void> {
    const stored = await program.account.intentV0.fetch(intent);
    const ts = Math.max(await clusterNow(), Number(stored.lastAttestationTs.toString()) + 1);
    const att: MarketAttestationInput = {
      priceE8: new BN("4900000000000"),
      poolLiquidityUsdE2: new BN(0),
      top10HolderBps: 0,
      securityFlags: 0,
      timestamp: new BN(ts),
      sequence: new BN(sequenceStore.next(intent).toString()),
      sourceUpdatedAt: new BN(ts),
    };
    const tickIx = await program.methods
      .recordTickV1(att)
      .accountsPartial({ keeper: keeper.publicKey, intent, instructionsSysvar: SYSVAR_INSTRUCTIONS_PUBKEY })
      .instruction();
    await provider.sendAndConfirm(
      new Transaction().add(buildEd25519AttestationIx(TEST_ATTESTER, program.programId, intent, ASSET_HASH, att), tickIx),
      [keeper],
      CONFIRMED
    );
    // Wait until the tick's block time is visible, so execute's freshness check sees it.
    await waitForClusterAfter(ts - 1);
  }

  /** A CoinGecko reading of BTC at $49,000 (a hit for every order here), observed now. */
  const btcHit = (): MarketSnapshot => {
    const now = Math.floor(Date.now() / 1000);
    return {
      assetId: ASSET_ID,
      symbol: "BTC",
      name: "Bitcoin",
      priceUsd: 49_000,
      priceE8: new BN("4900000000000"),
      poolLiquidityUsd: 0,
      poolLiquidityUsdE2: new BN(0),
      volume24hUsd: 0,
      top10HolderBps: 0,
      mintAuthorityActive: false,
      freezeAuthorityActive: false,
      securityFlags: 0,
      gtScore: null,
      observedAtSecs: now,
      sourceUpdatedAtSecs: now,
      sourceUpdatedAtIsFetchTime: false,
      source: "coingecko_simple_price",
    } as MarketSnapshot;
  };

  /** One reference-keeper step on `intent`, fed `btcHit()`. */
  const keeperStep = (intent: PublicKey) =>
    evaluateAndStepIntent({
      provider,
      program,
      coingecko: { fetchSnapshotByAssetId: async () => btcHit() } as unknown as CoinGeckoAttesterClient,
      attesterKeypair: TEST_ATTESTER,
      sequenceStore,
      keeperKeypair: keeper,
      intentPubkey: intent,
    });

  interface ExecuteOverrides {
    ownerTokenAccount?: PublicKey;
    destinationTokenAccount?: PublicKey;
    ownerSpender?: PublicKey;
  }

  const executeDelegated = (
    m: MintCtx,
    owner: PublicKey,
    ownerAta: PublicKey,
    intent: PublicKey,
    spend: number,
    o: ExecuteOverrides = {}
  ) =>
    program.methods
      .executeDelegatedIntentV0({ spendAmount: new BN(spend) })
      .accountsPartial({
        keeper: keeper.publicKey,
        owner,
        intent,
        ownerSpender: o.ownerSpender ?? deriveOwnerSpenderPda(owner, m.mint, program.programId)[0],
        escrowMint: m.mint,
        ownerTokenAccount: o.ownerTokenAccount ?? ownerAta,
        destinationTokenAccount: o.destinationTokenAccount ?? m.destAta,
        treasuryTokenAccount: m.treasuryAta,
        keeperTokenAccount: m.keeperAta,
        tokenProgram: m.tokenProgram,
      })
      .signers([keeper])
      .rpc(CONFIRMED);

  const revokeDelegated = (m: MintCtx, owner: Keypair, ownerAta: PublicKey, intent: PublicKey) =>
    program.methods
      .revokeDelegatedIntentV0()
      .accountsPartial({
        owner: owner.publicKey,
        intent,
        ownerSpender: deriveOwnerSpenderPda(owner.publicKey, m.mint, program.programId)[0],
        escrowMint: m.mint,
        ownerTokenAccount: ownerAta,
        tokenProgram: m.tokenProgram,
      })
      .signers([owner])
      .rpc(CONFIRMED);

  async function expectSpender(owner: PublicKey, m: MintCtx, reservedTotal: number, openIntents: number) {
    const [pda, bump] = deriveOwnerSpenderPda(owner, m.mint, program.programId);
    const spender = await program.account.ownerSpenderV0.fetch(pda);
    expect(spender.owner.toBase58()).to.equal(owner.toBase58());
    expect(spender.mint.toBase58()).to.equal(m.mint.toBase58());
    expect(spender.reservedTotal.toString()).to.equal(reservedTotal.toString());
    expect(spender.openIntents).to.equal(openIntents);
    expect(spender.bump).to.equal(bump);
  }

  async function expectApproval(m: MintCtx, ownerAta: PublicKey, delegate: PublicKey | null, amount: number) {
    const account = await tokenAccount(m, ownerAta);
    expect(account.delegate?.toBase58() ?? null).to.equal(delegate?.toBase58() ?? null);
    expect(account.delegatedAmount.toString()).to.equal(amount.toString());
  }

  for (const [label, tokenProgram] of [
    ["SPL Token", TOKEN_PROGRAM_ID],
    ["Token-2022", TOKEN_2022_PROGRAM_ID],
  ] as const) {
    it(`${label}: two orders approve their sum without moving tokens; the first fires from the wallet with exact fees; spend and destination are bounded; revoke lowers the approval exactly`, async () => {
      const m = await setupMint(tokenProgram);
      const START = 1_000_000_000; // 1,000.000000 tokens
      const { owner, ownerAta } = await newOwner(m, START);
      const [spenderPda] = deriveOwnerSpenderPda(owner.publicKey, m.mint, program.programId);

      // Order A: max 100, min 50 tokens.
      const a = await createDelegated(m, owner, ownerAta, 100_000_000, 50_000_000);
      expect((await tokenAccount(m, ownerAta)).amount.toString()).to.equal(START.toString());
      await expectApproval(m, ownerAta, spenderPda, 100_000_000);
      await expectSpender(owner.publicKey, m, 100_000_000, 1);
      const spenderInfo = await provider.connection.getAccountInfo(spenderPda);
      expect(spenderInfo!.data.length).to.equal(OWNER_SPENDER_ACCOUNT_SIZE);
      expect(spenderInfo!.lamports).to.equal(
        await provider.connection.getMinimumBalanceForRentExemption(OWNER_SPENDER_ACCOUNT_SIZE)
      );
      const storedA = await program.account.intentV0.fetch(a.intent);
      expect(storedA.fundingMode).to.equal(FUNDING_MODE_DELEGATED);
      expect(storedA.escrowBump).to.equal(0);
      expect(storedA.maxSpendAmount.toString()).to.equal("100000000");
      expect(storedA.protocolFeeBps).to.equal(PROTOCOL_FEE_BPS);
      expect(storedA.keeperFeeBps).to.equal(KEEPER_FEE_BPS);
      const rawA = await provider.connection.getAccountInfo(a.intent);
      expect(rawA!.data.length).to.equal(INTENT_ACCOUNT_SIZE);
      expect(rawA!.data[FUNDING_MODE_OFFSET_CG_BITCOIN]).to.equal(FUNDING_MODE_DELEGATED);
      expect(Buffer.from(rawA!.data.subarray(FUNDING_MODE_OFFSET_CG_BITCOIN + 1)).equals(Buffer.alloc(INTENT_ACCOUNT_SIZE - FUNDING_MODE_OFFSET_CG_BITCOIN - 1))).to.equal(true);
      // No escrow token account exists for a delegated intent.
      expect(await provider.connection.getAccountInfo(deriveEscrowPda(a.intent, program.programId)[0])).to.equal(null);
      const createEvents = await eventsOf(a.sig);
      expect(createEvents.map((e) => e.name)).to.deep.equal(["intentCreatedV0", "ownerSpenderUpdatedV0"]);
      expect(createEvents[1].data.ownerSpender.toBase58()).to.equal(spenderPda.toBase58());
      expect(createEvents[1].data.reservedTotal.toString()).to.equal("100000000");
      expect(createEvents[1].data.openIntents).to.equal(1);
      expect(createEvents[1].data.approvedAmount.toString()).to.equal("100000000");

      // Order B on the same mint: one spender, approvals add up.
      const b = await createDelegated(m, owner, ownerAta, 200_000_000);
      expect((await tokenAccount(m, ownerAta)).amount.toString()).to.equal(START.toString());
      await expectApproval(m, ownerAta, spenderPda, 300_000_000);
      await expectSpender(owner.publicKey, m, 300_000_000, 2);

      await recordHit(a.intent);

      // Bounds: never more than A's max spend, never to another destination, never from another
      // wallet, never with another owner's spender.
      await expectFailure(executeDelegated(m, owner.publicKey, ownerAta, a.intent, 100_000_001), "ExceedsMaxSpend");
      await expectFailure(
        executeDelegated(m, owner.publicKey, ownerAta, a.intent, 100_000_000, { destinationTokenAccount: m.attackerAta }),
        "ConstraintTokenOwner"
      );
      // Another wallet's token account is not the owner's ATA (Anchor checks that constraint first).
      await expectFailure(
        executeDelegated(m, owner.publicKey, ownerAta, a.intent, 100_000_000, { ownerTokenAccount: m.attackerAta }),
        "OwnerTokenAccountNotAta"
      );
      const other = await newOwner(m, 500_000_000);
      const otherOrder = await createDelegated(m, other.owner, other.ownerAta, 500_000_000);
      await expectFailure(
        executeDelegated(m, owner.publicKey, ownerAta, a.intent, 100_000_000, {
          ownerSpender: deriveOwnerSpenderPda(other.owner.publicKey, m.mint, program.programId)[0],
        }),
        "ConstraintSeeds"
      );
      await revokeDelegated(m, other.owner, other.ownerAta, otherOrder.intent);

      // A fires for 60 tokens (>= its 50 floor): straight from the wallet.
      const before = {
        dest: (await tokenAccount(m, m.destAta)).amount,
        treasury: (await tokenAccount(m, m.treasuryAta)).amount,
        keeper: (await tokenAccount(m, m.keeperAta)).amount,
        ownerLamports: await provider.connection.getBalance(owner.publicKey),
      };
      const intentRent = rawA!.lamports;
      const execSig = await executeDelegated(m, owner.publicKey, ownerAta, a.intent, 60_000_000);
      // protocol = 60_000_000 * 25 / 10_000 = 150_000; keeper = 60_000_000 * 10 / 10_000 = 60_000;
      // net = 60_000_000 - 210_000 = 59_790_000.
      expect(((await tokenAccount(m, m.destAta)).amount - before.dest).toString()).to.equal("59790000");
      expect(((await tokenAccount(m, m.treasuryAta)).amount - before.treasury).toString()).to.equal("150000");
      expect(((await tokenAccount(m, m.keeperAta)).amount - before.keeper).toString()).to.equal("60000");
      expect((await tokenAccount(m, ownerAta)).amount.toString()).to.equal((START - 60_000_000).toString());
      // The token program lowered the allowance by the spend (300 - 60); the books dropped A's
      // whole max (300 - 100). The 40-token gap only serves B, which is bounded by its own max.
      await expectApproval(m, ownerAta, spenderPda, 240_000_000);
      await expectSpender(owner.publicKey, m, 200_000_000, 1);
      expect(await provider.connection.getAccountInfo(a.intent)).to.equal(null);
      expect((await provider.connection.getBalance(owner.publicKey)) - before.ownerLamports).to.equal(intentRent);
      const execEvents = await eventsOf(execSig);
      expect(execEvents.map((e) => e.name)).to.deep.equal(["intentExecutedV0", "ownerSpenderUpdatedV0"]);
      expect(execEvents[0].data.spendAmount.toString()).to.equal("60000000");
      expect(execEvents[0].data.netDestinationAmount.toString()).to.equal("59790000");
      expect(execEvents[0].data.protocolFee.toString()).to.equal("150000");
      expect(execEvents[0].data.keeperFee.toString()).to.equal("60000");
      expect(execEvents[0].data.refundAmount.toString()).to.equal("0");
      expect(execEvents[1].data.reservedTotal.toString()).to.equal("200000000");
      expect(execEvents[1].data.approvedAmount).to.equal(null);

      // B still works after A fired. Order C resyncs the approval to the books: 200 + 50.
      const c = await createDelegated(m, owner, ownerAta, 50_000_000);
      await expectApproval(m, ownerAta, spenderPda, 250_000_000);
      await expectSpender(owner.publicKey, m, 250_000_000, 2);

      // Revoking B lowers the approval to exactly C's 50.
      const lamportsBeforeRevoke = await provider.connection.getBalance(owner.publicKey);
      const revokeSig = await revokeDelegated(m, owner, ownerAta, b.intent);
      await expectApproval(m, ownerAta, spenderPda, 50_000_000);
      await expectSpender(owner.publicKey, m, 50_000_000, 1);
      expect(await provider.connection.getAccountInfo(b.intent)).to.equal(null);
      // The provider wallet pays the transaction fee; the owner gets exactly B's rent back.
      expect((await provider.connection.getBalance(owner.publicKey)) - lamportsBeforeRevoke).to.equal(intentRent);
      const revokeEvents = await eventsOf(revokeSig);
      expect(revokeEvents.map((e) => e.name)).to.deep.equal(["intentRevokedV0", "ownerSpenderUpdatedV0"]);
      expect(revokeEvents[0].data.refundAmount.toString()).to.equal("0");
      expect(revokeEvents[1].data.approvedAmount.toString()).to.equal("50000000");

      // Revoking the last open order clears the approval entirely.
      await revokeDelegated(m, owner, ownerAta, c.intent);
      await expectApproval(m, ownerAta, null, 0);
      await expectSpender(owner.publicKey, m, 0, 0);
      expect((await tokenAccount(m, ownerAta)).amount.toString()).to.equal((START - 60_000_000).toString());
    });
  }

  it("rejects InsufficientOwnerBalance at create and screens Token-2022 extensions like escrow mode", async () => {
    const m = await setupMint(TOKEN_PROGRAM_ID);
    const { owner, ownerAta } = await newOwner(m, 99_999_999);
    await expectFailure(createDelegated(m, owner, ownerAta, 100_000_000), "InsufficientOwnerBalance");
    expect(
      await provider.connection.getAccountInfo(deriveOwnerSpenderPda(owner.publicKey, m.mint, program.programId)[0])
    ).to.equal(null);
    await expectApproval(m, ownerAta, null, 0);

    // A Token-2022 mint with a transfer fee is rejected before any approval.
    const mintKp = Keypair.generate();
    const space = getMintLen([ExtensionType.TransferFeeConfig]);
    await provider.sendAndConfirm(
      new Transaction().add(
        SystemProgram.createAccount({
          fromPubkey: authority.publicKey,
          newAccountPubkey: mintKp.publicKey,
          space,
          lamports: await provider.connection.getMinimumBalanceForRentExemption(space),
          programId: TOKEN_2022_PROGRAM_ID,
        }),
        createInitializeTransferFeeConfigInstruction(mintKp.publicKey, null, null, 100, BigInt(1_000_000), TOKEN_2022_PROGRAM_ID),
        createInitializeMint2Instruction(mintKp.publicKey, DECIMALS, authority.publicKey, null, TOKEN_2022_PROGRAM_ID)
      ),
      [mintKp],
      CONFIRMED
    );
    const feeMint: MintCtx = { ...m, mint: mintKp.publicKey, tokenProgram: TOKEN_2022_PROGRAM_ID };
    const feeOwner = await newOwner(feeMint, 100_000_000);
    await expectFailure(createDelegated(feeMint, feeOwner.owner, feeOwner.ownerAta, 100_000_000), "MintTransferFeeNotSupported");
  });

  it("an underfunded or unapproved order fails execute with a named error and stays Armed; the keeper reports it without signing; top-up and re-approval let it fire", async () => {
    const m = await setupMint(TOKEN_PROGRAM_ID);
    const { owner, ownerAta } = await newOwner(m, 100_000_000);
    const [spenderPda] = deriveOwnerSpenderPda(owner.publicKey, m.mint, program.programId);
    const sink = await ata(m.mint, Keypair.generate().publicKey, m.tokenProgram);
    const d = await createDelegated(m, owner, ownerAta, 100_000_000);
    await recordHit(d.intent);
    const armedState = async () => {
      const s = await program.account.intentV0.fetch(d.intent);
      expect("armed" in s.status).to.equal(true);
      expect(s.confirmations).to.equal(1);
      await expectSpender(owner.publicKey, m, 100_000_000, 1);
    };

    // The owner spends 50 of the 100 tokens elsewhere.
    await transferChecked(provider.connection, authority, ownerAta, m.mint, sink, owner, 50_000_000, DECIMALS, [], CONFIRMED);
    await expectFailure(executeDelegated(m, owner.publicKey, ownerAta, d.intent, 100_000_000), "DelegatedFundsUnavailable");
    await armedState();

    // The keeper sees it before signing anything: no transaction, no sequence consumed.
    const sequenceBefore = (await program.account.intentV0.fetch(d.intent)).lastSequence.toString();
    const step = () => keeperStep(d.intent);
    const underfunded = await step();
    expect(underfunded.action).to.equal("underfunded");
    expect(underfunded.reason).to.equal(
      "underfunded / approval missing: the owner's token account holds 50000000 of 100000000 base units (DelegatedFundsUnavailable); the order stays Armed and is retried until it expires"
    );
    expect(underfunded.txSignature).to.equal(undefined);
    expect((await program.account.intentV0.fetch(d.intent)).lastSequence.toString()).to.equal(sequenceBefore);
    await armedState();

    // Top up, but another app has replaced the approval meanwhile.
    await mintTo(provider.connection, authority, m.mint, ownerAta, authority, 50_000_000, [], CONFIRMED);
    const otherApp = Keypair.generate().publicKey;
    await approveChecked(provider.connection, authority, m.mint, ownerAta, otherApp, owner, 1_000_000_000, DECIMALS, [], CONFIRMED);
    await expectFailure(executeDelegated(m, owner.publicKey, ownerAta, d.intent, 100_000_000), "DelegationMissing");
    await armedState();
    const missing = await step();
    expect(missing.action).to.equal("underfunded");
    expect(missing.reason).to.equal(
      "underfunded / approval missing: the owner's token account no longer approves the owner spender (DelegationMissing); the order stays Armed and is retried until it expires"
    );

    // An allowance below the spend is also DelegationMissing.
    const reapprove = (amount: number) =>
      provider.sendAndConfirm(
        new Transaction().add(
          buildReapproveOwnerSpenderInstruction(owner.publicKey, m.mint, BigInt(amount), DECIMALS, {
            ownerTokenAccount: ownerAta,
            tokenProgram: m.tokenProgram,
            programId: program.programId,
          })
        ),
        [owner],
        CONFIRMED
      );
    await reapprove(99_999_999);
    await expectApproval(m, ownerAta, spenderPda, 99_999_999);
    await expectFailure(executeDelegated(m, owner.publicKey, ownerAta, d.intent, 100_000_000), "DelegationMissing");
    await armedState();

    // The owner re-approves the books' reserved total: the keeper records a fresh reading and
    // settles in the same transaction, from the wallet.
    await reapprove(100_000_000);
    const destBefore = (await tokenAccount(m, m.destAta)).amount;
    const fired = await step();
    expect(fired.action).to.equal("executed");
    expect(await provider.connection.getAccountInfo(d.intent)).to.equal(null);
    // net = 100_000_000 - 250_000 - 100_000.
    expect(((await tokenAccount(m, m.destAta)).amount - destBefore).toString()).to.equal("99650000");
    expect((await tokenAccount(m, ownerAta)).amount.toString()).to.equal("0");
    await expectApproval(m, ownerAta, null, 0);
    await expectSpender(owner.publicKey, m, 0, 0);
  });

  it("expire_delegated_intent_v0: permissionless after expiry and while paused, releases exactly the reservation; mode mismatches are rejected", async () => {
    const m = await setupMint(TOKEN_PROGRAM_ID);
    const { owner, ownerAta } = await newOwner(m, 100_000_000);
    const [spenderPda] = deriveOwnerSpenderPda(owner.publicKey, m.mint, program.programId);
    const shortLived = await createDelegated(m, owner, ownerAta, 30_000_000, 30_000_000, 6);
    const viaKeeper = await createDelegated(m, owner, ownerAta, 15_000_000, 15_000_000, 6);
    const longLived = await createDelegated(m, owner, ownerAta, 20_000_000);
    await expectApproval(m, ownerAta, spenderPda, 65_000_000);
    await expectSpender(owner.publicKey, m, 65_000_000, 3);

    const expire = (intent: PublicKey) =>
      program.methods
        .expireDelegatedIntentV0()
        .accountsPartial({ caller: attacker.publicKey, owner: owner.publicKey, intent, ownerSpender: spenderPda })
        .signers([attacker])
        .rpc(CONFIRMED);
    await expectFailure(expire(shortLived.intent), "IntentNotExpired");
    await expectFailure(expire(longLived.intent), "IntentNotExpired");

    // An escrow-mode intent of the same owner and mint: each mode's instructions refuse the other.
    const escrowId = new BN(nextIntentId++);
    await program.methods
      .createIntentV0(createArgs(escrowId, 5_000_000, 5_000_000, 3600, await clusterNow()))
      .accounts({ owner: owner.publicKey, escrowMint: m.mint, ownerTokenAccount: ownerAta, tokenProgram: m.tokenProgram })
      .signers([owner])
      .rpc(CONFIRMED);
    const [escrowIntent] = deriveIntentPda(owner.publicKey, escrowId, program.programId);
    expect((await program.account.intentV0.fetch(escrowIntent)).fundingMode).to.equal(FUNDING_MODE_ESCROW);
    await expectFailure(revokeDelegated(m, owner, ownerAta, escrowIntent), "WrongFundingMode");
    await expectFailure(expire(escrowIntent), "WrongFundingMode");
    await recordHit(escrowIntent);
    await expectFailure(executeDelegated(m, owner.publicKey, ownerAta, escrowIntent, 5_000_000), "WrongFundingMode");
    // Escrow instructions on a delegated intent: there is no escrow token account to load.
    await expectFailure(
      program.methods
        .revokeIntentV0()
        .accountsPartial({
          owner: owner.publicKey,
          intent: longLived.intent,
          escrowMint: m.mint,
          ownerTokenAccount: ownerAta,
          tokenProgram: m.tokenProgram,
        })
        .signers([owner])
        .rpc(),
      "AccountNotInitialized"
    );
    await program.methods
      .revokeIntentV0()
      .accountsPartial({ owner: owner.publicKey, intent: escrowIntent, escrowMint: m.mint, ownerTokenAccount: ownerAta, tokenProgram: m.tokenProgram })
      .signers([owner])
      .rpc(CONFIRMED);
    await expectSpender(owner.publicKey, m, 65_000_000, 3);

    const expiresAt = Number((await program.account.intentV0.fetch(viaKeeper.intent)).expiresAt.toString());
    await waitForClusterAfter(expiresAt);
    await setConfig({ paused: true });
    try {
      // A third party closes it while paused: rent to the owner, reservation released.
      const rent = (await provider.connection.getAccountInfo(shortLived.intent))!.lamports;
      const lamportsBefore = await provider.connection.getBalance(owner.publicKey);
      const sig = await expire(shortLived.intent);
      expect(await provider.connection.getAccountInfo(shortLived.intent)).to.equal(null);
      expect((await provider.connection.getBalance(owner.publicKey)) - lamportsBefore).to.equal(rent);
      await expectSpender(owner.publicKey, m, 35_000_000, 2);
      // The approval cannot change without the owner: it stays at 65 until the owner's next action.
      await expectApproval(m, ownerAta, spenderPda, 65_000_000);
      expect((await tokenAccount(m, ownerAta)).amount.toString()).to.equal("100000000");
      const events = await eventsOf(sig);
      expect(events.map((e) => e.name)).to.deep.equal(["delegatedIntentExpiredV0", "ownerSpenderUpdatedV0"]);
      expect(events[0].data.caller.toBase58()).to.equal(attacker.publicKey.toBase58());
      expect(events[0].data.releasedAmount.toString()).to.equal("30000000");
      expect(events[1].data.reservedTotal.toString()).to.equal("35000000");
      expect(events[1].data.openIntents).to.equal(2);

      // The keeper closes expired delegated intents too (CoinGecko is never called).
      const step = await evaluateAndStepIntent({
        provider,
        program,
        coingecko: {
          fetchSnapshotByAssetId: async () => {
            throw new Error("CoinGecko must not be called for an expired intent");
          },
        } as unknown as CoinGeckoAttesterClient,
        attesterKeypair: TEST_ATTESTER,
        sequenceStore,
        keeperKeypair: keeper,
        intentPubkey: viaKeeper.intent,
      });
      expect(step.action).to.equal("expired");
      expect(step.reason).to.equal("Delegated intent expired; closed it and released its reservation (rent to the owner)");
      expect(await provider.connection.getAccountInfo(viaKeeper.intent)).to.equal(null);
      await expectSpender(owner.publicKey, m, 20_000_000, 1);

      // The owner's revoke works while paused and resyncs the approval: nothing left, so cleared.
      await revokeDelegated(m, owner, ownerAta, longLived.intent);
      await expectApproval(m, ownerAta, null, 0);
      await expectSpender(owner.publicKey, m, 0, 0);
    } finally {
      await setConfig({ paused: false });
    }
  });

  it("revoke leaves another app's approval untouched", async () => {
    const m = await setupMint(TOKEN_PROGRAM_ID);
    const { owner, ownerAta } = await newOwner(m, 100_000_000);
    const order = await createDelegated(m, owner, ownerAta, 40_000_000);
    const otherApp = Keypair.generate().publicKey;
    await approveChecked(provider.connection, authority, m.mint, ownerAta, otherApp, owner, 7_000_000, DECIMALS, [], CONFIRMED);
    const sig = await revokeDelegated(m, owner, ownerAta, order.intent);
    await expectApproval(m, ownerAta, otherApp, 7_000_000);
    await expectSpender(owner.publicKey, m, 0, 0);
    const events = await eventsOf(sig);
    expect(events[1].data.approvedAmount).to.equal(null);
  });
  it("revoke on a frozen owner token account closes the intent and releases its reservation without touching the approval", async () => {
    // The test controls the mint's freeze authority.
    const m = await setupMint(TOKEN_PROGRAM_ID, authority.publicKey);
    const { owner, ownerAta } = await newOwner(m, 100_000_000);
    const [spenderPda] = deriveOwnerSpenderPda(owner.publicKey, m.mint, program.programId);
    const first = await createDelegated(m, owner, ownerAta, 30_000_000);
    const second = await createDelegated(m, owner, ownerAta, 20_000_000);
    await expectApproval(m, ownerAta, spenderPda, 50_000_000);
    await freezeAccount(provider.connection, authority, ownerAta, m.mint, authority, [], CONFIRMED, m.tokenProgram);
    expect((await tokenAccount(m, ownerAta)).isFrozen).to.equal(true);

    // The reference keeper reports a frozen account without signing a reading: no run is in
    // progress, yet no tick is recorded and no attester sequence is consumed.
    const frozenStep = await keeperStep(first.intent);
    expect(frozenStep.action).to.equal("underfunded");
    expect(frozenStep.reason).to.equal(
      "underfunded / approval missing: the owner's token account is frozen (the token program refuses the transfer); the order stays Armed and is retried until it expires"
    );
    expect(frozenStep.txSignature).to.equal(undefined);
    const firstStored = await program.account.intentV0.fetch(first.intent);
    expect(firstStored.lastSequence.toString()).to.equal("0");
    expect(firstStored.confirmations).to.equal(0);

    // Another order still open: the approve CPI the token program would refuse is skipped.
    const rent = (await provider.connection.getAccountInfo(first.intent))!.lamports;
    const lamportsBefore = await provider.connection.getBalance(owner.publicKey);
    const sig = await revokeDelegated(m, owner, ownerAta, first.intent);
    expect(await provider.connection.getAccountInfo(first.intent)).to.equal(null);
    expect((await provider.connection.getBalance(owner.publicKey)) - lamportsBefore).to.equal(rent);
    await expectSpender(owner.publicKey, m, 20_000_000, 1);
    await expectApproval(m, ownerAta, spenderPda, 50_000_000);
    const events = await eventsOf(sig);
    expect(events.map((e) => e.name)).to.deep.equal(["intentRevokedV0", "ownerSpenderUpdatedV0"]);
    expect(events[1].data.reservedTotal.toString()).to.equal("20000000");
    expect(events[1].data.approvedAmount).to.equal(null);

    // The last order: the revoke CPI the token program would refuse is skipped too.
    await revokeDelegated(m, owner, ownerAta, second.intent);
    expect(await provider.connection.getAccountInfo(second.intent)).to.equal(null);
    await expectSpender(owner.publicKey, m, 0, 0);
    await expectApproval(m, ownerAta, spenderPda, 50_000_000);
    expect((await tokenAccount(m, ownerAta)).amount.toString()).to.equal("100000000");
  });

  it("Token-2022 CPI Guard: create is refused by the token program; revoke with another order open closes the intent without touching the approval; the last revoke clears it", async () => {
    const m = await setupMint(TOKEN_2022_PROGRAM_ID);
    const { owner, ownerAta } = await newOwner(m, 100_000_000);
    const [spenderPda] = deriveOwnerSpenderPda(owner.publicKey, m.mint, program.programId);
    const first = await createDelegated(m, owner, ownerAta, 30_000_000);
    const second = await createDelegated(m, owner, ownerAta, 20_000_000);
    await expectApproval(m, ownerAta, spenderPda, 50_000_000);

    // The owner turns CPI Guard on (the ATA grows to hold the extension first).
    await provider.sendAndConfirm(
      new Transaction().add(
        createReallocateInstruction(ownerAta, authority.publicKey, [ExtensionType.CpiGuard], owner.publicKey, [], TOKEN_2022_PROGRAM_ID),
        createEnableCpiGuardInstruction(ownerAta, owner.publicKey, [], TOKEN_2022_PROGRAM_ID)
      ),
      [owner],
      CONFIRMED
    );
    expect(getCpiGuard(await tokenAccount(m, ownerAta))?.lockCpi).to.equal(true);

    // Token-2022 refuses an approve made through CPI, so a new delegated order cannot be created.
    await expectFailure(
      createDelegated(m, owner, ownerAta, 10_000_000),
      "CPI Guard is enabled, and a program attempted to approve a delegate"
    );
    await expectSpender(owner.publicKey, m, 50_000_000, 2);

    // Another order open: the approve CPI is skipped, the intent still closes.
    const sig = await revokeDelegated(m, owner, ownerAta, first.intent);
    expect(await provider.connection.getAccountInfo(first.intent)).to.equal(null);
    await expectSpender(owner.publicKey, m, 20_000_000, 1);
    await expectApproval(m, ownerAta, spenderPda, 50_000_000);
    expect((await eventsOf(sig))[1].data.approvedAmount).to.equal(null);

    // The last order: Token-2022 allows a revoke through CPI under CPI Guard, so it is cleared.
    const lastSig = await revokeDelegated(m, owner, ownerAta, second.intent);
    expect(await provider.connection.getAccountInfo(second.intent)).to.equal(null);
    await expectSpender(owner.publicKey, m, 0, 0);
    await expectApproval(m, ownerAta, null, 0);
    expect((await eventsOf(lastSig))[1].data.approvedAmount.toString()).to.equal("0");
  });

  it("requires the owner's associated token account: a non-ATA owner token account is rejected in create, execute and revoke with OwnerTokenAccountNotAta", async () => {
    const m = await setupMint(TOKEN_PROGRAM_ID);
    const { owner, ownerAta } = await newOwner(m, 100_000_000);
    const [spenderPda] = deriveOwnerSpenderPda(owner.publicKey, m.mint, program.programId);
    // A second token account of the same owner and mint, at a keypair address.
    const auxiliary = await createAccount(provider.connection, authority, m.mint, owner.publicKey, Keypair.generate(), CONFIRMED, m.tokenProgram);
    await mintTo(provider.connection, authority, m.mint, auxiliary, authority, 100_000_000, [], CONFIRMED, m.tokenProgram);

    await expectFailure(createDelegated(m, owner, auxiliary, 40_000_000), "OwnerTokenAccountNotAta");
    expect(await provider.connection.getAccountInfo(spenderPda)).to.equal(null);
    await expectApproval(m, auxiliary, null, 0);

    const order = await createDelegated(m, owner, ownerAta, 40_000_000);
    // The auxiliary account approves the spender too, for the full spend.
    await approveChecked(provider.connection, authority, m.mint, auxiliary, spenderPda, owner, 40_000_000, DECIMALS, [], CONFIRMED);
    await recordHit(order.intent);
    await expectFailure(executeDelegated(m, owner.publicKey, ownerAta, order.intent, 40_000_000, { ownerTokenAccount: auxiliary }), "OwnerTokenAccountNotAta");
    expect((await tokenAccount(m, auxiliary)).amount.toString()).to.equal("100000000");
    await expectFailure(revokeDelegated(m, owner, auxiliary, order.intent), "OwnerTokenAccountNotAta");
    await expectSpender(owner.publicKey, m, 40_000_000, 1);
    await expectApproval(m, auxiliary, spenderPda, 40_000_000);

    await revokeDelegated(m, owner, ownerAta, order.intent);
    await expectSpender(owner.publicKey, m, 0, 0);
    await expectApproval(m, ownerAta, null, 0);
  });

  it("execute re-screens the mint: a mint closed and re-created at the same address with a transfer fee is rejected with MintTransferFeeNotSupported", async () => {
    // Token-2022 mint with a close authority, so it can be closed at supply 0 and re-created.
    const mintKp = Keypair.generate();
    const createMintTx = async (extensions: ExtensionType[]) => {
      const space = getMintLen(extensions);
      const tx = new Transaction().add(
        SystemProgram.createAccount({
          fromPubkey: authority.publicKey,
          newAccountPubkey: mintKp.publicKey,
          space,
          lamports: await provider.connection.getMinimumBalanceForRentExemption(space),
          programId: TOKEN_2022_PROGRAM_ID,
        }),
        createInitializeMintCloseAuthorityInstruction(mintKp.publicKey, authority.publicKey, TOKEN_2022_PROGRAM_ID)
      );
      if (extensions.includes(ExtensionType.TransferFeeConfig)) {
        tx.add(createInitializeTransferFeeConfigInstruction(mintKp.publicKey, null, null, 100, BigInt(1_000_000), TOKEN_2022_PROGRAM_ID));
      }
      tx.add(createInitializeMint2Instruction(mintKp.publicKey, DECIMALS, authority.publicKey, null, TOKEN_2022_PROGRAM_ID));
      await provider.sendAndConfirm(tx, [mintKp], CONFIRMED);
    };
    await createMintTx([ExtensionType.MintCloseAuthority]);
    const m = await mintCtx(mintKp.publicKey, TOKEN_2022_PROGRAM_ID);
    const { owner, ownerAta } = await newOwner(m, 100_000_000);
    const [spenderPda] = deriveOwnerSpenderPda(owner.publicKey, m.mint, program.programId);
    const order = await createDelegated(m, owner, ownerAta, 100_000_000);
    await recordHit(order.intent);

    // Supply back to 0, close the mint, re-create it at the same address with a transfer fee.
    await burnChecked(provider.connection, authority, ownerAta, m.mint, owner, 100_000_000, DECIMALS, [], CONFIRMED, TOKEN_2022_PROGRAM_ID);
    await closeAccount(provider.connection, authority, m.mint, authority.publicKey, authority, [], CONFIRMED, TOKEN_2022_PROGRAM_ID);
    expect(await provider.connection.getAccountInfo(m.mint)).to.equal(null);
    await createMintTx([ExtensionType.MintCloseAuthority, ExtensionType.TransferFeeConfig]);
    await mintTo(provider.connection, authority, m.mint, ownerAta, authority, 100_000_000, [], CONFIRMED, TOKEN_2022_PROGRAM_ID);
    // The approval survived the burn and the balance covers the spend: the funding checks pass.
    await expectApproval(m, ownerAta, spenderPda, 100_000_000);
    expect((await tokenAccount(m, ownerAta)).amount.toString()).to.equal("100000000");

    await expectFailure(executeDelegated(m, owner.publicKey, ownerAta, order.intent, 100_000_000), "MintTransferFeeNotSupported");
    expect((await tokenAccount(m, ownerAta)).amount.toString()).to.equal("100000000");
    expect("armed" in (await program.account.intentV0.fetch(order.intent)).status).to.equal(true);
    await expectSpender(owner.publicKey, m, 100_000_000, 1);

    // The owner can still cancel it.
    await revokeDelegated(m, owner, ownerAta, order.intent);
    await expectSpender(owner.publicKey, m, 0, 0);
  });
});
