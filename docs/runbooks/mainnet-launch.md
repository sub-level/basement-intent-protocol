# Runbook: launch intent_vault on mainnet-beta

> **UNAUDITED.** `intent_vault` has had internal reviews, not a professional security audit. Launch
> with small amounts only (Basement caps a Buy-when order at $500 and uses keep-in-wallet orders
> only), keep the kill switches below at hand, and get an audit before raising limits.

Mainnet program id: **`Ec4DivaDiwGGTtnvkivTVswknNaGuuGC7dnhturQYrWZ`**
Program keypair (kept out of git): **`~/.config/basement/intent_vault-mainnet-program.json`**
(on the founder's laptop, mode 600). Back it up offline until step 5 is done; after the deploy it
has no power (the upgrade authority controls the program), but it is the only way to deploy to this
address the first time.

Every step names who signs, what it costs, and what to check before going on. Stop at the first
surprise. The whole procedure was rehearsed on devnet with a throwaway program id on 2026-12-13:
`docs/runbooks/mainnet-launch-rehearsal-2026-12-13.md` has every signature and the SOL each step
actually cost.

Commands run from the repo root. `-u mainnet-beta` on every `solana` command is deliberate: never
rely on the CLI's configured default cluster. Replace `$RPC` with a paid mainnet RPC (Helius,
Triton, QuickNode); the public endpoint rate-limits deploys.

## 0. Prerequisites

- Agave CLI 2.3 or later (`solana --version`; rehearsed with 4.4.2) and `cargo-build-sbf` with
  platform-tools v1.57.
- **sBPF v3 only.** Mainnet, like devnet, refuses to deploy sBPF v0/v1/v2 programs: SIMD-0500
  ("Disable deployment of SBPF v0, v1 and v2 programs") is active on mainnet since epoch 1111.
  Check before building:
  `solana feature status -u mainnet-beta | grep SIMD-0500` must say `active`. The build script
  always builds `--arch v3`.
- Node 20+, `pnpm install` done.
- The commit to deploy has passed `cargo test -p intent_vault`, clippy, fmt and `anchor test`.
- Squads: <https://app.squads.so> (Squads v4, program `SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf`,
  same id on mainnet and devnet).

## 1. Keys (the founder generates them; never in git, never in chat)

Mainnet uses **separate keys for every role**. Devnet used one key (`HgvbSF8b...`) for authority,
treasury, keeper and faucet; none of that carries over. There is **no faucet on mainnet**.

| Role | File / place | Holds | Signs |
|---|---|---|---|
| Deployer = initial upgrade + protocol authority (D) | `~/.config/basement/mainnet/deployer.json`, founder laptop | 3.2 SOL during the launch, then emptied | deploy, `init`, `propose-authority`, `set-upgrade-authority` |
| Squads members M1, M2, M3 | each on its own device / person (e.g. founder phone wallet, founder Ledger, a second person) | ~0.02 SOL each for fees | multisig approvals |
| Squads vault (V) | PDA of the multisig, no key | nothing | after step 8: every protocol config change and every upgrade |
| Attester (A) | generated on the laptop, secret goes ONLY to Fly (`INTENTS_MAINNET_ATTESTER_SECRET`), then the local file is moved offline | 0 SOL, never funded | price readings (off-chain Ed25519) |
| Keeper fee payer (K) | Fly secret `INTENTS_MAINNET_KEEPER_SECRET` | 0.1-0.25 SOL, topped up | `record_tick_v1`, executes, expiries; receives the 0.10% keeper fee |
| Treasury owner (T) | a Ledger address, or a second Squads vault (index 1) | receives executed orders' USDC and the 0.25% protocol fee | moving USDC out of the treasury |

```bash
mkdir -p ~/.config/basement/mainnet && chmod 700 ~/.config/basement/mainnet
solana-keygen new -o ~/.config/basement/mainnet/deployer.json
solana-keygen new -o ~/.config/basement/mainnet/attester.json
solana-keygen new -o ~/.config/basement/mainnet/keeper.json
chmod 600 ~/.config/basement/mainnet/*.json
for k in deployer attester keeper; do echo "$k $(solana-keygen pubkey ~/.config/basement/mainnet/$k.json)"; done
```

