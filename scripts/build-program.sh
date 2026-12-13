#!/usr/bin/env bash
# Builds intent_vault for one cluster and checks the program id baked into the .so.
#
#   scripts/build-program.sh devnet                     # default declare_id! (devnet)
#   scripts/build-program.sh mainnet                    # --features mainnet (mainnet declare_id!)
#   scripts/build-program.sh mainnet --program-id <ID>  # REHEARSAL ONLY: the mainnet build with
#                                                       # only the id swapped (devnet rehearsal)
#
# Both clusters only accept sBPF v3 deployments (SIMD-0500), so both builds use --arch v3.
# Output: target/deploy/intent_vault-<cluster>.so (+ .sha256) and target/idl/intent_vault-<cluster>.json.
# The IDL differs between clusters only in the program id, so the cluster IDL is the built IDL with
# every occurrence of the devnet id rewritten (anchor 0.30.1's `idl build` takes no cargo features).
set -euo pipefail

cd "$(dirname "$0")/.."
CLUSTER="${1:-}"
OVERRIDE_ID=""
if [[ "${2:-}" == "--program-id" ]]; then OVERRIDE_ID="${3:?--program-id needs a pubkey}"; fi

LIB=programs/intent_vault/src/lib.rs
# One build at a time: builds share target/deploy/intent_vault.so and the rehearsal patches lib.rs.
mkdir -p target
if ! mkdir target/.build-program.lock 2>/dev/null; then
  echo "another scripts/build-program.sh is running (remove target/.build-program.lock if not)" >&2
  exit 1
fi
trap 'rmdir target/.build-program.lock' EXIT
DEVNET_ID=7zhLiCJDxkFLab2X4sRovEBRhDMnSMU5EYG81aD6e1UQ
MAINNET_ID=Ec4DivaDiwGGTtnvkivTVswknNaGuuGC7dnhturQYrWZ

case "$CLUSTER" in
  devnet) FEATURES=(); EXPECTED_ID=$DEVNET_ID ;;
  mainnet) FEATURES=(--features mainnet); EXPECTED_ID=$MAINNET_ID ;;
  *) echo "usage: $0 devnet|mainnet [--program-id <pubkey>]" >&2; exit 2 ;;
esac

if [[ -n "$OVERRIDE_ID" ]]; then
  [[ "$CLUSTER" == mainnet ]] || { echo "--program-id is only for rehearsing the mainnet build" >&2; exit 2; }
  echo "REHEARSAL BUILD: mainnet feature path with program id $OVERRIDE_ID (lib.rs is restored after)" >&2
  cp "$LIB" "$LIB.orig"
  trap 'mv "$LIB.orig" "$LIB"; rmdir target/.build-program.lock' EXIT
  sed -i '' "s/declare_id!(\"$MAINNET_ID\")/declare_id!(\"$OVERRIDE_ID\")/" "$LIB"
  grep -q "declare_id!(\"$OVERRIDE_ID\")" "$LIB" || { echo "could not patch the mainnet declare_id" >&2; exit 1; }
  EXPECTED_ID=$OVERRIDE_ID
  CLUSTER=rehearsal
fi

(cd programs/intent_vault && cargo build-sbf --tools-version v1.57 --arch v3 ${FEATURES[@]+"${FEATURES[@]}"})

# The IDL (same for every cluster except the address).
mkdir -p target/idl target/types
RUSTUP_TOOLCHAIN=nightly-2025-02-03 anchor idl build -p intent_vault -o target/idl/intent_vault.json -t target/types/intent_vault.ts >/dev/null
# `anchor idl build` compiles the default (devnet) features, so the devnet id is in the IDL twice:
# the top-level `address` and the `program` account of initialize_protocol_v0 (an address
# constraint). Every occurrence must become the cluster's id, or Anchor clients pass the devnet id
# and the program refuses with InvalidProgramId (found in the 2026-12-13 rehearsal).
node -e '
  const fs = require("fs");
  const [cluster, id, devnetId] = process.argv.slice(1);
  const text = fs.readFileSync("target/idl/intent_vault.json", "utf8");
  const out = text.split(devnetId).join(id);
  const idl = JSON.parse(out);
  if (idl.address !== id || (id !== devnetId && out.includes(devnetId))) {
    console.error("IDL still names the devnet program id");
    process.exit(1);
  }
  fs.writeFileSync(`target/idl/intent_vault-${cluster}.json`, out);
' "$CLUSTER" "$EXPECTED_ID" "$DEVNET_ID"

SO=target/deploy/intent_vault-$CLUSTER.so
cp target/deploy/intent_vault.so "$SO"

# The program id is compiled into the .so as 32 raw bytes: it must be there.
node -e '
  const fs = require("fs");
  const { PublicKey } = require("@solana/web3.js");
  const [so, id] = process.argv.slice(1);
  if (!fs.readFileSync(so).includes(new PublicKey(id).toBuffer())) {
    console.error(`program id ${id} not found in ${so}`);
    process.exit(1);
  }
' "$SO" "$EXPECTED_ID"

shasum -a 256 "$SO" | tee "$SO.sha256"
echo "cluster=$CLUSTER program_id=$EXPECTED_ID bytes=$(wc -c < "$SO" | tr -d ' ') so=$SO idl=target/idl/intent_vault-$CLUSTER.json"
