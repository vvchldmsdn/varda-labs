import { SHARE_QUANTITY } from "@/lib/share-quantity";
import { Decimal, isCurrency, moneyMinor, type Currency } from "@/lib/money";
import { resolveNativeTrade, resolveStoredNativeTrade, type NativeTradeInput } from "@/lib/native-portfolio-ledger";

function amount(value: string | undefined, unit?: Currency, positive = true) {
  if (typeof value !== "string" || !/^\d+(?:\.\d+)?$/.test(value) || value.length > 60) throw new Error("invalid_amount");
  const result = Decimal.from(value);
  if (result.compare(0) < 0 || (positive && result.compare(0) === 0)) throw new Error("invalid_amount");
  if (unit) moneyMinor(value, unit);
  return result;
}

/** New records carry execution evidence only. Existing records may have an
 * independent broker total or the older price-only settlement convention. */
export function tradeInputFromFields(kind: "buy" | "sell", fields: Record<string, string>, unit: Currency, assetId: string): NativeTradeInput {
  // Older correction forms use "price" for the same per-share mode.
  const mode = fields.inputMode === "price" ? "unit" : fields.inputMode ?? "execution";
  const fractional = fields.tradeKind === "fractional";
  const legacySettlement = !!fields.replaces && (mode === "total" || mode === "unit");
  if (!legacySettlement && mode !== "execution" && mode !== "execution_total") throw new Error("invalid_input");
  // A photo can report a unit price and a separately rounded gross.
  if (fractional && mode === "execution_total" && !fields.replaces) throw new Error("invalid_input");
  if (fractional && mode === "unit") throw new Error("invalid_input");
  const fractionalOrder = fractional ? {
    amountKrw: amount(fields.orderAmountKrw, "KRW").toExactString(),
    ...(unit === "USD" && fields.reportedFxRate ? { reportedFxRate: amount(fields.reportedFxRate).toExactString() } : {}),
  } : undefined;
  const grossUnit = mode === "total" ? fields.settlementCurrency || unit : unit;
  if (!isCurrency(grossUnit)) throw new Error("invalid_currency");
  const feeUnit = fields.feeCurrency || grossUnit;
  const taxUnit = fields.taxCurrency || grossUnit;
  if (!isCurrency(feeUnit) || !isCurrency(taxUnit)) throw new Error("invalid_currency");
  const fee = fields.fee ? amount(fields.fee, feeUnit, false) : null;
  const tax = fields.tax ? amount(fields.tax, taxUnit, false) : null;
  const gross = mode === "total" ? amount(fields.total, grossUnit) : null;
  if (!SHARE_QUANTITY.test(fields.quantity ?? "")) throw new Error("invalid_quantity");
  const event: NativeTradeInput = {
    type: kind, assetId, currency: unit, quantity: amount(fields.quantity).toExactString(),
    ...(fractionalOrder ? { fractionalOrder } : {}),
    ...(!fractional && unit === "USD" && fields.reportedFxRate ? { reportedFxRate: amount(fields.reportedFxRate).toExactString() } : {}),
    ...(fields.executionGrossKrw ? { executionGrossKrw: amount(fields.executionGrossKrw).toExactString() } : {}),
    ...(fields.netSettlementKrw ? { netSettlementKrw: amount(fields.netSettlementKrw, "KRW").toExactString() } : {}),
    ...(mode === "execution" || mode === "execution_total" ? { settlementStatus: "unconfirmed" as const } : {}),
    ...(fields.memo?.trim() ? { memo: fields.memo.trim() } : {}),
    ...(mode === "execution_total" ? { executionTotal: { amount: amount(fields.executionTotal).toExactString(), currency: unit } } : gross ? { settlement: { amount: gross.toExactString(), currency: grossUnit } } : { price: amount(fields.price).toExactString() }),
    // A historical settlement can accompany exact execution evidence.
    ...(((gross && fields.executionInputMode === "execution_total") || (mode === "execution" && fields.executionInputMode === "paired")) && fields.executionTotal
      ? {executionTotal:{amount:amount(fields.executionTotal).toExactString(),currency:unit}} : {}),
    ...((gross || mode === "execution_total" && fields.replaces) && fields.price ? { executionUnitPrice: { amount: amount(fields.price).toExactString(), currency: unit } } : {}),
    ...((!fractional || fields.replaces) && fields.orderPrice ? { orderUnitPrice: { amount: amount(fields.orderPrice).toExactString(), currency: unit } } : {}),
    ...(fee ? { fee: { amount: fee.toExactString(), currency: feeUnit } } : {}),
    ...(tax ? { tax: { amount: tax.toExactString(), currency: taxUnit } } : {}),
  };
  resolveNativeTrade(event, fields.replaces ? fields.priorLegacyFx : undefined);
  return event;
}

export function tradeConsideration(event: NativeTradeInput) {
  return resolveStoredNativeTrade(event).calculatedConsideration ?? null;
}
