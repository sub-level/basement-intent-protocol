import type { Metadata } from "next";
import { C, H2, Page, Table } from "@/components/ui";

export const metadata: Metadata = { title: "Error codes" };

/** Code, name, and when it fires. Codes from target/idl/intent_vault.json; conditions from the handlers. */
const ERRORS: readonly (readonly [number, string, string])[] = [
  [6000, "ProtocolPaused", "create_intent_v0, record_tick_v0, or execute_intent_v0 while paused is true"],
  [6001, "FeeTooHigh", "initialize or update with protocol_fee_bps above 100 or keeper_fee_bps above 50"],
  [6002, "InvalidAttestationAge", "initialize or update with max_attestation_age_secs at or below 0, or above 300"],
  [6003, "ZeroTargetPrice", "create with target_price_e8 = 0"],
  [6004, "ZeroSpendAmount", "create with max_spend_amount = 0; execute with spend_amount = 0"],
  [6005, "InvalidRequiredConfirmations", "create with required_confirmations outside 1 to 5"],
  [6006, "InvalidCooldown", "create with a negative confirmation_cooldown_secs"],
  [6007, "InvalidHolderBps", "create with max_top10_holder_bps above 10000"],
  [6008, "InvalidExpiry", "create with expires_at at or before the current cluster time"],
  [6009, "IntentNotArmed", "record_tick, execute, or revoke on an intent account whose stored status is not Armed. Execute and revoke close the account, so a call on a settled intent fails earlier with Anchor's AccountNotInitialized (3012)"],
  [6010, "IntentExpired", "record_tick or execute once the cluster time reaches expires_at"],
  [6011, "ZeroPrice", "record_tick with price_e8 = 0"],
  [6012, "StaleAttestation", "record_tick with a reading older than max_attestation_age_secs; execute when the last reading is older than that"],
  [6013, "FutureAttestation", "record_tick with a timestamp more than 15 s after the cluster time"],
  [6014, "ReplayAttestation", "record_tick with a timestamp at or before last_attestation_ts: the intent's creation time before the first reading, the last reading after that"],
  [6015, "CooldownNotElapsed", "record_tick with a reading that meets the trigger and every guard, after the first confirmation, less than confirmation_cooldown_secs after the last reading"],
  [6016, "InsufficientPoolLiquidity", "Not returned. record_tick records this as a miss (IntentTickMissedV0 reason) and resets confirmations to 0"],
  [6017, "HolderConcentrationTooHigh", "Not returned. record_tick records this as a miss (IntentTickMissedV0 reason)"],
  [6018, "MintAuthorityActive", "Not returned. record_tick records this as a miss (IntentTickMissedV0 reason)"],
  [6019, "FreezeAuthorityActive", "Not returned. record_tick records this as a miss (IntentTickMissedV0 reason)"],
  [6020, "TriggerConditionNotMet", "Not returned. record_tick records this as a miss (IntentTickMissedV0 reason)"],
  [6021, "InvalidEd25519Instruction", "record_tick when the previous instruction is missing, not the Ed25519 program, has accounts, is not one signature with inline data, or its offsets are out of bounds"],
  [6022, "InvalidAttester", "record_tick when the Ed25519 public key is not protocol_config.attester"],
  [6023, "AttestationPayloadMismatch", "record_tick when the signed message is not 141 bytes or differs from the message the program rebuilds"],
  [6024, "InsufficientConfirmations", "execute before confirmations reach required_confirmations"],
  [6025, "ExceedsMaxSpend", "execute with spend_amount above max_spend_amount"],
  [6026, "MathOverflow", "Any checked arithmetic or narrowing fails, for example fee math, or a refund when the escrow holds less than spend_amount"],
  [6027, "InvalidPubkey", "initialize or update with an all-zero treasury_token_owner or attester; create with an all-zero destination_owner"],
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
        extension check runs first, and field checks run before asset id validation, so an intent with both a zero target price and a bad asset id fails
        with <C>ZeroTargetPrice</C>. The order for <C>record_tick_v0</C> is on the{" "}
        <a href="/docs/guardrails#tick">guardrails</a> page.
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
