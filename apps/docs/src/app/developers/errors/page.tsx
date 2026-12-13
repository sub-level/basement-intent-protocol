import type { Metadata } from "next";
import { C, H2, Page, Table } from "@/components/ui";

export const metadata: Metadata = { title: "Error codes" };

/** Code, name, and when it fires. Codes from target/idl/intent_vault.json; conditions from the handlers. */
const ERRORS: readonly (readonly [number, string, string])[] = [
  [6000, "ProtocolPaused", "create_intent_v0, create_delegated_intent_v0, record_tick_v1, execute_intent_v0, or execute_delegated_intent_v0 while paused is true (revoke, revoke_delegated, refund_expired_intent_v0, and expire_delegated_intent_v0 are never blocked)"],
  [6001, "FeeTooHigh", "initialize or update with protocol_fee_bps above 100 or keeper_fee_bps above 50"],
  [6002, "InvalidAttestationAge", "initialize or update with max_attestation_age_secs at or below 0, or above 60"],
  [6003, "ZeroTargetPrice", "create with target_price_e8 = 0"],
  [6004, "ZeroSpendAmount", "create with max_spend_amount = 0; execute with spend_amount = 0"],
  [6005, "InvalidRequiredConfirmations", "create with required_confirmations outside 1 to 5"],
  [6006, "InvalidCooldown", "create with a negative confirmation_cooldown_secs"],
  [6007, "InvalidHolderBps", "create with max_top10_holder_bps above 10000"],
  [6008, "InvalidExpiry", "create with expires_at at or before the current cluster time"],
  [6009, "IntentNotArmed", "record_tick, execute, revoke, or refund_expired on an intent account whose stored status is not Armed. Execute, revoke, and the expired refund close the account, so a call on a settled intent fails earlier with Anchor's AccountNotInitialized (3012)"],
  [6010, "IntentExpired", "record_tick or execute once the cluster time reaches expires_at"],
  [6011, "ZeroPrice", "record_tick with price_e8 = 0"],
  [6012, "StaleAttestation", "record_tick with a timestamp older than max_attestation_age_secs (1 to 60 s); execute when the last recorded reading is older than that"],
  [6013, "FutureAttestation", "record_tick with a timestamp more than 15 s after the cluster time"],
  [6014, "ReplayAttestation", "record_tick with a timestamp at or before last_attestation_ts: the intent's creation time before the first reading, the last reading after that"],
  [6015, "CooldownNotElapsed", "record_tick with a hit that would extend a run (next sequence, newer source) less than confirmation_cooldown_secs after the last counted hit (last_counted_ts). A restart (no run, or a sequence gap) and a same-source hit never return it"],
  [6016, "InsufficientPoolLiquidity", "Not returned. record_tick records this as a miss (TickMissReasonV0 in IntentTickMissedV0) and resets confirmations to 0"],
  [6017, "HolderConcentrationTooHigh", "Not returned. record_tick records this as a miss (IntentTickMissedV0 reason)"],
  [6018, "MintAuthorityActive", "Not returned. record_tick records this as a miss (IntentTickMissedV0 reason)"],
  [6019, "FreezeAuthorityActive", "Not returned. record_tick records this as a miss (IntentTickMissedV0 reason)"],
  [6020, "TriggerConditionNotMet", "Not returned. record_tick records this as a miss (IntentTickMissedV0 reason)"],
  [6021, "InvalidEd25519Instruction", "record_tick when the previous instruction is missing, not the Ed25519 program, has accounts, is not one signature with inline data, or its offsets are out of bounds"],
  [6022, "InvalidAttester", "record_tick when the Ed25519 public key is not protocol_config.attester"],
  [6023, "AttestationPayloadMismatch", "record_tick when the signed message is not 157 bytes or differs from the message the program rebuilds"],
  [6024, "InsufficientConfirmations", "execute before confirmations reach required_confirmations"],
  [6025, "ExceedsMaxSpend", "execute with spend_amount above max_spend_amount"],
  [6026, "MathOverflow", "Any checked arithmetic or narrowing fails, for example fee math, a refund when the escrow holds less than spend_amount, an attester rotation eta past the i64 range, or an owner spender's reserved_total / open_intents overflowing or underflowing"],
  [6027, "InvalidPubkey", "initialize with an all-zero treasury_token_owner or attester; update with an all-zero treasury_token_owner; create with an all-zero destination_owner; propose_authority_v0 with an all-zero new_authority; propose_attester_v0 with an all-zero new_attester"],
  [6028, "InvalidSpendBounds", "create with min_spend_amount = 0 or above max_spend_amount"],
  [6029, "BelowMinSpend", "execute with spend_amount below min_spend_amount"],
  [6030, "EmptyAssetId", "create with an empty asset_id"],
  [6031, "AssetIdTooLong", "create with asset_id longer than 64 bytes"],
  [6032, "UnsupportedAssetIdPrefix", "create with an asset_id that does not start with sol: or cg:"],
  [6033, "InvalidSolanaMintAssetId", "create with a sol: id that is not base58, not 32 bytes, or the all-zero key"],
  [6034, "InvalidCoinGeckoAssetId", "create with a cg: id that is empty or has a character outside [a-z0-9-_.]"],
  [6035, "CoinAssetGuardsNotNeutral", "create a cg: intent with any guard other than 0, 10000, false, false"],
  [6036, "UnauthorizedInitializer", "initialize_protocol_v0 signed by a key that is not the program's upgrade authority"],
  [6037, "MintTransferFeeNotSupported", "create with a Token-2022 escrow mint that has the TransferFeeConfig extension"],
  [6038, "MintTransferHookNotSupported", "create with a Token-2022 escrow mint that has the TransferHook extension"],
  [6039, "MintPermanentDelegateNotSupported", "create with a Token-2022 escrow mint that has the PermanentDelegate extension"],
  [6040, "CooldownTooShort", "create with required_confirmations above 1 and confirmation_cooldown_secs below 10"],
  [6041, "CooldownTooLong", "create with confirmation_cooldown_secs above 86400"],
  [6042, "CooldownExceedsExpiry", "create where confirmation_cooldown_secs x (required_confirmations - 1) is not shorter than expires_at minus the current cluster time"],
  [6043, "StaleSequence", "record_tick with a sequence at or below intent.last_sequence: a replayed reading, or a signed reading submitted after a later one"],
  [6044, "UnauthorizedAuthority", "update_protocol_v0, propose_authority_v0, cancel_authority_transfer_v0, propose_attester_v0, or cancel_attester_v0 signed by a key that is not protocol_config.authority"],
  [6045, "UnauthorizedPendingAuthority", "accept_authority_v0 signed by a key that is not pending_authority.new_authority"],
  [6046, "InvalidSourceTimestamp", "record_tick with source_updated_at after timestamp"],
  [6047, "IntentNotExpired", "refund_expired_intent_v0 or expire_delegated_intent_v0 before the cluster time reaches expires_at"],
  [6048, "UnsupportedMintExtension", "create with a Token-2022 escrow mint whose extension data cannot be parsed"],
  [6049, "AttesterRotationNotReady", "apply_attester_v0 before the cluster time reaches pending_attester.eta"],
  [6050, "AttesterIsAuthority", "propose_attester_v0 with new_attester equal to protocol_config.authority; apply_attester_v0 when the pending key equals the current authority"],
  [6051, "WrongFundingMode", "an escrow-mode instruction (execute_intent_v0, revoke_intent_v0, refund_expired_intent_v0) on an intent whose funding_mode is not 0, or a delegated instruction (execute_, revoke_, expire_delegated_intent_v0) on an intent whose funding_mode is not 1. An escrow instruction on a delegated intent usually fails earlier with Anchor's AccountNotInitialized (3012), because the intent has no escrow token account"],
  [6052, "InsufficientOwnerBalance", "create_delegated_intent_v0 when the owner's token account holds less than max_spend_amount"],
  [6053, "DelegationMissing", "execute_delegated_intent_v0 when the owner's token account does not name the owner spender PDA as its delegate, or its delegated_amount is below spend_amount. The intent stays Armed"],
  [6054, "DelegatedFundsUnavailable", "execute_delegated_intent_v0 when the owner's token account balance is below spend_amount, for example after another of the owner's delegated orders on the mint fired first (open orders can add up to more than the balance). The intent stays Armed"],
  [6055, "OwnerTokenAccountNotAta", "create_delegated_intent_v0, execute_delegated_intent_v0, or revoke_delegated_intent_v0 when owner_token_account is not the owner's associated token account for escrow_mint and token_program"],
];

