import { createHash } from "crypto";
import { expect } from "chai";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import {
  buildCreateDelegatedIntentV0Instruction,
  buildCreateIntentV0Instruction,
  buildRevokeDelegatedIntentV0Instruction,
  deriveEscrowPda,
  deriveIntentPda,
  deriveOwnerSpenderPda,
} from "@basement-protocol/sdk";
import type { CreateIntentInput } from "../src/mcp/schemas";
import { runTool } from "../src/mcp/server";
import { prepareCreateIntentTool, prepareRevokeIntentTool, ToolDeps } from "../src/mcp/tools";
import {
  BLOCKHASH,
  key,
  LAST_VALID_BLOCK_HEIGHT,
  makeDeps,
  mintData,
  MockConnection,
  NOW_SECS,
  setIntent,
  setOwnerSpender,
  setProtocolConfig,
  tokenAccountData,
} from "./helpers";

const OWNER = key(1);
const USDC_MINT = key(2);
const DESTINATION_OWNER = key(3);
const SOL_ASSET = "sol:DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";

function decodeUnsigned(b64: string): Transaction {
  return Transaction.from(Buffer.from(b64, "base64"));
}

function keyFlags(keys: { pubkey: PublicKey; isSigner: boolean; isWritable: boolean }[]) {
  return keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]);
}

async function refusal(promise: Promise<unknown>): Promise<string> {
  const res = await runTool(async () => {
    await promise;
    throw new Error("expected a refusal");
  });
  return (res.structuredContent as { error: string }).error;
}

