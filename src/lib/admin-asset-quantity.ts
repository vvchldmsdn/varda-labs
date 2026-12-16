import { Decimal } from "./money.ts";

// JSON numbers must be read from the token, before binary rounding can erase a
// ninth digit or change a large fractional position. Node 24 exposes its source.
export async function readAssetPayload(request: Request): Promise<unknown> {
  try {
    return JSON.parse(await request.text(), (key: string, value: unknown, context?: { source?: string }) => {
      if (key !== "quantity" || typeof value !== "number") return value;
      const token = context?.source;
      if (!token) return null;
      return /e/i.test(token) ? Decimal.from(token).toExactString() : token;
    });
  } catch {
    return null;
  }
}

// Only new precision needs a catalog check. Never let a numeric(20,6) column
// round an administrative write before the 0077 migration is installed.
export const WIDE_ASSET_QUANTITY_SQL = "select 1 from pg_catalog.pg_attribute where attrelid = 'public.assets'::regclass and attname = 'quantity' and not attisdropped and format_type(atttypid,atttypmod) = 'numeric(22,8)'";
export function needsWideQuantity(quantity: unknown) {
  return typeof quantity === "string" && (quantity.split(".")[1]?.length ?? 0) > 6;
}

export async function canStoreAssetQuantity(quantity: string | undefined, check: (sql: string) => Promise<boolean>) {
  return !needsWideQuantity(quantity) || check(WIDE_ASSET_QUANTITY_SQL);
}
