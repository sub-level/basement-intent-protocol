/**
 * Devnet end-to-end check of `intent_vault` (runbook step 8): one intent that fires through the
 * real keeper, one that the owner revokes. Asserts every balance to the base unit and exits 1 on
 * any mismatch.
 *
 * Env (all required, no fallbacks):
 * - SOLANA_RPC_URL             devnet RPC (checked by genesis hash)
 * - INTENT_VAULT_IDL_PATH      optional: another deployment's IDL (default target/idl/intent_vault.json)
 * - KEEPER_KEYPAIR_PATH        keeper: signs and pays record_tick / execute, receives the keeper fee
 * - ATTESTER_KEYPAIR_PATH      must be the attester stored in ProtocolConfigV0 (checked first)
 * - COINGECKO_API_KEY          real CoinGecko client (COINGECKO_API_BASE_URL optional)
 * - E2E_FUNDER_KEYPAIR_PATH    pays SOL to the fresh owner and is the test mint's mint authority
 * - E2E_USDC_MINT              devnet test USDC mint (6 decimals, checked)
 *
 * Fresh owner and destination keypairs are written to `.e2e-keys/<run>/` (gitignored), together
 * with the attester sequence store for this run's intents.
 *
 * Prints only public keys, signatures and amounts; never key material.
 */
import { mkdirSync, readFileSync, writeFileSync } from "fs";
import { homedir } from "os";
import { resolve } from "path";
import * as anchor from "@coral-xyz/anchor";
import { BN } from "@coral-xyz/anchor";
import {
  createAssociatedTokenAccountIdempotent,
  getAccount,
  getAssociatedTokenAddressSync,
  getMint,
  mintTo,
} from "@solana/spl-token";
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  sendAndConfirmTransaction,
  SystemProgram,
  Transaction,
} from "@solana/web3.js";
import type { IntentVault } from "../target/types/intent_vault";
import {
  buildCreateIntentV0Instruction,
  COIN_ASSET_NEUTRAL_GUARDS,
  deriveEscrowPda,
  deriveOwnerSpenderPda,
  deriveProtocolConfigPda,
} from "../packages/sdk/src";
import {
  CoinGeckoAttesterClient,
  FileSequenceStore,
  loadCoinGeckoConfigFromEnv,
} from "../packages/attester/src";
import { evaluateAndStepIntent, KeeperContext } from "../packages/keeper/src";
import { assertCluster } from "./lib/cluster";

const ASSET_ID = "cg:bitcoin";
const EXPECTED_DECIMALS = 6;
const OWNER_SOL_LAMPORTS = 0.05 * LAMPORTS_PER_SOL;
const OWNER_USDC = 10_000_000n; // 10 USDC
const MIN_SPEND = 1_000_000n; // 1 USDC
const MAX_SPEND = 2_000_000n; // 2 USDC
const ONE_USD_E8 = 100_000_000n;
const REQUIRED_CONFIRMATIONS = 2;
const COOLDOWN_SECS = 10;
const EXPIRY_SECS = 3_600;
const DRIVE_TIMEOUT_MS = 5 * 60_000;
const TICK_INTERVAL_MS = 5_000;
const BPS_DENOMINATOR = 10_000n;

const failures: string[] = [];

function check(label: string, actual: bigint | number | string | boolean, expected: typeof actual) {
  const ok = actual === expected;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}: ${actual}${ok ? "" : ` (expected ${expected})`}`);
  if (!ok) failures.push(`${label}: got ${actual}, expected ${expected}`);
}

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing ${name} environment variable`);
  return value;
}

function expandHome(path: string): string {
  return path.startsWith("~/") ? resolve(homedir(), path.slice(2)) : resolve(path);
}

function loadKeypair(envName: string): Keypair {
  const bytes = JSON.parse(readFileSync(expandHome(requireEnv(envName)), "utf8")) as number[];
  return Keypair.fromSecretKey(Uint8Array.from(bytes));
}

function writeKeypair(path: string, keypair: Keypair): void {
  writeFileSync(path, JSON.stringify(Array.from(keypair.secretKey)), { mode: 0o600 });
}

