/**
 * Mainnet launch steps for `intent_vault`, one command per step of
 * docs/runbooks/mainnet-launch.md. Refuses to run unless the RPC's genesis hash is mainnet-beta;
 * `--rehearse-on-devnet` expects devnet's genesis hash instead and runs the SAME code (the
 * rehearsal in docs/runbooks/mainnet-launch-rehearsal-2026-12-13.md used it).
 *
 *   npx tsx scripts/mainnet-init.ts <command> [flags] [--rehearse-on-devnet]
 *
 * Commands (and the key that signs):
 *   show                                         nothing signs; prints config, pending authority,
 *                                                upgrade authority
 *   init                                         AUTHORITY_KEYPAIR_PATH (= the upgrade authority,
 *                                                the deploy wallet). Initializes ProtocolConfigV0
 *                                                and pauses it in the same transaction.
 *   propose-authority --to <squads vault>        AUTHORITY_KEYPAIR_PATH
 *   squads-create --members <a,b,c> --threshold <n>
 *                                                MEMBER_KEYPAIR_PATH pays (CLI alternative to the
 *                                                Squads app; the rehearsal used it)
 *   squads-propose-accept --multisig <pda>       MEMBER_KEYPAIR_PATH: vault transaction
 *                                                [accept_authority_v0] + proposal + its own approval
 *   squads-propose-pause --multisig <pda> --paused <true|false>
 *                                                MEMBER_KEYPAIR_PATH: vault transaction
 *                                                [update_protocol_v0 { paused }] + proposal + approval
 *   squads-approve --multisig <pda> --index <n>  MEMBER_KEYPAIR_PATH (another member)
 *   squads-execute --multisig <pda> --index <n>  MEMBER_KEYPAIR_PATH (any member; pays the fee)
 *   set-upgrade-authority --multisig <pda> [--yes-i-checked <full vault>]
 *                                                AUTHORITY_KEYPAIR_PATH (the current upgrade
 *                                                authority). Hands the upgrade authority to the
 *                                                Squads vault that ALREADY holds the protocol
 *                                                authority (step 8); the target is derived and
 *                                                checked, never typed.
 *
 * Env:
 *   SOLANA_RPC_URL            mainnet-beta RPC (genesis-checked)
 *   INTENT_VAULT_PROGRAM_ID   the program id you deployed; must equal the IDL's `address`
 *   INTENT_VAULT_IDL_PATH     default target/idl/intent_vault-mainnet.json (scripts/build-program.sh)
 *   init only: AUTHORITY_KEYPAIR_PATH, ATTESTER_PUBKEY, PROTOCOL_TREASURY_OWNER, KEEPER_PUBKEY.
 *     Mainnet takes the attester as a PUBKEY: its secret lives only in the keeper's env. The four
 *     roles must be four different keys, and the attester must not be the upgrade authority.
 *
 * Prints only public keys and signatures; never key material.
 */
import { readFileSync } from "fs";
import { homedir } from "os";
import { createInterface } from "readline/promises";
import { resolve } from "path";
import * as anchor from "@coral-xyz/anchor";
import { BN } from "@coral-xyz/anchor";
import * as multisig from "@sqds/multisig";
import {
  Connection,
  Keypair,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
} from "@solana/web3.js";
import type { IntentVault } from "../target/types/intent_vault";
import { deriveProtocolConfigPda, derivePendingAuthorityPda } from "../packages/sdk/src";
import { assertCluster, type ClusterName } from "./lib/cluster";

const BPF_LOADER_UPGRADEABLE_ID = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");

/** 25 bps = 0.25% protocol fee (hard cap 100 bps onchain). */
const PROTOCOL_FEE_BPS = 25;
/** 10 bps = 0.10% keeper fee (hard cap 50 bps onchain). */
const KEEPER_FEE_BPS = 10;
/** 30 s max attestation age (onchain cap 60 s); the Basement keeper signs and executes in one tx. */
const MAX_ATTESTATION_AGE_SECS = 30;

const args = process.argv.slice(2);
const command = args[0];
const rehearsal = args.includes("--rehearse-on-devnet");
const cluster: ClusterName = rehearsal ? "devnet" : "mainnet-beta";

