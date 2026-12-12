# Runbook: upgrade intent_vault on devnet

Program `7zhLiCJDxkFLab2X4sRovEBRhDMnSMU5EYG81aD6e1UQ`, ProgramData `5voNdrNzSFaRBXdnGanoZDHXBoYXviFQjyJCdvfVkDQr`.

Every step names what to check before going on. Stop at the first surprise.

## 0. Before you start

- Agave CLI 2.3 or later (`solana --version`). Devnet only accepts sBPF v3 programs.
- The commit to deploy has passed `cargo test`, clippy, fmt and the localnet suite.
- Every client that talks to the program is ready for the new interface (attester, keeper, SDK,
  MCP server, Basement API). If the attestation format or an instruction changed, the old clients
  stop working the moment the upgrade lands.
- A new price-signing (attester) key exists, stored outside git, and is never the deploy or
  authority wallet.
- The deploy wallet has at least 5 SOL on devnet (`solana balance -u devnet`).

## 1. Pause

`update_protocol_v0` with `paused = true`. Check the config account reads `paused: true`.
Owners can still revoke while paused.

## 2. Existing intents

List Armed intents (`list_intents` in the MCP server, or `getProgramAccounts` with status 0 at
offset 215). If the account layout changed, old intents may no longer deserialize after the
upgrade: ask owners to revoke first, or accept that devnet test funds stay locked.

## 3. Build

```bash
(cd programs/intent_vault && cargo build-sbf --tools-version v1.57 --arch v3)
shasum -a 256 target/deploy/intent_vault.so
ls -l target/deploy/intent_vault.so
```

Record the hash.

## 4. Make room

If the new `.so` is larger than the on-chain `Data Length` (`solana program show <id> -u devnet`),
extend first, by the difference plus about 10% headroom:

```bash
solana program extend 7zhLiCJDxkFLab2X4sRovEBRhDMnSMU5EYG81aD6e1UQ <extra_bytes> -u devnet
```

Extending costs rent that is not returned. Extend once, with headroom, not per attempt.

## 5. Write a buffer, then upgrade

```bash
solana program write-buffer target/deploy/intent_vault.so -u devnet   # prints the buffer address
solana program upgrade <buffer> 7zhLiCJDxkFLab2X4sRovEBRhDMnSMU5EYG81aD6e1UQ -u devnet
```

If either step fails, get the buffer's SOL back before retrying:

```bash
solana program show --buffers -u devnet
solana program close <buffer> -u devnet
```

Once the upgrade authority is a Squads vault, step 5 becomes: write the buffer, set its authority
to the vault (`solana program set-buffer-authority <buffer> --new-buffer-authority <vault>`), and
create an upgrade proposal in Squads that two members approve.

## 6. Check what is deployed

```bash
solana program show 7zhLiCJDxkFLab2X4sRovEBRhDMnSMU5EYG81aD6e1UQ -u devnet   # new slot
solana program dump 7zhLiCJDxkFLab2X4sRovEBRhDMnSMU5EYG81aD6e1UQ /tmp/onchain.so -u devnet
```

The dump is padded to the account size: compare the first `ls -l` bytes of it against the build
(`head -c <size> /tmp/onchain.so | shasum -a 256`). The hashes must match.

## 7. Point at the new attester (one-hour delay)

The attester only rotates through a time lock: `update_protocol_v0` no longer takes it.

1. `npx tsx scripts/devnet-init.ts --rotate-attester` with `ATTESTER_KEYPAIR_PATH` set to the new
   key. It sends `propose_attester_v0` and prints `status: attester_rotation_proposed` with the
   `eta` (proposal time + 3600 s). Check the `PendingAttesterV0` account holds the new key.
2. Wait until the eta. The protocol stays paused meanwhile; owners can still revoke, and expired
   intents can still be refunded. Running the script before the eta only prints `secondsLeft`.
3. Run the same command again after the eta. It sends `apply_attester_v0` (anyone may) and prints
   `status: attester_rotated`. Check the config's `attester` is the new key.
4. Deploy or restart the attester and keeper with that key. Check the keeper's startup log shows it
   matches the on-chain attester.

If the hour is not acceptable for this upgrade, do this step first, before step 1, so the delay
runs while you build and deploy. To change the proposed key, `cancel_attester_v0` and propose
again (the eta restarts).

## 8. One intent end to end, then unpause

Unpause, create a small intent with test USDC, watch two ticks land with consecutive sequences,
then revoke it (and, separately, one that fires). Check balances to the base unit.

## 9. Hand the upgrade authority to Squads (one time)

```bash
solana program set-upgrade-authority 7zhLiCJDxkFLab2X4sRovEBRhDMnSMU5EYG81aD6e1UQ \
  --new-upgrade-authority <squads_vault> --skip-new-upgrade-authority-signer-check -u devnet
```

Check `solana program show` lists the vault as `Authority`, then confirm a plain
`solana program upgrade` with the old key is refused.

## Rotating the attester key later

1. Create the new key; fund it if it also pays fees. Never the authority or deploy wallet (the
   program refuses the authority's key: `AttesterIsAuthority`).
2. Deploy the attester/keeper with the new key, not yet active.
3. Propose: `npx tsx scripts/devnet-init.ts --rotate-attester` (sends `propose_attester_v0`,
   prints the eta). Anyone watching sees `AttesterRotationProposedV0`.
4. Wait one hour (`ATTESTER_ROTATION_DELAY_SECS = 3600`). The old key keeps signing until the
   apply lands; readings signed by the new key fail `InvalidAttester` until then.
5. Apply: run the same command after the eta (sends `apply_attester_v0`). Switch the keeper to the
   new key right after; readings signed by the old key now fail `InvalidAttester`.
6. Restart, or flush any cached protocol config (Basement API caches it for 5 minutes).
7. The attester's per-intent sequence store must carry over: the new key starts from the same
   counters, never from zero. Only one process may use a store at a time (it holds
   `<store>.lock`); stop the old attester before starting the new one on the same file.

If the old key is compromised, pause first (`update_protocol_v0` with `paused = true` is
instant), then rotate; unpause after the apply.
