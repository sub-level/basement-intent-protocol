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
  SYSVAR_INSTRUCTIONS_PUBKEY,
  Transaction,
} from "@solana/web3.js";
import { expect } from "chai";

import { IntentVault } from "../target/types/intent_vault";
import {
  buildEd25519AttestationIx,
  deriveEscrowPda,
  deriveIntentPda,
  deriveProtocolConfigPda,
  hashAssetId,
  MarketAttestationInput,
  parseAssetId,
} from "../packages/sdk/src";

async function expectFailure(
  promise: Promise<unknown>,
  expectedSubstr?: string
): Promise<void> {
  try {
    await promise;
    expect.fail(
      `Expected failure${expectedSubstr ? ` containing ${expectedSubstr}` : ""}, but transaction succeeded`
    );
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    if (expectedSubstr) {
      expect(message).to.include(expectedSubstr);
    }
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

  async function clusterNow(): Promise<number> {
    const slot = await provider.connection.getSlot();
    const blockTime = await provider.connection.getBlockTime(slot);
    return blockTime ?? Math.floor(Date.now() / 1000);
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
        .accounts({ authority: authority.publicKey })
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

    for (const id of [idA, idB]) {
      await program.methods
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
    }

    // 1. Cross-intent replay: sign valid attestation for Intent A, try submitting to Intent B
    const att: MarketAttestationInput = {
      priceE8: new BN("9500000000"),
      poolLiquidityUsdE2: new BN(50_000_000),
      top10HolderBps: 1500,
      securityFlags: 0,
      timestamp: new BN(now),
    };
    const edIxForA = buildEd25519AttestationIx(
      secAttester,
      program.programId,
      intentA,
      assetHash,
      att
    );
    const tickOnBIx = await program.methods
      .recordTickV0(att)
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
      .recordTickV0(att)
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
});
