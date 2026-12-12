import type { Idl } from "@coral-xyz/anchor";
import type { IdlField, IdlType } from "@coral-xyz/anchor/dist/cjs/idl";

/** Anchor account discriminator length in bytes; every account's fields start after it. */
const ACCOUNT_DISCRIMINATOR_LEN = 8;

const PRIMITIVE_SIZES: Record<string, number> = {
  bool: 1,
  u8: 1,
  i8: 1,
  u16: 2,
  i16: 2,
  u32: 4,
  i32: 4,
  f32: 4,
  u64: 8,
  i64: 8,
  f64: 8,
  u128: 16,
  i128: 16,
  pubkey: 32,
};

/** Borsh size of a fixed-size IDL type, or `null` when the type is variable length. */
function fixedSize(idl: Idl, type: IdlType): number | null {
  if (typeof type === "string") {
    return PRIMITIVE_SIZES[type] ?? null;
  }
  if ("array" in type) {
    const [inner, len] = type.array;
    const innerSize = fixedSize(idl, inner);
    return innerSize === null || typeof len !== "number" ? null : innerSize * len;
  }
  if ("defined" in type) {
    const def = idl.types?.find((t) => t.name === type.defined.name);
    if (!def) return null;
    if (def.type.kind === "enum") {
      // Borsh enums are a 1-byte tag; only fieldless variants keep a fixed size.
      return def.type.variants.every((v) => !v.fields || v.fields.length === 0) ? 1 : null;
    }
    if (def.type.kind === "struct") {
      let total = 0;
      for (const f of (def.type.fields ?? []) as IdlField[]) {
        const s = fixedSize(idl, f.type);
        if (s === null) return null;
        total += s;
      }
      return total;
    }
  }
  return null;
}

/**
 * Byte offset of `fieldName` inside the account data of `accountTypeName` (discriminator
 * included), computed from the IDL layout. Throws when the account or field is unknown, or when a
 * variable-length field sits before it, since then no fixed memcmp offset exists.
 */
export function idlAccountFieldOffset(idl: Idl, accountTypeName: string, fieldName: string): number {
  const def = idl.types?.find((t) => t.name === accountTypeName);
  if (!def || def.type.kind !== "struct") {
    throw new Error(`IDL has no struct account type ${accountTypeName}`);
  }
  let offset = ACCOUNT_DISCRIMINATOR_LEN;
  for (const field of (def.type.fields ?? []) as IdlField[]) {
    if (field.name === fieldName) return offset;
    const size = fixedSize(idl, field.type);
    if (size === null) {
      throw new Error(
        `${accountTypeName}.${field.name} is variable length, so ${fieldName} has no fixed offset`
      );
    }
    offset += size;
  }
  throw new Error(`${accountTypeName} has no field ${fieldName}`);
}