Rules the init script enforces: authority, attester, treasury owner and keeper are four different
keys, and the attester is not the upgrade authority. The program itself refuses an attester equal
to the authority (`AttesterIsAuthority`).

## 2. SOL budget

Measured on the rehearsal build (`intent_vault.so` = 595,352 bytes) with today's rent
(`solana rent 595397 -u mainnet-beta` = 1.533476875 SOL; ProgramData is the .so plus 45 bytes of
header). Rent is refundable when an account is closed; fees are not.

Measured in the devnet rehearsal (same rent as mainnet today):

| Step | Payer | Stays locked (rent) | Temporary | Fees paid (rehearsal) |
|---|---|---|---|---|
| 5. Deploy: ProgramData (595,397 B) | D | 1.533476875 SOL | | |
| 5. Deploy: Program account (36 B) | D | 0.0004223 SOL | | |
| 5. Deploy: buffer | D | | none extra: the loader moves the buffer's lamports into ProgramData | 0.0032 SOL (~600 writes at 5,000 lamports + priority fee) |
| 6. `init` (ProtocolConfigV0 + pause, one tx) | D | | | 0.00064 SOL incl. config rent |
| 7. Squads multisig (Squads' mainnet creation fee is 0 today, read from chain) | M1 | ~0.0009 SOL | | 0.00001 SOL |
| 8. `propose-authority` (PendingAuthorityV0 rent, refunded to D on accept) | D | | ~0.0013 SOL | 0.000005 SOL |
| 8, 10. Squads vault tx + proposal per action (reclaimable in the Squads app) | M1 | ~0.0022 SOL each | | 0.00002 SOL |
| 8, 10. approve / execute | M2 / any member | | | 0.000005 SOL each |
| 9. `set-upgrade-authority` | D | | | 0.000005 SOL |
| 9. Optional proof the old key cannot upgrade (buffer, closed right after) | D | | 1.5335 SOL | 0.0032 SOL (the refused upgrade fails in simulation and costs nothing) |
| 11. Keeper float | K | | | ~0.00001-0.00002 SOL per reading; a fire may open payee token accounts once (0.002 SOL each) |

**Fund:** D with **3.2 SOL** (1.537 SOL for the deploy, 1.54 SOL returned after the optional proof
in step 9, the rest is headroom for priority fees; without the step 9 proof 1.6 SOL is enough).
After step 9 about 1.65 SOL is left on D: sweep it to cold storage. M1 with 0.05 SOL, M2 and M3
with 0.02 SOL each. K with 0.25 SOL (a 30 s keeper with a few open orders spends well under 0.01 SOL
a day; alert below 0.05). Total to buy: **about 3.6 SOL**; about 1.54 SOL stays locked in the
program while it exists.

Re-measure before the real deploy (the numbers move with the code and with rent):

```bash
ls -l target/deploy/intent_vault-mainnet.so
solana rent $(( $(wc -c < target/deploy/intent_vault-mainnet.so) + 45 )) -u mainnet-beta
```

## 3. Build

```bash
scripts/build-program.sh mainnet
```

Builds with `--features mainnet` (the mainnet `declare_id!`), `--arch v3`, writes
`target/deploy/intent_vault-mainnet.so` + `.sha256` and `target/idl/intent_vault-mainnet.json`, and
fails if the mainnet program id is not inside the .so. The IDL is rewritten to the mainnet id
everywhere it appears (the top-level `address` AND the `program` account of
`initialize_protocol_v0`); with the devnet id left in, `init` fails `InvalidProgramId` (the
rehearsal hit exactly this). The 2026-12-13 mainnet build's sha256 is
`af7a339e425b415cfdfaa6bc0b05ebaa6a0b9c6a1ac53fdf02e62a1054a79dd9` (595,352 bytes); rebuild and
compare, the build is reproducible on the same toolchain. Record the sha256. Never deploy
`target/deploy/intent_vault.so` directly: that name is whatever was built last (devnet by default).

Check the program id the keypair holds is the one the build expects:

```bash
solana-keygen pubkey ~/.config/basement/intent_vault-mainnet-program.json
# Ec4DivaDiwGGTtnvkivTVswknNaGuuGC7dnhturQYrWZ
```

## 4. Fund the deployer

Send 3.2 SOL to D from an exchange or the founder's wallet. Check:

```bash
solana balance -u mainnet-beta ~/.config/basement/mainnet/deployer.json
```

## 5. Deploy (D signs)

```bash
solana program deploy target/deploy/intent_vault-mainnet.so \
  --program-id ~/.config/basement/intent_vault-mainnet-program.json \
  --keypair ~/.config/basement/mainnet/deployer.json \
  --upgrade-authority ~/.config/basement/mainnet/deployer.json \
  --with-compute-unit-price 50000 --max-sign-attempts 100 --use-rpc \
  -u $RPC
```

`--use-rpc` sends every write through `$RPC`: only use it with a paid RPC. On a public endpoint
the ~600 writes hit `429 Too Many Requests` (the rehearsal did, on public devnet); leave it off
there and the CLI sends to the leaders directly.

If it stops halfway, the buffer keeps the SOL. Resume with the same buffer (the rehearsal did
this; only the buffer AUTHORITY signs writes, so the buffer's seed phrase is not needed):

```bash
solana program deploy target/deploy/intent_vault-mainnet.so --buffer <buffer> \
  --program-id ~/.config/basement/intent_vault-mainnet-program.json \
  --keypair ~/.config/basement/mainnet/deployer.json \
  --upgrade-authority ~/.config/basement/mainnet/deployer.json \
  --with-compute-unit-price 50000 --max-sign-attempts 100 -u $RPC
```

Or give up on it and get the SOL back:

```bash
solana program show --buffers -u $RPC --keypair ~/.config/basement/mainnet/deployer.json
solana program close <buffer> -u $RPC --keypair ~/.config/basement/mainnet/deployer.json
```

Verify:

```bash
solana program show Ec4DivaDiwGGTtnvkivTVswknNaGuuGC7dnhturQYrWZ -u $RPC
# Authority: the deployer pubkey; Data Length: 595352 (the .so size)
solana program dump Ec4DivaDiwGGTtnvkivTVswknNaGuuGC7dnhturQYrWZ /tmp/mainnet-onchain.so -u $RPC
head -c $(wc -c < target/deploy/intent_vault-mainnet.so) /tmp/mainnet-onchain.so | shasum -a 256
cat target/deploy/intent_vault-mainnet.so.sha256   # the two hashes must match
```

## 6. Initialize, paused (D signs)

```bash
export SOLANA_RPC_URL=$RPC
export INTENT_VAULT_PROGRAM_ID=Ec4DivaDiwGGTtnvkivTVswknNaGuuGC7dnhturQYrWZ
export INTENT_VAULT_IDL_PATH=target/idl/intent_vault-mainnet.json
export AUTHORITY_KEYPAIR_PATH=~/.config/basement/mainnet/deployer.json
export ATTESTER_PUBKEY=$(solana-keygen pubkey ~/.config/basement/mainnet/attester.json)
export KEEPER_PUBKEY=$(solana-keygen pubkey ~/.config/basement/mainnet/keeper.json)
export PROTOCOL_TREASURY_OWNER=<treasury owner pubkey (Ledger address or Squads vault index 1)>
npx tsx scripts/mainnet-init.ts init
```

The script refuses unless the RPC's genesis hash is mainnet-beta
(`5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d`), the IDL's address is the program id, and the four
role keys differ. It sends `initialize_protocol_v0` (fees 25 bps protocol + 10 bps keeper, max
attestation age 30 s) and `update_protocol_v0 { paused: true }` **in one transaction**, so the
protocol is never live before the multisig holds it. Expect `status: initialized_paused`.

The program has no per-mode switches: both funding modes exist on-chain. Basement's API only ever
builds keep-in-wallet (delegated) orders; nothing else needs enabling.

Check: `npx tsx scripts/mainnet-init.ts show` prints the authority (D), attester (A), treasury (T),
fees 25/10, max age 30, `paused: true`.

## 7. Create the Squads multisig (M1 creates; members on separate devices)

Preferred: the Squads app (<https://app.squads.so>, connect M1): create a multisig with members M1,
M2, M3 and **threshold 2**, no time lock for now. Copy the **multisig address** and the **vault
address** (vault index 0; the app shows it as the "Squad vault").

CLI alternative (what the rehearsal used):

```bash
MEMBER_KEYPAIR_PATH=<M1 keypair> npx tsx scripts/mainnet-init.ts squads-create \
  --members <M1>,<M2>,<M3> --threshold 2
```

It prints `multisig` and `vault`. Check in the Squads app that the members and threshold are right.

## 8. Move the protocol authority to the vault (two steps)

1. D proposes:

   ```bash
   npx tsx scripts/mainnet-init.ts propose-authority --to <VAULT>
   ```

   It refuses a wallet key or the multisig account (the target must be the vault PDA). `show` now
   lists `pendingAuthority: <VAULT>`.

2. The vault accepts (`accept_authority_v0` must be signed by the new authority, so it runs as a
   Squads vault transaction). M1 creates it and approves:

   ```bash
   MEMBER_KEYPAIR_PATH=<M1 keypair> npx tsx scripts/mainnet-init.ts squads-propose-accept --multisig <MULTISIG>
   ```

   It prints `transactionIndex`. The proposal shows up in the Squads app under Transactions.

3. A second member approves (Squads app, or CLI):

   ```bash
   MEMBER_KEYPAIR_PATH=<M2 keypair> npx tsx scripts/mainnet-init.ts squads-approve --multisig <MULTISIG> --index <n>
   ```

4. Any member executes (Squads app "Execute", or CLI `squads-execute --multisig <MULTISIG> --index <n>`).

Check: `show` prints `authority: <VAULT>` and `pendingAuthority: null`.

## 9. Move the upgrade authority to the vault (D signs, one time)

**Do this only after step 8 has finished.** A wrong address here (the multisig account instead of
its vault, a typo, another multisig's vault) can never sign an upgrade again: the program becomes
un-upgradeable for good. So the address is never typed. Do NOT use
`solana program set-upgrade-authority --skip-new-upgrade-authority-signer-check` by hand.

```bash
npx tsx scripts/mainnet-init.ts set-upgrade-authority --multisig <MULTISIG>
```

The command (env as in step 6; `AUTHORITY_KEYPAIR_PATH` = D):

1. reads ProtocolConfigV0 and refuses while an authority transfer is still pending;
2. checks `<MULTISIG>` exists, is owned by Squads v4 and decodes as a multisig, derives its
   vault (index 0), refuses if that vault is the multisig address itself, and refuses unless the
   vault IS the protocol authority, i.e. the vault that already signed `accept_authority_v0` in
   step 8;
3. refuses unless the current upgrade authority is D;
4. prints the program id, ProgramData, multisig, vault, current and new upgrade authority;
5. asks you to type the vault's last 8 characters (non-interactive:
   `--yes-i-checked <full vault address>`); anything else sends nothing;
6. sends the loader's `SetAuthority` instruction, re-reads ProgramData, and prints the signature
   only once the upgrade authority reads back as the vault. Running it again prints
   `upgrade_authority_already_vault`.

Check independently:

```bash
solana program show Ec4DivaDiwGGTtnvkivTVswknNaGuuGC7dnhturQYrWZ -u $RPC   # Authority: <VAULT>
```

The rehearsal ran it with every refusal (vault passed as `--multisig`, another real multisig, a
wrong `--yes-i-checked`, a wrong typed confirmation, before step 8, while the transfer was
pending) before the real transfer: see the rehearsal record.

Prove the old key no longer can upgrade. The upgrade itself costs nothing (it fails in
simulation: `Incorrect upgrade authority provided`), but it needs a written buffer, which locks
1.53 SOL until you close it right after:

```bash
solana program write-buffer target/deploy/intent_vault-mainnet.so --keypair ~/.config/basement/mainnet/deployer.json -u $RPC   # prints <buffer>
solana program upgrade <buffer> Ec4DivaDiwGGTtnvkivTVswknNaGuuGC7dnhturQYrWZ \
  --upgrade-authority ~/.config/basement/mainnet/deployer.json --keypair ~/.config/basement/mainnet/deployer.json -u $RPC   # must FAIL
solana program close <buffer> --keypair ~/.config/basement/mainnet/deployer.json -u $RPC   # 1.53 SOL back
```

(Skip this proof on mainnet if D's balance is short: it needs the 1.53 SOL buffer rent
temporarily. `solana program show` naming the vault is the authoritative check.)

Then sweep what is left on D to cold storage: D holds no power any more.

## 10. Unpause through the vault (M1 proposes, M2 approves, anyone executes)

This is also the proof that the vault really controls the protocol.

```bash
MEMBER_KEYPAIR_PATH=<M1 keypair> npx tsx scripts/mainnet-init.ts squads-propose-pause --multisig <MULTISIG> --paused false
MEMBER_KEYPAIR_PATH=<M2 keypair> npx tsx scripts/mainnet-init.ts squads-approve --multisig <MULTISIG> --index <n>
MEMBER_KEYPAIR_PATH=<M1 keypair> npx tsx scripts/mainnet-init.ts squads-execute --multisig <MULTISIG> --index <n>
npx tsx scripts/mainnet-init.ts show   # paused: false, authority: <VAULT>
```

## 11. Keeper and the Basement API (in this order)

The API flag `market.buy_when` is shared with the devnet beta and may already be ON in
production. Setting the mainnet secrets restarts the API on mainnet, so whatever the flag says at
that moment goes live. Hence the order:

1. **Close the gate first.** Before ANY `INTENTS_MAINNET_*` secret or `INTENTS_CLUSTER=mainnet`
   is set: either turn `market.buy_when` OFF (admin), or set `MARKET_BUY_WHEN_PROFILES` to the
   founder's profile UUID only. Check `GET /market/buy-config` from a second, non-founder account
   shows no `buy_when`.
2. Fund K with 0.25 SOL. K's USDC token account is opened by the keeper on the first fire.
3. Set the Fly secrets for the API (`flyctl secrets set ... -a basement-api`; the founder does this):

   | Name | Value |
   |---|---|
   | `INTENTS_CLUSTER` | `mainnet` |
   | `INTENTS_MAINNET_RPC_URL` | the paid mainnet RPC URL (the API checks its genesis hash) |
   | `INTENTS_MAINNET_PROGRAM_ID` | `Ec4DivaDiwGGTtnvkivTVswknNaGuuGC7dnhturQYrWZ` |
   | `INTENTS_MAINNET_ATTESTER_SECRET` | A's secret (JSON byte array or base58); must equal the on-chain `attester` |
   | `INTENTS_MAINNET_KEEPER_SECRET` | K's secret; pays every keeper transaction |

   The USDC mint is fixed in the API: `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` (6 decimals,
   SPL Token). After setting the attester secret on Fly, move `attester.json` off the laptop (offline
   backup only).
4. **One test order, founder only** (flag on with the pilot list holding only the founder's UUID).
   The server requires max spend >= the slab's listed price, so a $1 order only works on a slab
   listed at $1 or less. Pick the cheapest slab, set a target far from the current price so it
   can never fire, sign, check it in the app and on the explorer (keep-in-wallet: the USDC stays
   in the wallet, the spender PDA is approved for that amount), then cancel it and check the
   approval is back to 0. It costs only network fees; the rent comes back on cancel.
5. **Then open it:** unset `MARKET_BUY_WHEN_PROFILES` and turn `market.buy_when` ON (the
   geofence still applies). Follow the API's go-live checklist for the rest.

## Emergency: pause, kill switches, rollback

- **Instant stop (seconds, one person): turn `market.buy_when` OFF** (admin). The keeper stops
  signing and the app hides Buy when. This is the first thing to do in any incident: the protocol
  pause below needs two Squads signatures. Orders stay Armed on-chain; owners can still cancel,
  and the USDC never left their wallets (keep-in-wallet orders).
- **Protocol pause (2 of 3 signatures):** `squads-propose-pause --paused true`, approve, execute.
  Owners can still revoke and expired orders can still be closed while paused.
- **Bad attester key:** pause first, then rotate (`propose_attester_v0` through the vault, then
  `apply_attester_v0` after one hour; see `docs/runbooks/devnet-upgrade.md`, "Rotating the attester
  key later", with the vault as the authority).
- **Upgrade:** build, `solana program write-buffer`, `solana program set-buffer-authority <buffer>
  --new-buffer-authority <VAULT>`, then an upgrade proposal in the Squads app (Developers ->
  Programs) that two members approve. Pause before upgrading if the account layout changed.
- **Rollback of a bad upgrade:** the same path with the previous build (keep every deployed .so and
  its sha256).
- **Abandon the launch before step 8:** D still holds everything; `update_protocol_v0 paused=true`
  and, if wanted, `solana program close Ec4D... --bypass-warning` returns the 1.53 SOL (the
  address can then never be reused).
