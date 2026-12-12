# Basement Intent Protocol

Open Solana protocol for **market-gated onchain intents** bridging CoinGecko's long tail (51M+ onchain tokens, DEX pools, tokenized stocks, ETFs, and commodities) with physical vaulted RWAs and autonomous AI agents.

Built from scratch from **1 Dec 2026** for **Long Tail: a CoinGecko API Hackathon on Solana (AI Agents Track)**.

## The Problem

Static wallet spending limits (Squads, Crossmint, Turnkey) only check **who** and **how much** (*"max $200/day, approved address"*). They cannot see market reality. If an AI agent hallucinates or gets prompt-injected, static caps still let it buy a thin-liquidity rug, buy a token with live mint/freeze authority, or execute when the market condition never happened.

**Basement Intent Protocol** enforces market reality **onchain** on Solana:

1. **Non-Custodial Intent PDAs (`intent_vault`):** Users escrow SPL or Token-2022 tokens (e.g., USDC) with hard onchain rules: trigger asset, target price, minimum DEX pool liquidity, token security flags (mint authority, freeze authority, top-10 holder concentration), max spend ceiling, exact destination owner, and expiry.
2. **Signed CoinGecko Market Proofs:** Keepers attach Ed25519-signed CoinGecko attestations bound to `(domain, program_id, intent_pubkey, asset_id_hash, price_e8, pool_liquidity_usd_e2, top10_holder_bps, security_flags, timestamp)`.
3. **4 Fail-Safe Onchain Guardrails:**
   - Rejects `price == 0`, stale proofs (older than `max_attestation_age_secs`, 1–300 s; 30 s on devnet), future timestamps, and invalid/tampered Ed25519 signatures.
   - Requires **spaced confirmations in a row** (1–5 per intent, 2 by default; `confirmation_cooldown_secs` apart, 10 s–1 day when more than one is required, and the spacing must fit before expiry) + strictly increasing timestamps (`ReplayAttestation`) so 1-second glitches or replays cannot fire orders. A signed reading that misses the trigger or a guard resets the count to 0 (`IntentTickMissedV0`).
   - Enforces minimum DEX pool liquidity, revoked mint/freeze authority, and top-10 holder concentration caps directly in Rust.
   - Rejects Token-2022 escrow mints with a transfer fee, transfer hook, or permanent delegate at create.
   - Only the program's upgrade authority can run `initialize_protocol_v0`.
   - Enforces hard spend ceilings (`ExceedsMaxSpend`), exact fee splits (`u128` checked math), automatic unspent refunds, and 1-tx owner revoke. Execute and revoke close both the escrow and the intent account, so all rent SOL goes back to the owner.

## Any CoinGecko Asset, No Registry

Every intent stores a canonical `asset_id` string onchain (max 64 bytes). `create_intent_v0` validates it and computes `asset_id_hash = sha256(asset_id)` itself, so the attestation binding cannot drift from the stored id:

| Prefix | Example | Priced by | Guards |
|---|---|---|---|
| `sol:<base58 mint>` | `sol:DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263` | CoinGecko onchain token + top pools + token info | Pool liquidity floor, top-10 holder cap, mint/freeze authority |
| `cg:<coingecko coin id>` | `cg:nvidia-xstock`, `cg:pax-gold`, `cg:bitcoin` | CoinGecko `/simple/price` | None: the intent must set `min_pool_liquidity_usd_e2 = 0`, `max_top10_holder_bps = 10000`, `reject_mint_authority = false`, `reject_freeze_authority = false` (else `CoinAssetGuardsNotNeutral`) |

Rejected onchain with named errors: `EmptyAssetId`, `AssetIdTooLong` (> 64 bytes), `UnsupportedAssetIdPrefix`, `InvalidSolanaMintAssetId` (not base58 / not 32 bytes / default pubkey), `InvalidCoinGeckoAssetId` (empty or outside `[a-z0-9-_.]`).

## How CoinGecko API Is Used

- **`sol:` assets** (`packages/attester`): `/onchain/networks/solana/tokens/{mint}?include=top_pools` gives the USD price and the reserve of the deepest top pool; `/onchain/networks/solana/tokens/{mint}/info` gives `mint_authority`, `freeze_authority`, and `holders.distribution_percentage.top_10`. A missing price or pool reserve throws (no attestation). Missing authority or holder data is attested as worst case (authority active, top-10 = 100%), so any intent that checks it is rejected onchain.
- **`cg:` assets** (`packages/attester`): `/simple/price` gives the USD price for any coin id, including tokenized stocks (xStocks) and commodities (PAX Gold). The attestation carries pool liquidity 0, top-10 0 bps, and security flags 0; the intent's neutral guards make those fields inert. A missing or zero price throws.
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

- **Anchor Program (`programs/intent_vault`, Program ID `7zhLiCJDxkFLab2X4sRovEBRhDMnSMU5EYG81aD6e1UQ`):**
  - `initialize_protocol_v0` / `update_protocol_v0` — global `ProtocolConfigV0` PDA (attester key, fee caps, pause switch). Initialize takes `program` + `program_data` and only accepts the upgrade authority (`UnauthorizedInitializer`).
  - `create_intent_v0` — validates `asset_id`, computes `asset_id_hash`, creates the `IntentV0` PDA + `escrow_token_account` PDA using **Token-2022 / SPL `token_interface`** and `transfer_checked`.
  - `record_tick_v0` — verifies the preceding Solana **Ed25519 precompile instruction** via `sysvar::instructions` and enforces price, freshness, and replay checks (errors). A genuine reading that fails the liquidity, holder, authority, or trigger check is a miss: `confirmations` resets to 0. A hit adds a confirmation (cooldown applies, capped at `required_confirmations`).
  - `execute_intent_v0` — settles net funds to `destination_owner`, splits protocol + keeper fees, refunds unspent tokens, and closes the escrow and the intent, returning their rent SOL to the intent owner.
  - `revoke_intent_v0` — instant 1-tx user cancel returning 100% of escrowed tokens and closing the escrow and intent (rent SOL back to the owner).