async function tokenBalance(connection: Connection, account: PublicKey, tokenProgram: PublicKey) {
  return (await getAccount(connection, account, "confirmed", tokenProgram)).amount;
}

async function lamports(connection: Connection, account: PublicKey): Promise<bigint> {
  return BigInt(await connection.getBalance(account, "confirmed"));
}

/** Decoded program events of a confirmed transaction, plus its fee and fee payer. */
async function txEvents(program: anchor.Program<IntentVault>, signature: string) {
  const tx = await program.provider.connection.getTransaction(signature, {
    commitment: "confirmed",
    maxSupportedTransactionVersion: 0,
  });
  if (!tx?.meta) throw new Error(`Transaction ${signature} not found`);
  if (tx.meta.err) throw new Error(`Transaction ${signature} failed: ${JSON.stringify(tx.meta.err)}`);
  const parser = new anchor.EventParser(program.programId, program.coder);
  const events = Array.from(parser.parseLogs(tx.meta.logMessages ?? []));
  return { events, fee: BigInt(tx.meta.fee) };
}

/** Anchor may camelCase IDL event names; compare case-insensitively. */
function isEvent(name: string, expected: string): boolean {
  return name.toLowerCase() === expected.toLowerCase();
}

async function main() {
  const connection = new Connection(requireEnv("SOLANA_RPC_URL"), "confirmed");
  // The chain, not the URL text, decides: devnet's genesis hash or nothing.
  await assertCluster(connection, "devnet");
  const keeper = loadKeypair("KEEPER_KEYPAIR_PATH");
  const attester = loadKeypair("ATTESTER_KEYPAIR_PATH");
  const funder = loadKeypair("E2E_FUNDER_KEYPAIR_PATH");
  const mint = new PublicKey(requireEnv("E2E_USDC_MINT"));
  const coingecko = new CoinGeckoAttesterClient(loadCoinGeckoConfigFromEnv());

  const provider = new anchor.AnchorProvider(connection, new anchor.Wallet(keeper), {
    commitment: "confirmed",
  });
  // INTENT_VAULT_IDL_PATH points the run at another deployment (its IDL's `address`), e.g. the
  // mainnet-launch rehearsal program; default the devnet build's IDL.
  const idlPath =
    process.env.INTENT_VAULT_IDL_PATH?.trim() || resolve(__dirname, "../target/idl/intent_vault.json");
  const idl = JSON.parse(readFileSync(resolve(idlPath), "utf8")) as IntentVault;
  const program = new anchor.Program<IntentVault>(idl, provider);

  const [protocolConfigPda] = deriveProtocolConfigPda(program.programId);
  const config = await program.account.protocolConfigV0.fetch(protocolConfigPda);
  console.log(
    JSON.stringify(
      {
        programId: program.programId.toBase58(),
        protocolConfig: protocolConfigPda.toBase58(),
        attester: config.attester.toBase58(),
        treasuryTokenOwner: config.treasuryTokenOwner.toBase58(),
        protocolFeeBps: config.protocolFeeBps,
        keeperFeeBps: config.keeperFeeBps,
        maxAttestationAgeSecs: config.maxAttestationAgeSecs.toString(),
        paused: config.paused,
        keeper: keeper.publicKey.toBase58(),
      },
      null,
      2
    )
  );
  if (!config.attester.equals(attester.publicKey)) {
    throw new Error(
      `ATTESTER_KEYPAIR_PATH (${attester.publicKey.toBase58()}) is not the configured attester (${config.attester.toBase58()})`
    );
  }
  if (config.paused) {
    throw new Error("Protocol is paused; create and execute would fail ProtocolPaused");
  }

  const mintInfo = await connection.getAccountInfo(mint, "confirmed");
  if (!mintInfo) throw new Error(`Mint ${mint.toBase58()} not found`);
  const tokenProgram = mintInfo.owner;
  const mintState = await getMint(connection, mint, "confirmed", tokenProgram);
  if (mintState.decimals !== EXPECTED_DECIMALS) {
    throw new Error(`Mint has ${mintState.decimals} decimals, expected ${EXPECTED_DECIMALS}`);
  }
  if (!mintState.mintAuthority?.equals(funder.publicKey)) {
    throw new Error(`E2E_FUNDER_KEYPAIR_PATH is not the mint authority of ${mint.toBase58()}`);
  }
  console.log(`mint ${mint.toBase58()} decimals ${mintState.decimals} token program ${tokenProgram.toBase58()}`);

  // a. Fresh owner and destination, funded from the funder.
  const runDir = resolve(__dirname, "../.e2e-keys", new Date().toISOString().replace(/[:.]/g, "-"));
  mkdirSync(runDir, { recursive: true, mode: 0o700 });
  const owner = Keypair.generate();
  const destinationOwner = Keypair.generate();
  writeKeypair(resolve(runDir, "owner.json"), owner);
  writeKeypair(resolve(runDir, "destination.json"), destinationOwner);
  console.log(`owner ${owner.publicKey.toBase58()}`);
  console.log(`destination owner ${destinationOwner.publicKey.toBase58()}`);

  const fundSig = await sendAndConfirmTransaction(
    connection,
    new Transaction().add(
      SystemProgram.transfer({
        fromPubkey: funder.publicKey,
        toPubkey: owner.publicKey,
        lamports: OWNER_SOL_LAMPORTS,
      })
    ),
    [funder],
    { commitment: "confirmed" }
  );
  console.log(`funded owner ${OWNER_SOL_LAMPORTS} lamports: ${fundSig}`);

  const ata = (o: PublicKey) => getAssociatedTokenAddressSync(mint, o, true, tokenProgram);
  const ownerAta = await createAssociatedTokenAccountIdempotent(
    connection, funder, mint, owner.publicKey, { commitment: "confirmed" }, tokenProgram
  );
  const destinationAta = await createAssociatedTokenAccountIdempotent(
    connection, funder, mint, destinationOwner.publicKey, { commitment: "confirmed" }, tokenProgram
  );
  // execute_intent_v0 requires the treasury and keeper token accounts to exist.
  const treasuryAta = await createAssociatedTokenAccountIdempotent(
    connection, funder, mint, config.treasuryTokenOwner, { commitment: "confirmed" }, tokenProgram
  );
  const keeperAta = await createAssociatedTokenAccountIdempotent(
    connection, funder, mint, keeper.publicKey, { commitment: "confirmed" }, tokenProgram
  );
  const mintSig = await mintTo(
    connection, funder, mint, ownerAta, funder, OWNER_USDC, [], { commitment: "confirmed" }, tokenProgram
  );
  console.log(`minted ${OWNER_USDC} base units to owner ATA ${ownerAta.toBase58()}: ${mintSig}`);
  check("owner USDC after mint", await tokenBalance(connection, ownerAta, tokenProgram), OWNER_USDC);
  console.log(`destination ATA ${destinationAta.toBase58()}`);
  console.log(`treasury ATA ${treasuryAta.toBase58()}, keeper ATA ${keeperAta.toBase58()}`);
  if (treasuryAta.equals(keeperAta)) {
    console.log("treasury owner == keeper: both fees land in one account; each is also checked against the IntentExecutedV0 event");
  }

  const sequenceStore = new FileSequenceStore(resolve(runDir, "attester-sequences.json"));
  sequenceStore.lock();
  const ctx: KeeperContext = {
    provider,
    program,
    coingecko,
    attesterKeypair: attester,
    sequenceStore,
    keeperKeypair: keeper,
  };

  const createIntent = async (
    intentId: bigint,
    triggerCondition: "priceAtOrAbove" | "priceAtOrBelow"
  ) => {
    const nowSecs = BigInt(Math.floor(Date.now() / 1000));
    const built = buildCreateIntentV0Instruction(
      owner.publicKey,
      ASSET_ID,
      {
        intentId,
        destinationOwner: destinationOwner.publicKey,
        triggerCondition,
        targetPriceE8: ONE_USD_E8,
        minPoolLiquidityUsdE2: COIN_ASSET_NEUTRAL_GUARDS.minPoolLiquidityUsdE2,
        maxTop10HolderBps: COIN_ASSET_NEUTRAL_GUARDS.maxTop10HolderBps,
        rejectMintAuthority: COIN_ASSET_NEUTRAL_GUARDS.rejectMintAuthority,
        rejectFreezeAuthority: COIN_ASSET_NEUTRAL_GUARDS.rejectFreezeAuthority,
        minSpendAmount: MIN_SPEND,
        maxSpendAmount: MAX_SPEND,
        requiredConfirmations: REQUIRED_CONFIRMATIONS,
        confirmationCooldownSecs: BigInt(COOLDOWN_SECS),
        expiresAt: nowSecs + BigInt(EXPIRY_SECS),
      },
      { escrowMint: mint, ownerTokenAccount: ownerAta, tokenProgram, programId: program.programId }
    );
    const signature = await sendAndConfirmTransaction(
      connection,
      new Transaction().add(built.instruction),
      [owner],
      { commitment: "confirmed" }
    );
    const [escrow] = deriveEscrowPda(built.intent, program.programId);
    if (!escrow.equals(built.escrowTokenAccount)) throw new Error("SDK escrow PDA mismatch");
    const intent = await program.account.intentV0.fetch(built.intent);
    console.log(
      `created intent ${intentId} ${built.intent.toBase58()} (${triggerCondition} $1, escrow ${escrow.toBase58()}): ${signature}`
    );
    check(`intent ${intentId} asset id`, intent.assetId, ASSET_ID);
    check(`intent ${intentId} escrow balance`, await tokenBalance(connection, escrow, tokenProgram), MAX_SPEND);
    check(`intent ${intentId} protocol fee bps (fixed at create)`, intent.protocolFeeBps, config.protocolFeeBps);
    check(`intent ${intentId} keeper fee bps (fixed at create)`, intent.keeperFeeBps, config.keeperFeeBps);
    return {
      intent: built.intent,
      escrow,
      protocolFeeBps: BigInt(intent.protocolFeeBps),
      keeperFeeBps: BigInt(intent.keeperFeeBps),
      rentLamports:
        (await lamports(connection, built.intent)) + (await lamports(connection, escrow)),
    };
  };

  try {
    // b. Intent A: priceAtOrAbove $1 fires; the keeper drives it to execution.
    console.log("\n== Intent A (fires)");
    const a = await createIntent(1n, "priceAtOrAbove");
    check("owner USDC after A escrow", await tokenBalance(connection, ownerAta, tokenProgram), OWNER_USDC - MAX_SPEND);

    const ownerUsdcBefore = await tokenBalance(connection, ownerAta, tokenProgram);
    const destinationBefore = await tokenBalance(connection, destinationAta, tokenProgram);
    const treasuryBefore = await tokenBalance(connection, treasuryAta, tokenProgram);
    const keeperBefore = await tokenBalance(connection, keeperAta, tokenProgram);
    const ownerLamportsBefore = await lamports(connection, owner.publicKey);

    let executeSig: string | undefined;
    const deadline = Date.now() + DRIVE_TIMEOUT_MS;
    let lastSequence = 0n;
    while (Date.now() < deadline) {
      const result = await evaluateAndStepIntent({ ...ctx, intentPubkey: a.intent });
      let tickInfo = "";
      if (result.txSignature) {
        const { events } = await txEvents(program, result.txSignature);
        for (const e of events) {
          if (isEvent(e.name, "IntentTickRecordedV0")) {
            const seq = BigInt(e.data.sequence.toString());
            if (lastSequence !== 0n) check("tick sequence is consecutive", seq, lastSequence + 1n);
            lastSequence = seq;
            tickInfo += ` sequence=${seq} confirmations=${e.data.confirmations}/${e.data.requiredConfirmations} priceE8=${e.data.priceE8.toString()} sourceUpdatedAt=${e.data.sourceUpdatedAt.toString()} sameSource=${e.data.sameSource}`;
          }
        }
      }
      console.log(
        `tick ${new Date().toISOString()} ${result.action}${tickInfo}${result.txSignature ? ` sig=${result.txSignature}` : ""} :: ${result.reason}`
      );
      if (result.action === "failed") throw new Error(`Keeper step failed: ${result.reason}`);
      if (result.action === "executed") {
        executeSig = result.txSignature;
        break;
      }
      await new Promise((r) => setTimeout(r, TICK_INTERVAL_MS));
    }
    if (!executeSig) {
      failures.push("Intent A did not execute within 5 minutes");
      console.log("FAIL intent A did not execute within 5 minutes; revoking it to return the funds");
      const ownerProgram = new anchor.Program<IntentVault>(
        idl,
        new anchor.AnchorProvider(connection, new anchor.Wallet(owner), { commitment: "confirmed" })
      );
      const sig = await ownerProgram.methods
        .revokeIntentV0()
        .accountsPartial({ owner: owner.publicKey, intent: a.intent, escrowMint: mint, ownerTokenAccount: ownerAta, tokenProgram })
        .rpc();
      console.log(`revoked intent A: ${sig}`);
    } else {
      const spend = MAX_SPEND; // the keeper always spends max_spend_amount
      const protocolFee = (spend * a.protocolFeeBps) / BPS_DENOMINATOR;
      const keeperFee = (spend * a.keeperFeeBps) / BPS_DENOMINATOR;
      const net = spend - protocolFee - keeperFee;
      const refund = MAX_SPEND - spend;
      console.log(`execute signature ${executeSig}`);
      const { events } = await txEvents(program, executeSig);
      const executed = events.find((e) => isEvent(e.name, "IntentExecutedV0"));
      if (!executed) {
        failures.push("No IntentExecutedV0 event in the execute transaction");
      } else {
        check("event spend_amount", BigInt(executed.data.spendAmount.toString()), spend);
        check("event net_destination_amount", BigInt(executed.data.netDestinationAmount.toString()), net);
        check("event protocol_fee", BigInt(executed.data.protocolFee.toString()), protocolFee);
        check("event keeper_fee", BigInt(executed.data.keeperFee.toString()), keeperFee);
        check("event refund_amount", BigInt(executed.data.refundAmount.toString()), refund);
      }
      check("destination received spend - fees", (await tokenBalance(connection, destinationAta, tokenProgram)) - destinationBefore, net);
      if (treasuryAta.equals(keeperAta)) {
        check("treasury+keeper ATA received protocol fee + keeper fee", (await tokenBalance(connection, treasuryAta, tokenProgram)) - treasuryBefore, protocolFee + keeperFee);
      } else {
        check("treasury received protocol fee", (await tokenBalance(connection, treasuryAta, tokenProgram)) - treasuryBefore, protocolFee);
        check("keeper received keeper fee", (await tokenBalance(connection, keeperAta, tokenProgram)) - keeperBefore, keeperFee);
      }
      check("owner USDC refund (max - spend)", (await tokenBalance(connection, ownerAta, tokenProgram)) - ownerUsdcBefore, refund);
      check("owner lamports: intent + escrow rent back", (await lamports(connection, owner.publicKey)) - ownerLamportsBefore, a.rentLamports);
      check("intent A account closed", (await connection.getAccountInfo(a.intent, "confirmed")) === null, true);
      check("intent A escrow closed", (await connection.getAccountInfo(a.escrow, "confirmed")) === null, true);
      console.log(`spend ${spend} = net ${net} + protocol fee ${protocolFee} + keeper fee ${keeperFee}; refund ${refund}; rent back ${a.rentLamports} lamports`);
    }

    // c. Intent B: priceAtOrBelow $1 never fires; the owner revokes it.
    console.log("\n== Intent B (revoke)");
    const ownerUsdcBeforeB = await tokenBalance(connection, ownerAta, tokenProgram);
    const b = await createIntent(2n, "priceAtOrBelow");
    check("owner USDC after B escrow", await tokenBalance(connection, ownerAta, tokenProgram), ownerUsdcBeforeB - MAX_SPEND);
    const stepB = await evaluateAndStepIntent({ ...ctx, intentPubkey: b.intent });
    console.log(`keeper step on B: ${stepB.action} :: ${stepB.reason}`);
    check("keeper does not fire B", stepB.action, "skipped");

    const ownerUsdcBeforeRevoke = await tokenBalance(connection, ownerAta, tokenProgram);
    const ownerLamportsBeforeRevoke = await lamports(connection, owner.publicKey);
    const ownerProgram = new anchor.Program<IntentVault>(
      idl,
      new anchor.AnchorProvider(connection, new anchor.Wallet(owner), { commitment: "confirmed" })
    );
    // `intent` seeds reference its own stored fields, so it is passed explicitly.
    const revokeSig = await ownerProgram.methods
      .revokeIntentV0()
      .accountsPartial({ owner: owner.publicKey, intent: b.intent, escrowMint: mint, ownerTokenAccount: ownerAta, tokenProgram })
      .rpc();
    console.log(`revoke signature ${revokeSig}`);
    const revoke = await txEvents(program, revokeSig);
    const revoked = revoke.events.find((e) => isEvent(e.name, "IntentRevokedV0"));
    check("event IntentRevokedV0 refund_amount", revoked ? BigInt(revoked.data.refundAmount.toString()) : -1n, MAX_SPEND);
    check("owner got back exactly max spend", (await tokenBalance(connection, ownerAta, tokenProgram)) - ownerUsdcBeforeRevoke, MAX_SPEND);
    check(
      "owner lamports: rent back minus revoke tx fee",
      (await lamports(connection, owner.publicKey)) - ownerLamportsBeforeRevoke,
      b.rentLamports - revoke.fee
    );
    check("intent B account closed", (await connection.getAccountInfo(b.intent, "confirmed")) === null, true);
    check("intent B escrow closed", (await connection.getAccountInfo(b.escrow, "confirmed")) === null, true);
    console.log(`revoke tx fee ${revoke.fee} lamports; rent back ${b.rentLamports} lamports`);

    // d. Delegated mode: funds stay in the owner's wallet; the spender PDA is approved for them.
    const ownerProgramD = new anchor.Program<IntentVault>(
      idl,
      new anchor.AnchorProvider(connection, new anchor.Wallet(owner), { commitment: "confirmed" })
    );
    const [ownerSpender] = deriveOwnerSpenderPda(owner.publicKey, mint, program.programId);
    const createDelegated = async (intentId: bigint, triggerCondition: "priceAtOrAbove" | "priceAtOrBelow") => {
      const nowSecs = Math.floor(Date.now() / 1000);
      const sig = await ownerProgramD.methods
        .createDelegatedIntentV0({
          intentId: new BN(intentId.toString()),
          destinationOwner: destinationOwner.publicKey,
          assetId: ASSET_ID,
          triggerCondition: triggerCondition === "priceAtOrAbove" ? { priceAtOrAbove: {} } : { priceAtOrBelow: {} },
          targetPriceE8: new BN(ONE_USD_E8.toString()),
          minPoolLiquidityUsdE2: new BN(COIN_ASSET_NEUTRAL_GUARDS.minPoolLiquidityUsdE2.toString()),
          maxTop10HolderBps: COIN_ASSET_NEUTRAL_GUARDS.maxTop10HolderBps,
          rejectMintAuthority: COIN_ASSET_NEUTRAL_GUARDS.rejectMintAuthority,
          rejectFreezeAuthority: COIN_ASSET_NEUTRAL_GUARDS.rejectFreezeAuthority,
          minSpendAmount: new BN(MIN_SPEND.toString()),
          maxSpendAmount: new BN(MAX_SPEND.toString()),
          requiredConfirmations: REQUIRED_CONFIRMATIONS,
          confirmationCooldownSecs: new BN(COOLDOWN_SECS),
          expiresAt: new BN(nowSecs + EXPIRY_SECS),
        } as any)
        .accounts({ owner: owner.publicKey, escrowMint: mint, ownerTokenAccount: ownerAta, tokenProgram } as any)
        .rpc();
      const [intent] = PublicKey.findProgramAddressSync(
        [Buffer.from("intent"), owner.publicKey.toBuffer(), new BN(intentId.toString()).toArrayLike(Buffer, "le", 8)],
        program.programId
      );
      const stored = await program.account.intentV0.fetch(intent);
      console.log(`created delegated intent ${intentId} ${intent.toBase58()} (${triggerCondition} $1): ${sig}`);
      check(`intent ${intentId} funding mode delegated`, (stored as any).fundingMode, 1);
      return { intent, protocolFeeBps: BigInt(stored.protocolFeeBps), keeperFeeBps: BigInt(stored.keeperFeeBps), rent: await lamports(connection, intent) };
    };
    const approval = async () => {
      const acc = await getAccount(connection, ownerAta, "confirmed", tokenProgram);
      return { delegate: acc.delegate?.toBase58() ?? null, amount: acc.delegatedAmount };
    };

    console.log("\n== Intent C (delegated, fires)");
    const usdcBeforeC = await tokenBalance(connection, ownerAta, tokenProgram);
    const c = await createDelegated(3n, "priceAtOrAbove");
    check("owner USDC unchanged by delegated create", await tokenBalance(connection, ownerAta, tokenProgram), usdcBeforeC);
    const apC = await approval();
    check("owner ATA delegate is the spender PDA", apC.delegate ?? "none", ownerSpender.toBase58());
    check("approval covers max spend", apC.amount, MAX_SPEND);
    const destBeforeC = await tokenBalance(connection, destinationAta, tokenProgram);
    let execC: string | undefined;
    const deadlineC = Date.now() + DRIVE_TIMEOUT_MS;
    while (Date.now() < deadlineC) {
      const r = await evaluateAndStepIntent({ ...ctx, intentPubkey: c.intent });
      console.log(`tick ${new Date().toISOString()} ${r.action}${r.txSignature ? ` sig=${r.txSignature}` : ""} :: ${r.reason}`);
      if (r.action === "failed") throw new Error(`Keeper step failed on C: ${r.reason}`);
      if (r.action === "executed") { execC = r.txSignature; break; }
      await new Promise((res) => setTimeout(res, TICK_INTERVAL_MS));
    }
    if (!execC) {
      failures.push("Intent C did not execute within 5 minutes");
    } else {
      const feeP = (MAX_SPEND * c.protocolFeeBps) / BPS_DENOMINATOR;
      const feeK = (MAX_SPEND * c.keeperFeeBps) / BPS_DENOMINATOR;
      console.log(`delegated execute signature ${execC}`);
      check("destination received spend - fees (delegated)", (await tokenBalance(connection, destinationAta, tokenProgram)) - destBeforeC, MAX_SPEND - feeP - feeK);
      check("owner USDC down exactly max spend (delegated)", usdcBeforeC - (await tokenBalance(connection, ownerAta, tokenProgram)), MAX_SPEND);
      check("approval used up after execute", (await approval()).amount, 0n);
      check("intent C account closed", (await connection.getAccountInfo(c.intent, "confirmed")) === null, true);
    }

    console.log("\n== Intent D (delegated, revoke)");
    const usdcBeforeD = await tokenBalance(connection, ownerAta, tokenProgram);
    const d = await createDelegated(4n, "priceAtOrBelow");
    check("approval covers max spend (D)", (await approval()).amount, MAX_SPEND);
    const stepD = await evaluateAndStepIntent({ ...ctx, intentPubkey: d.intent });
    console.log(`keeper step on D: ${stepD.action} :: ${stepD.reason}`);
    check("keeper does not fire D", stepD.action, "skipped");
    const lamportsBeforeRevokeD = await lamports(connection, owner.publicKey);
    const revokeD = await ownerProgramD.methods
      .revokeDelegatedIntentV0()
      .accountsPartial({ owner: owner.publicKey, intent: d.intent, ownerSpender, escrowMint: mint, ownerTokenAccount: ownerAta, tokenProgram })
      .rpc();
    console.log(`delegated revoke signature ${revokeD}`);
    const revD = await txEvents(program, revokeD);
    check("owner USDC unchanged by delegated revoke", await tokenBalance(connection, ownerAta, tokenProgram), usdcBeforeD);
    check("approval cleared after last revoke", (await approval()).amount, 0n);
    check("intent D account closed", (await connection.getAccountInfo(d.intent, "confirmed")) === null, true);
    check("owner lamports: intent rent back minus fee (D)", (await lamports(connection, owner.publicKey)) - lamportsBeforeRevokeD, d.rent - revD.fee);
  } finally {
    sequenceStore.close();
  }

  if (failures.length > 0) {
    console.error(`\n${failures.length} check(s) failed:\n- ${failures.join("\n- ")}`);
    process.exit(1);
  }
  console.log("\nall checks passed");
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
