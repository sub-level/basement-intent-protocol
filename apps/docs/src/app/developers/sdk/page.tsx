import type { Metadata } from "next";
import { C, Callout, Code, H2, Page, Table } from "@/components/ui";

export const metadata: Metadata = { title: "SDK" };

export default function SdkPage() {
  return (
    <Page
      eyebrow="Developers"
      title="SDK"
      lead="@basement-protocol/sdk parses asset ids, derives PDAs, builds create_intent_v0 and the delegated-mode create, revoke, and re-approve instructions without Anchor, and serializes and signs attestations."
    >
      <Callout title="Workspace package" tone="neutral">
        <p>
          The SDK lives in <C>packages/sdk</C> and is used through the pnpm workspace (
          <C>&quot;@basement-protocol/sdk&quot;: &quot;workspace:*&quot;</C>). Its entry point is{" "}
          <C>src/index.ts</C>; it is not published to npm.
        </p>
      </Callout>

      <H2 id="create">Create an intent</H2>
      <p>
        <C>buildCreateIntentV0Instruction(owner, assetId, args, accounts)</C> validates the asset id with
        the same rules as the program, derives the config, intent, and escrow PDAs, and Borsh encodes the
        args. It returns <C>{"{ instruction, intent, escrowTokenAccount }"}</C>. Add the instruction to
        your own transaction; the owner signs.
      </p>
      <Code
        code={`
import { PublicKey, Transaction } from "@solana/web3.js";
import {
  buildCreateIntentV0Instruction,
  COIN_ASSET_NEUTRAL_GUARDS,
  coingeckoCoinAssetId,
} from "@basement-protocol/sdk";

const assetId = coingeckoCoinAssetId("nvidia-xstock"); // "cg:nvidia-xstock"

const { instruction, intent, escrowTokenAccount } = buildCreateIntentV0Instruction(
  owner,
  assetId,
  {
    intentId: 1n,
    destinationOwner: seller,
    triggerCondition: "priceAtOrBelow",
    targetPriceE8: 16_000_000_000n,          // $160.00
    ...COIN_ASSET_NEUTRAL_GUARDS,             // required for cg: assets
    minSpendAmount: 300_000_000n,             // 300 USDC (6 decimals)
    maxSpendAmount: 300_000_000n,             // escrowed at creation
    requiredConfirmations: 2,
    confirmationCooldownSecs: 15n,
    expiresAt: BigInt(Math.floor(Date.now() / 1000) + 7 * 24 * 60 * 60),
  },
  { escrowMint: usdcMint } // ownerTokenAccount defaults to the owner's ATA
);

const tx = new Transaction().add(instruction);
`}
      />
      <p>
        <C>accounts</C> also takes <C>ownerTokenAccount</C>, <C>tokenProgram</C> (defaults to the legacy
        Token program; pass <C>TOKEN_2022_PROGRAM_ID</C> for Token-2022 mints), and <C>programId</C>.
        Amounts accept <C>BN</C> or <C>bigint</C>.
      </p>

      <H2 id="delegated">Keep-in-wallet (delegated) mode</H2>
      <p>
        <C>buildCreateDelegatedIntentV0Instruction(owner, assetId, args, accounts)</C> takes the same
        args and accounts as <C>buildCreateIntentV0Instruction</C> and returns{" "}
        <C>{"{ instruction, intent, ownerSpender, ownerTokenAccount }"}</C>. No tokens move: the
        owner&apos;s token account approves <C>ownerSpender</C> for every open delegated order of the
        owner on that mint, replacing any other approval on that token account.
      </p>
      <Code
        code={`
import {
  buildCreateDelegatedIntentV0Instruction,
  buildReapproveOwnerSpenderInstruction,
  buildRevokeDelegatedIntentV0Instruction,
} from "@basement-protocol/sdk";

const { instruction, intent, ownerSpender } = buildCreateDelegatedIntentV0Instruction(
  owner, assetId, args, { escrowMint: usdcMint }
);

// Cancel: closes the intent and lowers the approval to what the other open orders reserve.
const revokeIx = buildRevokeDelegatedIntentV0Instruction(owner, intent, { escrowMint: usdcMint });

// After another app replaced the approval: approve the spender again for the stored
// OwnerSpenderV0.reserved_total (read it with program.account.ownerSpenderV0.fetch).
const reapproveIx = buildReapproveOwnerSpenderInstruction(owner, usdcMint, reservedTotal, 6);
`}
      />

      <H2 id="exports">Exports</H2>
      <h3>Asset ids (src/asset.ts)</h3>
      <Table
        head={["Export", "What it does"]}
        wrap
        rows={[
          [<C key="n">parseAssetId(assetId)</C>, "Validates like the program. Returns { kind: \"sol\", mint } or { kind: \"cg\", coingeckoId }. Throws an Error whose message starts with the onchain error name."],
          [<C key="n">solanaMintAssetId(mint)</C>, "Returns \"sol:<base58>\""],
          [<C key="n">coingeckoCoinAssetId(id)</C>, "Returns \"cg:<id>\""],
          [<C key="n">COIN_ASSET_NEUTRAL_GUARDS</C>, "{ minPoolLiquidityUsdE2: 0n, maxTop10HolderBps: 10000, rejectMintAuthority: false, rejectFreezeAuthority: false }"],
          [<C key="n">MAX_ASSET_ID_LEN</C>, "64"],
          [<C key="n">ASSET_ID_PREFIX_SOLANA_MINT, ASSET_ID_PREFIX_COINGECKO_COIN</C>, "\"sol:\", \"cg:\""],
          [<C key="n">ParsedAssetId</C>, "Type returned by parseAssetId"],
        ]}
      />
      <h3>PDAs (src/pda.ts)</h3>
      <Table
        head={["Export", "What it does"]}
        wrap
        rows={[
          [<C key="n">INTENT_VAULT_PROGRAM_ID</C>, "The program id as a PublicKey"],
          [<C key="n">PROTOCOL_CONFIG_SEED, INTENT_SEED, ESCROW_SEED, PENDING_AUTHORITY_SEED, PENDING_ATTESTER_SEED, SPENDER_SEED</C>, "Seed buffers"],
          [<C key="n">deriveProtocolConfigPda(programId?)</C>, "Returns [pda, bump]"],
          [<C key="n">deriveIntentPda(owner, intentId, programId?)</C>, "Returns [pda, bump]; intentId is BN or bigint"],
          [<C key="n">deriveEscrowPda(intent, programId?)</C>, "Returns [pda, bump]"],
          [<C key="n">deriveOwnerSpenderPda(owner, mint, programId?)</C>, "OwnerSpenderV0 PDA [\"spender\", owner, mint]: the delegated-mode token delegate; returns [pda, bump]"],
          [<C key="n">derivePendingAuthorityPda(programId?)</C>, "PendingAuthorityV0 PDA [\"pending_authority\", protocol_config]; returns [pda, bump]"],
          [<C key="n">derivePendingAttesterPda(programId?)</C>, "PendingAttesterV0 PDA [\"pending_attester\", protocol_config]; returns [pda, bump]"],
        ]}
      />
      <h3>create_intent_v0 (src/createIntent.ts)</h3>
      <Table
        head={["Export", "What it does"]}
        wrap
        rows={[
          [<C key="n">buildCreateIntentV0Instruction(owner, assetId, args, accounts)</C>, "Builds the instruction without Anchor or the IDL"],
          [<C key="n">encodeCreateIntentV0Data(assetId, args)</C>, "Discriminator plus Borsh encoded CreateIntentArgsV0"],
          [<C key="n">encodeCreateIntentArgsV0(assetId, args)</C>, "Borsh encoded CreateIntentArgsV0 alone (shared by both create instructions)"],
          [<C key="n">buildCreateDelegatedIntentV0Instruction(owner, assetId, args, accounts)</C>, "create_delegated_intent_v0 without Anchor; returns { instruction, intent, ownerSpender, ownerTokenAccount }"],
          [<C key="n">buildRevokeDelegatedIntentV0Instruction(owner, intent, accounts)</C>, "revoke_delegated_intent_v0; accounts = { escrowMint, ownerTokenAccount?, tokenProgram?, programId? }"],
          [<C key="n">buildReapproveOwnerSpenderInstruction(owner, escrowMint, amount, decimals, accounts?)</C>, "Owner-signed token ApproveChecked setting the spender PDA as delegate for amount (pass reserved_total)"],
          [<C key="n">FUNDING_MODE_ESCROW, FUNDING_MODE_DELEGATED</C>, "0, 1 (IntentV0.funding_mode)"],
          [<C key="n">fundingModeName(fundingMode)</C>, "\"escrow\" or \"delegated\"; throws on any other value"],
          [<C key="n">FundingMode, CreateDelegatedIntentV0Instruction</C>, "Types"],
          [<C key="n">CREATE_DELEGATED_INTENT_V0_DISCRIMINATOR</C>, "[25,17,2,135,215,62,164,252]"],
          [<C key="n">REVOKE_DELEGATED_INTENT_V0_DISCRIMINATOR</C>, "[34,203,222,246,60,233,210,233]"],
          [<C key="n">deriveAssociatedTokenAddress(owner, mint, tokenProgram?)</C>, "ATA address"],
          [<C key="n">CreateIntentV0Args, CreateIntentV0Accounts, CreateIntentV0Instruction</C>, "Types"],
          [<C key="n">U64Like, I64Like</C>, "BN | bigint"],
          [<C key="n">TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID</C>, "Program ids"],
          [<C key="n">CREATE_INTENT_V0_DISCRIMINATOR</C>, "[129,222,205,78,5,137,29,52]"],
          [<C key="n">INTENT_V0_DISCRIMINATOR</C>, "[156,139,33,200,52,214,103,240]"],
          [<C key="n">INTENT_V0_STATUS_OFFSET</C>, "215 (fixed: every field up to asset_id at 218 has a fixed offset; the fee, sequence, and source fields after asset_id do not)"],
          [<C key="n">INTENT_STATUS_ARMED, INTENT_STATUS_EXECUTED, INTENT_STATUS_REVOKED</C>, "0, 1, 2"],
        ]}
      />
      <h3>Attestations (src/index.ts)</h3>
      <Table
        head={["Export", "What it does"]}
        wrap
        rows={[
          [<C key="n">hashAssetId(assetId)</C>, "sha256 of the UTF-8 id; equals IntentV0.asset_id_hash"],
          [<C key="n">serializeAttestationMessage(programId, intent, assetIdHash, attestation)</C>, "The 157 byte V1 message"],
          [<C key="n">buildEd25519AttestationIx(attester, programId, intent, assetIdHash, attestation)</C>, "Signed Ed25519 precompile instruction"],
          [<C key="n">buildRecordTickV1Instruction(keeper, intent, attestation, programId?)</C>, "record_tick_v1 without Anchor or the IDL; send it right after the Ed25519 instruction"],
          [<C key="n">encodeRecordTickV1Data(attestation)</C>, "Discriminator plus Borsh encoded MarketAttestationV1"],
          [
            <C key="n">MarketAttestationInput</C>,
            "{ priceE8, poolLiquidityUsdE2, top10HolderBps, securityFlags, timestamp, sequence, sourceUpdatedAt }",
          ],
          [<C key="n">ATTESTATION_DOMAIN</C>, "Buffer of \"BASEMENT_INTENT_V1\""],
          [<C key="n">ATTESTATION_MESSAGE_LEN</C>, "157"],
          [<C key="n">MAX_SOURCE_AGE_SECS</C>, "900"],
          [<C key="n">RECORD_TICK_V1_DISCRIMINATOR</C>, "[229,123,90,213,83,60,241,128]"],
          [<C key="n">FLAG_MINT_AUTHORITY_ACTIVE, FLAG_FREEZE_AUTHORITY_ACTIVE</C>, "0b01, 0b10"],
        ]}
      />

      <H2 id="other">Other instructions</H2>
      <p>
        The SDK has builders only for <C>create_intent_v0</C>, <C>create_delegated_intent_v0</C>,{" "}
        <C>revoke_delegated_intent_v0</C>, the re-approval, <C>record_tick_v1</C>, and the Ed25519
        check. For <C>execute_intent_v0</C>, <C>execute_delegated_intent_v0</C>,{" "}
        <C>revoke_intent_v0</C>, <C>refund_expired_intent_v0</C>, <C>expire_delegated_intent_v0</C>, and the protocol, authority, and attester rotation instructions, use an Anchor <C>Program</C> with the generated IDL, as the keeper and{" "}
        <C>scripts/devnet-init.ts</C> do:
      </p>
      <Code
        code={`
import * as anchor from "@coral-xyz/anchor";
import type { IntentVault } from "../target/types/intent_vault";

const program = new anchor.Program<IntentVault>(idl, provider);

await program.methods
  .revokeIntentV0()
  .accounts({ owner: owner.publicKey, intent, escrowMint, ownerTokenAccount, tokenProgram })
  .rpc();
`}
      />
    </Page>
  );
}
