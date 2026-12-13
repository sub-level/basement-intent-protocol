import * as anchor from "@coral-xyz/anchor";
import { BN, Program } from "@coral-xyz/anchor";
import {
  createAssociatedTokenAccount,
  createMint,
  getAccount,
  mintTo,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import {
  Keypair,
  PublicKey,
  sendAndConfirmTransaction,
  SystemProgram,
  SYSVAR_INSTRUCTIONS_PUBKEY,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import { expect } from "chai";
import { createHash } from "crypto";

import { IntentVault } from "../target/types/intent_vault";
import { TEST_ATTESTER } from "./shared_attester";
import {
  buildCreateIntentV0Instruction,
  buildEd25519AttestationIx,
  buildRecordTickV1Instruction,
  COIN_ASSET_NEUTRAL_GUARDS,
  deriveEscrowPda,
  deriveIntentPda,
  deriveProtocolConfigPda,
  FLAG_FREEZE_AUTHORITY_ACTIVE,
  FLAG_MINT_AUTHORITY_ACTIVE,
  INTENT_STATUS_ARMED,
  INTENT_V0_STATUS_OFFSET,
  MarketAttestationInput,
} from "../packages/sdk/src";

/** Independent SHA-256 of the UTF-8 asset id (the spec for `asset_id_hash`). */
function sha256(text: string): number[] {
  return Array.from(createHash("sha256").update(text, "utf8").digest());
}

async function expectAnchorError(
  promise: Promise<unknown>,
  expectedCode: string
): Promise<void> {
  let succeeded = false;
  try {
    await promise;
    succeeded = true;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    expect(message).to.include(expectedCode);
  }
  // Outside the try: the "succeeded" failure must not be caught and matched against the code.
  if (succeeded) {
    expect.fail(`Expected Anchor error ${expectedCode}, but transaction succeeded`);
  }
}

interface ParsedEvent {
  name: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  data: any;
}

/** Reads the confirmed transaction logs and decodes every `emit!` event with the IDL coder. */
async function eventsOf(
  provider: anchor.AnchorProvider,
  program: Program<IntentVault>,
  signature: string
): Promise<ParsedEvent[]> {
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

/**
 * Exact `IntentV0` account size from the field layout: 8 (discriminator) + 32 owner + 8 intent_id
 * + 32 escrow_mint + 32 destination_owner + 32 asset_id_hash + 1 trigger_condition
 * + 8 target_price_e8 + 8 min_pool_liquidity_usd_e2 + 2 max_top10_holder_bps
 * + 1 reject_mint_authority + 1 reject_freeze_authority + 8 min_spend_amount + 8 max_spend_amount
 * + 1 required_confirmations + 8 confirmation_cooldown_secs + 1 confirmations
 * + 8 last_attestation_ts + 8 last_attested_price_e8 + 8 expires_at + 1 status + 1 bump
 * + 1 escrow_bump + (4 + 64) asset_id + 2 protocol_fee_bps + 2 keeper_fee_bps + 8 last_sequence
 * + 8 last_source_updated_at + 8 last_counted_ts + 56 _reserved = 370 bytes.
 */
const INTENT_V0_ACCOUNT_SIZE = 370;
/** SPL Token account size (base layout, no extensions). */
const SPL_TOKEN_ACCOUNT_SIZE = 165;

/** Cluster `Clock::unix_timestamp` of the slot that confirmed `signature` (its block time). */
async function blockTimeOf(
  provider: anchor.AnchorProvider,
  signature: string
): Promise<number> {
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

/** Sends `ix` with `feePayer` paying the fee, so other signers' lamport deltas are fee-free. */
async function sendPaidBy(
  provider: anchor.AnchorProvider,
  ix: TransactionInstruction,
  feePayer: Keypair,
  otherSigners: Keypair[] = []
): Promise<string> {
  const tx = new Transaction().add(ix);
  tx.feePayer = feePayer.publicKey;
  return sendAndConfirmTransaction(provider.connection, tx, [feePayer, ...otherSigners], {
    commitment: "confirmed",
  });
}

async function sendWithEd25519(
  provider: anchor.AnchorProvider,
  ed25519Ix: anchor.web3.TransactionInstruction,
  recordTickIx: anchor.web3.TransactionInstruction,
  signers: Keypair[]
): Promise<string> {
  const tx = new Transaction().add(ed25519Ix, recordTickIx);
  // "confirmed", so a following transaction simulated at "confirmed" sees the tick.
  return provider.sendAndConfirm(tx, signers, { commitment: "confirmed" });
}

describe("intent_vault — market-gated onchain intents", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);

  const program = anchor.workspace.IntentVault as Program<IntentVault>;
  const authority = (provider.wallet as anchor.Wallet).payer;

  const attester = TEST_ATTESTER;
  const rogueAttester = Keypair.generate();
  const treasuryOwner = Keypair.generate();
  const destinationOwner = Keypair.generate();
  const keeper = Keypair.generate();

  const PROTOCOL_FEE_BPS = 25; // 0.25%
  const KEEPER_FEE_BPS = 10; // 0.10%
  const MAX_ATTESTATION_AGE_SECS = 30;
  const DECIMALS = 6; // USDC-like 6 decimals

  let escrowMint: PublicKey;
  let ownerTokenAccount: PublicKey;
  let destinationTokenAccount: PublicKey;
  let treasuryTokenAccount: PublicKey;
  let keeperTokenAccount: PublicKey;
  let protocolConfigPda: PublicKey;

  // BONK mint: a long-tail SPL token priced via CoinGecko onchain endpoints.
  const solAssetId = "sol:DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
  const assetIdHash = Buffer.from(sha256(solAssetId));
  const intentId1 = new BN(1);
  const maxSpendAmount = new BN(100_000_000); // 100.000000 USDC
  const targetPriceE8 = new BN("12000000000"); // $120.00
  const minLiquidityUsdE2 = new BN(25_000_000); // $250,000.00
  const maxTop10HolderBps = 4000; // 40.00%

  let intent1Pda: PublicKey;
  let escrow1Pda: PublicKey;
  /** Block time of intent 1's creation: its replay floor. */
  let intent1CreatedAt: number;

  before(async () => {
    // Fund keeper for tx fees
    const sig = await provider.connection.requestAirdrop(
      keeper.publicKey,
      2 * anchor.web3.LAMPORTS_PER_SOL
    );
    await provider.connection.confirmTransaction(sig);

    [protocolConfigPda] = deriveProtocolConfigPda(program.programId);
    [intent1Pda] = deriveIntentPda(authority.publicKey, intentId1, program.programId);
    [escrow1Pda] = deriveEscrowPda(intent1Pda, program.programId);

    escrowMint = await createMint(
      provider.connection,
      authority,
      authority.publicKey,
      null,
      DECIMALS
    );

    ownerTokenAccount = await createAssociatedTokenAccount(
      provider.connection,
      authority,
      escrowMint,
      authority.publicKey
    );
    destinationTokenAccount = await createAssociatedTokenAccount(
      provider.connection,
      authority,
      escrowMint,
      destinationOwner.publicKey
    );
    treasuryTokenAccount = await createAssociatedTokenAccount(
      provider.connection,
      authority,
      escrowMint,
      treasuryOwner.publicKey
    );
    keeperTokenAccount = await createAssociatedTokenAccount(
      provider.connection,
      authority,
      escrowMint,
      keeper.publicKey
    );

    // Mint 500 USDC to owner
    await mintTo(
      provider.connection,
      authority,
      escrowMint,
      ownerTokenAccount,
      authority,
      500_000_000
    );
  });

  async function clusterNow(): Promise<number> {
    const slot = await provider.connection.getSlot();
    const blockTime = await provider.connection.getBlockTime(slot);
    return blockTime ?? Math.floor(Date.now() / 1000);
  }

  /** A fresh attestation timestamp strictly after the intent's creation (its replay floor). */
  async function freshTsAfter(createdAt: number): Promise<number> {
    return Math.max(await clusterNow(), createdAt + 1);
  }

  /** A fresh attestation timestamp strictly after the intent's stored `last_attestation_ts`. */
  async function freshTsAfterLast(intent: PublicKey): Promise<number> {
    const stored = await program.account.intentV0.fetch(intent);
    return Math.max(await clusterNow(), Number(stored.lastAttestationTs.toString()) + 1);
  }

  /** The program's ProgramData account (BPF upgradeable loader PDA of the program id). */
  const [programData] = PublicKey.findProgramAddressSync(
    [program.programId.toBuffer()],
    new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111")
  );

  it("rejects initialize_protocol_v0 from a signer that is not the program upgrade authority", async () => {
    // The local validator deploys the program upgradeable, with the provider wallet as upgrade
    // authority. ProgramData layout: u32 tag (3) + u64 slot + u8 option (1) + 32-byte authority.
    const programDataInfo = await provider.connection.getAccountInfo(programData);
    expect(programDataInfo?.owner.toBase58()).to.equal(
      "BPFLoaderUpgradeab1e11111111111111111111111"
    );
    expect(programDataInfo?.data.readUInt32LE(0)).to.equal(3);
    expect(programDataInfo?.data[12]).to.equal(1);
    expect(new PublicKey(programDataInfo!.data.subarray(13, 45)).toBase58()).to.equal(
      authority.publicKey.toBase58()
    );

    const frontRunner = Keypair.generate();
    const airdrop = await provider.connection.requestAirdrop(
      frontRunner.publicKey,
      anchor.web3.LAMPORTS_PER_SOL
    );
    await provider.connection.confirmTransaction(airdrop);

    await expectAnchorError(
      program.methods
        .initializeProtocolV0({
          treasuryTokenOwner: frontRunner.publicKey,
          attester: frontRunner.publicKey,
          protocolFeeBps: PROTOCOL_FEE_BPS,
          keeperFeeBps: KEEPER_FEE_BPS,
          maxAttestationAgeSecs: new BN(MAX_ATTESTATION_AGE_SECS),
        })
        .accounts({ authority: frontRunner.publicKey, programData })
        .signers([frontRunner])
        .rpc(),
      "UnauthorizedInitializer"
    );
    // Nothing was created: the deployer can still initialize.
    expect(await provider.connection.getAccountInfo(protocolConfigPda)).to.equal(null);

    // A ProgramData that does not belong to this program is rejected by the `program` constraint.
    await expectAnchorError(
      program.methods
        .initializeProtocolV0({
          treasuryTokenOwner: frontRunner.publicKey,
          attester: frontRunner.publicKey,
          protocolFeeBps: PROTOCOL_FEE_BPS,
          keeperFeeBps: KEEPER_FEE_BPS,
          maxAttestationAgeSecs: new BN(MAX_ATTESTATION_AGE_SECS),
        })
        .accounts({ authority: frontRunner.publicKey, programData: SystemProgram.programId })
        .signers([frontRunner])
        .rpc(),
      "AccountOwnedByWrongProgram"
    );
    expect(await provider.connection.getAccountInfo(protocolConfigPda)).to.equal(null);
  });

  it("bounds max_attestation_age_secs to 1..=60 at initialize (InvalidAttestationAge)", async () => {
    for (const maxAge of [0, 61, 300]) {
      await expectAnchorError(
        program.methods
          .initializeProtocolV0({
            treasuryTokenOwner: treasuryOwner.publicKey,
            attester: attester.publicKey,
            protocolFeeBps: PROTOCOL_FEE_BPS,
            keeperFeeBps: KEEPER_FEE_BPS,
            maxAttestationAgeSecs: new BN(maxAge),
          })
          .accounts({ authority: authority.publicKey, programData })
          .rpc(),
        "InvalidAttestationAge"
      );
    }
    // Nothing was created: the next test initializes with 30 s.
    expect(await provider.connection.getAccountInfo(protocolConfigPda)).to.equal(null);
  });

  it("initializes protocol config with exact parameters", async () => {
    await program.methods
      .initializeProtocolV0({
        treasuryTokenOwner: treasuryOwner.publicKey,
        attester: attester.publicKey,
        protocolFeeBps: PROTOCOL_FEE_BPS,
        keeperFeeBps: KEEPER_FEE_BPS,
        maxAttestationAgeSecs: new BN(MAX_ATTESTATION_AGE_SECS),
      })
      .accounts({
        authority: authority.publicKey,
        programData,
      })
      .rpc();

    const config = await program.account.protocolConfigV0.fetch(protocolConfigPda);
    expect(config.authority.toBase58()).to.equal(authority.publicKey.toBase58());
    expect(config.treasuryTokenOwner.toBase58()).to.equal(treasuryOwner.publicKey.toBase58());
    expect(config.attester.toBase58()).to.equal(attester.publicKey.toBase58());
    expect(config.protocolFeeBps).to.equal(PROTOCOL_FEE_BPS);
    expect(config.keeperFeeBps).to.equal(KEEPER_FEE_BPS);
    expect(config.maxAttestationAgeSecs.toString()).to.equal(
      MAX_ATTESTATION_AGE_SECS.toString()
    );
    expect(config.paused).to.equal(false);
  });

  it("creates an armed sol: intent via the SDK builder, stores asset_id + onchain hash, escrows exact USDC", async () => {
    const now = await clusterNow();
    const expiresAt = new BN(now + 3600);
    const args = {
      intentId: intentId1,
      destinationOwner: destinationOwner.publicKey,
      triggerCondition: "priceAtOrBelow" as const,
      targetPriceE8,
      minPoolLiquidityUsdE2: minLiquidityUsdE2,
      maxTop10HolderBps,
      rejectMintAuthority: true,
      rejectFreezeAuthority: true,
      minSpendAmount: new BN(50_000_000),
      maxSpendAmount,
      requiredConfirmations: 2,
      confirmationCooldownSecs: new BN(10),
      expiresAt,
    };

    const built = buildCreateIntentV0Instruction(authority.publicKey, solAssetId, args, {
      escrowMint,
      tokenProgram: TOKEN_PROGRAM_ID,
      programId: program.programId,
    });

    // The SDK builder must produce byte-identical data and the same account metas as the
    // IDL-driven Anchor client.
    const anchorIx = await program.methods
      .createIntentV0({
        intentId: intentId1,
        destinationOwner: destinationOwner.publicKey,
        assetId: solAssetId,
        triggerCondition: { priceAtOrBelow: {} },
        targetPriceE8,
        minPoolLiquidityUsdE2: minLiquidityUsdE2,
        maxTop10HolderBps,
        rejectMintAuthority: true,
        rejectFreezeAuthority: true,
        minSpendAmount: new BN(50_000_000),
        maxSpendAmount,
        requiredConfirmations: 2,
        confirmationCooldownSecs: new BN(10),
        expiresAt,
      })
      .accounts({
        owner: authority.publicKey,
        escrowMint,
        ownerTokenAccount,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .instruction();
    expect(built.instruction.data.toString("hex")).to.equal(anchorIx.data.toString("hex"));
    expect(
      built.instruction.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable])
    ).to.deep.equal(anchorIx.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]));
    expect(built.intent.toBase58()).to.equal(intent1Pda.toBase58());
    expect(built.escrowTokenAccount.toBase58()).to.equal(escrow1Pda.toBase58());

    const sig = await provider.sendAndConfirm(new Transaction().add(built.instruction), []);
    intent1CreatedAt = await blockTimeOf(provider, sig);

    const intentInfo = await provider.connection.getAccountInfo(intent1Pda);
    expect(intentInfo?.data.length).to.equal(INTENT_V0_ACCOUNT_SIZE);
    expect(intentInfo?.lamports).to.equal(
      await provider.connection.getMinimumBalanceForRentExemption(INTENT_V0_ACCOUNT_SIZE)
    );

    const intent = await program.account.intentV0.fetch(intent1Pda);
    expect(intent.owner.toBase58()).to.equal(authority.publicKey.toBase58());
    expect(intent.intentId.toString()).to.equal("1");
    expect(intent.escrowMint.toBase58()).to.equal(escrowMint.toBase58());
    expect(intent.destinationOwner.toBase58()).to.equal(destinationOwner.publicKey.toBase58());
    expect(intent.assetId).to.equal(solAssetId);
    expect(intent.assetIdHash).to.deep.equal(sha256(solAssetId));
    expect(intent.triggerCondition).to.deep.equal({ priceAtOrBelow: {} });
    expect(intent.targetPriceE8.toString()).to.equal("12000000000");
    expect(intent.minPoolLiquidityUsdE2.toString()).to.equal("25000000");
    expect(intent.maxTop10HolderBps).to.equal(4000);
    expect(intent.rejectMintAuthority).to.equal(true);
    expect(intent.rejectFreezeAuthority).to.equal(true);
    expect(intent.minSpendAmount.toString()).to.equal("50000000");
    expect(intent.maxSpendAmount.toString()).to.equal("100000000");
    expect(intent.requiredConfirmations).to.equal(2);
    expect(intent.confirmationCooldownSecs.toString()).to.equal("10");
    expect(intent.confirmations).to.equal(0);
    // The replay floor starts at the creation slot's clock time.
    expect(intent.lastAttestationTs.toString()).to.equal(intent1CreatedAt.toString());
    expect(intent.lastAttestedPriceE8.toString()).to.equal("0");
    expect(intent.expiresAt.toString()).to.equal(expiresAt.toString());
    expect(intent.status).to.deep.equal({ armed: {} });
    // Fees fixed from the config at create; sequence, source time and last counted hit start at 0.
    expect(intent.protocolFeeBps).to.equal(PROTOCOL_FEE_BPS);
    expect(intent.keeperFeeBps).to.equal(KEEPER_FEE_BPS);
    expect(intent.lastSequence.toString()).to.equal("0");
    expect(intent.lastSourceUpdatedAt.toString()).to.equal("0");
    expect(intent.lastCountedTs.toString()).to.equal("0");
    // Escrow mode is funding_mode 0, the first byte carved out of the former 56-byte reserve.
    expect(intent.fundingMode).to.equal(0);
    expect(intent.reserved).to.deep.equal(new Array(55).fill(0));

    const escrowAccount = await getAccount(provider.connection, escrow1Pda);
    expect(escrowAccount.amount.toString()).to.equal("100000000");

    const events = await eventsOf(provider, program, sig);
    expect(events.length).to.equal(1);
    expect(events[0].name).to.equal("intentCreatedV0");
    expect(events[0].data.intent.toBase58()).to.equal(intent1Pda.toBase58());
    expect(events[0].data.owner.toBase58()).to.equal(authority.publicKey.toBase58());
    expect(events[0].data.assetId).to.equal(solAssetId);
    expect(events[0].data.assetIdHash).to.deep.equal(sha256(solAssetId));
    expect(events[0].data.triggerCondition).to.deep.equal({ priceAtOrBelow: {} });
    expect(events[0].data.targetPriceE8.toString()).to.equal("12000000000");
    expect(events[0].data.maxSpendAmount.toString()).to.equal("100000000");
    expect(events[0].data.expiresAt.toString()).to.equal(expiresAt.toString());
  });

  it("blocks tick without Ed25519 signature, with rogue attester, or tampered payload", async () => {
    const now = await freshTsAfter(intent1CreatedAt);
    const validAttestation: MarketAttestationInput = {
      priceE8: new BN("11500000000"), // $115.00 <= $120.00 target
      poolLiquidityUsdE2: new BN(50_000_000), // $500k
      top10HolderBps: 2500,
      securityFlags: 0,
      timestamp: new BN(now),
      sequence: new BN(1),
      sourceUpdatedAt: new BN(now),
    };

    // 1. Missing Ed25519 instruction
    await expectAnchorError(
      program.methods
        .recordTickV1(validAttestation)
        .accounts({
          keeper: keeper.publicKey,
          intent: intent1Pda,
          instructionsSysvar: SYSVAR_INSTRUCTIONS_PUBKEY,
        })
        .signers([keeper])
        .rpc(),
      "InvalidEd25519Instruction"
    );

    // 2. Signed by rogue attester
    const rogueIx = buildEd25519AttestationIx(
      rogueAttester,
      program.programId,
      intent1Pda,
      assetIdHash,
      validAttestation
    );
    const tickIx = await program.methods
      .recordTickV1(validAttestation)
      .accounts({
        keeper: keeper.publicKey,
        intent: intent1Pda,
        instructionsSysvar: SYSVAR_INSTRUCTIONS_PUBKEY,
      })
      .instruction();

    await expectAnchorError(
      sendWithEd25519(provider, rogueIx, tickIx, [keeper]),
      "InvalidAttester"
    );

    // 3. Tampered payload (attester signed $115, keeper submits $114)
    const honestIx = buildEd25519AttestationIx(
      attester,
      program.programId,
      intent1Pda,
      assetIdHash,
      validAttestation
    );
    const tamperedTickIx = await program.methods
      .recordTickV1({
        ...validAttestation,
        priceE8: new BN("11400000000"),
      })
      .accounts({
        keeper: keeper.publicKey,
        intent: intent1Pda,
        instructionsSysvar: SYSVAR_INSTRUCTIONS_PUBKEY,
      })
      .instruction();

    await expectAnchorError(
      sendWithEd25519(provider, honestIx, tamperedTickIx, [keeper]),
      "AttestationPayloadMismatch"
    );
  });

  it("rejects zero-price and stale attestations; a signed miss on any guard or the trigger resets confirmations and advances the replay floor", async () => {
    const now = await freshTsAfterLast(intent1Pda);
    const base: MarketAttestationInput = {
      priceE8: new BN("11500000000"),
      poolLiquidityUsdE2: new BN(50_000_000),
      top10HolderBps: 2500,
      securityFlags: 0,
      timestamp: new BN(now),
      sequence: new BN(1),
      sourceUpdatedAt: new BN(now),
    };
    const tickTx = async (att: MarketAttestationInput): Promise<string> =>
      sendWithEd25519(
        provider,
        buildEd25519AttestationIx(attester, program.programId, intent1Pda, assetIdHash, att),
        await program.methods
          .recordTickV1(att)
          .accounts({
            keeper: keeper.publicKey,
            intent: intent1Pda,
            instructionsSysvar: SYSVAR_INSTRUCTIONS_PUBKEY,
          })
          .instruction(),
        [keeper]
      );

    // Unusable readings fail closed and leave the intent untouched.
    const rejected: Array<{ att: MarketAttestationInput; err: string }> = [
      { att: { ...base, priceE8: new BN(0) }, err: "ZeroPrice" },
      { att: { ...base, timestamp: new BN(now - 60) }, err: "StaleAttestation" },
    ];
    for (const c of rejected) {
      await expectAnchorError(tickTx(c.att), c.err);
    }
    let intent = await program.account.intentV0.fetch(intent1Pda);
    expect(intent.confirmations).to.equal(0);
    expect(intent.lastAttestationTs.toString()).to.equal(intent1CreatedAt.toString());

    // Signed, fresh readings that fail a guard or the trigger are recorded as misses.
    const misses: Array<{ att: Partial<MarketAttestationInput>; reason: string }> = [
      { att: { poolLiquidityUsdE2: new BN(1_000_000) }, reason: "insufficientPoolLiquidity" }, // $10k < $250k
      { att: { top10HolderBps: 8500 }, reason: "holderConcentrationTooHigh" }, // 85% > 40%
      { att: { securityFlags: FLAG_MINT_AUTHORITY_ACTIVE }, reason: "mintAuthorityActive" },
      { att: { securityFlags: FLAG_FREEZE_AUTHORITY_ACTIVE }, reason: "freezeAuthorityActive" },
      { att: { priceE8: new BN("13500000000") }, reason: "triggerConditionNotMet" }, // $135 > $120
    ];
    for (let i = 0; i < misses.length; i++) {
      const att: MarketAttestationInput = {
        ...base,
        ...misses[i].att,
        timestamp: new BN(now + i), // each strictly newer than the previous miss
        sequence: new BN(i + 1), // the attester's counter for this intent: 1, 2, ...
        sourceUpdatedAt: new BN(now + i),
      };
      const sig = await tickTx(att);
      intent = await program.account.intentV0.fetch(intent1Pda);
      expect(intent.confirmations).to.equal(0);
      expect(intent.lastAttestationTs.toString()).to.equal(att.timestamp.toString());
      expect(intent.lastAttestedPriceE8.toString()).to.equal(att.priceE8.toString());
      expect(intent.lastSequence.toString()).to.equal(String(i + 1));
      // Misses never move the counted-hit source time.
      expect(intent.lastSourceUpdatedAt.toString()).to.equal("0");

      const events = await eventsOf(provider, program, sig);
      expect(events.length).to.equal(1);
      expect(events[0].name).to.equal("intentTickMissedV0");
      expect(events[0].data.intent.toBase58()).to.equal(intent1Pda.toBase58());
      expect(events[0].data.assetId).to.equal(solAssetId);
      expect(events[0].data.priceE8.toString()).to.equal(att.priceE8.toString());
      expect(events[0].data.attestationTs.toString()).to.equal(att.timestamp.toString());
      expect(events[0].data.reason).to.deep.equal({ [misses[i].reason]: {} });
      expect(events[0].data.previousConfirmations).to.equal(0);
      expect(events[0].data.sequence.toString()).to.equal(String(i + 1));
      expect(events[0].data.sourceUpdatedAt.toString()).to.equal(att.sourceUpdatedAt.toString());
    }

    // The miss advanced the replay floor: re-submitting the last miss is a replay.
    await expectAnchorError(
      tickTx({ ...base, ...misses[4].att, timestamp: new BN(now + 4), sequence: new BN(5), sourceUpdatedAt: new BN(now + 4) }),
      "ReplayAttestation"
    );
    // A newer timestamp with an already-used sequence is rejected: each signed reading counts once.
    for (const usedSequence of [5, 1]) {
      await expectAnchorError(
        tickTx({ ...base, timestamp: new BN(now + 5), sequence: new BN(usedSequence), sourceUpdatedAt: new BN(now + 5) }),
        "StaleSequence"
      );
    }
    // CoinGecko's update time cannot be after the attester's observation.
    await expectAnchorError(
      tickTx({ ...base, timestamp: new BN(now + 5), sequence: new BN(6), sourceUpdatedAt: new BN(now + 6) }),
      "InvalidSourceTimestamp"
    );
    intent = await program.account.intentV0.fetch(intent1Pda);
    expect(intent.lastSequence.toString()).to.equal("5");
    expect(intent.lastAttestationTs.toString()).to.equal((now + 4).toString());

    // A fresh signature over a price CoinGecko last updated more than 900 s ago is a miss.
    const staleSource: MarketAttestationInput = {
      ...base,
      timestamp: new BN(now + 5),
      sequence: new BN(6),
      sourceUpdatedAt: new BN(now - 1000),
    };
    const staleSig = await tickTx(staleSource);
    intent = await program.account.intentV0.fetch(intent1Pda);
    expect(intent.confirmations).to.equal(0);
    expect(intent.lastSequence.toString()).to.equal("6");
    expect(intent.lastAttestationTs.toString()).to.equal((now + 5).toString());
    const staleEvents = await eventsOf(provider, program, staleSig);
    expect(staleEvents[0].name).to.equal("intentTickMissedV0");
    expect(staleEvents[0].data.reason).to.deep.equal({ sourceStale: {} });
  });

  it("requires 2 spaced confirmations, blocks replay & overspend, then settles exact fees + refund", async () => {
    const t1 = await freshTsAfterLast(intent1Pda);
    // Sequences 1-6 were used by the misses above.
    const tick1: MarketAttestationInput = {
      priceE8: new BN("11800000000"), // $118.00
      poolLiquidityUsdE2: new BN(50_000_000),
      top10HolderBps: 2000,
      securityFlags: 0,
      timestamp: new BN(t1),
      sequence: new BN(7),
      sourceUpdatedAt: new BN(t1),
    };

    // Submit Tick 1 with the SDK's IDL-free builder, which must match the Anchor client exactly.
    const sdkTickIx = buildRecordTickV1Instruction(keeper.publicKey, intent1Pda, tick1, program.programId);
    const anchorTickIx = await program.methods
      .recordTickV1(tick1)
      .accounts({
        keeper: keeper.publicKey,
        intent: intent1Pda,
        instructionsSysvar: SYSVAR_INSTRUCTIONS_PUBKEY,
      })
      .instruction();
    expect(sdkTickIx.data.toString("hex")).to.equal(anchorTickIx.data.toString("hex"));
    expect(
      sdkTickIx.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable])
    ).to.deep.equal(anchorTickIx.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]));
    await sendWithEd25519(
      provider,
      buildEd25519AttestationIx(attester, program.programId, intent1Pda, assetIdHash, tick1),
      sdkTickIx,
      [keeper]
    );

    let intent = await program.account.intentV0.fetch(intent1Pda);
    expect(intent.confirmations).to.equal(1);
    expect(intent.lastSequence.toString()).to.equal("7");
    expect(intent.lastSourceUpdatedAt.toString()).to.equal(t1.toString());
    expect(intent.lastAttestedPriceE8.toString()).to.equal("11800000000");

    // Cannot execute after only 1 tick
    await expectAnchorError(
      program.methods
        .executeIntentV0({ spendAmount: new BN(80_000_000) })
        .accounts({
          keeper: keeper.publicKey,
          owner: authority.publicKey,
          intent: intent1Pda,
          escrowMint,
          destinationTokenAccount,
          ownerTokenAccount,
          treasuryTokenAccount,
          keeperTokenAccount,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .signers([keeper])
        .rpc(),
      "InsufficientConfirmations"
    );

    // Replay same timestamp must fail
    await expectAnchorError(
      sendWithEd25519(
        provider,
        buildEd25519AttestationIx(attester, program.programId, intent1Pda, assetIdHash, tick1),
        await program.methods
          .recordTickV1(tick1)
          .accounts({
            keeper: keeper.publicKey,
            intent: intent1Pda,
            instructionsSysvar: SYSVAR_INSTRUCTIONS_PUBKEY,
          })
          .instruction(),
        [keeper]
      ),
      "ReplayAttestation"
    );

    // Cooldown not elapsed (only +1s when 10s required)
    const tickTooSoon: MarketAttestationInput = {
      ...tick1,
      timestamp: new BN(t1 + 1),
      sequence: new BN(8),
      sourceUpdatedAt: new BN(t1 + 1),
    };
    await expectAnchorError(
      sendWithEd25519(
        provider,
        buildEd25519AttestationIx(
          attester,
          program.programId,
          intent1Pda,
          assetIdHash,
          tickTooSoon
        ),
        await program.methods
          .recordTickV1(tickTooSoon)
          .accounts({
            keeper: keeper.publicKey,
            intent: intent1Pda,
            instructionsSysvar: SYSVAR_INSTRUCTIONS_PUBKEY,
          })
          .instruction(),
        [keeper]
      ),
      "CooldownNotElapsed"
    );

    // Wait until the 10s cooldown has passed on the cluster clock and submit Tick 2
    while ((await clusterNow()) < t1 + 10) {
      await new Promise((r) => setTimeout(r, 500));
    }
    const t2 = await clusterNow();
    const tick2Ts = Math.max(t2, t1 + 10);
    const tick2: MarketAttestationInput = {
      ...tick1,
      priceE8: new BN("11750000000"), // $117.50
      timestamp: new BN(tick2Ts),
      // The rejected too-soon transaction changed nothing onchain, so 8 is still the next sequence.
      // (This test signs directly; the attester service never re-signs a number, which is why the
      // keeper checks the cooldown before asking it to sign.)
      sequence: new BN(8),
      sourceUpdatedAt: new BN(tick2Ts),
    };

    const tick2Sig = await sendWithEd25519(
      provider,
      buildEd25519AttestationIx(attester, program.programId, intent1Pda, assetIdHash, tick2),
      await program.methods
        .recordTickV1(tick2)
        .accounts({
          keeper: keeper.publicKey,
          intent: intent1Pda,
          instructionsSysvar: SYSVAR_INSTRUCTIONS_PUBKEY,
        })
        .instruction(),
      [keeper]
    );

    intent = await program.account.intentV0.fetch(intent1Pda);
    expect(intent.confirmations).to.equal(2);
    expect(intent.lastAttestationTs.toString()).to.equal(tick2.timestamp.toString());
    expect(intent.lastAttestedPriceE8.toString()).to.equal("11750000000");

    const tickEvents = await eventsOf(provider, program, tick2Sig);
    expect(tickEvents.length).to.equal(1);
    expect(tickEvents[0].name).to.equal("intentTickRecordedV0");
    expect(tickEvents[0].data.intent.toBase58()).to.equal(intent1Pda.toBase58());
    expect(tickEvents[0].data.assetId).to.equal(solAssetId);
    expect(tickEvents[0].data.priceE8.toString()).to.equal("11750000000");
    expect(tickEvents[0].data.attestationTs.toString()).to.equal(tick2.timestamp.toString());
    expect(tickEvents[0].data.confirmations).to.equal(2);
    expect(tickEvents[0].data.requiredConfirmations).to.equal(2);
    expect(tickEvents[0].data.sequence.toString()).to.equal("8");
    expect(tickEvents[0].data.sourceUpdatedAt.toString()).to.equal(tick2.timestamp.toString());
    expect(tickEvents[0].data.sameSource).to.equal(false);

    // Overspend (> 100 USDC) must fail onchain
    await expectAnchorError(
      program.methods
        .executeIntentV0({ spendAmount: new BN(100_000_001) })
        .accounts({
          keeper: keeper.publicKey,
          owner: authority.publicKey,
          intent: intent1Pda,
          escrowMint,
          destinationTokenAccount,
          ownerTokenAccount,
          treasuryTokenAccount,
          keeperTokenAccount,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .signers([keeper])
        .rpc(),
      "ExceedsMaxSpend"
    );

    // Execute exact 80.000000 USDC spend (20.000000 USDC refunded to owner)
    const spend = new BN(80_000_000);
    const ownerBefore = (await getAccount(provider.connection, ownerTokenAccount)).amount;

    const executeSig = await program.methods
      .executeIntentV0({ spendAmount: spend })
      .accounts({
        keeper: keeper.publicKey,
        owner: authority.publicKey,
        intent: intent1Pda,
        escrowMint,
        destinationTokenAccount,
        ownerTokenAccount,
        treasuryTokenAccount,
        keeperTokenAccount,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .signers([keeper])
      .rpc();

    // Independent exact math:
    // protocol_fee = 80_000_000 * 25 / 10_000 = 200_000 (0.20 USDC)
    // keeper_fee   = 80_000_000 * 10 / 10_000 =  80_000 (0.08 USDC)
    // net_dest     = 80_000_000 - 280_000     = 79_720_000 (79.72 USDC)
    // refund       = 100_000_000 - 80_000_000 = 20_000_000 (20.00 USDC)
    const destBal = (await getAccount(provider.connection, destinationTokenAccount)).amount;
    const treasuryBal = (await getAccount(provider.connection, treasuryTokenAccount)).amount;
    const keeperBal = (await getAccount(provider.connection, keeperTokenAccount)).amount;
    const ownerAfter = (await getAccount(provider.connection, ownerTokenAccount)).amount;

    expect(destBal.toString()).to.equal("79720000");
    expect(treasuryBal.toString()).to.equal("200000");
    expect(keeperBal.toString()).to.equal("80000");
    expect((ownerAfter - ownerBefore).toString()).to.equal("20000000");

    // Escrow and intent closed (exact rent refund is asserted in the dedicated rent test).
    expect(await provider.connection.getAccountInfo(escrow1Pda)).to.equal(null);
    expect(await provider.connection.getAccountInfo(intent1Pda)).to.equal(null);

    const execEvents = await eventsOf(provider, program, executeSig);
    expect(execEvents.length).to.equal(1);
    expect(execEvents[0].name).to.equal("intentExecutedV0");
    expect(execEvents[0].data.intent.toBase58()).to.equal(intent1Pda.toBase58());
    expect(execEvents[0].data.assetId).to.equal(solAssetId);
    expect(execEvents[0].data.keeper.toBase58()).to.equal(keeper.publicKey.toBase58());
    expect(execEvents[0].data.spendAmount.toString()).to.equal("80000000");
    expect(execEvents[0].data.netDestinationAmount.toString()).to.equal("79720000");
    expect(execEvents[0].data.protocolFee.toString()).to.equal("200000");
    expect(execEvents[0].data.keeperFee.toString()).to.equal("80000");
    expect(execEvents[0].data.refundAmount.toString()).to.equal("20000000");
  });

  it("allows owner to revoke an armed cg: intent and reclaim 100% of escrowed USDC", async () => {
    const cgAssetId = "cg:pax-gold";
    const intentId2 = new BN(2);
    const [intent2Pda] = deriveIntentPda(authority.publicKey, intentId2, program.programId);
    const [escrow2Pda] = deriveEscrowPda(intent2Pda, program.programId);
    const now = await clusterNow();
    const ownerBefore = (await getAccount(provider.connection, ownerTokenAccount)).amount;

    await program.methods
      .createIntentV0({
        intentId: intentId2,
        destinationOwner: destinationOwner.publicKey,
        assetId: cgAssetId,
        triggerCondition: { priceAtOrAbove: {} },
        targetPriceE8: new BN("250000000000"), // $2,500.00
        minPoolLiquidityUsdE2: new BN(0),
        maxTop10HolderBps: 10_000,
        rejectMintAuthority: false,
        rejectFreezeAuthority: false,
        minSpendAmount: new BN(50_000_000),
        maxSpendAmount: new BN(50_000_000),
        requiredConfirmations: 2,
        confirmationCooldownSecs: new BN(10),
        expiresAt: new BN(now + 3600),
      })
      .accounts({
        owner: authority.publicKey,
        escrowMint,
        ownerTokenAccount,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .rpc();

    const created = await program.account.intentV0.fetch(intent2Pda);
    expect(created.assetId).to.equal(cgAssetId);
    expect(created.assetIdHash).to.deep.equal(sha256(cgAssetId));
    expect(created.minPoolLiquidityUsdE2.toString()).to.equal("0");
    expect(created.maxTop10HolderBps).to.equal(10_000);
    expect(created.rejectMintAuthority).to.equal(false);
    expect(created.rejectFreezeAuthority).to.equal(false);

    const revokeSig = await program.methods
      .revokeIntentV0()
      .accounts({
        owner: authority.publicKey,
        intent: intent2Pda,
        escrowMint,
        ownerTokenAccount,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .rpc();

    const ownerAfter = (await getAccount(provider.connection, ownerTokenAccount)).amount;
    expect(ownerAfter.toString()).to.equal(ownerBefore.toString());

    // Escrow and intent closed (exact rent refund is asserted in the dedicated rent test).
    expect(await provider.connection.getAccountInfo(escrow2Pda)).to.equal(null);
    expect(await provider.connection.getAccountInfo(intent2Pda)).to.equal(null);

    const revokeEvents = await eventsOf(provider, program, revokeSig);
    expect(revokeEvents.length).to.equal(1);
    expect(revokeEvents[0].name).to.equal("intentRevokedV0");
    expect(revokeEvents[0].data.intent.toBase58()).to.equal(intent2Pda.toBase58());
    expect(revokeEvents[0].data.assetId).to.equal(cgAssetId);
    expect(revokeEvents[0].data.refundAmount.toString()).to.equal("50000000");
  });

  it("settles a cg: tokenized-stock trigger (NVDAx <= $160) into a slab purchase with neutral guards", async () => {
    const stockAssetId = "cg:nvidia-xstock";
    const stockHash = Buffer.from(sha256(stockAssetId));
    const intentId3 = new BN(3);
    const [intent3Pda] = deriveIntentPda(authority.publicKey, intentId3, program.programId);
    const [escrow3Pda] = deriveEscrowPda(intent3Pda, program.programId);
    const now = await clusterNow();

    const built = buildCreateIntentV0Instruction(
      authority.publicKey,
      stockAssetId,
      {
        intentId: intentId3,
        destinationOwner: destinationOwner.publicKey,
        triggerCondition: "priceAtOrBelow",
        targetPriceE8: new BN("16000000000"), // $160.00
        ...COIN_ASSET_NEUTRAL_GUARDS,
        minSpendAmount: new BN(300_000_000),
        maxSpendAmount: new BN(300_000_000), // 300 USDC slab price
        requiredConfirmations: 1,
        confirmationCooldownSecs: new BN(0),
        expiresAt: new BN(now + 3600),
      },
      { escrowMint, tokenProgram: TOKEN_PROGRAM_ID, programId: program.programId }
    );
    const createSig = await provider.sendAndConfirm(new Transaction().add(built.instruction), []);
    const intent3CreatedAt = await blockTimeOf(provider, createSig);

    const created = await program.account.intentV0.fetch(intent3Pda);
    expect(created.assetId).to.equal(stockAssetId);
    expect(created.assetIdHash).to.deep.equal(sha256(stockAssetId));
    expect(created.minPoolLiquidityUsdE2.toString()).to.equal("0");
    expect(created.maxTop10HolderBps).to.equal(10_000);
    expect((await getAccount(provider.connection, escrow3Pda)).amount.toString()).to.equal(
      "300000000"
    );

    // The attester signs zero pool/holder/flag fields for cg: assets.
    const tick: MarketAttestationInput = {
      priceE8: new BN("15925000000"), // $159.25
      poolLiquidityUsdE2: new BN(0),
      top10HolderBps: 0,
      securityFlags: 0,
      timestamp: new BN(await freshTsAfter(intent3CreatedAt)),
      sequence: new BN(1),
      sourceUpdatedAt: new BN(intent3CreatedAt), // CoinGecko's last_updated_at, before the reading
    };
    await sendWithEd25519(
      provider,
      buildEd25519AttestationIx(attester, program.programId, intent3Pda, stockHash, tick),
      await program.methods
        .recordTickV1(tick)
        .accounts({
          keeper: keeper.publicKey,
          intent: intent3Pda,
          instructionsSysvar: SYSVAR_INSTRUCTIONS_PUBKEY,
        })
        .instruction(),
      [keeper]
    );
    const ticked = await program.account.intentV0.fetch(intent3Pda);
    expect(ticked.confirmations).to.equal(1);
    expect(ticked.lastAttestedPriceE8.toString()).to.equal("15925000000");

    const destBefore = (await getAccount(provider.connection, destinationTokenAccount)).amount;
    await program.methods
      .executeIntentV0({ spendAmount: new BN(300_000_000) })
      .accounts({
        keeper: keeper.publicKey,
        owner: authority.publicKey,
        intent: intent3Pda,
        escrowMint,
        destinationTokenAccount,
        ownerTokenAccount,
        treasuryTokenAccount,
        keeperTokenAccount,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .signers([keeper])
      .rpc();

    // protocol_fee = 300_000_000 * 25 / 10_000 = 750_000; keeper_fee = 300_000_000 * 10 / 10_000 = 300_000
    // net_dest = 300_000_000 - 1_050_000 = 298_950_000
    const destAfter = (await getAccount(provider.connection, destinationTokenAccount)).amount;
    expect((destAfter - destBefore).toString()).to.equal("298950000");
    expect(await provider.connection.getAccountInfo(intent3Pda)).to.equal(null);
    expect(await provider.connection.getAccountInfo(escrow3Pda)).to.equal(null);
  });

  it("finds exactly the Armed intents with the SDK status-offset filter (keeper scan path)", async () => {
    const intentId4 = new BN(4);
    const [intent4Pda] = deriveIntentPda(authority.publicKey, intentId4, program.programId);
    const assetId4 = "cg:bitcoin";
    const now = await clusterNow();
    await program.methods
      .createIntentV0({
        intentId: intentId4,
        destinationOwner: destinationOwner.publicKey,
        assetId: assetId4,
        triggerCondition: { priceAtOrBelow: {} },
        targetPriceE8: new BN("5000000000000"), // $50,000.00
        minPoolLiquidityUsdE2: new BN(0),
        maxTop10HolderBps: 10_000,
        rejectMintAuthority: false,
        rejectFreezeAuthority: false,
        minSpendAmount: new BN(1_000_000),
        maxSpendAmount: new BN(1_000_000),
        requiredConfirmations: 1,
        confirmationCooldownSecs: new BN(0),
        expiresAt: new BN(now + 3600),
      })
      .accounts({
        owner: authority.publicKey,
        escrowMint,
        ownerTokenAccount,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .rpc();

    // Intents 1 and 3 were executed and 2 revoked, so those accounts are closed; 4 is Armed.
    const armed = await program.account.intentV0.all([
      {
        memcmp: {
          offset: INTENT_V0_STATUS_OFFSET,
          bytes: anchor.utils.bytes.bs58.encode([INTENT_STATUS_ARMED]),
        },
      },
    ]);
    expect(armed.map((a) => a.publicKey.toBase58())).to.deep.equal([intent4Pda.toBase58()]);
    expect(armed[0].account.assetId).to.equal(assetId4);
  });

  it("closes the intent on execute and on revoke, returning exactly its rent plus the escrow's rent to the owner", async () => {
    // A dedicated owner with a small balance: the provider wallet's balance exceeds
    // Number.MAX_SAFE_INTEGER, so its lamport deltas cannot be read exactly in JS.
    const rentOwner = Keypair.generate();
    const fundSig = await provider.connection.requestAirdrop(
      rentOwner.publicKey,
      anchor.web3.LAMPORTS_PER_SOL
    );
    await provider.connection.confirmTransaction(fundSig);
    const rentOwnerTokenAccount = await createAssociatedTokenAccount(
      provider.connection,
      authority,
      escrowMint,
      rentOwner.publicKey
    );
    await mintTo(
      provider.connection,
      authority,
      escrowMint,
      rentOwnerTokenAccount,
      authority,
      2_000_000 // 2.000000 USDC: 1.000000 per intent
    );

    const intentRent =
      await provider.connection.getMinimumBalanceForRentExemption(INTENT_V0_ACCOUNT_SIZE);
    const escrowRent =
      await provider.connection.getMinimumBalanceForRentExemption(SPL_TOKEN_ACCOUNT_SIZE);
    const assetId = "cg:bitcoin";
    const assetHash = Buffer.from(sha256(assetId));

    const createFor = async (
      intentId: BN
    ): Promise<{ intent: PublicKey; escrow: PublicKey; createdAt: number }> => {
      const [intent] = deriveIntentPda(rentOwner.publicKey, intentId, program.programId);
      const [escrow] = deriveEscrowPda(intent, program.programId);
      const sig = await program.methods
        .createIntentV0({
          intentId,
          destinationOwner: destinationOwner.publicKey,
          assetId,
          triggerCondition: { priceAtOrBelow: {} },
          targetPriceE8: new BN("5000000000000"), // $50,000.00
          minPoolLiquidityUsdE2: new BN(0),
          maxTop10HolderBps: 10_000,
          rejectMintAuthority: false,
          rejectFreezeAuthority: false,
          minSpendAmount: new BN(1_000_000),
          maxSpendAmount: new BN(1_000_000),
          requiredConfirmations: 1,
          confirmationCooldownSecs: new BN(0),
          expiresAt: new BN((await clusterNow()) + 3600),
        })
        .accounts({
          owner: rentOwner.publicKey,
          escrowMint,
          ownerTokenAccount: rentOwnerTokenAccount,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .signers([rentOwner])
        .rpc();
      // The owner funded exactly the rent-exempt minimum of each account.
      expect((await provider.connection.getAccountInfo(intent))?.lamports).to.equal(intentRent);
      expect((await provider.connection.getAccountInfo(escrow))?.lamports).to.equal(escrowRent);
      return { intent, escrow, createdAt: await blockTimeOf(provider, sig) };
    };

    // Execute: the keeper pays the fee, so the owner's lamport delta is exactly the returned rent.
    const toExecute = await createFor(new BN(5));
    const tick: MarketAttestationInput = {
      priceE8: new BN("4900000000000"), // $49,000.00
      poolLiquidityUsdE2: new BN(0),
      top10HolderBps: 0,
      securityFlags: 0,
      timestamp: new BN(await freshTsAfter(toExecute.createdAt)),
      sequence: new BN(1),
      sourceUpdatedAt: new BN(toExecute.createdAt),
    };
    await sendWithEd25519(
      provider,
      buildEd25519AttestationIx(attester, program.programId, toExecute.intent, assetHash, tick),
      await program.methods
        .recordTickV1(tick)
        .accounts({
          keeper: keeper.publicKey,
          intent: toExecute.intent,
          instructionsSysvar: SYSVAR_INSTRUCTIONS_PUBKEY,
        })
        .instruction(),
      [keeper]
    );
    expect((await program.account.intentV0.fetch(toExecute.intent, "confirmed")).confirmations).to.equal(1);
    let ownerLamportsBefore = await provider.connection.getBalance(rentOwner.publicKey);
    await sendPaidBy(
      provider,
      await program.methods
        .executeIntentV0({ spendAmount: new BN(1_000_000) })
        .accounts({
          keeper: keeper.publicKey,
          owner: rentOwner.publicKey,
          intent: toExecute.intent,
          escrowMint,
          destinationTokenAccount,
          ownerTokenAccount: rentOwnerTokenAccount,
          treasuryTokenAccount,
          keeperTokenAccount,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .instruction(),
      keeper
    );
    expect(await provider.connection.getAccountInfo(toExecute.intent)).to.equal(null);
    expect(await provider.connection.getAccountInfo(toExecute.escrow)).to.equal(null);
    expect(
      (await provider.connection.getBalance(rentOwner.publicKey)) - ownerLamportsBefore
    ).to.equal(intentRent + escrowRent);

    // Revoke: the keeper pays the fee; the owner signs and receives exactly the rent.
    const toRevoke = await createFor(new BN(6));
    ownerLamportsBefore = await provider.connection.getBalance(rentOwner.publicKey);
    await sendPaidBy(
      provider,
      await program.methods
        .revokeIntentV0()
        .accounts({
          owner: rentOwner.publicKey,
          intent: toRevoke.intent,
          escrowMint,
          ownerTokenAccount: rentOwnerTokenAccount,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .instruction(),
      keeper,
      [rentOwner]
    );
    expect(await provider.connection.getAccountInfo(toRevoke.intent)).to.equal(null);
    expect(await provider.connection.getAccountInfo(toRevoke.escrow)).to.equal(null);
    // A closed intent cannot be revoked (or ticked/executed) again: the account no longer exists.
    await expectAnchorError(
      program.methods
        .revokeIntentV0()
        .accounts({
          owner: rentOwner.publicKey,
          intent: toRevoke.intent,
          escrowMint,
          ownerTokenAccount: rentOwnerTokenAccount,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .signers([rentOwner])
        .rpc(),
      "AccountNotInitialized"
    );
    expect(
      (await provider.connection.getBalance(rentOwner.publicKey)) - ownerLamportsBefore
    ).to.equal(intentRent + escrowRent);
    // The escrowed 1.000000 USDC came back on revoke (the executed intent spent its 1.000000).
    const rentOwnerTokens = await getAccount(provider.connection, rentOwnerTokenAccount);
    expect(rentOwnerTokens.amount.toString()).to.equal("1000000");
  });
});