- **Events:** `IntentCreatedV0`, `IntentTickRecordedV0`, `IntentTickMissedV0`, `IntentExecutedV0`, `IntentRevokedV0`, each carrying the intent pubkey and `asset_id`, so indexers can follow intents from logs.
- **`IntentV0` layout:** every fixed-size field has a fixed offset; `asset_id` is stored last. `status` is at byte 215 (`INTENT_V0_STATUS_OFFSET` in the SDK), which the keeper's `scan` mode uses as a `getProgramAccounts` memcmp filter for Armed intents.
- **SDK (`packages/sdk`):** `buildCreateIntentV0Instruction(owner, assetId, args, accounts)` builds the instruction without Anchor or the IDL so any wallet app can compose it into its own transaction; plus `parseAssetId`, `deriveIntentPda`, `deriveEscrowPda`, `COIN_ASSET_NEUTRAL_GUARDS`.
- **Keeper (`packages/keeper`):** resolves each intent's CoinGecko source from its onchain `asset_id`, signs the attestation, and records hits, records misses when `confirmations > 0` (to reset the count), or settles. `scan` steps every Armed intent.

## Repo Layout

```text
basement-intent-protocol/
├── programs/intent_vault/   # Solana Anchor program (Rust, Token-2022 compatible)
├── packages/sdk/            # asset id parsing, PDA helpers, create_intent_v0 builder, Ed25519 attestation builder
├── packages/attester/       # CoinGecko client (sol:/cg: snapshots, search) + Ed25519 signer
├── packages/mcp-agent/      # MCP server (stdio, non-custodial) + natural-language parser, CoinGecko name resolution + grounding
├── packages/keeper/         # Keeper: step one intent or scan all Armed intents
├── apps/web/                # Next.js 15 live demo UI (Intent Builder, Markets, Guardrails)
├── scripts/devnet-init.ts   # initialize_protocol_v0 on devnet
├── tests/intent_vault.ts    # Lifecycle, SDK builder parity, events, keeper scan filter
├── tests/security.ts        # Adversarial suite incl. asset id validation errors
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

# 4. Run Rust unit tests and the localnet suite (20 tests). Anchor.toml sets [test] upgradeable = true
#    so the provider wallet is the program's upgrade authority, which initialize_protocol_v0 requires.
cargo test -p intent_vault
anchor test --skip-build

# 5. Test live CoinGecko Attester & MCP Agent CLIs
set -a && source .env && set +a
npx tsx packages/attester/src/cli.ts sol:DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263
npx tsx packages/attester/src/cli.ts cg:nvidia-xstock
npx tsx packages/mcp-agent/src/cli.ts "If NVDAx drops below \$160, spend up to 300 USDC on this PSA 10 Charizard slab"

# 6. Keeper: step every Armed intent (needs SOLANA_RPC_URL, KEEPER_/ATTESTER_KEYPAIR_PATH)
npx tsx packages/keeper/src/cli.ts scan

# 7. Devnet: deploy, then initialize the protocol config
# Devnet only accepts sBPF v3 programs; needs Agave CLI 2.3+
(cd programs/intent_vault && cargo build-sbf --tools-version v1.57 --arch v3)
solana program deploy target/deploy/intent_vault.so --program-id 7zhLiCJDxkFLab2X4sRovEBRhDMnSMU5EYG81aD6e1UQ -u devnet
npx tsx scripts/devnet-init.ts   # AUTHORITY_KEYPAIR_PATH must be the upgrade authority

# 8. Start the Next.js demo web app (http://localhost:3030)
set -a && source .env && set +a
pnpm --filter @basement-protocol/web dev
```

## MCP Server

`packages/mcp-agent` runs as an MCP server over stdio. It never holds a key: tools that change state return an unsigned transaction for the agent's own wallet to sign.

Tools: `coingecko_quote`, `validate_asset_id`, `prepare_create_intent`, `get_intent`, `list_intents`, `prepare_revoke_intent`.

```bash
claude mcp add basement-intents -- node packages/mcp-agent/bin/basement-intent-mcp.cjs
```

Needs `SOLANA_RPC_URL`, `SOLANA_CLUSTER`, `COINGECKO_API_KEY` and the IDL from `anchor build` (or `INTENT_VAULT_IDL_PATH`). Docs: `apps/docs` → Developers → MCP agent.

## Known Limitations

Unaudited: needs a professional security audit before mainnet. Not fixed in V0: fees are read at execute time (the authority can raise them within the 1% + 0.5% caps for existing intents); the authority cannot be rotated and should be a multisig; attestations are not bound to a cluster, so use a separate attester key per cluster and never the deploy wallet; a keeper can still withhold miss ticks (the real fix is a signed sequence number in a future attestation version); the trigger is not re-checked at execute (the last confirmation can be up to `max_attestation_age_secs` old); a freeze authority on the escrow mint can lock escrowed funds. Details: `apps/docs` → Safety model.

## Built From 1 Dec 2026 Onwards

This entire repository — the `intent_vault` Anchor program, Ed25519 CoinGecko attestation format, TypeScript SDK, live CoinGecko Attester, MCP Agent grounding engine, permissionless Keeper, Next.js demo UI, and test suite — was built from scratch starting **1 Dec 2026** as an independent open-source protocol.

## Attribution

Market prices, historical charts, DEX pool liquidity, and Solana token security data are powered by [CoinGecko API](https://www.coingecko.com/en/api).
