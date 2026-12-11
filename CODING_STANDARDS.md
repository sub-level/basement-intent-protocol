# Coding Standards

Adapted from battle-tested Solana program library standards (Helium Program Library) and upgraded for Anchor 0.30+, Token-2022, and oracle-gated AI agent execution.

Read the area file for each area a diff touches:
- `programs/**` -> `docs/standards/programs.md`
- `packages/**`, `tests/**`, `apps/**` -> `docs/standards/typescript.md`

## Claims
Comments, READMEs, and PR bodies state only what the code enforces today. Write comments as the invariant the code keeps ("the keeper never pays user rent"), not as a story of a past edit.

## Tests
- Derive expected values from the spec or an independent formula — never by running the code under test.
- Test the production path end-to-end. Never copy production logic into a test double.
- Assert exact values: exact token balances, exact account fields, exact Anchor error variants. Only use `>` / `<` for non-deterministic timestamps and document why.
- After every instruction, fetch the resulting accounts and assert their stored state.

## Failure
Fail closed and loud. Every expected rejection returns a named error. An unset env var fails at startup — never fall back to mainnet constants or dummy keys.

## Names
Name accounts and fields by their exact role: `escrow_mint`, not `mint`; `destination_token_account`, not `dest`. Keep one name for one concept across Rust, TS, and env vars.

## Constants
Every fee, bps, or time constant documents its units and rationale in a comment (e.g., `MAX_FEE_BPS = 100 // 1.00% hard protocol ceiling`).
