# Basement Intent Protocol — Agent & Contributor Instructions

Read `CODING_STANDARDS.md` before reviewing or merging code, plus the area standard for every file you touch:
- `programs/**` -> `docs/standards/programs.md`
- `packages/**`, `tests/**`, `apps/**` -> `docs/standards/typescript.md`

## Core Invariants
1. **Fail closed and loud.** Never swallow oracle, signature, or arithmetic errors.
2. **Never commit real keys.** Only `.env.example` belongs in git.
3. **Token-2022 first.** Use `anchor_spl::token_interface` and `transfer_checked` for all token moves.
4. **Domain-separated oracle bindings.** Every Ed25519 attestation is bound to `program_id` + `intent_pubkey` + `asset_id_hash` + `timestamp`, and checked monotonically against `last_attestation_ts`.
5. **Exact test assertions.** Assert exact amounts, exact account states, and exact named error codes — never lazy `> 0` checks.