describe("prepare_create_intent transaction", () => {
  let connection: MockConnection;
  let deps: ToolDeps;
  const ownerAta = getAssociatedTokenAddressSync(USDC_MINT, OWNER, true, TOKEN_PROGRAM_ID);

  const input: CreateIntentInput = {
    owner: OWNER.toBase58(),
    escrow_mint: USDC_MINT.toBase58(),
    destination_owner: DESTINATION_OWNER.toBase58(),
    asset_id: "cg:nvidia-xstock",
    trigger_condition: "priceAtOrBelow",
    target_price_usd: "160",
    min_spend: "250",
    max_spend: "300",
    required_confirmations: 2,
    confirmation_cooldown_secs: 15,
    expires_at: NOW_SECS + 86_400,
    intent_id: "7",
  };

  beforeEach(async () => {
    connection = new MockConnection();
    deps = makeDeps(connection);
    await setProtocolConfig(connection, deps, { paused: false, protocolFeeBps: 50, keeperFeeBps: 25 });
    connection.set(USDC_MINT, TOKEN_PROGRAM_ID, mintData(6));
    connection.set(ownerAta, TOKEN_PROGRAM_ID, tokenAccountData(USDC_MINT, OWNER, 500_000_000n)); // 500 USDC
  });

  it("builds an unsigned tx whose instruction equals the SDK's independent Borsh encoding", async () => {
    const out = await prepareCreateIntentTool(deps, input);
    const tx = decodeUnsigned(out.data.transaction_base64 as string);

    expect(tx.feePayer!.toBase58()).to.equal(OWNER.toBase58());
    expect(tx.recentBlockhash).to.equal(BLOCKHASH);
    expect(tx.signatures).to.have.length(1);
    expect(tx.signatures[0].publicKey.toBase58()).to.equal(OWNER.toBase58());
    expect(tx.signatures[0].signature).to.equal(null);
    expect(tx.instructions).to.have.length(1);

    const expected = buildCreateIntentV0Instruction(
      OWNER,
      "cg:nvidia-xstock",
      {
        intentId: 7n,
        destinationOwner: DESTINATION_OWNER,
        triggerCondition: "priceAtOrBelow",
        targetPriceE8: 16_000_000_000n, // $160.00000000
        minPoolLiquidityUsdE2: 0n,
        maxTop10HolderBps: 10_000,
        rejectMintAuthority: false,
        rejectFreezeAuthority: false,
        minSpendAmount: 250_000_000n, // 250 USDC at 6 decimals
        maxSpendAmount: 300_000_000n, // 300 USDC at 6 decimals
        requiredConfirmations: 2,
        confirmationCooldownSecs: 15n,
        expiresAt: BigInt(NOW_SECS + 86_400),
      },
      { escrowMint: USDC_MINT, programId: deps.program.programId, tokenProgram: TOKEN_PROGRAM_ID }
    );
    const ix = tx.instructions[0];
    expect(ix.programId.toBase58()).to.equal(deps.program.programId.toBase58());
    expect(ix.data.toString("hex")).to.equal(expected.instruction.data.toString("hex"));
    expect(keyFlags(ix.keys)).to.deep.equal(keyFlags(expected.instruction.keys));

    const [intent] = deriveIntentPda(OWNER, 7n, deps.program.programId);
    const [escrow] = deriveEscrowPda(intent, deps.program.programId);
    expect(out.data.intent).to.equal(intent.toBase58());
    expect(out.data.escrow_token_account).to.equal(escrow.toBase58());
    expect(out.data.owner_token_account).to.equal(ownerAta.toBase58());
    expect(out.data.required_signers).to.deep.equal([OWNER.toBase58()]);
    expect(out.data.last_valid_block_height).to.equal(LAST_VALID_BLOCK_HEIGHT);
    expect(out.data.mint_decimals).to.equal(6);
    expect((out.data.args as Record<string, unknown>).max_spend_amount).to.equal("300000000");
    expect((out.data.args as Record<string, unknown>).min_spend_amount).to.equal("250000000");
    expect(out.summary).to.contain("moves 300 tokens");
    expect(out.summary).to.contain("at or below $160");
    expect(out.summary).to.contain("protocol fee (50 bps) and keeper fee (25 bps)");
  });

  it("funding_mode delegated builds create_delegated_intent_v0 equal to the SDK encoding and reports the approval after it", async () => {
    const spender = await setOwnerSpender(connection, deps, OWNER, USDC_MINT, 120_000_000n, 1); // 120 USDC already reserved
    const out = await prepareCreateIntentTool(deps, { ...input, funding_mode: "delegated" });
    const tx = decodeUnsigned(out.data.transaction_base64 as string);
    expect(tx.instructions).to.have.length(1);
    const expected = buildCreateDelegatedIntentV0Instruction(
      OWNER,
      "cg:nvidia-xstock",
      {
        intentId: 7n,
        destinationOwner: DESTINATION_OWNER,
        triggerCondition: "priceAtOrBelow",
        targetPriceE8: 16_000_000_000n,
        minPoolLiquidityUsdE2: 0n,
        maxTop10HolderBps: 10_000,
        rejectMintAuthority: false,
        rejectFreezeAuthority: false,
        minSpendAmount: 250_000_000n,
        maxSpendAmount: 300_000_000n,
        requiredConfirmations: 2,
        confirmationCooldownSecs: 15n,
        expiresAt: BigInt(NOW_SECS + 86_400),
      },
      { escrowMint: USDC_MINT, programId: deps.program.programId, tokenProgram: TOKEN_PROGRAM_ID }
    );
    expect(tx.instructions[0].data.toString("hex")).to.equal(expected.instruction.data.toString("hex"));
    expect(keyFlags(tx.instructions[0].keys)).to.deep.equal(keyFlags(expected.instruction.keys));
    expect(expected.ownerSpender.toBase58()).to.equal(spender.toBase58());
    expect(out.data.funding_mode).to.equal("delegated");
    expect(out.data.escrow_token_account).to.equal(null);
    expect(out.data.owner_spender).to.equal(spender.toBase58());
    // 120 USDC reserved by the other order + this order's 300 USDC.
    expect(out.data.approved_amount_after).to.equal("420000000");
    expect(out.summary).to.contain("Unsigned create_delegated_intent_v0 transaction");
    expect(out.summary).to.contain(`no tokens move now. It approves the owner's spender ${spender.toBase58()}`);
    expect(out.summary).to.contain("for 420 tokens");
    expect(out.summary).to.contain("(this order's 300 plus 120 reserved by the owner's other open delegated orders)");

    // Without a spender yet, the approval is this order alone; the escrow default is unchanged.
    connection.accounts.delete(spender.toBase58());
    const first = await prepareCreateIntentTool(deps, { ...input, funding_mode: "delegated" });
    expect(first.data.approved_amount_after).to.equal("300000000");
    const escrowDefault = await prepareCreateIntentTool(deps, input);
    expect(escrowDefault.data.funding_mode).to.equal("escrow");
    expect(escrowDefault.data.owner_spender).to.equal(null);

    // Same balance rule: the wallet must hold max_spend at create.
    expect(
      await refusal(prepareCreateIntentTool(deps, { ...input, funding_mode: "delegated", min_spend: "1", max_spend: "500.000001" }))
    ).to.equal("InsufficientOwnerBalance");
  });

  it("funding_mode delegated refuses an owner token account that is not the owner's ATA (OwnerTokenAccountNotAta); escrow mode accepts it", async () => {
    const auxiliary = key(14);
    connection.set(auxiliary, TOKEN_PROGRAM_ID, tokenAccountData(USDC_MINT, OWNER, 500_000_000n));
    expect(
      await refusal(prepareCreateIntentTool(deps, { ...input, funding_mode: "delegated", owner_token_account: auxiliary.toBase58() }))
    ).to.equal("OwnerTokenAccountNotAta");
    const escrow = await prepareCreateIntentTool(deps, { ...input, owner_token_account: auxiliary.toBase58() });
    expect(escrow.data.owner_token_account).to.equal(auxiliary.toBase58());
  });

  it("uses Token-2022, the mint's real decimals, sol: default guards, and a generated intent_id", async () => {
    const mint2022 = key(4);
    const ata2022 = getAssociatedTokenAddressSync(mint2022, OWNER, true, TOKEN_2022_PROGRAM_ID);
    connection.set(mint2022, TOKEN_2022_PROGRAM_ID, mintData(9));
    connection.set(ata2022, TOKEN_2022_PROGRAM_ID, tokenAccountData(mint2022, OWNER, 2_000_000_000n));

    const out = await prepareCreateIntentTool(deps, {
      ...input,
      escrow_mint: mint2022.toBase58(),
      asset_id: SOL_ASSET,
      target_price_usd: "0.00000312",
      min_spend: "0.5",
      max_spend: "1.5",
      intent_id: undefined,
    });
    const tx = decodeUnsigned(out.data.transaction_base64 as string);
    const expected = buildCreateIntentV0Instruction(
      OWNER,
      SOL_ASSET,
      {
        intentId: 77n, // makeDeps' randomIntentId
        destinationOwner: DESTINATION_OWNER,
        triggerCondition: "priceAtOrBelow",
        targetPriceE8: 312n,
        minPoolLiquidityUsdE2: 25_000_000n, // $250,000.00
        maxTop10HolderBps: 5_000,
        rejectMintAuthority: true,
        rejectFreezeAuthority: true,
        minSpendAmount: 500_000_000n, // 0.5 at 9 decimals
        maxSpendAmount: 1_500_000_000n, // 1.5 at 9 decimals
        requiredConfirmations: 2,
        confirmationCooldownSecs: 15n,
        expiresAt: BigInt(NOW_SECS + 86_400),
      },
      { escrowMint: mint2022, programId: deps.program.programId, tokenProgram: TOKEN_2022_PROGRAM_ID }
    );
    expect(tx.instructions[0].data.toString("hex")).to.equal(expected.instruction.data.toString("hex"));
    expect(keyFlags(tx.instructions[0].keys)).to.deep.equal(keyFlags(expected.instruction.keys));
    expect(out.data.intent_id).to.equal("77");
    expect(out.data.token_program).to.equal(TOKEN_2022_PROGRAM_ID.toBase58());
  });

  it("refuses network-dependent violations with exact names", async () => {
    expect(await refusal(prepareCreateIntentTool(deps, { ...input, max_spend: "300.0000001" }))).to.equal("ExcessDecimalPrecision");
    expect(await refusal(prepareCreateIntentTool(deps, { ...input, min_spend: "1", max_spend: "500.000001" }))).to.equal(
      "InsufficientOwnerBalance"
    );
    expect(await refusal(prepareCreateIntentTool(deps, { ...input, escrow_mint: key(9).toBase58() }))).to.equal(
      "EscrowMintNotFound"
    );

    connection.set(key(10), SystemProgram.programId, Buffer.alloc(0));
    expect(await refusal(prepareCreateIntentTool(deps, { ...input, escrow_mint: key(10).toBase58() }))).to.equal(
      "UnsupportedTokenProgram"
    );

    expect(await refusal(prepareCreateIntentTool(deps, { ...input, owner_token_account: key(11).toBase58() }))).to.equal(
      "OwnerTokenAccountNotFound"
    );

    const someoneElsesAccount = key(12);
    connection.set(someoneElsesAccount, TOKEN_PROGRAM_ID, tokenAccountData(USDC_MINT, key(13), 900_000_000n));
    expect(
      await refusal(prepareCreateIntentTool(deps, { ...input, owner_token_account: someoneElsesAccount.toBase58() }))
    ).to.equal("OwnerTokenAccountMismatch");

    const [intent] = deriveIntentPda(OWNER, 7n, deps.program.programId);
    connection.set(intent, deps.program.programId, Buffer.alloc(8));
    expect(await refusal(prepareCreateIntentTool(deps, input))).to.equal("IntentIdInUse");
  });

  it("refuses ProtocolPaused and ProtocolConfigNotFound", async () => {
    await setProtocolConfig(connection, deps, { paused: true, protocolFeeBps: 50, keeperFeeBps: 25 });
    expect(await refusal(prepareCreateIntentTool(deps, input))).to.equal("ProtocolPaused");

    const empty = new MockConnection();
    expect(await refusal(prepareCreateIntentTool(makeDeps(empty), input))).to.equal("ProtocolConfigNotFound");
  });
});

