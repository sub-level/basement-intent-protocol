import type { Metadata } from "next";
import type { ReactNode } from "react";
import { C, Callout, H2, Page, Table } from "@/components/ui";

export const metadata: Metadata = { title: "Instructions" };

type Row = readonly [string, string, ReactNode];

function Accounts({ rows }: { rows: readonly Row[] }) {
  return (
    <Table
      head={["#", "Account", "Flags", "Constraint"]}
      rows={rows.map(([name, flags, note], i) => [String(i), <C key="n">{name}</C>, flags, note])}
    />
  );
}

function Args({ rows }: { rows: readonly (readonly [string, string, ReactNode])[] }) {
  return (
    <Table
      head={["Arg", "Type", "Rule"]}
      rows={rows.map(([name, type, note]) => [<C key="n">{name}</C>, <C key="t">{type}</C>, note])}
    />
  );
}

export default function InstructionsPage() {
  return (
    <Page
      eyebrow="Developers"
      title="Instructions"
      lead="The seventeen instructions of intent_vault, with accounts in order and args. Flags: w = writable, s = signer."
    >
      <H2 id="initialize_protocol_v0">initialize_protocol_v0</H2>
      <p>
        Creates the global <C>ProtocolConfigV0</C> once. Only the program&apos;s upgrade authority can
        sign it, so nobody can initialize first between deploy and setup. The signer becomes the
        authority. <C>paused</C> starts false. Discriminator <C>[145,172,153,142,221,15,106,230]</C>.
      </p>
      <Accounts
        rows={[
          ["authority", "w, s", "Payer; stored as authority; must be the upgrade authority (UnauthorizedInitializer)"],
          ["protocol_config", "w", "init, PDA [\"protocol_config\"]"],
          ["program", "", "This program; its programdata address must equal program_data"],
          [
            "program_data",
            "",
            "ProgramData of this program (PDA [program_id] of BPFLoaderUpgradeab1e11111111111111111111111)",
          ],
          ["system_program", "", "System program"],
        ]}
      />
      <p>
        Args: <C>InitializeProtocolArgsV0</C>
      </p>
      <Args
        rows={[
          ["treasury_token_owner", "Pubkey", "Not the all-zero key (InvalidPubkey)"],
          ["attester", "Pubkey", "Not the all-zero key (InvalidPubkey)"],
          ["protocol_fee_bps", "u16", "At most 100 (FeeTooHigh)"],
          ["keeper_fee_bps", "u16", "At most 50 (FeeTooHigh)"],
          ["max_attestation_age_secs", "i64", "Above 0 and at most 60 (InvalidAttestationAge)"],
        ]}
      />

      <H2 id="update_protocol_v0">update_protocol_v0</H2>
      <p>
        Changes any subset of the treasury, fee, age, and pause fields. <C>None</C> leaves a field as
        is. Only the stored authority can sign (else <C>UnauthorizedAuthority</C>). Fee changes apply
        only to intents created afterwards: each intent keeps the rates copied at create. Pausing takes
        effect in the same transaction. Emits <C>ProtocolConfigUpdatedV0</C> with every updatable field
        before and after the call (equal when the call left it unchanged). Discriminator{" "}
        <C>[212,116,166,79,213,52,32,65]</C>.
      </p>
      <Accounts
        rows={[
          ["authority", "s", "Must equal protocol_config.authority (UnauthorizedAuthority)"],
          ["protocol_config", "w", "PDA [\"protocol_config\"]"],
        ]}
      />
      <p>
        Args: <C>UpdateProtocolArgsV0</C>
      </p>
      <Args
        rows={[
          ["treasury_token_owner", "Option<Pubkey>", "Not the all-zero key"],
          ["protocol_fee_bps", "Option<u16>", "At most 100"],
          ["keeper_fee_bps", "Option<u16>", "At most 50"],
          ["max_attestation_age_secs", "Option<i64>", "Above 0 and at most 60"],
          ["paused", "Option<bool>", "Any"],
        ]}
      />
      <p>
        The authority itself is changed only by the two-step transfer (
        <a href="#propose_authority_v0">propose</a>, then <a href="#accept_authority_v0">accept</a>).
        The attester is changed only by the time-locked rotation (
        <a href="#propose_attester_v0">propose</a>, then, one hour later,{" "}
        <a href="#apply_attester_v0">apply</a>).
      </p>

      <Callout title="Two funding modes" tone="neutral">
        <p>
          <C>create_intent_v0</C>, <C>execute_intent_v0</C>, <C>revoke_intent_v0</C>, and{" "}
          <C>refund_expired_intent_v0</C> are escrow mode (<C>funding_mode = 0</C>). The four{" "}
          <a href="#create_delegated_intent_v0">delegated instructions</a> are keep-in-wallet mode (
          <C>funding_mode = 1</C>). Each instruction requires its own mode (<C>WrongFundingMode</C>).
          An escrow instruction given a delegated intent usually fails earlier, with Anchor&apos;s{" "}
          <C>AccountNotInitialized</C>, because a delegated intent has no escrow token account.{" "}
          <C>record_tick_v1</C> works for both. See <a href="/docs/funding-modes">funding modes</a>.
        </p>
      </Callout>

      <H2 id="create_intent_v0">create_intent_v0</H2>
      <p>
        Escrow mode. Validates the rule, creates the intent and its escrow, and moves <C>max_spend_amount</C> from the
        owner with <C>transfer_checked</C>. Emits <C>IntentCreatedV0</C>. Discriminator{" "}
        <C>[129,222,205,78,5,137,29,52]</C>.
      </p>
      <Accounts
        rows={[
          ["owner", "w, s", "Pays rent; stored as owner"],
          ["protocol_config", "", "PDA [\"protocol_config\"]"],
          [
            "escrow_mint",
            "",
            "SPL or Token-2022 mint; Token-2022 transfer fee, transfer hook, and permanent delegate extensions are rejected, and so is extension data the program cannot parse (UnsupportedMintExtension)",
          ],
          ["owner_token_account", "w", "mint = escrow_mint, authority = owner"],
          ["intent", "w", "init, PDA [\"intent\", owner, intent_id LE]"],
          ["escrow_token_account", "w", "init, PDA [\"escrow\", intent], mint = escrow_mint, authority = intent"],
          ["token_program", "", "Token or Token-2022 program"],
          ["system_program", "", "System program"],
        ]}
      />
      <p>
        Args: <C>CreateIntentArgsV0</C>
      </p>
      <Args
        rows={[
          ["intent_id", "u64", "Any; part of the intent PDA seeds"],
          ["destination_owner", "Pubkey", "Not the all-zero key"],
          ["asset_id", "String", "sol: or cg: id, at most 64 bytes"],
          ["trigger_condition", "TriggerCondition", "PriceAtOrBelow (0) or PriceAtOrAbove (1)"],
          ["target_price_e8", "u64", "Above 0"],
          ["min_pool_liquidity_usd_e2", "u64", "0 for cg:"],
          ["max_top10_holder_bps", "u16", "At most 10000; exactly 10000 for cg:"],
          ["reject_mint_authority", "bool", "false for cg:"],
          ["reject_freeze_authority", "bool", "false for cg:"],
          ["min_spend_amount", "u64", "Above 0 and at most max_spend_amount"],
          ["max_spend_amount", "u64", "Above 0; this amount is escrowed"],
          ["required_confirmations", "u8", "1 to 5"],
          [
            "confirmation_cooldown_secs",
            "i64",
            "0 to 86400; at least 10 when required_confirmations > 1; cooldown x (required_confirmations - 1) shorter than the time until expires_at",
          ],
          ["expires_at", "i64", "After the current cluster time"],
        ]}
      />
      <p>
        The program sets <C>asset_id_hash = sha256(asset_id)</C>, <C>confirmations = 0</C>,{" "}
        <C>last_attestation_ts</C> to the current cluster time, <C>last_attested_price_e8 = 0</C>,{" "}
        <C>status = Armed</C>, <C>protocol_fee_bps</C> and <C>keeper_fee_bps</C> copied from the config
        (fixed for the life of the intent), <C>last_sequence = 0</C>,{" "}
        <C>last_source_updated_at = 0</C>, <C>last_counted_ts = 0</C>, <C>funding_mode = 0</C>, and <C>_reserved</C> zeroed. Starting <C>last_attestation_ts</C> at creation time means every reading
        must be newer than the intent, so readings signed for a closed intent at the same address (same
        owner and <C>intent_id</C>) are rejected. A re-created intent restarts at <C>last_sequence = 0</C>,
        so this creation-time floor, not the sequence, is what rejects those readings.
      </p>

      <H2 id="record_tick_v1">record_tick_v1</H2>
      <p>
        Records one signed market reading. The instruction directly before it in the same transaction
        must be the Ed25519 signature check over the 157 byte message. It replaces{" "}
        <C>record_tick_v0</C>, which no longer exists: an old client gets an unknown-instruction error.
        A reading that passes the source age check, every market guard, and the trigger is a hit and
        emits <C>IntentTickRecordedV0</C>; a hit adds a confirmation (up to{" "}
        <C>required_confirmations</C>) only when its <C>sequence</C> is <C>last_sequence + 1</C> of a run
        in progress and its <C>source_updated_at</C> is newer than the last counted one. A counted hit
        (a run start or a +1) stores its timestamp in <C>last_counted_ts</C>; the confirmation cooldown
        and the stale window (<C>max(cooldown x 10, 60 s)</C>) are measured from it. Every recorded
        reading, counted or not, moves <C>last_attestation_ts</C>. A reading that misses resets <C>confirmations</C> to 0, stores its timestamp, price, and sequence, and emits{" "}
        <C>IntentTickMissedV0</C>. Discriminator <C>[229,123,90,213,83,60,241,128]</C>.
      </p>
      <Accounts
        rows={[
          ["keeper", "s", "Any key"],
          ["protocol_config", "", "PDA [\"protocol_config\"]"],
          ["intent", "w", "PDA [\"intent\", intent.owner, intent.intent_id LE]"],
          ["instructions_sysvar", "", <C key="c">Sysvar1nstructions1111111111111111111111111</C>],
        ]}
      />
      <p>
        Arg: <C>attestation: MarketAttestationV1</C>
      </p>
      <Args
        rows={[
          ["price_e8", "u64", "USD x 1e8; above 0"],
          ["pool_liquidity_usd_e2", "u64", "USD cents"],
          ["top10_holder_bps", "u16", "0 to 10000"],
          ["security_flags", "u8", "Bit 0 mint authority active, bit 1 freeze authority active"],
          ["timestamp", "i64", "Unix seconds when the data was observed and signed; strictly after intent.last_attestation_ts"],
          ["sequence", "u64", "Attester's per-intent counter; strictly greater than intent.last_sequence (StaleSequence)"],
          ["source_updated_at", "i64", "CoinGecko's update time for the price; at most timestamp (InvalidSourceTimestamp); older than 900 s is a SourceStale miss"],
        ]}
      />
      <p>
        See <a href="/developers/attestation#rules">attestation format</a> and{" "}
        <a href="/docs/guardrails#tick">guardrails</a> for the order of checks and the hit, gap, and
        same-source rules.
      </p>

      <H2 id="execute_intent_v0">execute_intent_v0</H2>
      <p>
        Settles an intent that has its confirmations. Pays net, protocol fee, keeper fee, and refund
        (each only if above zero), then closes the escrow token account and the intent account to the
        owner, returning the rent of both. Emits <C>IntentExecutedV0</C>. Discriminator{" "}
        <C>[132,209,139,17,154,134,0,169]</C>.
      </p>
      <Accounts
        rows={[
          ["keeper", "s", "Any key"],
          ["protocol_config", "", "PDA [\"protocol_config\"]"],
          ["owner", "w", "Must equal intent.owner; receives intent and escrow rent"],
          ["intent", "w", "PDA [\"intent\", intent.owner, intent.intent_id LE]; funding_mode = 0 (WrongFundingMode); closed to owner"],
          ["escrow_mint", "", "Must equal intent.escrow_mint"],
          ["escrow_token_account", "w", "PDA [\"escrow\", intent], authority = intent"],
          ["destination_token_account", "w", "mint = escrow_mint, authority = intent.destination_owner"],
          ["owner_token_account", "w", "mint = escrow_mint, authority = intent.owner"],
          ["treasury_token_account", "w", "mint = escrow_mint, authority = protocol_config.treasury_token_owner"],
          ["keeper_token_account", "w", "mint = escrow_mint, authority = keeper"],
          ["token_program", "", "Token or Token-2022 program"],
        ]}
      />
      <p>
        Args: <C>ExecuteIntentArgsV0</C>
      </p>
      <Args rows={[["spend_amount", "u64", "Above 0, at least min_spend_amount, at most max_spend_amount"]]} />
      <p>
        Requires <C>confirmations &gt;= required_confirmations</C> and the last recorded reading (
        <C>last_attestation_ts</C>) no older than <C>max_attestation_age_secs</C> (at most 60 s). Any{" "}
        <C>spend_amount</C> from <C>min_spend_amount</C> to <C>max_spend_amount</C> is accepted; the rest
        of the escrow is refunded to the owner. It can run in the same transaction right after{" "}
        <C>record_tick_v1</C>, which is how the reference keeper settles: the tick it just recorded
        makes the freshness check pass. Fees use the intent&apos;s own{" "}
        <C>protocol_fee_bps</C> and <C>keeper_fee_bps</C>, never the config&apos;s current rates.
      </p>

      <H2 id="revoke_intent_v0">revoke_intent_v0</H2>
      <p>
        Owner cancels an Armed intent. Returns the whole escrow balance, then closes the escrow token
        account and the intent account to the owner, returning the rent of both. Not blocked by pause
        or expiry. Emits <C>IntentRevokedV0</C>. Discriminator <C>[163,138,237,14,211,38,161,49]</C>.
      </p>
      <Accounts
        rows={[
          ["owner", "w, s", "Must equal intent.owner (has_one); receives intent and escrow rent"],
          ["intent", "w", "PDA [\"intent\", owner, intent.intent_id LE]; funding_mode = 0 (WrongFundingMode); closed to owner"],
          ["escrow_mint", "", "Must equal intent.escrow_mint"],
          ["escrow_token_account", "w", "PDA [\"escrow\", intent], authority = intent"],
          ["owner_token_account", "w", "mint = escrow_mint, authority = owner"],
          ["token_program", "", "Token or Token-2022 program"],
        ]}
      />
      <p>No args.</p>

      <H2 id="refund_expired_intent_v0">refund_expired_intent_v0</H2>
      <p>
        Permissionless: once the cluster time is at or after <C>expires_at</C> (else{" "}
        <C>IntentNotExpired</C>), anyone can return an Armed intent&apos;s whole escrow balance to the
        owner&apos;s token account and close the escrow token account and the intent account to the
        owner, returning the rent of both. Works while paused, so a pause never traps escrow after
        expiry. The caller only pays the transaction fee. Emits <C>IntentExpiredRefundedV0</C>.
        Discriminator <C>[105,14,44,207,130,176,251,161]</C>.
      </p>
      <Accounts
        rows={[
          ["caller", "s", "Any key"],
          ["owner", "w", "Must equal intent.owner; receives intent and escrow rent"],
          ["intent", "w", "PDA [\"intent\", intent.owner, intent.intent_id LE]; funding_mode = 0 (WrongFundingMode); closed to owner"],
          ["escrow_mint", "", "Must equal intent.escrow_mint"],
          ["escrow_token_account", "w", "PDA [\"escrow\", intent], authority = intent"],
          ["owner_token_account", "w", "mint = escrow_mint, authority = intent.owner (else ConstraintTokenOwner)"],
          ["token_program", "", "Token or Token-2022 program matching both token accounts"],
        ]}
      />
      <p>No args.</p>

      <H2 id="create_delegated_intent_v0">create_delegated_intent_v0</H2>
      <p>
        Keep-in-wallet mode. Same args (<C>CreateIntentArgsV0</C>) and the same checks, in the same
        order, as <a href="#create_intent_v0">create_intent_v0</a>, including the Token-2022 extension
        screen. The owner token account must be the owner&apos;s associated token account for the
        mint and token program (<C>OwnerTokenAccountNotAta</C>, an account constraint, so it is checked
        before the handler). Then its balance must be at least <C>max_spend_amount</C> (
        <C>InsufficientOwnerBalance</C>); the balance is not set aside, so the owner&apos;s open
        delegated orders can add up to more than it holds. No tokens move. The program creates the owner&apos;s{" "}
        <C>OwnerSpenderV0</C> on the first delegated intent for this mint (<C>init_if_needed</C>; the
        owner pays its rent once), adds <C>max_spend_amount</C> to <C>reserved_total</C> and 1 to{" "}
        <C>open_intents</C>, stores the intent with <C>funding_mode = 1</C> and{" "}
        <C>escrow_bump = 0</C>, and CPIs the token program&apos;s <C>ApproveChecked</C> with the owner
        as authority, setting the spender PDA as delegate for exactly <C>reserved_total</C>. That
        replaces whatever delegate the token account had. Token-2022 refuses this approve while the
        account has CPI Guard on, so create fails there. Emits <C>IntentCreatedV0</C> and{" "}
        <C>OwnerSpenderUpdatedV0</C>. Discriminator <C>[25,17,2,135,215,62,164,252]</C>.
      </p>
      <Accounts
        rows={[
          ["owner", "w, s", "Pays rent; stored as owner; authority of the approval"],
          ["protocol_config", "", "PDA [\"protocol_config\"]"],
          ["escrow_mint", "", "The mint the order spends; same extension screen as create_intent_v0"],
          ["owner_token_account", "w", "The owner's associated token account for escrow_mint and token_program (OwnerTokenAccountNotAta); mint = escrow_mint, authority = owner; balance >= max_spend_amount"],
          ["owner_spender", "w", "init_if_needed, PDA [\"spender\", owner, escrow_mint]"],
          ["intent", "w", "init, PDA [\"intent\", owner, intent_id LE]"],
          ["token_program", "", "Token or Token-2022 program"],
          ["system_program", "", "System program"],
        ]}
      />
      <p>
        <C>init_if_needed</C> cannot reset an existing spender: Anchor only runs the create path while
        the PDA is still owned by the system program, this program never closes an{" "}
        <C>OwnerSpenderV0</C>, and the handler writes its identity fields only when <C>owner</C> is
        still the zero key.
      </p>

      <H2 id="execute_delegated_intent_v0">execute_delegated_intent_v0</H2>
      <p>
        Settles a delegated intent. First it screens the mint&apos;s Token-2022 extensions again, as
        create does (<C>MintTransferFeeNotSupported</C>, <C>MintTransferHookNotSupported</C>,{" "}
        <C>MintPermanentDelegateNotSupported</C>, <C>UnsupportedMintExtension</C>): no tokens are held
        by the program, so a mint could be closed at supply 0 and re-created at the same address with
        one of them. Then the same checks as <a href="#execute_intent_v0">execute_intent_v0</a>{" "}
        (pause, Armed, expiry, confirmations, freshness, spend bounds) and the same fee math at the
        intent&apos;s fixed rates. Then the owner&apos;s token account must name the spender PDA as its
        delegate with <C>delegated_amount &gt;= spend_amount</C> (else <C>DelegationMissing</C>), and
        hold at least <C>spend_amount</C> (else <C>DelegatedFundsUnavailable</C>). On either error the
        transaction fails and the intent stays Armed. On success it transfers net, protocol fee, and
        keeper fee (each only if above zero) straight from the owner&apos;s token account, signed by the
        spender PDA; subtracts <C>max_spend_amount</C> from <C>reserved_total</C> and 1 from{" "}
        <C>open_intents</C>; and closes the intent to the owner. Emits <C>IntentExecutedV0</C> (
        <C>refund_amount = 0</C>) and <C>OwnerSpenderUpdatedV0</C>. Discriminator{" "}
        <C>[148,85,98,164,62,78,12,42]</C>.
      </p>
      <Accounts
        rows={[
          ["keeper", "s", "Any key"],
          ["protocol_config", "", "PDA [\"protocol_config\"]"],
          ["owner", "w", "Must equal intent.owner; receives the intent rent"],
          ["intent", "w", "PDA [\"intent\", intent.owner, intent.intent_id LE]; funding_mode = 1 (WrongFundingMode); closed to owner"],
          ["owner_spender", "w", "PDA [\"spender\", intent.owner, intent.escrow_mint]"],
          ["escrow_mint", "", "Must equal intent.escrow_mint"],
          ["owner_token_account", "w", "intent.owner's associated token account for escrow_mint and token_program (OwnerTokenAccountNotAta); mint = escrow_mint, authority = intent.owner; the source of every transfer"],
          ["destination_token_account", "w", "mint = escrow_mint, authority = intent.destination_owner"],
          ["treasury_token_account", "w", "mint = escrow_mint, authority = protocol_config.treasury_token_owner"],
          ["keeper_token_account", "w", "mint = escrow_mint, authority = keeper"],
          ["token_program", "", "Token or Token-2022 program"],
        ]}
      />
      <p>
        Args: <C>ExecuteIntentArgsV0</C> (<C>spend_amount</C>, same rule). The token program lowers the
        allowance by <C>spend_amount</C>; <C>reserved_total</C> drops by <C>max_spend_amount</C>. After
        a partial fill the allowance is above <C>reserved_total</C> by the unspent part. That extra
        allowance can only be used by this instruction for the owner&apos;s other open delegated
        intents on the mint, each bounded by its own <C>max_spend_amount</C>; the owner&apos;s next
        delegated create, or a revoke that can change the approval, sets it back to{" "}
        <C>reserved_total</C>.
      </p>

      <H2 id="revoke_delegated_intent_v0">revoke_delegated_intent_v0</H2>
      <p>
        Owner cancels an Armed delegated intent. Always subtracts its <C>max_spend_amount</C> from{" "}
        <C>reserved_total</C> and 1 from <C>open_intents</C> and closes the intent to the owner. Then it
        sets the approval to the new <C>reserved_total</C> with <C>ApproveChecked</C> (or clears it with{" "}
        <C>Revoke</C> when it is 0), which can raise an allowance the owner lowered by hand. It leaves
        the approval untouched (<C>approved_amount = null</C> in the event) when another delegate holds
        the slot, when the token account is frozen (the token program refuses approve and revoke), or
        when <C>reserved_total &gt; 0</C> and Token-2022 CPI Guard is on (the token program refuses an
        approve through CPI; it allows the revoke at 0). CPI Guard is read from the account&apos;s
        extensions, not detected by a failing CPI. A leftover allowance can only serve the owner&apos;s
        other open delegated intents. Not blocked by pause or expiry. Emits <C>IntentRevokedV0</C> (<C>refund_amount = 0</C>) and{" "}
        <C>OwnerSpenderUpdatedV0</C>. Discriminator <C>[34,203,222,246,60,233,210,233]</C>.
      </p>
      <Accounts
        rows={[
          ["owner", "w, s", "Must equal intent.owner (has_one); receives the intent rent"],
          ["intent", "w", "PDA [\"intent\", owner, intent.intent_id LE]; funding_mode = 1 (WrongFundingMode); closed to owner"],
          ["owner_spender", "w", "PDA [\"spender\", owner, intent.escrow_mint]"],
          ["escrow_mint", "", "Must equal intent.escrow_mint"],
          ["owner_token_account", "w", "The owner's associated token account for escrow_mint and token_program (OwnerTokenAccountNotAta); mint = escrow_mint, authority = owner"],
          ["token_program", "", "Token or Token-2022 program"],
        ]}
      />
      <p>No args.</p>

      <H2 id="expire_delegated_intent_v0">expire_delegated_intent_v0</H2>
      <p>
        Permissionless: once the cluster time is at or after <C>expires_at</C> (else{" "}
        <C>IntentNotExpired</C>), anyone can close an Armed delegated intent to its owner and subtract
        its <C>max_spend_amount</C> from <C>reserved_total</C> (and 1 from <C>open_intents</C>). Works
        while paused. No tokens move, and the approval cannot change without the owner&apos;s
        signature, so the allowance may stay above <C>reserved_total</C> until the owner&apos;s next
        delegated create or a revoke that can change it; it only serves the owner&apos;s remaining open delegated intents.
        Emits <C>DelegatedIntentExpiredV0</C> and <C>OwnerSpenderUpdatedV0</C>. Discriminator{" "}
        <C>[243,244,208,118,149,249,144,224]</C>.
      </p>
      <Accounts
        rows={[
          ["caller", "s", "Any key"],
          ["owner", "w", "Must equal intent.owner; receives the intent rent"],
          ["intent", "w", "PDA [\"intent\", intent.owner, intent.intent_id LE]; funding_mode = 1 (WrongFundingMode); closed to owner"],
          ["owner_spender", "w", "PDA [\"spender\", intent.owner, intent.escrow_mint]"],
        ]}
      />
      <p>No args.</p>

      <H2 id="propose_authority_v0">propose_authority_v0</H2>
      <p>
        Step 1 of an authority transfer. The current authority signs and creates{" "}
        <C>PendingAuthorityV0</C>, paying its rent. One transfer can be pending at a time: while the PDA
        exists, another proposal fails (the account is already in use), so cancel first to change the
        proposed key. Emits <C>AuthorityTransferProposedV0</C>. Discriminator{" "}
        <C>[229,83,16,110,91,160,181,67]</C>.
      </p>
      <Accounts
        rows={[
          ["authority", "w, s", "Must equal protocol_config.authority (UnauthorizedAuthority); pays rent"],
          ["protocol_config", "", "PDA [\"protocol_config\"]"],
          ["pending_authority", "w", "init, PDA [\"pending_authority\", protocol_config]"],
          ["system_program", "", "System program"],
        ]}
      />
      <p>
        Args: <C>ProposeAuthorityArgsV0</C>
      </p>
      <Args rows={[["new_authority", "Pubkey", "Not the all-zero key (InvalidPubkey)"]]} />

      <H2 id="accept_authority_v0">accept_authority_v0</H2>
      <p>
        Step 2. The proposed key signs and becomes <C>protocol_config.authority</C>. The{" "}
        <C>PendingAuthorityV0</C> account is closed to the previous authority, which paid its rent on
        propose. The seeds bind <C>pending_authority</C> to <C>protocol_config</C>. Emits{" "}
        <C>ProtocolAuthorityTransferredV0</C>. Discriminator <C>[109,186,93,145,140,108,120,34]</C>.
      </p>
      <Accounts
        rows={[
          ["new_authority", "s", "Must equal pending_authority.new_authority (UnauthorizedPendingAuthority)"],
          ["previous_authority", "w", "Must equal protocol_config.authority; receives the rent"],
          ["protocol_config", "w", "PDA [\"protocol_config\"]"],
          ["pending_authority", "w", "PDA [\"pending_authority\", protocol_config]; closed to previous_authority"],
        ]}
      />
      <p>No args.</p>

      <H2 id="cancel_authority_transfer_v0">cancel_authority_transfer_v0</H2>
      <p>
        The current authority withdraws a pending transfer; the <C>PendingAuthorityV0</C> rent returns
        to it. Emits <C>AuthorityTransferCancelledV0</C>. Discriminator{" "}
        <C>[36,25,228,98,124,65,32,211]</C>.
      </p>
      <Accounts
        rows={[
          ["authority", "w, s", "Must equal protocol_config.authority (UnauthorizedAuthority); receives the rent"],
          ["protocol_config", "", "PDA [\"protocol_config\"]"],
          ["pending_authority", "w", "PDA [\"pending_authority\", protocol_config]; closed to authority"],
        ]}
      />
      <p>No args.</p>

      <H2 id="propose_attester_v0">propose_attester_v0</H2>
      <p>
        Step 1 of an attester rotation. The authority signs and creates <C>PendingAttesterV0</C>,
        paying its rent, with <C>eta</C> set to the current cluster time plus{" "}
        <C>ATTESTER_ROTATION_DELAY_SECS</C> (3600 s, one hour). One rotation can be pending at a time:
        while the PDA exists, another proposal fails (the account is already in use), so cancel first to
        change the proposed key. Emits <C>AttesterRotationProposedV0</C> (current attester, new
        attester, eta). Discriminator <C>[201,145,163,197,69,64,243,130]</C>.
      </p>
      <Accounts
        rows={[
          ["authority", "w, s", "Must equal protocol_config.authority (UnauthorizedAuthority); pays rent"],
          ["protocol_config", "", "PDA [\"protocol_config\"]"],
          ["pending_attester", "w", "init, PDA [\"pending_attester\", protocol_config]"],
          ["system_program", "", "System program"],
        ]}
      />
      <p>
        Args: <C>ProposeAttesterArgsV0</C>
      </p>
      <Args
        rows={[
          [
            "new_attester",
            "Pubkey",
            "Not the all-zero key (InvalidPubkey); not protocol_config.authority (AttesterIsAuthority)",
          ],
        ]}
      />

      <H2 id="apply_attester_v0">apply_attester_v0</H2>
      <p>
        Step 2. Permissionless once the cluster time is at or after <C>pending_attester.eta</C> (else{" "}
        <C>AttesterRotationNotReady</C>). Checks the new key against the current authority again (
        <C>AttesterIsAuthority</C>), since the authority may have changed since the proposal, then sets{" "}
        <C>protocol_config.attester</C>. The <C>PendingAttesterV0</C> account is closed to the current
        authority. Emits <C>AttesterRotationAppliedV0</C>. Discriminator{" "}
        <C>[131,182,147,103,99,132,79,108]</C>.
      </p>
      <Accounts
        rows={[
          ["caller", "s", "Any key"],
          ["authority", "w", "Must equal protocol_config.authority; receives the rent"],
          ["protocol_config", "w", "PDA [\"protocol_config\"]"],
          ["pending_attester", "w", "PDA [\"pending_attester\", protocol_config]; closed to authority"],
        ]}
      />
      <p>No args.</p>

      <H2 id="cancel_attester_v0">cancel_attester_v0</H2>
      <p>
        The authority withdraws a pending rotation, before or after its eta; the{" "}
        <C>PendingAttesterV0</C> rent returns to it. Emits <C>AttesterRotationCancelledV0</C>.
        Discriminator <C>[247,213,98,120,65,120,88,188]</C>.
      </p>
      <Accounts
        rows={[
          ["authority", "w, s", "Must equal protocol_config.authority (UnauthorizedAuthority); receives the rent"],
          ["protocol_config", "", "PDA [\"protocol_config\"]"],
          ["pending_attester", "w", "PDA [\"pending_attester\", protocol_config]; closed to authority"],
        ]}
      />
      <p>No args.</p>

      <Callout title="Mainnet authority">
        <p>
          Before mainnet, transfer the authority to a multisig (for example a Squads vault) with{" "}
          <C>propose_authority_v0</C> and <C>accept_authority_v0</C>, signed from the multisig.
        </p>
      </Callout>

      <Callout title="Token accounts" tone="neutral">
        <p>
          The program checks mint and owner of each token account, not that it is an associated token
          account. The reference keeper passes associated token accounts and does not create them, so
          they must exist before execution.
        </p>
      </Callout>
    </Page>
  );
}
