# Basement Intent Protocol — Agent & Contributor Instructions

Read `CODING_STANDARDS.md` before reviewing or merging code, plus the area standard for every file you touch:
- `programs/**` -> `docs/standards/programs.md`
- `packages/**`, `tests/**`, `apps/**` -> `docs/standards/typescript.md`

## Core Invariants
1. **Fail closed and loud.** Never swallow oracle, signature, or arithmetic errors.
2. **Never commit real keys.** Only `.env.example` belongs in git.
3. **Token-2022 first.** Use `anchor_spl::token_interface` and `transfer_checked` for all token moves.
4. **Domain-separated oracle bindings.** Every Ed25519 attestation (V1, 157 bytes) is bound to `program_id` + `intent_pubkey` + `asset_id_hash` + `timestamp` + `sequence` + `source_updated_at`, and checked monotonically against `last_attestation_ts` and `last_sequence`. The attester consumes one sequence per signed reading per intent and never reuses one.
5. **Exact test assertions.** Assert exact amounts, exact account states, and exact named error codes — never lazy `> 0` checks.
6. **Layouts only grow into reserved space.** Never reorder or resize existing account fields; new fields come out of `_reserved`. Error codes are only appended.
