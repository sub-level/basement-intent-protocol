#!/usr/bin/env sh
# Downloads the Squads v4 program and its ProgramConfig account from devnet for the smart-wallet
# tests. Not committed: they are Squads' artifacts, and fetching keeps us on what devnet runs.
set -eu
cd "$(dirname "$0")/.."
mkdir -p tests/fixtures
SQUADS=SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf
CONFIG=$(node -e "const m=require('@sqds/multisig');console.log(m.getProgramConfigPda({})[0].toBase58())")
[ -f tests/fixtures/squads_multisig_v4.so ] || solana program dump "$SQUADS" tests/fixtures/squads_multisig_v4.so -u devnet
[ -f tests/fixtures/squads_program_config.json ] || solana account "$CONFIG" --output json -o tests/fixtures/squads_program_config.json -u devnet
echo "fixtures ready"
