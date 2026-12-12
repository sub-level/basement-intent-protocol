import { ToolRefusal } from "./errors";

/** Largest value a Borsh `u64` field holds. */
export const U64_MAX = (1n << 64n) - 1n;
/** Largest value a Borsh `i64` field holds. */
export const I64_MAX = (1n << 63n) - 1n;

/** USD prices are stored as `price_e8`: USD scaled by 10^8. */
export const PRICE_E8_DECIMALS = 8;
/** Pool liquidity is stored as `min_pool_liquidity_usd_e2`: USD cents. */
export const LIQUIDITY_USD_E2_DECIMALS = 2;

const DECIMAL_RE = /^(\d+)(?:\.(\d+))?$/;
const UINT_RE = /^\d+$/;

/**
 * Converts a plain decimal string ("300", "12.5") to an integer scaled by `10^decimals` with exact
 * string arithmetic. Refuses with `InvalidDecimalAmount` for anything that is not a plain
 * non-negative decimal, `ExcessDecimalPrecision` when it has more fractional digits than
 * `decimals` (never truncates), and `AmountExceedsU64` when the scaled value overflows `u64`.
 */
export function parseScaledDecimal(field: string, value: string, decimals: number): bigint {
  const m = value.trim().match(DECIMAL_RE);
  if (!m) {
    throw new ToolRefusal(
      "InvalidDecimalAmount",
      `${field} must be a plain non-negative decimal string such as "300" or "12.5", got "${value}"`
    );
  }
  const [, whole, frac = ""] = m;
  if (frac.length > decimals) {
    throw new ToolRefusal(
      "ExcessDecimalPrecision",
      `${field} has ${frac.length} decimal places; at most ${decimals} are allowed`
    );
  }
  const scaled = BigInt(`${whole}${frac.padEnd(decimals, "0")}`);
  if (scaled > U64_MAX) {
    throw new ToolRefusal("AmountExceedsU64", `${field} overflows u64 after scaling by 10^${decimals}`);
  }
  return scaled;
}

/** Refuses with `InvalidDecimalAmount` unless `value` is a plain non-negative decimal string. */
export function assertDecimalShape(field: string, value: string): void {
  if (!DECIMAL_RE.test(value.trim())) {
    throw new ToolRefusal(
      "InvalidDecimalAmount",
      `${field} must be a plain non-negative decimal string such as "300" or "12.5", got "${value}"`
    );
  }
}

/** Parses a base-10 unsigned integer string that must fit in `u64`. */
export function parseU64(field: string, value: string): bigint {
  if (!UINT_RE.test(value.trim())) {
    throw new ToolRefusal("InvalidDecimalAmount", `${field} must be a base-10 unsigned integer string`);
  }
  const n = BigInt(value.trim());
  if (n > U64_MAX) {
    throw new ToolRefusal("AmountExceedsU64", `${field} overflows u64`);
  }
  return n;
}

/** Formats an integer scaled by `10^decimals` as a plain decimal string without trailing zeros. */
export function formatScaled(value: bigint | string, decimals: number): string {
  const v = BigInt(value.toString());
  const negative = v < 0n;
  const digits = (negative ? -v : v).toString().padStart(decimals + 1, "0");
  const whole = digits.slice(0, digits.length - decimals);
  const frac = digits.slice(digits.length - decimals).replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}${frac ? `.${frac}` : ""}`;
}
