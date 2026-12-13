import { z } from "zod";

/**
 * Input shapes for every MCP tool. They check types only. Range limits (confirmations, cooldown,
 * holder bps, expiry, spend bounds, cg: neutral guards) are enforced in `tools.ts` so a refusal
 * carries the program's exact `IntentError` name instead of a generic schema error.
 */

const pubkey = (what: string) => z.string().describe(`${what}, base58 public key`);
const assetId = z
  .string()
  .describe(
    "Canonical asset id: `sol:<base58 Solana mint>` (CoinGecko onchain data) or `cg:<CoinGecko coin id>` (CoinGecko /simple/price). At most 64 bytes."
  );

export const validateAssetIdShape = { asset_id: assetId };

export const coingeckoQuoteShape = { asset_id: assetId };

export const createIntentShape = {
  owner: pubkey("Intent owner. Signs the transaction, pays fees and rent, and funds the escrow"),
  escrow_mint: pubkey("Escrow token mint (SPL Token or Token-2022), for example USDC"),
  destination_owner: pubkey("Wallet whose token account for escrow_mint receives the payment on execution"),
  asset_id: assetId,
  trigger_condition: z
    .enum(["priceAtOrBelow", "priceAtOrAbove"])
    .describe("priceAtOrBelow fires when the CoinGecko price is <= target; priceAtOrAbove when >= target"),
  target_price_usd: z
    .string()
    .describe('Target USD price as a decimal string, at most 8 decimals, for example "160" or "0.00000312"'),
  min_spend: z
    .string()
    .describe('Smallest amount a keeper may settle, in whole tokens of escrow_mint as a decimal string, for example "250"'),
  max_spend: z
    .string()
    .describe('Largest amount a keeper may settle, in whole tokens of escrow_mint. This full amount is escrowed now, for example "300"'),
  required_confirmations: z
    .number()
    .int()
    .describe("Consecutive CoinGecko attestations that must meet the condition before execution (1 to 5)"),
  confirmation_cooldown_secs: z
    .number()
    .int()
    .describe(
      "Minimum seconds between confirmations: 0 to 86400, at least 10 when required_confirmations > 1, and cooldown x (required_confirmations - 1) must be shorter than the intent lifetime"
    ),
  expires_at: z
    .number()
    .int()
    .optional()
    .describe("Expiry as unix seconds. Pass exactly one of expires_at or expires_in_secs"),
  expires_in_secs: z
    .number()
    .int()
    .optional()
    .describe("Expiry as seconds from now. Pass exactly one of expires_at or expires_in_secs"),
  min_pool_liquidity_usd: z
    .string()
    .optional()
    .describe('sol: guard. Minimum deepest-pool liquidity in USD, at most 2 decimals. Default "250000" for sol:, must be "0" or omitted for cg:'),
  max_top10_holder_bps: z
    .number()
    .int()
    .optional()
    .describe("sol: guard. Max share of supply held by the top 10 holders, in bps (0 to 10000). Default 5000 for sol:, must be 10000 or omitted for cg:"),
  reject_mint_authority: z
    .boolean()
    .optional()
    .describe("sol: guard. Block execution while the mint authority is live. Default true for sol:, must be false or omitted for cg:"),
  reject_freeze_authority: z
    .boolean()
    .optional()
    .describe("sol: guard. Block execution while the freeze authority is live. Default true for sol:, must be false or omitted for cg:"),
  intent_id: z
    .string()
    .optional()
    .describe("u64 intent id as a decimal string; seeds the intent PDA. Random when omitted"),
  owner_token_account: pubkey("Owner token account that funds the order. Defaults to the owner's associated token account, which delegated mode requires").optional(),
  funding_mode: z
    .enum(["escrow", "delegated"])
    .optional()
    .describe(
      'Where the funds wait until the order fires. "escrow" (default): max_spend moves into the intent\'s escrow now. "delegated": the tokens stay in the owner\'s wallet, which approves the protocol\'s spender PDA; the order fails (and stays armed) while the wallet lacks the funds or another app has replaced the approval'
    ),
};

export const getIntentShape = { intent: pubkey("Intent account (IntentV0 PDA) address") };

export const listIntentsShape = { owner: pubkey("Intent owner") };

export const revokeIntentShape = {
  intent: pubkey("Intent account (IntentV0 PDA) to revoke"),
  owner: pubkey("Expected intent owner. When given, the tool refuses if the intent belongs to someone else").optional(),
  owner_token_account: pubkey("Token account that receives the refund (escrow mode). Defaults to the owner's associated token account, created in the same transaction if missing; a delegated intent requires that account").optional(),
};

export type ValidateAssetIdInput = z.infer<z.ZodObject<typeof validateAssetIdShape>>;
export type CoingeckoQuoteInput = z.infer<z.ZodObject<typeof coingeckoQuoteShape>>;
export type CreateIntentInput = z.infer<z.ZodObject<typeof createIntentShape>>;
export type GetIntentInput = z.infer<z.ZodObject<typeof getIntentShape>>;
export type ListIntentsInput = z.infer<z.ZodObject<typeof listIntentsShape>>;
export type RevokeIntentInput = z.infer<z.ZodObject<typeof revokeIntentShape>>;
