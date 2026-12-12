# Standards: On-Chain Programs (`programs/**`)

## Account Initialization
Always initialize new Anchor accounts with `set_inner(AccountV0 { .. })` listing every field explicitly. Never initialize field-by-field.

## Layout & Versioning
- Version account structs and instructions from day one (`ProtocolConfigV0`, `IntentV0`, `create_intent_v0`).
- Derive `InitSpace` and allocate exact space (`8 + IntentV0::INIT_SPACE`). Never guess byte sizes by hand.
- Add new enum variants and error codes at the end so existing accounts stay readable.

## Token-2022 & SPL Compatibility
- Always use `anchor_spl::token_interface::{Mint, TokenAccount, TokenInterface, transfer_checked}` instead of legacy `spl_token`.
- Never use unchecked `transfer` — always pass `mint` decimals to `transfer_checked`.

## Oracle & Signature Bindings
- Bind every Ed25519 oracle attestation to a domain separator, `program_id`, the exact `intent` pubkey, `asset_id_hash`, and `timestamp`. A signature valid for one intent or program must fail on any other.
- Store `last_attestation_ts` on the intent PDA and require strictly increasing timestamps (`require_gt!`) to prevent replay.
- Bind the attester's per-intent `sequence` and require it to strictly increase (`StaleSequence`); a hit counts toward a run only at `last_sequence + 1`, so a withheld signed reading restarts the run.
- Verify the Ed25519 precompile instruction via `sysvar::instructions` at the immediately preceding instruction index (or explicit index verified against `ed25519_program::ID`).
- Service wallets (keepers/attesters) never pay user rent; the user funds escrow rent and receives rent back on `revoke_intent_v0` or settlement.

## Arithmetic
- Multiply before dividing. Widen to `u128` before any multiplication that can overflow `u64`.
- Narrow with `try_into().map_err(|_| error!(IntentError::MathOverflow))?` — never `as`.
- Use `checked_*` everywhere. Never use `saturating_*` where overflow should fail closed.

## Errors, Logs & Compute
- Use typed Anchor macros (`require_eq!`, `require_keys_eq!`, `require_gt!`, `require_gte!`).
- Return named errors from `IntentError`. Never call `unwrap()` or `expect()` in program code.
- Program `msg!` logs must be constant strings — never format pubkeys or dynamic strings onchain.
- Put signers and payers first in every `#[derive(Accounts)]` struct.
- Use stored `bump` fields on PDAs; never recompute `find_program_address` onchain.
