# Standards: TypeScript (`packages/**`, `tests/**`, `apps/**`)

## Anchor Clients
- Use `.accounts()` and pass only accounts Anchor cannot resolve automatically. Use `.accountsPartial()` only when explicitly overriding a resolvable account. Never use `.accountsStrict()`.
- Read instruction and field names directly from the generated IDL types — never hand-decode accounts.

## Amounts & Units
- Hold all token amounts and fixed-point prices (`price_e8`, `liquidity_usd_e2`) as `BN` or `bigint`. Never call `.toNumber()` on a token amount.
- Always fetch or pass real mint decimals.

## Oracle & API Hygiene
- Every cache has an explicit TTL. Nothing is cached for process lifetime.
- Never commit API keys or private keys; read from `process.env` and fail fast on startup if missing.
- Always display CoinGecko attribution wherever CoinGecko data is rendered.

## Tests
- Assert exact token balances, exact account state fields, and exact Anchor error codes (`IntentError::ZeroPrice`, etc.).
- Every guardrail must have a negative test proving the Solana program rejects the bad input onchain.
