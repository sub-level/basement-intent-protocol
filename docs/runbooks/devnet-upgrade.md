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

## 7. Point at the new attester

`update_protocol_v0` with the new attester key. Then deploy or restart the attester and keeper
with that key. Check the keeper's startup log shows it matches the on-chain attester.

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

1. Create the new key; fund it if it also pays fees.
2. Deploy the attester/keeper with the new key, not yet active.
3. `update_protocol_v0` with the new attester.
4. Restart, or flush any cached protocol config (Basement API caches it for 5 minutes).
5. The attester's per-intent sequence store must carry over: the new key starts from the same
   counters, never from zero.
