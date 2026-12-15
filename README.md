# Basement Intent Protocol

Open Solana protocol for **market-gated onchain intents** bridging CoinGecko's long tail (51M+ onchain tokens, DEX pools, tokenized stocks, ETFs, and commodities) with physical vaulted RWAs and autonomous AI agents.

**Docs and the 2:43 explainer video: [intents.basementcollectors.com](https://intents.basementcollectors.com)**

Built from scratch from **1 Dec 2026** for **Long Tail: a CoinGecko API Hackathon on Solana (AI Agents Track)**.

## The Problem

Static wallet spending limits (Squads, Crossmint, Turnkey) only check **who** and **how much** (*"max $200/day, approved address"*). They cannot see market reality. If an AI agent hallucinates or gets prompt-injected, static caps still let it buy a thin-liquidity rug, buy a token with live mint/freeze authority, or execute when the market condition never happened.

**Basement Intent Protocol** enforces market reality **onchain** on Solana:

1. **Non-Custodial Intent PDAs (`intent_vault`):** Users fund an order with SPL or Token-2022 tokens (e.g., USDC) in one of two modes, escrow (tokens move into an escrow owned by the intent) or keep-in-wallet (tokens stay in the owner's wallet, which approves a program spender PDA, until the order fires), with hard onchain rules: trigger asset, target price, minimum DEX pool liquidity, token security flags (mint authority, freeze authority, top-10 holder concentration), max spend ceiling, exact destination owner, and expiry.
2. **Signed CoinGecko Market Proofs:** Keepers attach Ed25519-signed CoinGecko attestations (`MarketAttestationV1`, 157 bytes) bound to `(domain "BASEMENT_INTENT_V1", program_id, intent_pubkey, asset_id_hash, price_e8, pool_liquidity_usd_e2, top10_holder_bps, security_flags, timestamp, sequence, source_updated_at)`. `sequence` is the attester's per-intent counter (1, 2, 3, ... for every reading it signs, hit or miss); `source_updated_at` is CoinGecko's own update time for the price.
3. **4 Fail-Safe Onchain Guardrails:**
   - Rejects `price == 0`, stale proofs (older than `max_attestation_age_secs`, 1–60 s; 30 s on devnet), future timestamps, invalid/tampered Ed25519 signatures, a reused or older `sequence` (`StaleSequence`), and a `source_updated_at` after the timestamp (`InvalidSourceTimestamp`).
   - Requires **spaced confirmations in a row** (1–5 per intent, 2 by default; `confirmation_cooldown_secs` apart, 10 s–1 day when more than one is required, and the spacing must fit before expiry) + strictly increasing timestamps (`ReplayAttestation`) so 1-second glitches or replays cannot fire orders. A signed reading that misses the trigger or a guard, or whose CoinGecko source is more than 900 s old (`SourceStale`), resets the count to 0 (`IntentTickMissedV0`). A hit counts only when its `sequence` is the last one + 1, so a keeper that withholds a signed miss leaves a gap and the count restarts at 1; a hit on the same CoinGecko update as the last confirmation is recorded but not counted. The cooldown and the stale window (`max(cooldown * 10, 60 s)`, past which a run restarts at 1) are measured from `last_counted_ts`, the timestamp of the last hit that counted.
   - Enforces minimum DEX pool liquidity, revoked mint/freeze authority, and top-10 holder concentration caps directly in Rust.
   - Rejects Token-2022 escrow mints with a transfer fee, transfer hook, or permanent delegate at create, and mints whose extension data cannot be parsed (`UnsupportedMintExtension`).
   - Only the program's upgrade authority can run `initialize_protocol_v0`.
   - Enforces hard spend ceilings (`ExceedsMaxSpend`), exact fee splits (`u128` checked math) at the fee rates fixed on the intent at create, automatic unspent refunds, and 1-tx owner revoke. After expiry anyone can call `refund_expired_intent_v0` (works while paused, pays only the owner). Execute, revoke, and the expired refund close both the escrow and the intent account, so all rent SOL goes back to the owner.
   - Keep-in-wallet (delegated) orders: the owner's spender PDA (`["spender", owner, mint]`) can only be used by `execute_delegated_intent_v0`, for an Armed delegated intent of that owner and mint, for at most that intent's `max_spend_amount`, to its fixed destination and fees. Delegated create, execute and revoke require the owner's associated token account (`OwnerTokenAccountNotAta`), and execute re-screens the mint's Token-2022 extensions. Create requires the wallet to hold `max_spend_amount` (`InsufficientOwnerBalance`), but sets nothing aside: open orders can add up to more than the balance, and the first to fire wins; if the funds or the approval are gone when the order fires, execute fails with `DelegatedFundsUnavailable` / `DelegationMissing` and the intent stays Armed. Each mode's instructions refuse the other mode's intents (`WrongFundingMode`).
   - Authority changes take two steps (`propose_authority_v0`, then `accept_authority_v0` signed by the new key).
   - The attester rotates only through a one-hour time lock (`propose_attester_v0`, then `apply_attester_v0` at least `ATTESTER_ROTATION_DELAY_SECS = 3600` later), and never to the authority's key (`AttesterIsAuthority`). Pausing stays instant.

## Any CoinGecko Asset, No Registry

Every intent stores a canonical `asset_id` string onchain (max 64 bytes). `create_intent_v0` validates it and computes `asset_id_hash = sha256(asset_id)` itself, so the attestation binding cannot drift from the stored id:

| Prefix | Example | Priced by | Guards |
|---|---|---|---|
| `sol:<base58 mint>` | `sol:DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263` | CoinGecko onchain token + top pools + token info | Pool liquidity floor, top-10 holder cap, mint/freeze authority |
| `cg:<coingecko coin id>` | `cg:nvidia-xstock`, `cg:pax-gold`, `cg:bitcoin` | CoinGecko `/simple/price` | None: the intent must set `min_pool_liquidity_usd_e2 = 0`, `max_top10_holder_bps = 10000`, `reject_mint_authority = false`, `reject_freeze_authority = false` (else `CoinAssetGuardsNotNeutral`) |

Rejected onchain with named errors: `EmptyAssetId`, `AssetIdTooLong` (> 64 bytes), `UnsupportedAssetIdPrefix`, `InvalidSolanaMintAssetId` (not base58 / not 32 bytes / default pubkey), `InvalidCoinGeckoAssetId` (empty or outside `[a-z0-9-_.]`).

## How CoinGecko API Is Used

- **`sol:` assets** (`packages/attester`): `/onchain/networks/solana/tokens/{mint}?include=top_pools` gives the USD price and the reserve of the deepest top pool; `/onchain/networks/solana/tokens/{mint}/info` gives `mint_authority`, `freeze_authority`, and `holders.distribution_percentage.top_10`. A missing price or pool reserve throws (no attestation). Missing authority or holder data is attested as worst case (authority active, top-10 = 100%), so any intent that checks it is rejected onchain.
- **`cg:` assets** (`packages/attester`): `/simple/price` (with `include_last_updated_at=true`) gives the USD price and its `last_updated_at` for any coin id, including tokenized stocks (xStocks) and commodities (PAX Gold). The attestation carries pool liquidity 0, top-10 0 bps, and security flags 0; the intent's neutral guards make those fields inert. A missing or zero price, or a missing `last_updated_at`, throws.
- **`source_updated_at`**: `cg:` readings sign CoinGecko's `last_updated_at`. The onchain token endpoint has no price update time, so `sol:` readings sign the attester's fetch time.
- **Name resolution** (`packages/mcp-agent`): `/search?query=` resolves coin and stock names to `cg:` ids; `/onchain/search/pools?query=&network=solana` resolves long-tail Solana tokens to `sol:<mint>`. When a prompt asks for pool/holder guards, the Solana pool result is preferred because only `sol:` assets carry that data. `KNOWN_ASSETS` is only a shortcut list.
- **Historical grounding** (`packages/mcp-agent`): `/coins/{id}/market_chart` gives 30-day min/max, drawdown, and how often the trigger would have fired.
- The API key is read server-side from `COINGECKO_API_KEY`; every client fails at startup when it is unset.

Example prompts (stock as trigger, slab as purchase):

```text
If NVDAx drops below $160, spend up to 300 USDC on this PSA 10 Charizard slab
When TSLAx rises above $450, spend up to 250 USDC on this PSA 9 Blastoise slab
If WIF drops below $0.30 with $100k liquidity, spend up to 50 USDC on this PSA 10 Pikachu slab
```

## How Solana Is Used

- **Anchor Program (`programs/intent_vault`):** devnet `7zhLiCJDxkFLab2X4sRovEBRhDMnSMU5EYG81aD6e1UQ` (the default build); mainnet-beta `Ec4DivaDiwGGTtnvkivTVswknNaGuuGC7dnhturQYrWZ` (cargo feature `mainnet`, `scripts/build-program.sh mainnet`; not deployed until `docs/runbooks/mainnet-launch.md` is run). Separate ids on purpose: attestations bind the program id, not the cluster.
  - `initialize_protocol_v0` / `update_protocol_v0`: global `ProtocolConfigV0` PDA (attester key, treasury owner, fee caps, max attestation age 1–60 s, pause switch). Initialize takes `program` + `program_data` and only accepts the upgrade authority (`UnauthorizedInitializer`); update only accepts the stored authority (`UnauthorizedAuthority`), changes the treasury owner, fees, max age, and pause (not the attester), and emits `ProtocolConfigUpdatedV0` with every updatable field before and after.
  - `propose_attester_v0` / `apply_attester_v0` / `cancel_attester_v0`: time-locked attester rotation through a `PendingAttesterV0` PDA (`["pending_attester", protocol_config]`). The authority proposes (eta = now + 3600 s; the all-zero key fails `InvalidPubkey`, the authority's key `AttesterIsAuthority`); anyone applies once the eta has passed (`AttesterRotationNotReady` before), which re-checks `AttesterIsAuthority`, sets the attester, and closes the PDA to the current authority; the authority can cancel. One rotation at a time.
  - `propose_authority_v0` / `accept_authority_v0` / `cancel_authority_transfer_v0`: two-step authority transfer through a `PendingAuthorityV0` PDA (`["pending_authority", protocol_config]`). One transfer at a time; the rent returns to the proposing authority. Before mainnet, move the authority to a multisig (e.g. Squads) this way.
  - `create_intent_v0`: validates `asset_id`, computes `asset_id_hash`, copies the current fee rates into the intent, creates the `IntentV0` PDA + `escrow_token_account` PDA using **Token-2022 / SPL `token_interface`** and `transfer_checked`.
  - `record_tick_v1`: verifies the preceding Solana **Ed25519 precompile instruction** via `sysvar::instructions` and enforces price, freshness, replay, sequence, and source-time checks (errors). A genuine reading that fails the source age, liquidity, holder, authority, or trigger check is a miss: `confirmations` resets to 0. A hit adds a confirmation when it is the next sequence of a run with a newer CoinGecko update (cooldown applies, capped at `required_confirmations`); a sequence gap restarts at 1; an unchanged source is recorded without counting. A counted hit stores its timestamp in `last_counted_ts`; every recorded reading moves `last_attestation_ts` (the replay floor and execute's freshness clock). Replaces `record_tick_v0`, so V0 clients fail with an unknown instruction.
  - `execute_intent_v0`: accepts any `spend_amount` from `min_spend_amount` to `max_spend_amount`, settles net funds to `destination_owner`, splits protocol + keeper fees at the intent's stored rates, refunds the rest of the escrow to the owner, and closes the escrow and the intent, returning their rent SOL to the intent owner.
  - `revoke_intent_v0`: instant 1-tx user cancel returning 100% of escrowed tokens and closing the escrow and intent (rent SOL back to the owner).
  - `refund_expired_intent_v0`: permissionless once `expires_at` has passed (`IntentNotExpired` before), also while paused: returns the whole escrow to the owner's token account and closes the escrow and intent (rent SOL back to the owner).
  - `create_delegated_intent_v0`: same args and checks as `create_intent_v0`, plus the owner token account must be the owner's ATA (`OwnerTokenAccountNotAta`) and hold `max_spend_amount`. No tokens move. Creates the owner's `OwnerSpenderV0` (`["spender", owner, mint]`, 117 bytes, `init_if_needed`, never closed) on the first delegated order for that mint, adds `max_spend_amount` to its `reserved_total`, and approves the spender on the owner's token account for exactly `reserved_total` (`ApproveChecked` CPI; replaces any other delegate on that account).
  - `execute_delegated_intent_v0`: the mint extension screen again, the owner's ATA, the `execute_intent_v0` rules, then requires the spender to be the delegate with enough allowance (`DelegationMissing`) and the balance to cover `spend_amount` (`DelegatedFundsUnavailable`); pays net + fees straight from the owner's token account, signed by the spender PDA, releases the reservation, and closes the intent.
  - `revoke_delegated_intent_v0`: owner cancel, also while paused; always closes the intent and releases its reservation, then sets the approval to the new `reserved_total` (revokes at 0; this can raise an allowance the owner lowered by hand). It leaves the approval as it is when the spender is not the delegate, the account is frozen, or Token-2022 CPI Guard is on with other orders open; the leftover allowance then only serves the owner's other open delegated orders.
  - `expire_delegated_intent_v0`: permissionless after expiry, also while paused; closes the intent and releases its reservation. It cannot change the approval; the leftover allowance only serves the owner's remaining open delegated orders, and the next delegated create, or a revoke that can change the approval, resyncs it.
- **Smart wallets:** an intent owner can be a PDA. Both funding modes are tested with a 1-of-1 Squads v4 multisig whose vault creates, revokes, and owns orders that fire (`tests/vault_smart_wallet.ts`). Squads controls who can move a wallet's funds; this protocol controls when, on a verified market condition; a Squads vault can own an intent.
- **Events:** `IntentCreatedV0`, `IntentTickRecordedV0`, `IntentTickMissedV0`, `IntentExecutedV0`, `IntentRevokedV0`, `IntentExpiredRefundedV0`, `DelegatedIntentExpiredV0`, each carrying the intent pubkey and `asset_id`, so indexers can follow intents from logs; plus `OwnerSpenderUpdatedV0` for every change to a spender's reservation or approval, and `ProtocolConfigUpdatedV0`, `AuthorityTransferProposedV0`, `AuthorityTransferCancelledV0`, `ProtocolAuthorityTransferredV0`, `AttesterRotationProposedV0`, `AttesterRotationAppliedV0`, and `AttesterRotationCancelledV0` for every config, authority, and attester change.
- **`IntentV0` layout:** every field up to `asset_id` (offset 218) has a fixed offset. `status` is at byte 215 (`INTENT_V0_STATUS_OFFSET` in the SDK), which the keeper's `scan` mode uses as a `getProgramAccounts` memcmp filter for Armed intents. After `asset_id` come `protocol_fee_bps`, `keeper_fee_bps`, `last_sequence`, `last_source_updated_at`, `last_counted_ts`, `funding_mode` (0 escrow, 1 delegated; carved from the first `_reserved` byte, so older intents read 0), and 55 zeroed `_reserved` bytes (370 bytes in all); new fields are carved from `_reserved` so existing accounts keep decoding.
- **SDK (`packages/sdk`):** `buildCreateIntentV0Instruction(owner, assetId, args, accounts)` and `buildRecordTickV1Instruction(keeper, intent, attestation)`, `buildCreateDelegatedIntentV0Instruction`, `buildRevokeDelegatedIntentV0Instruction`, and `buildReapproveOwnerSpenderInstruction` build instructions without Anchor or the IDL so any wallet app can compose them into its own transaction; plus `serializeAttestationMessage`, `buildEd25519AttestationIx`, `parseAssetId`, `deriveIntentPda`, `deriveEscrowPda`, `derivePendingAuthorityPda`, `derivePendingAttesterPda`, `deriveOwnerSpenderPda`, `fundingModeName`, `COIN_ASSET_NEUTRAL_GUARDS`.
- **Attester (`packages/attester`):** keeps a persistent per-intent sequence counter in a JSON file (`ATTESTER_SEQUENCE_STORE`, default `.attester-sequences.json`, gitignored), written durably (temp file, fsync, rename, fsync of the directory) and incremented before each signature, so no `(intent, sequence)` is ever signed twice. One process per store: it holds `<store>.lock` (created exclusively with the pid; a live holder is refused, a dead pid's lock is replaced, a lock without a pid is refused). An intent re-created at the same address restarts at onchain sequence 0; its creation-time replay floor (`last_attestation_ts` = creation time) rejects readings signed for the closed one.
- **Keeper (`packages/keeper`):** resolves each intent's CoinGecko source from its onchain `asset_id`, signs the attestation, and records hits, records misses when `confirmations > 0` (so the stored count reads 0), refunds expired intents, or settles. When a hit leaves the run complete, or the run is already complete, it sends one transaction `[Ed25519 verify, record_tick_v1, execute_intent_v0]`, so execute's freshness check always passes; on a complete run a same-source hit is recorded (not counted) to refresh `last_attestation_ts`, and a miss is recorded alone and resets the run. A new-source hit inside the cooldown is not signed: the keeper executes alone if the last tick is still fresh, else waits. Execute is appended only when the program would keep the run complete (no sequence gap or stale-window restart). It never signs a miss when `confirmations == 0` or a same-source hit on an incomplete run. It always spends `max_spend_amount`. Delegated intents go through `execute_delegated_intent_v0` and, after expiry, `expire_delegated_intent_v0`; before signing it checks the owner's token account, and if the funds or the approval are missing when the order would fire it reports `underfunded / approval missing` (once per scan, nothing signed) and tries again on every scan until expiry. The CLI takes the sequence store lock at startup. `scan` steps every Armed intent.

## Repo Layout

```text
basement-intent-protocol/
├── programs/intent_vault/   # Solana Anchor program (Rust, Token-2022 compatible)
├── packages/sdk/            # asset id parsing, PDA helpers, create (escrow + delegated), revoke_delegated, re-approve + record_tick_v1 builders, Ed25519 attestation builder
├── packages/attester/       # CoinGecko client (sol:/cg: snapshots, search) + Ed25519 signer + per-intent sequence store
├── packages/mcp-agent/      # MCP server (stdio, non-custodial) + natural-language parser, CoinGecko name resolution + grounding
├── packages/keeper/         # Keeper: step one intent or scan all Armed intents
├── apps/web/                # Next.js 15 live demo UI (Intent Builder, Markets, Guardrails)
├── scripts/devnet-init.ts   # initialize_protocol_v0 on devnet; --rotate-attester proposes/applies the one-hour attester rotation
├── scripts/mainnet-init.ts  # mainnet launch steps (init paused, authority to a Squads vault, pause via Squads); genesis-checked
├── scripts/build-program.sh # per-cluster build (devnet | mainnet) that checks the program id inside the .so
├── tests/attester_sequence_store.ts # Attester sequence store (start at 1, persist, fail closed)
├── tests/intent_vault.ts    # Lifecycle, SDK builder parity, events, keeper scan filter
├── tests/keeper_plan.ts     # Keeper step plan (record, execute alone, skip) and confirmation mirror
├── tests/security.ts        # Adversarial suite: asset ids, sequence gaps, fixed fees, expired refunds, authority transfer
├── tests/shared_attester.ts # Shared attester / sequence store for the localnet suites
├── tests/vault_delegated.ts # Keep-in-wallet mode: SPL + Token-2022, approvals, underfunded / approval missing, expiry, keeper
├── tests/vault_smart_wallet.ts # Squads v4 1-of-1 vault as owner: escrow + delegated create, revoke, fire
├── tests/fixtures/          # squads_multisig_v4.so (dumped from devnet) + Squads ProgramConfig account
└── docs/standards/          # On-chain Rust & TypeScript engineering standards
```

## Setup & Running Locally

```bash
# 1. Configure environment (never commit real keys)
cp .env.example .env
# Set COINGECKO_API_KEY in .env

# 2. Install workspace packages
pnpm install

# 3. Build Anchor program + IDL
anchor build --no-idl
RUSTUP_TOOLCHAIN=nightly-2025-02-03 anchor idl build -p intent_vault -o target/idl/intent_vault.json -t target/types/intent_vault.ts

# 4. Run Rust unit tests and the localnet suite. Anchor.toml sets [test] upgradeable = true
#    so the provider wallet is the program's upgrade authority, which initialize_protocol_v0 requires.
#    Anchor.toml also loads the Squads v4 program (tests/fixtures/squads_multisig_v4.so, via
#    [[test.genesis]]) and its ProgramConfig account ([[test.validator.account]]) for the
#    smart-wallet tests, pins [test.validator] bind_address = "127.0.0.1", and waits up to 30 s
#    for startup. To refresh the program fixture (read-only RPC):
#    solana program dump SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf tests/fixtures/squads_multisig_v4.so -u devnet
cargo test -p intent_vault
./scripts/fetch-test-fixtures.sh   # Squads v4 from devnet, for the smart-wallet tests
anchor test --skip-build

# 5. Test live CoinGecko Attester & MCP Agent CLIs
set -a && source .env && set +a
npx tsx packages/attester/src/cli.ts sol:DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263
npx tsx packages/attester/src/cli.ts cg:nvidia-xstock
npx tsx packages/mcp-agent/src/cli.ts "If NVDAx drops below \$160, spend up to 300 USDC on this PSA 10 Charizard slab"

# 6. Keeper: step every Armed intent (needs SOLANA_RPC_URL, KEEPER_/ATTESTER_KEYPAIR_PATH;
#    ATTESTER_SEQUENCE_STORE optional, default .attester-sequences.json — keep it with the attester key)
npx tsx packages/keeper/src/cli.ts scan

# 7. Devnet: deploy, then initialize the protocol config
# Devnet only accepts sBPF v3 programs; needs Agave CLI 2.3+
scripts/build-program.sh devnet   # or: (cd programs/intent_vault && cargo build-sbf --tools-version v1.57 --arch v3)
solana program deploy target/deploy/intent_vault-devnet.so --program-id 7zhLiCJDxkFLab2X4sRovEBRhDMnSMU5EYG81aD6e1UQ -u devnet
npx tsx scripts/devnet-init.ts   # AUTHORITY_KEYPAIR_PATH must be the upgrade authority; the attester must be a different, dedicated key
# Mainnet: follow docs/runbooks/mainnet-launch.md (scripts/build-program.sh mainnet, scripts/mainnet-init.ts;
# both refuse a cluster whose genesis hash is not the expected one)

# 8. Start the Next.js demo web app (http://localhost:3030)
set -a && source .env && set +a
pnpm --filter @basement-protocol/web dev
```

## MCP Server

`packages/mcp-agent` runs as an MCP server over stdio. It never holds a key: tools that change state return an unsigned transaction for the agent's own wallet to sign.

Tools: `coingecko_quote`, `validate_asset_id`, `prepare_create_intent`, `get_intent`, `list_intents`, `prepare_revoke_intent`. `prepare_create_intent` takes `funding_mode: "escrow" | "delegated"` (default escrow); `prepare_revoke_intent` picks `revoke_intent_v0` or `revoke_delegated_intent_v0` from the intent; `get_intent` / `list_intents` show each intent's `funding_mode`.

```bash
claude mcp add basement-intents -- node packages/mcp-agent/bin/basement-intent-mcp.cjs
```

Needs `SOLANA_RPC_URL`, `SOLANA_CLUSTER`, `COINGECKO_API_KEY` and the IDL from `anchor build` (or `INTENT_VAULT_IDL_PATH`). Docs: `apps/docs` → Developers → MCP agent.

## Known Limitations

Unaudited: needs a professional security audit before mainnet. Still true: a keep-in-wallet order can fail to fire if the owner spends the tokens, another of the owner's orders spends them first, another app replaces the token approval (one delegate per token account), or the account is frozen; it stays Armed until topped up / re-approved or expired; Token-2022 CPI Guard on the owner's account blocks creating orders in either mode; a freeze authority on the escrow mint can lock escrowed funds (not rejected, because USDC has one); the trigger is not re-checked at execute (the last recorded reading can be up to `max_attestation_age_secs` old, capped at 60 s, 30 s on devnet, plus up to 15 s because a reading may be that far ahead of the cluster clock; the reference keeper executes in the same transaction as the tick that completes the run, another keeper may execute later); for `sol:` assets `source_updated_at` is the attester's fetch time, since CoinGecko's onchain token endpoint has no price update time; every reading rests on one attester key: a stolen attester key signs at once, while a compromised authority needs at least an hour (a public `AttesterRotationProposedV0`) to swap in its own attester, and pausing is instant; the attester's sequence store is one file used by one process (pid lock), with no coordination across hosts; nothing forces a keeper to run. Signatures bind the program id, not the cluster: mainnet must use a new program id and a new attester key (never the authority or deploy wallet), and the authority should be moved to a multisig (e.g. Squads) with the two-step transfer. Upgrading devnet: existing `IntentV0` accounts are the old 286-byte size and no longer deserialize, so revoke live intents first; rotating the attester takes `scripts/devnet-init.ts --rotate-attester` twice, an hour apart (see `docs/runbooks/devnet-upgrade.md`). Details: `apps/docs` → Safety model.

## Built From 1 Dec 2026 Onwards

This entire repository — the `intent_vault` Anchor program, Ed25519 CoinGecko attestation format, TypeScript SDK, live CoinGecko Attester, MCP Agent grounding engine, permissionless Keeper, Next.js demo UI, and test suite — was built from scratch starting **1 Dec 2026** as an independent open-source protocol.

## Attribution

Market prices, historical charts, DEX pool liquidity, and Solana token security data are powered by [CoinGecko API](https://www.coingecko.com/en/api).
