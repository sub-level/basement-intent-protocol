# Rehearsal of mainnet-launch.md on devnet, 2026-12-13

Every step of `docs/runbooks/mainnet-launch.md` was run on devnet with a fresh throwaway program id
and fresh throwaway keys (scratch files, never committed, devnet SOL only). `scripts/mainnet-init.ts`
ran with `--rehearse-on-devnet`, which only changes the expected genesis hash; every other line of
code is the mainnet path. Nothing was sent to mainnet.

## Setup

| Role | Pubkey |
|---|---|
| Program (throwaway id) | `H8fGh6VgPkKWf6NxEHdR1nzUaNSdwv22oA8Em6iQVP4C` |
| ProgramData | `2za6r9GAJJUmmfXBN4hJe5wQTQZmWhYAiRu7Li17SiyB` |
| ProtocolConfigV0 | `9XTT7XbpJWXGzhzUuKbkwXpM3kexPxZv4b8dmjaCayCQ` |
| Deployer D (initial upgrade + protocol authority) | `y5Lc8ro6CEqUCQSXrtnLDfhDSSCLzi13jdzG9U3Nf76` |
| Attester A | `PUr4mnB7jTX8Giof8YNxFPFiiV7iE3pvieRqBWpoJuU` |
| Treasury owner T | `8HHzVv9H5CoJEEMordJojYwtoNyDEudFx7buFEGKPnMS` |
| Keeper K | `7fgRokA5vXNBi6kw76e1xqB8GvRnzK4cMNTWkUwZRVrZ` |
| Squads members M1 / M2 / M3 | `EE6MPtYACQ3QEqbi86kS4Dxp4eu6jymjwT227shmnAkv` / `DgUkCcugkegf28Dk7uoUVbP2YYaL7QXaQa9Y8ZYDFmSq` / `FnXe13SrASvy28bq1EKNNbK8JegAWkoBAhvYeroku3gV` |
| Squads multisig (2 of 3) | `EkfTn26t8ddqw1c7N74QsG8yYpznLeZrgynifDaNeMv7` |
| Squads vault (index 0) | `DKDq65CttggkoUu3KmJcakChDT8FFiQimtQMB7GyH5He` |

Build: `scripts/build-program.sh mainnet --program-id H8fG...` (the mainnet feature path, id
swapped). 595,352 bytes, sha256 `367bb7e9ac8db24d625528a9c6578f9fa294998c0af202e813d5f85a5e75a862`.
The real mainnet build (`scripts/build-program.sh mainnet`) is 595,352 bytes, sha256
`af7a339e425b415cfdfaa6bc0b05ebaa6a0b9c6a1ac53fdf02e62a1054a79dd9`, reproduced twice. The two
builds differ only where the program id is compiled in.

## Steps and signatures