export default function ErrorsPage() {
  return (
    <Page
      eyebrow="Developers"
      title="Error codes"
      lead="Every named error in IntentError, with its Anchor code and when it fires."
    >
      <Table
        head={["Code", "Name", "When it fires"]}
        wrap
        rows={ERRORS.map(([code, name, when]) => [String(code), <C key="n">{name}</C>, when])}
      />

      <H2 id="order">Order matters</H2>
      <p>
        Each handler returns the first check that fails. In <C>create_intent_v0</C>, the escrow mint
        extension check runs first (after the pause check), and field checks run before asset id validation, so an intent with both a zero target price and a bad asset id fails
        with <C>ZeroTargetPrice</C>. <C>create_delegated_intent_v0</C> runs the same checks in the same order, then <C>InsufficientOwnerBalance</C>; its <C>OwnerTokenAccountNotAta</C> is an account constraint, checked before any of them (as in execute and revoke). <C>execute_delegated_intent_v0</C> runs the mint extension screen, then the <C>execute_intent_v0</C> checks, then <C>DelegationMissing</C> (delegate, then allowance), then <C>DelegatedFundsUnavailable</C>. The order for <C>record_tick_v1</C> is on the{" "}
        <a href="/docs/guardrails#tick">guardrails</a> page.
      </p>

      <H2 id="miss-reasons">Miss reasons</H2>
      <p>
        A validly signed, fresh reading that fails a market check is not an error: it is recorded as a
        miss with a <C>TickMissReasonV0</C> in <C>IntentTickMissedV0</C>, in this order:{" "}
        <C>SourceStale</C> (CoinGecko&apos;s <C>source_updated_at</C> more than 900 s before the cluster
        clock), <C>InsufficientPoolLiquidity</C>, <C>HolderConcentrationTooHigh</C>,{" "}
        <C>MintAuthorityActive</C>, <C>FreezeAuthorityActive</C>, <C>TriggerConditionNotMet</C>.
      </p>

      <H2 id="anchor">Anchor errors</H2>
      <p>
        Account constraints (PDA seeds, <C>has_one</C>, token mint and authority, fixed addresses) are
        checked by Anchor before the handler runs. Those failures return Anchor&apos;s own constraint
        errors, not <C>IntentError</C>.
      </p>
    </Page>
  );
}