describe("prepare_revoke_intent transaction", () => {
  const REVOKE_DISCRIMINATOR = createHash("sha256").update("global:revoke_intent_v0").digest().subarray(0, 8);
  let connection: MockConnection;
  let deps: ToolDeps;
  let intent: PublicKey;
  const ownerAta = getAssociatedTokenAddressSync(USDC_MINT, OWNER, true, TOKEN_PROGRAM_ID);

  beforeEach(async () => {
    connection = new MockConnection();
    deps = makeDeps(connection);
    connection.set(USDC_MINT, TOKEN_PROGRAM_ID, mintData(6));
    intent = await setIntent(connection, deps, {
      owner: OWNER,
      intentId: 7n,
      escrowMint: USDC_MINT,
      destinationOwner: DESTINATION_OWNER,
      assetId: "cg:nvidia-xstock",
      maxSpendAmount: 300_000_000n,
    });
  });

  function expectedRevokeKeys() {
    const [escrow] = deriveEscrowPda(intent, deps.program.programId);
    return [
      [OWNER.toBase58(), true, true],
      [intent.toBase58(), false, true],
      [USDC_MINT.toBase58(), false, false],
      [escrow.toBase58(), false, true],
      [ownerAta.toBase58(), false, true],
      [TOKEN_PROGRAM_ID.toBase58(), false, false],
    ];
  }

  it("builds a single revoke instruction when the owner's token account exists", async () => {
    connection.set(ownerAta, TOKEN_PROGRAM_ID, tokenAccountData(USDC_MINT, OWNER, 0n));
    const out = await prepareRevokeIntentTool(deps, { intent: intent.toBase58(), owner: OWNER.toBase58() });
    const tx = decodeUnsigned(out.data.transaction_base64 as string);

    expect(tx.feePayer!.toBase58()).to.equal(OWNER.toBase58());
    expect(tx.recentBlockhash).to.equal(BLOCKHASH);
    expect(tx.signatures.map((s) => s.signature)).to.deep.equal([null]);
    expect(tx.instructions).to.have.length(1);
    expect(tx.instructions[0].programId.toBase58()).to.equal(deps.program.programId.toBase58());
    expect(tx.instructions[0].data.toString("hex")).to.equal(REVOKE_DISCRIMINATOR.toString("hex"));
    expect(keyFlags(tx.instructions[0].keys)).to.deep.equal(expectedRevokeKeys());
    expect(out.data.refund_amount).to.equal("300000000");
    expect(out.data.creates_owner_token_account).to.equal(false);
    expect(out.summary).to.contain("refunds 300 tokens");
  });

  it("prepends an idempotent ATA create when the owner's token account is missing", async () => {
    const out = await prepareRevokeIntentTool(deps, { intent: intent.toBase58() });
    const tx = decodeUnsigned(out.data.transaction_base64 as string);
    expect(tx.instructions).to.have.length(2);
    expect(tx.instructions[0].programId.toBase58()).to.equal(ASSOCIATED_TOKEN_PROGRAM_ID.toBase58());
    expect(tx.instructions[0].data.toString("hex")).to.equal("01"); // CreateIdempotent
    expect(keyFlags(tx.instructions[1].keys)).to.deep.equal(expectedRevokeKeys());
    expect(out.data.creates_owner_token_account).to.equal(true);
  });

  it("picks revoke_delegated_intent_v0 for a delegated intent and reports the approval left for the owner's other orders", async () => {
    const delegated = await setIntent(connection, deps, {
      owner: OWNER,
      intentId: 8n,
      escrowMint: USDC_MINT,
      destinationOwner: DESTINATION_OWNER,
      assetId: "cg:nvidia-xstock",
      maxSpendAmount: 300_000_000n,
      fundingMode: 1,
    });
    expect(await refusal(prepareRevokeIntentTool(deps, { intent: delegated.toBase58() }))).to.equal("OwnerSpenderNotFound");
    const spender = await setOwnerSpender(connection, deps, OWNER, USDC_MINT, 350_000_000n, 2);
    connection.set(ownerAta, TOKEN_PROGRAM_ID, tokenAccountData(USDC_MINT, OWNER, 500_000_000n));
    const out = await prepareRevokeIntentTool(deps, { intent: delegated.toBase58(), owner: OWNER.toBase58() });
    const tx = decodeUnsigned(out.data.transaction_base64 as string);
    expect(tx.instructions).to.have.length(1);
    const expected = buildRevokeDelegatedIntentV0Instruction(OWNER, delegated, {
      escrowMint: USDC_MINT,
      programId: deps.program.programId,
      tokenProgram: TOKEN_PROGRAM_ID,
    });
    expect(tx.instructions[0].data.toString("hex")).to.equal(
      createHash("sha256").update("global:revoke_delegated_intent_v0").digest().subarray(0, 8).toString("hex")
    );
    expect(tx.instructions[0].data.toString("hex")).to.equal(expected.data.toString("hex"));
    expect(keyFlags(tx.instructions[0].keys)).to.deep.equal(keyFlags(expected.keys));
    expect(out.data.funding_mode).to.equal("delegated");
    expect(out.data.escrow_token_account).to.equal(null);
    expect(out.data.owner_spender).to.equal(spender.toBase58());
    expect(out.data.approved_amount_after).to.equal("50000000");
    expect(out.data.refund_amount).to.equal("0");
    expect(out.summary).to.contain("Unsigned revoke_delegated_intent_v0 transaction");
    expect(out.summary).to.contain("to 50 tokens still reserved by the owner's other open delegated orders, when that spender is the current delegate.");
    expect(deriveOwnerSpenderPda(OWNER, USDC_MINT, deps.program.programId)[0].toBase58()).to.equal(spender.toBase58());

    // The escrow intent of the same owner still gets revoke_intent_v0.
    const escrowOut = await prepareRevokeIntentTool(deps, { intent: intent.toBase58() });
    expect(escrowOut.data.funding_mode).to.equal("escrow");
    expect(keyFlags(decodeUnsigned(escrowOut.data.transaction_base64 as string).instructions[0].keys)).to.deep.equal(
      expectedRevokeKeys()
    );
  });

  it("refuses a non-ATA owner token account for a delegated intent (OwnerTokenAccountNotAta)", async () => {
    const delegated = await setIntent(connection, deps, {
      owner: OWNER,
      intentId: 9n,
      escrowMint: USDC_MINT,
      destinationOwner: DESTINATION_OWNER,
      assetId: "cg:nvidia-xstock",
      maxSpendAmount: 300_000_000n,
      fundingMode: 1,
    });
    await setOwnerSpender(connection, deps, OWNER, USDC_MINT, 300_000_000n, 1);
    const auxiliary = key(43);
    connection.set(auxiliary, TOKEN_PROGRAM_ID, tokenAccountData(USDC_MINT, OWNER, 500_000_000n));
    expect(
      await refusal(prepareRevokeIntentTool(deps, { intent: delegated.toBase58(), owner_token_account: auxiliary.toBase58() }))
    ).to.equal("OwnerTokenAccountNotAta");
  });

  it("refuses IntentNotFound, IntentOwnerMismatch, and OwnerTokenAccountNotFound", async () => {
    expect(await refusal(prepareRevokeIntentTool(deps, { intent: key(40).toBase58() }))).to.equal("IntentNotFound");
    expect(
      await refusal(prepareRevokeIntentTool(deps, { intent: intent.toBase58(), owner: key(41).toBase58() }))
    ).to.equal("IntentOwnerMismatch");
    expect(
      await refusal(prepareRevokeIntentTool(deps, { intent: intent.toBase58(), owner_token_account: key(42).toBase58() }))
    ).to.equal("OwnerTokenAccountNotFound");
  });
});