| Step | Signed by | Result | Signature(s) |
|---|---|---|---|
| 5 Deploy (first try, `--use-rpc` on public devnet) | D | 429 rate limit mid-write; buffer `YEQCCtaP...Avr3` kept its 1.53 SOL | none landed |
| 5 Deploy (resume with `--buffer`, no `--use-rpc`) | D | deployed; dump hash = build hash | `5bkNH1QPzAUd7YTGWCxtWRZqqhmXomYBSbUDa6sQugY3LVrkF86UgBRJ96NgMhjpCrT7tPyiH9JaWRq7sXTqsE3r` |
| 6 `init` refusals | | attester = keeper refused; mainnet mode against devnet refused by genesis hash | none |
| 6 `init` (first try) | D | **failed `InvalidProgramId`**: the IDL still named the devnet id on `initialize_protocol_v0.program` (fixed in `build-program.sh`) | none (simulation) |
| 6 `init` (initialize + pause, one tx) | D | `initialized_paused`, fees 25/10, max age 30 s | `2NA8xCcyuh1mcewmi5dCqDK8DS1mLE7A37xtjbci7f1fd3JakNCRvBetwdeYBBXAkucwSXWu3JqQR1FKmk82Mp1a` |
| 7 Squads create, 2 of 3 | M1 | creation fee 0 (also 0 on mainnet, read from chain) | `4XG7NjjV7cPMJtTcy96mbY58toEshh1zynJvMKu5ZgRjfyz9tWHss2gNPrMzQcp8wgyFsXkumd5pMpfNtQjBTTUM` |
| 8 `propose-authority` refusals | | the multisig account and a wallet key are refused as targets | none |
| 8 `propose-authority --to <vault>` | D | pending authority = vault | `Gy3yVFBUVros5eKWM9ev8DcU9PR51f7gaw8GGF5NYUnwHNTgPBuHgX52JHC2qVD4DKsqByVqqB9LNdtB9PBBwsf` |
| 8 `squads-propose-accept` (vault tx #1 + proposal + M1 approval) | M1 | 1 of 2 | `3vKKyXp9tYDZZUXxN6PSSbDgW8bqztpDuksw2cWXhf5ZTm8qn3VZdPEU655YcMhJtWevjVjaSuNku6z3Qkdo9Xkp`, `2vX3bncGhtA13FmkVsrcMRoR4wjxTpva9NYBRsz1yhP3f6zvGEog4NJMWDYeVvwYkiVnaiQgn6jPDCpNf4cVuPVX`, `2LR8WXE1cW7zCZH44iJ94GxaL7iS9x5XYCSxJpwqd2q5h2cuYn3asDsP6ZetYEXcrUgdSQzPFy1mKVF8tXJf7vWH` |
| 8 execute with 1 of 2 | M3 | refused: `Invalid proposal status` | none |
| 8 `squads-approve` #1 | M2 | 2 of 2 | `4GAX3yH1M9FX9oLasH2z3SH9g8wj1YgsbhPcbkq3sNnCErjHA2hnAWZHJBh2xtMAXEM6syw5eeaK9YFuxhNiLDKc` |
| 8 `squads-execute` #1 (`accept_authority_v0` signed by the vault) | M3 | `authority = vault`, no pending transfer | `PzxgNw99JUw4UNsaS67uYuFgau8XZRXvHhNN8TzeZ8tc9i1pz7GYcbRPVA9ghwRvKDFxobzNfM4UWTbtV9zRXgp` |
| 9 `solana program set-upgrade-authority` to the vault (hand-typed address; superseded by the scripted command, see "Rehearsal 2") | D | `solana program show`: Authority = vault | `2R9ew3gMDVXC7kAjz6zx2wLxbacET85quZMSqbhBeMUi6Qyq7DXcJVzcaLzqVGp8TuSgcN4tmt9rbJAs7vgiHN2d` |
| 9 upgrade with the old key | D | **refused**: `Incorrect upgrade authority provided` (in simulation, no fee) | none |
| 9 close the proof buffer `7sh1R2zT...NMTA` | D | 1.533456 SOL back | `R5UaVnZsVd6fDZCGvg3M1r3KzFTW93QC6yh7z5S3bRbdVn2jrj4VoMJzatqXYYMX13u5fUw2NxoTfPJziaLHSin` |
| 10 `squads-propose-pause --paused false` (vault tx #2) | M1 | 1 of 2 | `4gDL8Y39zmGxRe1Ey1o2f3RZNiRZM2oz81SZatDVXCXEZ2WAD38X9V4zmyW9V37n1c41TgxzrjHCQwU3pHewsCy2`, `2AnmpZNyPtkeCs2miYuge5fwauyb1zjSx6ickiQwvSLKwN8LV7ECTouCE5iux59beYdPCWzdYGZUKLXnjbWEBdcD`, `3fvAHUNqo3MSLe3x3KMmk7HcAtq9bz2PtZU31ZxLLZGF4tUab9axR3NZjSRCy1jDPSizPck5aekW5JzYn2wLxdWR` |
| 10 approve #2 | M2 | 2 of 2 | `4LWqkNR95oEYTpBNF7Po27ZuHKsvtQZDDzVRHqgU2EEwXKVPSCSzqyN5SUS7Ac3Bhuoqosd2Q9ZPgXrNcLT7U2Wz` |
| 10 execute #2 (`update_protocol_v0 { paused: false }` signed by the vault) | M1 | `paused: false`, authority and upgrade authority = vault | `FRoseUGaSxbpVURPRk3EWXkFauPVa1LkXHs35XYwT6DskyR3P3huujfzhimi81Ut5S9hvZqb5p5HeNLUDxjT1Zw` |

## Orders against the launched program

`scripts/devnet-e2e.ts` with `INTENT_VAULT_IDL_PATH=target/idl/intent_vault-rehearsal.json`, the
rehearsal keeper and attester, a fresh 6-decimal test mint
(`6iEH8JHMPtsmkAHNeAuvupsKRQmvyrnC2MkQ1mdb29ki`), `cg:bitcoin`, 2 USDC orders. **All checks passed.**

| Order | Result | Signatures |
|---|---|---|
| A escrow, fires | 2 consecutive sequences, executed in the tick tx; destination 1,993,000, treasury 5,000, keeper 2,000 base units; rent back | create `27TEvKiUMwmnRDms9AqCs7hM79AkdhxA6uDMjMcQJA112uJWfQ2Nyf8PZVTJbKbziK4PWH7mVCZsD3dq4V5KXmqa`, tick 1 `WtNtaBeWiMJBbi2QK93Qduok6DeHKesBW8Zfn2Hh81eyr2cPjFByRtJuGQYfukZo5xormfjcghtAktUGc9FSgxK`, tick 2 + execute `43GnNGKfKus2sTnJF9z6cLYjwSSwZksqcDEk5ACamiEyWaoJ4Gr7BjAEL7PfmuExzydQ9ZqCbiD4sMwfhLkxwK5X` |
| B escrow, revoked | full refund, accounts closed | create `3QWoZGsFVEFWB7J428gBFW62vkJ1j4DgRdabtvbawc6Yx75xn49spCt2bx7ixheq1aQhZs19wxv7tcnPWLCFKzmv`, revoke `24YqwwzkEXkm4ftvMnDHpjzta9sDPGAd2fXWiZjFUZ4ZW4oV8DHazrQs3EurWA3umpMu7abo9kr5Xu7KoY1ey7wX` |
| C keep-in-wallet (delegated), fires | USDC untouched at create, spender PDA approved for 2 USDC, fired from the wallet, approval used up | create `KTKZsfwv5Wj6ysMQqyKZFfrCDYrBvKJAnJpMtMTFj8KubHCT1nStdhzyA1r9nsTN7J7ZyuvTrkQfSdPnnLUVJ9b`, tick 1 `2MzccV3oThMCeQhmFK8GhnTuZYCsx8cdyS9nebS8GRCvLUm1vsHWDvFDyMXidVr3iWL5qjKgrbB1wcR6XnqfUFKi`, tick 2 + execute `67HTDWqhdvaexXMQfQfaHvsgtMtTyq6DuzJ4DUwYqJZz2nrvCciNWL9zfBJbXgW1TgJt3ydLYoaizTF3Vah7Huxe` |
| D keep-in-wallet, revoked | USDC unchanged, approval cleared to 0, intent closed | create `2fXxShuQjmUoZud6xPt5DfLSnm6pdHvzCaJVCSxDA1h36dc9LAQSA8UKHJUUQRY1dSpAGCUnGqxWHK4uPniySLTp`, revoke `2CkpBQ6iXBc2ije4U8X4DeQ4osYCyH9vtd22V8F9CoJJgqoFgVAB9nBc3y9De7vVg73KBJApzNPUEPpToSkdSBZK` |

## SOL actually spent

| Key | Start | After | Where it went |
|---|---|---|---|
| D | 3.6 | 2.059040516 | 1.533476875 ProgramData rent + 0.0004223 program account rent + ~0.0032 deploy fees + 0.00064 init + ~0.0032 proof-buffer write fees + small fees. The buffer did NOT need a second 1.53 SOL: the loader moves the buffer's lamports into ProgramData. |
| M1 | 0.1 | 0.094565525 | multisig rent + two vault transactions/proposals + fees |
| M2 | 0.02 | 0.01999 | two approvals |
| M3 | 0.02 | 0.019995 | one execute |

Leftover D SOL (2.05) was sent back to the devnet wallet
(`2p3bhNESDQH5GzMFatv6uT9zhSio8YqsWiV9es2jx8jYV4DdgieVAFpZHixhtP6WyVmpxh43VB7GgxxXBuAHXW8B`). The
rehearsal program stays deployed on devnet, controlled by the rehearsal vault, as a reference.

## What the rehearsal changed in the runbook

1. `scripts/build-program.sh` rewrites every occurrence of the devnet id in the IDL, not only
   `address`: `initialize_protocol_v0`'s `program` account carries the id as an address constraint,
   and with the devnet id left in, `init` fails `InvalidProgramId`.
2. `--use-rpc` only with a paid RPC; the public endpoint rate-limited the ~600 buffer writes.
   Resuming with `--buffer <address>` works and needs only the buffer authority.
3. The deploy needs about 1x the ProgramData rent, not 2x; the SOL table now uses measured numbers.
4. `solana program set-upgrade-authority` prints no signature. Moot now: step 9 is the scripted
   `mainnet-init.ts set-upgrade-authority`, which prints it (review follow-up, rehearsal 2).
5. The refused-upgrade proof fails in simulation (no fee) but needs a 1.53 SOL buffer until closed.

## Rehearsal 2: the scripted upgrade-authority transfer (review follow-up)

Step 9 is now `mainnet-init.ts set-upgrade-authority --multisig <MULTISIG>` (the vault is derived
and must already be the protocol authority; never typed). Re-run on a second fresh throwaway
program, same throwaway role keys, a new 2-of-3 multisig:

| | |
|---|---|
| Program | `9TT8nnGtnu1PHR4tY3E34mAQMksc9KUStt1VzdVLqWbE` (sha256 `d26a2ca5680da650391c419383cb6c519ebc6102f8a052ff1c37000bd021a798`) |
| ProgramData | `FDGn8oqm5yKiZKuNtCxKkaZrcxpGHFAwKYAohuPUiMnU` |
| Multisig / vault | `4frGRGL3esZmq4h9dkvGxtkgYxbb3C8dpsD7bXj7iTZJ` / `5NBq5XjMfMBpHXuTiCZWKtvyoSnLqQxsB2HwrN7dmqhd` |

| Step | Result | Signature |
|---|---|---|
| 5 deploy (TPU, no `--use-rpc`) | deployed | `4TueWGv8xYzjRGfGAdMJcfDA2Vyg5db284Yg3WWgrwgbpmk7yec2vDkmcrsSLK6kiSgF7zrC2hsv7dQwjJrakJcD` |
| 6 init (paused) | `initialized_paused` | `3Jr9thrpG91VjRVcw2NejrNiFVfydBwCHB2qTNjiyJKv352jchLGpHaCVtG5RSkS1Qm6ZgfP86zcUKSewUCh97Sg` |
| 7 Squads create 2 of 3 | | `4XCpDqF371WxWjg76c3FyDKMrW9Czi2dfQG47CFwWLotBVp8c4QLuvYVtJdpfZtvHTo3JXY2srMFqZK8xdUqzNuC` |
| 9 refusal R0, before step 8 | `Vault 5NBq... of multisig 4frG... is not the protocol authority (y5Lc...); wrong --multisig, or step 8 is not done` | none |
| 8 propose authority | | `jSDCK4LLtFhKnNPS63edZ3CoS6v2EjW11yaFKhvPzGTpwJ5WvUaVRepf98Ysc9at4EZ5LZhn81cxgen3NvHSXiy` |
| 9 refusal R1, transfer pending | `An authority transfer is still pending; finish step 8 (the Squads accept) first` | none |
| 8 vault tx #1 + proposal + M1 approval | 1 of 2 | `ixDs8jUtTAMpK3UE2H45hSNLt3fDGTvT3wnUexTciMWLRc8tRemWfZUgmaNPd9PRLRwp3cMVkjSnqALw5sTZMBK`, `bpczAZukErr8ZJPjeoXSHd8Se3LE7wgUrF3QX5WvT4AWNryHWVvDAoZvu1AQcXjHPkdCefJkU2LQC6D8RuQXep9`, `2JkfdECLcHyZGEaC75JWCQ5zkoV7UxGzwJ6dKNYuckyVvjEpar1NjcEPh3cme1snDYQAHt4fxNVRMGdTb9X2vTw5` |
| 8 M2 approves | 2 of 2 | `5FR4nvuJFEYQ84xN8SrCGyeDTv6GMj9MVCUc9HepjGPjttrLZuUeAXJFAdw3TN55KS2Q6d7oKxxYQro7Bj9fQc8A` |
| 8 M3 executes `accept_authority_v0` | authority = vault | `3rFuoomen73BBqHVqP4WeEwYWeaaufKGwF8V4farW2hwLwBUC5fbf2gqNyE4zap725v6ggD5QKTP12MjMc5BgCaJ` |
| 9 refusal R2, the vault passed as `--multisig` | `--multisig 5NBq... does not exist (a vault with no SOL looks like this: pass the MULTISIG account, not the vault)` (a funded vault is refused as not owned by Squads v4) | none |
| 9 refusal R3, another real Squads multisig (rehearsal 1's `EkfTn26t...`) | `Vault DKDq65Ct... of multisig EkfTn26t... is not the protocol authority (5NBq...)` | none |
| 9 refusal R4, `--yes-i-checked <multisig>` | `--yes-i-checked must be the full vault address 5NBq...; nothing sent` | none |
| 9 refusal R5, interactive, typed the multisig's last 8 | `Confirmation did not match; nothing sent`; upgrade authority still D | none |
| 9 `set-upgrade-authority --multisig 4frG...`, typed `rN7dmqhd` | printed the plan, sent `SetAuthority`, re-read ProgramData: authority = vault | `L8Mx9APH5eFFjyAhB6qtfLWF9JJktSYhCiWqpz65j2apq97N6kGcsC7ej6b5zSHF5ED8FYfh7Ds6iqGcB78sUKg` |
| 9 run again | `upgrade_authority_already_vault`; `solana program show`: Authority = `5NBq...` | none |

Leftover D SOL went back to the devnet wallet
(`5zmvSsDwUaZ3B7DjTHdttq7NG8rG9PpD9Vo7BPyR5vbnsJRM66aeA1itRh37TKd58AYY8ynnbyv15GJb6f1HQDWs`).

## Checks run on the same commit

- `cargo test -p intent_vault`: 17 passed (default features and `--features mainnet`).
- `cargo clippy --all-targets -- -D warnings` (both feature sets) and `cargo fmt --check`: clean.
- `anchor test --skip-build` (localnet, devnet-id build): 66 passing.
- sBPF: SIMD-0500 (no v0/v1/v2 deployments) is active on mainnet since epoch 1111 and on devnet
  since epoch 1224, so both builds are `--arch v3`.