function flag(name: string): string {
  const i = args.indexOf(name);
  const value = i >= 0 ? args[i + 1] : undefined;
  if (!value || value.startsWith("--")) throw new Error(`Missing ${name}`);
  return value;
}

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing ${name} environment variable`);
  return value;
}

function loadKeypair(envName: string): Keypair {
  const raw = requireEnv(envName);
  const path = raw.startsWith("~/") ? resolve(homedir(), raw.slice(2)) : resolve(raw);
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, "utf8"))));
}

function print(status: string, fields: Record<string, unknown>): void {
  console.log(JSON.stringify({ status, cluster, ...fields }, null, 2));
}

/** Upgrade authority in a ProgramData account: u32 tag 3 + u64 slot + u8 option + 32 bytes. */
function programDataUpgradeAuthority(data: Buffer): PublicKey | null {
  if (data.length < 45 || data.readUInt32LE(0) !== 3) {
    throw new Error("Program data account is not a ProgramData account");
  }
  return data[12] === 1 ? new PublicKey(data.subarray(13, 45)) : null;
}

async function connect(): Promise<{ connection: Connection; programId: PublicKey; idl: IntentVault }> {
  const connection = new Connection(requireEnv("SOLANA_RPC_URL"), "confirmed");
  await assertCluster(connection, cluster);
  const programId = new PublicKey(requireEnv("INTENT_VAULT_PROGRAM_ID"));
  const idlPath = process.env.INTENT_VAULT_IDL_PATH?.trim() || "target/idl/intent_vault-mainnet.json";
  const idl = JSON.parse(readFileSync(resolve(idlPath), "utf8")) as IntentVault;
  if (idl.address !== programId.toBase58()) {
    throw new Error(`IDL ${idlPath} is for ${idl.address}, not INTENT_VAULT_PROGRAM_ID ${programId.toBase58()}`);
  }
  const account = await connection.getAccountInfo(programId);
  if (!account?.executable) throw new Error(`Program ${programId.toBase58()} is not deployed on ${cluster}`);
  return { connection, programId, idl };
}

function programFor(connection: Connection, idl: IntentVault, payer: Keypair): anchor.Program<IntentVault> {
  return new anchor.Program<IntentVault>(
    idl,
    new anchor.AnchorProvider(connection, new anchor.Wallet(payer), { commitment: "confirmed" })
  );
}

async function upgradeAuthorityOf(connection: Connection, programId: PublicKey) {
  const [programData] = PublicKey.findProgramAddressSync([programId.toBuffer()], BPF_LOADER_UPGRADEABLE_ID);
  const account = await connection.getAccountInfo(programData);
  if (!account?.owner.equals(BPF_LOADER_UPGRADEABLE_ID)) throw new Error(`ProgramData ${programData.toBase58()} not found`);
  return { programData, upgradeAuthority: programDataUpgradeAuthority(account.data) };
}

async function show(): Promise<void> {
  const { connection, programId, idl } = await connect();
  const program = programFor(connection, idl, Keypair.generate());
  const [configPda] = deriveProtocolConfigPda(programId);
  const [pendingPda] = derivePendingAuthorityPda(programId);
  const config = await program.account.protocolConfigV0.fetchNullable(configPda);
  const pending = await program.account.pendingAuthorityV0.fetchNullable(pendingPda);
  const { programData, upgradeAuthority } = await upgradeAuthorityOf(connection, programId);
  print("show", {
    programId: programId.toBase58(),
    programData: programData.toBase58(),
    upgradeAuthority: upgradeAuthority?.toBase58() ?? null,
    protocolConfig: configPda.toBase58(),
    config: config && {
      authority: config.authority.toBase58(),
      attester: config.attester.toBase58(),
      treasuryTokenOwner: config.treasuryTokenOwner.toBase58(),
      protocolFeeBps: config.protocolFeeBps,
      keeperFeeBps: config.keeperFeeBps,
      maxAttestationAgeSecs: config.maxAttestationAgeSecs.toString(),
      paused: config.paused,
    },
    pendingAuthority: pending ? pending.newAuthority.toBase58() : null,
  });
}

async function init(): Promise<void> {
  const { connection, programId, idl } = await connect();
  const authority = loadKeypair("AUTHORITY_KEYPAIR_PATH");
  const attester = new PublicKey(requireEnv("ATTESTER_PUBKEY"));
  const treasury = new PublicKey(requireEnv("PROTOCOL_TREASURY_OWNER"));
  const keeper = new PublicKey(requireEnv("KEEPER_PUBKEY"));
  const roles: [string, PublicKey][] = [
    ["authority (AUTHORITY_KEYPAIR_PATH)", authority.publicKey],
    ["attester (ATTESTER_PUBKEY)", attester],
    ["treasury owner (PROTOCOL_TREASURY_OWNER)", treasury],
    ["keeper fee payer (KEEPER_PUBKEY)", keeper],
  ];
  for (let i = 0; i < roles.length; i++) {
    for (let j = i + 1; j < roles.length; j++) {
      if (roles[i][1].equals(roles[j][1])) {
        throw new Error(`The ${roles[i][0]} and the ${roles[j][0]} are the same key; use four separate keys`);
      }
    }
  }
  const { programData, upgradeAuthority } = await upgradeAuthorityOf(connection, programId);
  if (upgradeAuthority?.equals(attester)) throw new Error("ATTESTER_PUBKEY is the program upgrade authority");

  const program = programFor(connection, idl, authority);
  const [configPda] = deriveProtocolConfigPda(programId);
  const existing = await program.account.protocolConfigV0.fetchNullable(configPda);
  if (existing) {
    const same =
      existing.attester.equals(attester) && existing.treasuryTokenOwner.equals(treasury);
    if (!same) {
      throw new Error(
        `ProtocolConfigV0 already exists with attester ${existing.attester.toBase58()} / treasury ${existing.treasuryTokenOwner.toBase58()}; not the values given`
      );
    }
    print("already_initialized", { protocolConfig: configPda.toBase58(), authority: existing.authority.toBase58(), paused: existing.paused });
    return;
  }
  if (!upgradeAuthority?.equals(authority.publicKey)) {
    throw new Error(
      `AUTHORITY_KEYPAIR_PATH (${authority.publicKey.toBase58()}) is not the upgrade authority (${upgradeAuthority?.toBase58() ?? "none: immutable"})`
    );
  }

  // Initialize and pause in ONE transaction: the protocol never serves a single block unpaused
  // before the Squads vault holds the authority and unpauses it (runbook step 9).
  const initIx = await program.methods
    .initializeProtocolV0({
      treasuryTokenOwner: treasury,
      attester,
      protocolFeeBps: PROTOCOL_FEE_BPS,
      keeperFeeBps: KEEPER_FEE_BPS,
      maxAttestationAgeSecs: new BN(MAX_ATTESTATION_AGE_SECS),
    })
    .accounts({ authority: authority.publicKey, programData })
    .instruction();
  const pauseIx = await program.methods
    .updateProtocolV0({
      treasuryTokenOwner: null,
      protocolFeeBps: null,
      keeperFeeBps: null,
      maxAttestationAgeSecs: null,
      paused: true,
    })
    .accounts({ authority: authority.publicKey })
    .instruction();
  const signature = await program.provider.sendAndConfirm!(new anchor.web3.Transaction().add(initIx, pauseIx));

  const config = await program.account.protocolConfigV0.fetch(configPda);
  if (
    !config.authority.equals(authority.publicKey) ||
    !config.attester.equals(attester) ||
    !config.treasuryTokenOwner.equals(treasury) ||
    config.protocolFeeBps !== PROTOCOL_FEE_BPS ||
    config.keeperFeeBps !== KEEPER_FEE_BPS ||
    config.maxAttestationAgeSecs.toNumber() !== MAX_ATTESTATION_AGE_SECS ||
    !config.paused
  ) {
    throw new Error("ProtocolConfigV0 stored values do not match the submitted arguments");
  }
  print("initialized_paused", {
    programId: programId.toBase58(),
    protocolConfig: configPda.toBase58(),
    authority: authority.publicKey.toBase58(),
    attester: attester.toBase58(),
    treasuryTokenOwner: treasury.toBase58(),
    protocolFeeBps: PROTOCOL_FEE_BPS,
    keeperFeeBps: KEEPER_FEE_BPS,
    maxAttestationAgeSecs: MAX_ATTESTATION_AGE_SECS,
    paused: true,
    signature,
  });
}

async function proposeAuthority(): Promise<void> {
  const { connection, programId, idl } = await connect();
  const authority = loadKeypair("AUTHORITY_KEYPAIR_PATH");
  const vault = new PublicKey(flag("--to"));
  const vaultAccount = await connection.getAccountInfo(vault);
  // A Squads vault is a PDA that holds no data; refuse a program or data account by mistake.
  if (vaultAccount && (vaultAccount.data.length > 0 || vaultAccount.executable)) {
    throw new Error(`--to ${vault.toBase58()} holds data; pass the Squads VAULT address, not the multisig account`);
  }
  if (PublicKey.isOnCurve(vault.toBytes())) {
    throw new Error(`--to ${vault.toBase58()} is a wallet key, not a Squads vault (PDA)`);
  }
  const program = programFor(connection, idl, authority);
  const signature = await program.methods
    .proposeAuthorityV0({ newAuthority: vault })
    .accounts({ authority: authority.publicKey })
    .rpc();
  const [configPda] = deriveProtocolConfigPda(programId);
  const [pendingPda] = derivePendingAuthorityPda(programId);
  print("authority_transfer_proposed", { from: authority.publicKey.toBase58(), to: vault.toBase58(), pendingAuthority: pendingPda.toBase58(), signature });
}

async function squadsCreate(): Promise<void> {
  const connection = new Connection(requireEnv("SOLANA_RPC_URL"), "confirmed");
  await assertCluster(connection, cluster);
  const payer = loadKeypair("MEMBER_KEYPAIR_PATH");
  const members = flag("--members").split(",").map((m) => new PublicKey(m.trim()));
  const threshold = Number(flag("--threshold"));
  if (new Set(members.map((m) => m.toBase58())).size !== members.length) throw new Error("Duplicate member");
  if (!Number.isInteger(threshold) || threshold < 2 || threshold > members.length) {
    throw new Error("--threshold must be at least 2 and at most the member count");
  }
  const [programConfigPda] = multisig.getProgramConfigPda({});
  const programConfig = await multisig.accounts.ProgramConfig.fromAccountAddress(connection, programConfigPda);
  const createKey = Keypair.generate();
  const [multisigPda] = multisig.getMultisigPda({ createKey: createKey.publicKey });
  const signature = await multisig.rpc.multisigCreateV2({
    connection,
    treasury: programConfig.treasury,
    createKey,
    creator: payer,
    multisigPda,
    configAuthority: null,
    threshold,
    members: members.map((key) => ({ key, permissions: multisig.types.Permissions.all() })),
    timeLock: 0,
    rentCollector: null,
  });
  await connection.confirmTransaction(signature, "confirmed");
  const [vault] = multisig.getVaultPda({ multisigPda, index: 0 });
  print("squads_created", {
    multisig: multisigPda.toBase58(),
    vault: vault.toBase58(),
    threshold,
    members: members.map((m) => m.toBase58()),
    creationFeeLamports: programConfig.multisigCreationFee.toString(),
    signature,
  });
}

/** Vault transaction + proposal + the proposer's approval. Returns the transaction index. */
async function squadsPropose(instructions: TransactionInstruction[], label: string): Promise<void> {
  const connection = new Connection(requireEnv("SOLANA_RPC_URL"), "confirmed");
  await assertCluster(connection, cluster);
  const member = loadKeypair("MEMBER_KEYPAIR_PATH");
  const multisigPda = new PublicKey(flag("--multisig"));
  const [vault] = multisig.getVaultPda({ multisigPda, index: 0 });
  const account = await multisig.accounts.Multisig.fromAccountAddress(connection, multisigPda);
  const transactionIndex = BigInt(account.transactionIndex.toString()) + 1n;
  const { blockhash } = await connection.getLatestBlockhash();
  const signatures: string[] = [];
  const send = async (sig: Promise<string>) => {
    const s = await sig;
    await connection.confirmTransaction(s, "confirmed");
    signatures.push(s);
  };
  await send(
    multisig.rpc.vaultTransactionCreate({
      connection,
      feePayer: member,
      multisigPda,
      transactionIndex,
      creator: member.publicKey,
      vaultIndex: 0,
      ephemeralSigners: 0,
      transactionMessage: new TransactionMessage({ payerKey: vault, recentBlockhash: blockhash, instructions }),
      memo: label,
    })
  );
  await send(multisig.rpc.proposalCreate({ connection, feePayer: member, creator: member, multisigPda, transactionIndex }));
  await send(multisig.rpc.proposalApprove({ connection, feePayer: member, member, multisigPda, transactionIndex }));
  print("squads_proposed", {
    label,
    multisig: multisigPda.toBase58(),
    vault: vault.toBase58(),
    transactionIndex: transactionIndex.toString(),
    approvals: `1 of ${account.threshold}`,
    signatures,
  });
}

async function squadsProposeAccept(): Promise<void> {
  const { connection, programId, idl } = await connect();
  const multisigPda = new PublicKey(flag("--multisig"));
  const [vault] = multisig.getVaultPda({ multisigPda, index: 0 });
  const program = programFor(connection, idl, Keypair.generate());
  const [configPda] = deriveProtocolConfigPda(programId);
  const [pendingPda] = derivePendingAuthorityPda(programId);
  const pending = await program.account.pendingAuthorityV0.fetchNullable(pendingPda);
  if (!pending?.newAuthority.equals(vault)) {
    throw new Error(`No pending authority transfer to vault ${vault.toBase58()}; run propose-authority first`);
  }
  const config = await program.account.protocolConfigV0.fetch(configPda);
  const ix = await program.methods
    .acceptAuthorityV0()
    .accountsPartial({ newAuthority: vault, previousAuthority: config.authority })
    .instruction();
  await squadsPropose([ix], "intent_vault accept_authority_v0");
}

async function squadsProposePause(): Promise<void> {
  const { connection, idl } = await connect();
  const paused = flag("--paused");
  if (paused !== "true" && paused !== "false") throw new Error("--paused must be true or false");
  const multisigPda = new PublicKey(flag("--multisig"));
  const [vault] = multisig.getVaultPda({ multisigPda, index: 0 });
  const program = programFor(connection, idl, Keypair.generate());
  const ix = await program.methods
    .updateProtocolV0({
      treasuryTokenOwner: null,
      protocolFeeBps: null,
      keeperFeeBps: null,
      maxAttestationAgeSecs: null,
      paused: paused === "true",
    })
    .accounts({ authority: vault })
    .instruction();
  await squadsPropose([ix], `intent_vault update_protocol_v0 paused=${paused}`);
}

async function squadsApprove(): Promise<void> {
  const connection = new Connection(requireEnv("SOLANA_RPC_URL"), "confirmed");
  await assertCluster(connection, cluster);
  const member = loadKeypair("MEMBER_KEYPAIR_PATH");
  const multisigPda = new PublicKey(flag("--multisig"));
  const transactionIndex = BigInt(flag("--index"));
  const signature = await multisig.rpc.proposalApprove({ connection, feePayer: member, member, multisigPda, transactionIndex });
  await connection.confirmTransaction(signature, "confirmed");
  print("squads_approved", { member: member.publicKey.toBase58(), transactionIndex: transactionIndex.toString(), signature });
}

async function squadsExecute(): Promise<void> {
  const connection = new Connection(requireEnv("SOLANA_RPC_URL"), "confirmed");
  await assertCluster(connection, cluster);
  const member = loadKeypair("MEMBER_KEYPAIR_PATH");
  const multisigPda = new PublicKey(flag("--multisig"));
  const transactionIndex = BigInt(flag("--index"));
  const signature = await multisig.rpc.vaultTransactionExecute({
    connection,
    feePayer: member,
    multisigPda,
    transactionIndex,
    member: member.publicKey,
    signers: [member],
  });
  const result = await connection.confirmTransaction(signature, "confirmed");
  if (result.value.err) throw new Error(`Execute failed: ${JSON.stringify(result.value.err)} (${signature})`);
  print("squads_executed", { transactionIndex: transactionIndex.toString(), signature });
}

/** Squads v4 program (same id on mainnet and devnet). */
const SQUADS_V4_PROGRAM_ID = new PublicKey("SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf");

/**
 * Hands the upgrade authority to the Squads vault, with every way to get the address wrong
 * checked first. A wrong address here (e.g. the multisig account instead of its vault) can never
 * sign an upgrade again, so the target is never typed: it is derived from `--multisig` and must
 * equal the protocol authority that the vault already proved it controls (step 8).
 */
async function setUpgradeAuthority(): Promise<void> {
  const { connection, programId, idl } = await connect();
  const authority = loadKeypair("AUTHORITY_KEYPAIR_PATH");
  const multisigPda = new PublicKey(flag("--multisig"));

  // (a) The protocol authority, after a COMPLETED two-step transfer.
  const program = programFor(connection, idl, authority);
  const [configPda] = deriveProtocolConfigPda(programId);
  const [pendingPda] = derivePendingAuthorityPda(programId);
  const config = await program.account.protocolConfigV0.fetchNullable(configPda);
  if (!config) throw new Error(`ProtocolConfigV0 ${configPda.toBase58()} does not exist; run init first`);
  if (await program.account.pendingAuthorityV0.fetchNullable(pendingPda)) {
    throw new Error("An authority transfer is still pending; finish step 8 (the Squads accept) first");
  }

  // (b) A real Squads v4 multisig whose vault 0 is the protocol authority.
  const multisigAccount = await connection.getAccountInfo(multisigPda);
  if (!multisigAccount) {
    throw new Error(
      `--multisig ${multisigPda.toBase58()} does not exist (a vault with no SOL looks like this: pass the MULTISIG account, not the vault)`
    );
  }
  if (!multisigAccount.owner.equals(SQUADS_V4_PROGRAM_ID)) {
    throw new Error(
      `--multisig ${multisigPda.toBase58()} is owned by ${multisigAccount.owner.toBase58()}, not Squads v4 (pass the MULTISIG account, not the vault)`
    );
  }
  await multisig.accounts.Multisig.fromAccountAddress(connection, multisigPda); // decodes or throws
  const [vault] = multisig.getVaultPda({ multisigPda, index: 0 });
  if (vault.equals(multisigPda)) throw new Error("The derived vault equals the multisig address");
  if (!vault.equals(config.authority)) {
    throw new Error(
      `Vault ${vault.toBase58()} of multisig ${multisigPda.toBase58()} is not the protocol authority (${config.authority.toBase58()}); wrong --multisig, or step 8 is not done`
    );
  }

  // (c) The current upgrade authority is the key signing now.
  const { programData, upgradeAuthority } = await upgradeAuthorityOf(connection, programId);
  if (upgradeAuthority?.equals(vault)) {
    print("upgrade_authority_already_vault", { programId: programId.toBase58(), vault: vault.toBase58() });
    return;
  }
  if (!upgradeAuthority?.equals(authority.publicKey)) {
    throw new Error(
      `The upgrade authority is ${upgradeAuthority?.toBase58() ?? "none (immutable)"}, not AUTHORITY_KEYPAIR_PATH ${authority.publicKey.toBase58()}`
    );
  }

  // (d) Show everything; (e) the operator confirms the vault.
  print("upgrade_authority_transfer_plan", {
    programId: programId.toBase58(),
    programData: programData.toBase58(),
    multisig: multisigPda.toBase58(),
    vault: vault.toBase58(),
    currentUpgradeAuthority: upgradeAuthority.toBase58(),
    newUpgradeAuthority: vault.toBase58(),
  });
  const confirmAt = args.indexOf("--yes-i-checked");
  if (confirmAt >= 0) {
    if (args[confirmAt + 1] !== vault.toBase58()) {
      throw new Error(`--yes-i-checked must be the full vault address ${vault.toBase58()}; nothing sent`);
    }
  } else {
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    const typed = (
      await rl.question(`Type the last 8 characters of the vault ${vault.toBase58()} to confirm: `)
    ).trim();
    rl.close();
    if (typed !== vault.toBase58().slice(-8)) throw new Error("Confirmation did not match; nothing sent");
  }

  // (f) BPF Upgradeable Loader SetAuthority (u32 tag 4): [ProgramData (w), current (s), new].
  // SetAuthorityChecked (tag 7) needs the new authority to sign, which the vault PDA cannot here.
  const ix = new TransactionInstruction({
    programId: BPF_LOADER_UPGRADEABLE_ID,
    keys: [
      { pubkey: programData, isSigner: false, isWritable: true },
      { pubkey: authority.publicKey, isSigner: true, isWritable: false },
      { pubkey: vault, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([4, 0, 0, 0]),
  });
  const signature = await program.provider.sendAndConfirm!(new anchor.web3.Transaction().add(ix));
  const after = await upgradeAuthorityOf(connection, programId);
  if (!after.upgradeAuthority?.equals(vault)) {
    throw new Error(
      `The upgrade authority is ${after.upgradeAuthority?.toBase58() ?? "none"} after the transfer, not the vault (${signature})`
    );
  }
  print("upgrade_authority_transferred", {
    programId: programId.toBase58(),
    upgradeAuthority: vault.toBase58(),
    signature,
  });
}

const COMMANDS: Record<string, () => Promise<void>> = {
  "set-upgrade-authority": setUpgradeAuthority,
  show,
  init,
  "propose-authority": proposeAuthority,
  "squads-create": squadsCreate,
  "squads-propose-accept": squadsProposeAccept,
  "squads-propose-pause": squadsProposePause,
  "squads-approve": squadsApprove,
  "squads-execute": squadsExecute,
};

const run = command ? COMMANDS[command] : undefined;
if (!run) {
  console.error(`usage: npx tsx scripts/mainnet-init.ts <${Object.keys(COMMANDS).join("|")}> [flags] [--rehearse-on-devnet]`);
  process.exit(2);
}
run().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
