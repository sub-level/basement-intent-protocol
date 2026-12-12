import type { Metadata } from "next";
import { C, H2, Page, Table } from "@/components/ui";
import { PROGRAM_ID } from "@/lib/constants";

export const metadata: Metadata = { title: "Program and cluster" };

export default function ProgramPage() {
  return (
    <Page
      eyebrow="Developers"
      title="Program and cluster"
      lead="Program id, PDA seeds, constants, and events for intent_vault."
    >
      <H2 id="id">Program id</H2>
      <Table
        head={["Item", "Value"]}
        rows={[
          ["Program id", <C key="v">{PROGRAM_ID}</C>],
          ["Source", <C key="v">declare_id!</C>],
          ["Clusters", "localnet and devnet in Anchor.toml, same id. Mainnet must use a new program id (and a new attester key): the program id is in every signed message, so that binds signatures to one deployment"],
          ["SDK constant", <C key="v">INTENT_VAULT_PROGRAM_ID</C>],
        ]}
      />

      <H2 id="pdas">PDAs</H2>
      <Table
        head={["Account", "Seeds", "SDK helper"]}
        rows={[
          [<C key="a">ProtocolConfigV0</C>, <C key="s">[&quot;protocol_config&quot;]</C>, <C key="h">deriveProtocolConfigPda</C>],
          [
            <C key="a">IntentV0</C>,
            <C key="s">[&quot;intent&quot;, owner, intent_id as u64 LE]</C>,
            <C key="h">deriveIntentPda</C>,
          ],
          [<C key="a">escrow token account</C>, <C key="s">[&quot;escrow&quot;, intent]</C>, <C key="h">deriveEscrowPda</C>],
          [
            <C key="a">PendingAuthorityV0</C>,
            <C key="s">[&quot;pending_authority&quot;, protocol_config]</C>,
            <C key="h">derivePendingAuthorityPda</C>,
          ],
          [
            <C key="a">PendingAttesterV0</C>,
            <C key="s">[&quot;pending_attester&quot;, protocol_config]</C>,
            <C key="h">derivePendingAttesterPda</C>,
          ],
        ]}
      />
      <p>
        One owner can hold many intents by using different <C>intent_id</C> values. The program stores
        each bump and never recomputes it.
      </p>

      <H2 id="constants">Constants</H2>
      <p>
        From <C>programs/intent_vault/src/constants.rs</C>.
      </p>
      <Table
        head={["Constant", "Value", "Meaning"]}
        rows={[
          [<C key="c">ATTESTATION_DOMAIN</C>, <C key="v">b&quot;BASEMENT_INTENT_V1&quot;</C>, "18 byte prefix of every signed message"],
          [<C key="c">ATTESTATION_MESSAGE_LEN</C>, "157", "Signed message length in bytes"],
          [<C key="c">MAX_SOURCE_AGE_SECS</C>, "900", "Max age of CoinGecko's source_updated_at before a reading is a SourceStale miss"],
          [<C key="c">PENDING_AUTHORITY_SEED</C>, <C key="v">b&quot;pending_authority&quot;</C>, "Seed of PendingAuthorityV0"],
          [<C key="c">PENDING_ATTESTER_SEED</C>, <C key="v">b&quot;pending_attester&quot;</C>, "Seed of PendingAttesterV0"],
          [
            <C key="c">ATTESTER_ROTATION_DELAY_SECS</C>,
            "3600",
            "Seconds from propose_attester_v0 to the earliest apply_attester_v0 (1 hour)",
          ],
          [<C key="c">BPS_DENOMINATOR</C>, "10000", "100.00%"],
          [<C key="c">MAX_PROTOCOL_FEE_BPS</C>, "100", "Protocol fee cap, 1.00%"],
          [<C key="c">MAX_KEEPER_FEE_BPS</C>, "50", "Keeper fee cap, 0.50%"],
          [<C key="c">MAX_ATTESTATION_AGE_LIMIT_SECS</C>, "60", "Upper bound for max_attestation_age_secs; bounds how old the last confirmation can be at execute"],
          [
            <C key="c">MAX_FUTURE_SKEW_SECS</C>,
            "15",
            "How far ahead of the cluster clock a reading may be; a reading's effective freshness can stretch to max_attestation_age_secs + 15 s",
          ],
          [<C key="c">MIN_CONFIRMATIONS</C>, "1", "Lowest required_confirmations"],
          [<C key="c">MAX_CONFIRMATIONS</C>, "5", "Highest required_confirmations"],
          [
            <C key="c">MAX_CONFIRMATION_WINDOW_MULTIPLIER</C>,
            "10",
            "A gap since the last counted hit over cooldown x 10 restarts the count at 1",
          ],
          [<C key="c">MIN_CONFIRMATION_WINDOW_SECS</C>, "60", "Lower bound of that reset window"],
          [<C key="c">MIN_CONFIRMATION_COOLDOWN_SECS</C>, "10", "Lowest cooldown when required_confirmations > 1"],
          [<C key="c">MAX_CONFIRMATION_COOLDOWN_SECS</C>, "86400", "Highest cooldown (1 day)"],
          [<C key="c">FLAG_MINT_AUTHORITY_ACTIVE</C>, "0b01", "Bit 0 of security_flags"],
          [<C key="c">FLAG_FREEZE_AUTHORITY_ACTIVE</C>, "0b10", "Bit 1 of security_flags"],
          [<C key="c">MAX_ASSET_ID_LEN</C>, "64", "Max asset id bytes"],
          [<C key="c">ASSET_ID_PREFIX_SOLANA_MINT</C>, <C key="v">&quot;sol:&quot;</C>, "Solana mint prefix"],
          [<C key="c">ASSET_ID_PREFIX_COINGECKO_COIN</C>, <C key="v">&quot;cg:&quot;</C>, "CoinGecko coin prefix"],
          [<C key="c">COIN_ASSET_MIN_POOL_LIQUIDITY_USD_E2</C>, "0", "Required pool floor for cg: intents"],
          [<C key="c">COIN_ASSET_MAX_TOP10_HOLDER_BPS</C>, "10000", "Required holder cap for cg: intents"],
        ]}
      />
      <p>
        The maximum attestation age itself is not a constant. It is <C>max_attestation_age_secs</C> in{" "}
        <C>ProtocolConfigV0</C>, set by the authority to 1 to 60 s. Devnet uses 30 s. The confirmation
        cooldown is <C>confirmation_cooldown_secs</C>, set per intent.
      </p>

      <H2 id="units">Units</H2>
      <Table
        head={["Suffix", "Unit", "Example"]}
        rows={[
          [<C key="s">_e8</C>, "USD scaled by 1e8", "$125.50 = 12550000000"],
          [<C key="s">_usd_e2</C>, "USD cents", "$250,000.00 = 25000000"],
          [<C key="s">_bps</C>, "Basis points, 10000 = 100%", "5000 = 50%"],
          [<C key="s">_amount</C>, "Base units of the escrow mint", "1 USDC = 1000000"],
          [<C key="s">_secs, _ts, expires_at</C>, "Unix seconds (i64)", ""],
        ]}
      />

      <H2 id="events">Events</H2>
      <Table
        head={["Event", "Emitted by", "Fields"]}
        wrap
        rows={[
          [
            <C key="e">IntentCreatedV0</C>,
            <C key="i">create_intent_v0</C>,
            <C key="f">intent, owner, asset_id, asset_id_hash, trigger_condition, target_price_e8, max_spend_amount, expires_at</C>,
          ],
          [
            <C key="e">IntentTickRecordedV0</C>,
            <C key="i">record_tick_v1</C>,
            <C key="f">
              intent, asset_id, price_e8, attestation_ts, confirmations, required_confirmations, sequence,
              source_updated_at, same_source (true when the hit did not change confirmations)
            </C>,
          ],
          [
            <C key="e">IntentTickMissedV0</C>,
            <C key="i">record_tick_v1</C>,
            <C key="f">
              intent, asset_id, price_e8, attestation_ts, reason (TickMissReasonV0: InsufficientPoolLiquidity,
              HolderConcentrationTooHigh, MintAuthorityActive, FreezeAuthorityActive, TriggerConditionNotMet,
              SourceStale), previous_confirmations, sequence, source_updated_at
            </C>,
          ],
          [
            <C key="e">IntentExecutedV0</C>,
            <C key="i">execute_intent_v0, execute_delegated_intent_v0 (refund_amount 0)</C>,
            <C key="f">intent, asset_id, keeper, spend_amount, net_destination_amount, protocol_fee, keeper_fee, refund_amount</C>,
          ],
          [<C key="e">IntentRevokedV0</C>, <C key="i">revoke_intent_v0, revoke_delegated_intent_v0 (refund_amount 0)</C>, <C key="f">intent, asset_id, refund_amount</C>],
          [
            <C key="e">IntentExpiredRefundedV0</C>,
            <C key="i">refund_expired_intent_v0</C>,
            <C key="f">intent, asset_id, caller, refund_amount</C>,
          ],
          [
            <C key="e">DelegatedIntentExpiredV0</C>,
            <C key="i">expire_delegated_intent_v0</C>,
            <C key="f">intent, asset_id, caller, released_amount</C>,
          ],
          [
            <C key="e">OwnerSpenderUpdatedV0</C>,
            <C key="i">create_, execute_, revoke_, expire_delegated_intent_v0</C>,
            <C key="f">owner_spender, owner, mint, reserved_total, open_intents, approved_amount (Option&lt;u64&gt;; None when the approval was not changed)</C>,
          ],
          [
            <C key="e">ProtocolAuthorityTransferredV0</C>,
            <C key="i">accept_authority_v0</C>,
            <C key="f">protocol_config, previous_authority, new_authority</C>,
          ],
          [
            <C key="e">ProtocolConfigUpdatedV0</C>,
            <C key="i">update_protocol_v0</C>,
            <C key="f">
              protocol_config, authority, and previous_ and current values of treasury_token_owner,
              protocol_fee_bps, keeper_fee_bps, max_attestation_age_secs, paused (equal when unchanged)
            </C>,
          ],
          [
            <C key="e">AuthorityTransferProposedV0</C>,
            <C key="i">propose_authority_v0</C>,
            <C key="f">protocol_config, authority, new_authority</C>,
          ],
          [
            <C key="e">AuthorityTransferCancelledV0</C>,
            <C key="i">cancel_authority_transfer_v0</C>,
            <C key="f">protocol_config, authority, cancelled_new_authority</C>,
          ],
          [
            <C key="e">AttesterRotationProposedV0</C>,
            <C key="i">propose_attester_v0</C>,
            <C key="f">protocol_config, authority, current_attester, new_attester, eta</C>,
          ],
          [
            <C key="e">AttesterRotationAppliedV0</C>,
            <C key="i">apply_attester_v0</C>,
            <C key="f">protocol_config, caller, previous_attester, new_attester</C>,
          ],
          [
            <C key="e">AttesterRotationCancelledV0</C>,
            <C key="i">cancel_attester_v0</C>,
            <C key="f">protocol_config, authority, cancelled_new_attester</C>,
          ],
        ]}
      />
    </Page>
  );
}
