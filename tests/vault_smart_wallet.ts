import * as anchor from "@coral-xyz/anchor";
import { BN, Program } from "@coral-xyz/anchor";
import * as multisig from "@sqds/multisig";
import {
  createAssociatedTokenAccount,
  createMint,
  getAccount,
  getAssociatedTokenAddressSync,
  mintTo,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import {
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  SYSVAR_INSTRUCTIONS_PUBKEY,
  Transaction,
  TransactionInstruction,
  TransactionMessage,
} from "@solana/web3.js";
import { expect } from "chai";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

import { IntentVault } from "../target/types/intent_vault";
import { TEST_ATTESTER } from "./shared_attester";
import { FileSequenceStore } from "../packages/attester/src";
import {
  buildEd25519AttestationIx,
  deriveEscrowPda,
  deriveIntentPda,
  deriveOwnerSpenderPda,
  FUNDING_MODE_DELEGATED,
  FUNDING_MODE_ESCROW,
  hashAssetId,
  MarketAttestationInput,
} from "../packages/sdk/src";

/**
 * A smart wallet owns intents: a 1-of-1 Squads v4 multisig whose vault PDA is the intent owner.
 * The Squads program and its ProgramConfig account are loaded into the local validator from
 * tests/fixtures (see Anchor.toml). Every owner action (create, revoke) is a Squads vault
 * transaction; the order fires through the normal keeper path.
 */

const ASSET_ID = "cg:bitcoin";
/** Fetch the blockhash, simulate, and confirm at one commitment ("Blockhash not found" otherwise). */
const CONFIRMED = { commitment: "confirmed", preflightCommitment: "confirmed" } as const;
const ASSET_HASH = hashAssetId(ASSET_ID);
const DECIMALS = 6;
const SPL_TOKEN_ACCOUNT_SIZE = 165;

describe("intent_vault — Squads v4 vault as intent owner", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = anchor.workspace.IntentVault as Program<IntentVault>;
  const connection = provider.connection;
  const authority = (provider.wallet as anchor.Wallet).payer;
  const member = Keypair.generate();
  const keeper = Keypair.generate();
  const destinationOwner = Keypair.generate();
  const treasuryOwner = Keypair.generate();
  const sequenceStore = new FileSequenceStore(
    join(mkdtempSync(join(tmpdir(), "basement-seq-")), "attester-sequences.json")
  );

  let multisigPda: PublicKey;
  let vault: PublicKey;
  let mint: PublicKey;
  let vaultAta: PublicKey;
  let destAta: PublicKey;
  let treasuryAta: PublicKey;
  let keeperAta: PublicKey;
  let nextIntentId = 31_000;
  const VAULT_TOKENS = 1_000_000_000; // 1,000.000000

  async function confirmed(signature: string): Promise<string> {
    const result = await connection.confirmTransaction(signature, "confirmed");
    if (result.value.err) throw new Error(`Transaction ${signature} failed: ${JSON.stringify(result.value.err)}`);
    return signature;
  }

  async function clusterNow(): Promise<number> {
    const slot = await connection.getSlot();
    return (await connection.getBlockTime(slot)) ?? Math.floor(Date.now() / 1000);
  }

  async function waitForClusterAfter(ts: number): Promise<void> {
    for (let attempt = 0; attempt < 60; attempt++) {
      if ((await clusterNow()) > ts) return;
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error(`Cluster clock did not pass ${ts}`);
  }

  /** Proposes, approves (1-of-1), and executes `instructions` as the Squads vault. */
  async function vaultExecute(instructions: TransactionInstruction[]): Promise<string> {
    const account = await multisig.accounts.Multisig.fromAccountAddress(connection, multisigPda, "processed");
    const transactionIndex = BigInt(account.transactionIndex.toString()) + 1n;
    const { blockhash } = await connection.getLatestBlockhash();
    await confirmed(
      await multisig.rpc.vaultTransactionCreate({
        connection,
        feePayer: member,
        multisigPda,
        transactionIndex,
        creator: member.publicKey,
        vaultIndex: 0,
        ephemeralSigners: 0,
        transactionMessage: new TransactionMessage({ payerKey: vault, recentBlockhash: blockhash, instructions }),
      })
    );
    await confirmed(
      await multisig.rpc.proposalCreate({ connection, feePayer: member, creator: member, multisigPda, transactionIndex })
    );
    await confirmed(
      await multisig.rpc.proposalApprove({ connection, feePayer: member, member, multisigPda, transactionIndex })
    );
    return confirmed(
      await multisig.rpc.vaultTransactionExecute({
        connection,
        feePayer: member,
        multisigPda,
        transactionIndex,
        member: member.publicKey,
        signers: [member],
      })
    );
  }

  before(async () => {
    for (const kp of [member, keeper]) {
      await connection.confirmTransaction(await connection.requestAirdrop(kp.publicKey, 5 * LAMPORTS_PER_SOL));
    }
    await program.methods
      .updateProtocolV0({
        treasuryTokenOwner: treasuryOwner.publicKey,
        protocolFeeBps: 25,
        keeperFeeBps: 10,
        maxAttestationAgeSecs: new BN(30),
        paused: false,
      })
      .accounts({ authority: authority.publicKey })
      .rpc();

    const [programConfigPda] = multisig.getProgramConfigPda({});
    const programConfig = await multisig.accounts.ProgramConfig.fromAccountAddress(connection, programConfigPda);
    const createKey = Keypair.generate();
    [multisigPda] = multisig.getMultisigPda({ createKey: createKey.publicKey });
    await confirmed(
      await multisig.rpc.multisigCreateV2({
        connection,
        treasury: programConfig.treasury,
        createKey,
        creator: member,
        multisigPda,
        configAuthority: null,
        threshold: 1,
        members: [{ key: member.publicKey, permissions: multisig.types.Permissions.all() }],
        timeLock: 0,
        rentCollector: null,
      })
    );
    [vault] = multisig.getVaultPda({ multisigPda, index: 0 });
    // The vault pays the intent (and spender) rent, like any owner.
    await provider.sendAndConfirm(
      new Transaction().add(
        SystemProgram.transfer({ fromPubkey: authority.publicKey, toPubkey: vault, lamports: LAMPORTS_PER_SOL })
      )
    );

    mint = await createMint(connection, authority, authority.publicKey, null, DECIMALS);
    vaultAta = getAssociatedTokenAddressSync(mint, vault, true);
    await createAssociatedTokenAccount(connection, authority, mint, vault, undefined, undefined, undefined, true);
    await mintTo(connection, authority, mint, vaultAta, authority, VAULT_TOKENS);
    destAta = await createAssociatedTokenAccount(connection, authority, mint, destinationOwner.publicKey);
    treasuryAta = await createAssociatedTokenAccount(connection, authority, mint, treasuryOwner.publicKey);
    keeperAta = await createAssociatedTokenAccount(connection, authority, mint, keeper.publicKey);
  });

  const createArgs = (intentId: BN, maxSpend: number, now: number) => ({
    intentId,
    destinationOwner: destinationOwner.publicKey,
    assetId: ASSET_ID,
    triggerCondition: { priceAtOrBelow: {} },
    targetPriceE8: new BN("5000000000000"), // $50,000.00
    minPoolLiquidityUsdE2: new BN(0),
    maxTop10HolderBps: 10_000,
    rejectMintAuthority: false,
    rejectFreezeAuthority: false,
    minSpendAmount: new BN(maxSpend),
    maxSpendAmount: new BN(maxSpend),
    requiredConfirmations: 1,
    confirmationCooldownSecs: new BN(0),
    expiresAt: new BN(now + 3600),
  });

  async function createIx(mode: "escrow" | "delegated", maxSpend: number): Promise<{ ix: TransactionInstruction; intent: PublicKey }> {
    const intentId = new BN(nextIntentId++);
    const args = createArgs(intentId, maxSpend, await clusterNow());
    const accounts = { owner: vault, escrowMint: mint, ownerTokenAccount: vaultAta, tokenProgram: TOKEN_PROGRAM_ID };
    const ix =
      mode === "escrow"
        ? await program.methods.createIntentV0(args).accounts(accounts).instruction()
        : await program.methods.createDelegatedIntentV0(args).accounts(accounts).instruction();
    return { ix, intent: deriveIntentPda(vault, intentId, program.programId)[0] };
  }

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
    await waitForClusterAfter(ts - 1);
  }

  const settleAccounts = (intent: PublicKey) => ({
    keeper: keeper.publicKey,
    owner: vault,
    intent,
    escrowMint: mint,
    ownerTokenAccount: vaultAta,
    destinationTokenAccount: destAta,
    treasuryTokenAccount: treasuryAta,
    keeperTokenAccount: keeperAta,
    tokenProgram: TOKEN_PROGRAM_ID,
  });

  const balances = async () => ({
    vault: (await getAccount(connection, vaultAta, "processed")).amount,
    dest: (await getAccount(connection, destAta, "processed")).amount,
    treasury: (await getAccount(connection, treasuryAta, "processed")).amount,
    keeper: (await getAccount(connection, keeperAta, "processed")).amount,
    vaultLamports: BigInt(await connection.getBalance(vault, "processed")),
  });

  it("escrow mode: the vault creates an order and a second one it revokes, via vault transactions; the first fires with exact balances", async () => {
    const start = await balances();
    const fired = await createIx("escrow", 100_000_000);
    await vaultExecute([fired.ix]);
    const stored = await program.account.intentV0.fetch(fired.intent);
    expect(stored.owner.toBase58()).to.equal(vault.toBase58());
    expect(stored.fundingMode).to.equal(FUNDING_MODE_ESCROW);
    const [escrow] = deriveEscrowPda(fired.intent, program.programId);
    expect((await getAccount(connection, escrow, "processed")).amount.toString()).to.equal("100000000");
    const intentRent = BigInt((await connection.getAccountInfo(fired.intent))!.lamports);
    const escrowRent = BigInt(await connection.getMinimumBalanceForRentExemption(SPL_TOKEN_ACCOUNT_SIZE));
    // The vault paid both rents (Squads pays the transaction fees from the member).
    expect((start.vaultLamports - (await balances()).vaultLamports).toString()).to.equal((intentRent + escrowRent).toString());

    const revoked = await createIx("escrow", 40_000_000);
    await vaultExecute([revoked.ix]);
    expect(((await balances()).vault).toString()).to.equal((BigInt(VAULT_TOKENS) - 140_000_000n).toString());
    const revokeIx = await program.methods
      .revokeIntentV0()
      .accountsPartial({ owner: vault, intent: revoked.intent, escrowMint: mint, ownerTokenAccount: vaultAta, tokenProgram: TOKEN_PROGRAM_ID })
      .instruction();
    await vaultExecute([revokeIx]);
    expect(await connection.getAccountInfo(revoked.intent)).to.equal(null);
    expect(((await balances()).vault).toString()).to.equal((BigInt(VAULT_TOKENS) - 100_000_000n).toString());

    await recordHit(fired.intent);
    const before = await balances();
    await program.methods
      .executeIntentV0({ spendAmount: new BN(100_000_000) })
      .accountsPartial(settleAccounts(fired.intent))
      .signers([keeper])
      .rpc(CONFIRMED);
    const after = await balances();
    // protocol = 250_000, keeper = 100_000, net = 99_650_000; nothing to refund (spend = max).
    expect((after.dest - before.dest).toString()).to.equal("99650000");
    expect((after.treasury - before.treasury).toString()).to.equal("250000");
    expect((after.keeper - before.keeper).toString()).to.equal("100000");
    expect(after.vault.toString()).to.equal(before.vault.toString());
    expect((after.vaultLamports - before.vaultLamports).toString()).to.equal((intentRent + escrowRent).toString());
    expect(await connection.getAccountInfo(fired.intent)).to.equal(null);
  });

  it("delegated mode: the vault approves its spender PDA via a vault transaction, revokes one order, and the other fires from the vault's token account", async () => {
    const [spender] = deriveOwnerSpenderPda(vault, mint, program.programId);
    const start = await balances();
    const fired = await createIx("delegated", 100_000_000);
    const revoked = await createIx("delegated", 30_000_000);
    await vaultExecute([fired.ix, revoked.ix]);
    let ata = await getAccount(connection, vaultAta, "processed");
    expect(ata.amount.toString()).to.equal(start.vault.toString());
    expect(ata.delegate?.toBase58()).to.equal(spender.toBase58());
    expect(ata.delegatedAmount.toString()).to.equal("130000000");
    let books = await program.account.ownerSpenderV0.fetch(spender);
    expect(books.owner.toBase58()).to.equal(vault.toBase58());
    expect(books.reservedTotal.toString()).to.equal("130000000");
    expect(books.openIntents).to.equal(2);
    expect((await program.account.intentV0.fetch(fired.intent)).fundingMode).to.equal(FUNDING_MODE_DELEGATED);

    const revokeIx = await program.methods
      .revokeDelegatedIntentV0()
      .accountsPartial({
        owner: vault,
        intent: revoked.intent,
        ownerSpender: spender,
        escrowMint: mint,
        ownerTokenAccount: vaultAta,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .instruction();
    await vaultExecute([revokeIx]);
    expect(await connection.getAccountInfo(revoked.intent)).to.equal(null);
    ata = await getAccount(connection, vaultAta, "processed");
    expect(ata.delegatedAmount.toString()).to.equal("100000000");
    books = await program.account.ownerSpenderV0.fetch(spender);
    expect(books.reservedTotal.toString()).to.equal("100000000");
    expect(books.openIntents).to.equal(1);

    await recordHit(fired.intent);
    const before = await balances();
    const intentRent = BigInt((await connection.getAccountInfo(fired.intent))!.lamports);
    await program.methods
      .executeDelegatedIntentV0({ spendAmount: new BN(100_000_000) })
      .accountsPartial({ ...settleAccounts(fired.intent), ownerSpender: spender })
      .signers([keeper])
      .rpc(CONFIRMED);
    const after = await balances();
    expect((before.vault - after.vault).toString()).to.equal("100000000");
    expect((after.dest - before.dest).toString()).to.equal("99650000");
    expect((after.treasury - before.treasury).toString()).to.equal("250000");
    expect((after.keeper - before.keeper).toString()).to.equal("100000");
    expect((after.vaultLamports - before.vaultLamports).toString()).to.equal(intentRent.toString());
    ata = await getAccount(connection, vaultAta, "processed");
    expect(ata.delegate).to.equal(null);
    expect(ata.delegatedAmount.toString()).to.equal("0");
    books = await program.account.ownerSpenderV0.fetch(spender);
    expect(books.reservedTotal.toString()).to.equal("0");
    expect(books.openIntents).to.equal(0);
  });
});
