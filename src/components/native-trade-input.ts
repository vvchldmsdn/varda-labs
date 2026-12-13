import { Decimal, isCurrency, moneyMinor, type Currency } from "@/lib/money";
import { resolveNativeTrade, type NativeTradeInput } from "@/lib/native-portfolio-ledger";

function amount(value: string | undefined, unit?: Currency, positive = true) {
  if (typeof value !== "string" || !/^\d+(?:\.\d+)?$/.test(value) || value.length > 60) throw new Error("invalid_amount");
  const result = Decimal.from(value);
  if (result.compare(0) < 0 || (positive && result.compare(0) === 0)) throw new Error("invalid_amount");
  if (unit) moneyMinor(value, unit);
  return result;
}

/** Input adapter only. Net cash is explicitly supplied by the user, never inferred
 * from a displayed price or FX rate. The existing ledger still validates gross
 * settlement, costs, quantity and price and applies all account/ownership rules. */
export function tradeInputFromFields(kind: "buy" | "sell", fields: Record<string, string>, unit: Currency, assetId: string): NativeTradeInput {
  // Older correction forms use "price" for the same per-share mode.
  const mode = fields.inputMode === "price" ? "unit" : fields.inputMode ?? "execution";
  const fractional = fields.tradeKind === "fractional";
  // Existing records can carry both price and total. The ledger checks their exact product.
  if (fractional && mode === "execution_total" && !fields.replaces) throw new Error("invalid_input");
  if (fractional && mode === "unit") throw new Error("invalid_input");
  const fractionalOrder = fractional ? {
    amountKrw: amount(fields.orderAmountKrw, "KRW").toExactString(),
    ...(unit === "USD" && fields.reportedFxRate ? { reportedFxRate: amount(fields.reportedFxRate).toExactString() } : {}),
  } : undefined;
  if (!["execution", "execution_total", "unit", "total", "net"].includes(mode)) throw new Error("invalid_input");
  const cashUnit = mode === "unit" || mode === "execution" || mode === "execution_total" ? unit : fields.settlementCurrency || unit;
  if (!isCurrency(cashUnit)) throw new Error("invalid_currency");
  if (mode === "net" && (!fields.fee || !fields.tax)) throw new Error("net_costs_required");
  const feeUnit = fields.replaces && isCurrency(fields.feeCurrency) ? fields.feeCurrency : cashUnit;
  const taxUnit = fields.replaces && isCurrency(fields.taxCurrency) ? fields.taxCurrency : cashUnit;
  if (mode === "net" && (feeUnit !== cashUnit || taxUnit !== cashUnit)) throw new Error("net_cost_currency_mismatch");
  const fee = fields.fee ? amount(fields.fee, feeUnit, false) : null;
  const tax = fields.tax ? amount(fields.tax, taxUnit, false) : null;
  let gross: Decimal | null = null;
  if (mode === "net") {
    const net = amount(fields.netTotal, cashUnit, kind === "buy");
    const costs = fee!.add(tax!);
    gross = kind === "buy" ? net.sub(costs) : net.add(costs);
    if (gross.compare(0) <= 0) throw new Error("invalid_net_settlement");
  } else if (mode === "total") gross = amount(fields.total, cashUnit);
  const event: NativeTradeInput = {
    type: kind, assetId, currency: unit, quantity: amount(fields.quantity).toExactString(),
    ...(fractionalOrder ? { fractionalOrder } : {}),
    ...(mode === "execution" || mode === "execution_total" ? { settlementStatus: "unconfirmed" as const } : {}),
    ...(fields.memo?.trim() ? { memo: fields.memo.trim() } : {}),
    ...(mode === "execution_total" ? { executionTotal: { amount: amount(fields.executionTotal).toExactString(), currency: unit } } : gross ? { settlement: { amount: gross.toExactString(), currency: cashUnit } } : { price: amount(fields.price).toExactString() }),
    // Retain reported execution evidence when settlement is supplied later.
    ...(gross && fields.executionInputMode === "execution_total" && fields.executionTotal
      ? {executionTotal:{amount:amount(fields.executionTotal).toExactString(),currency:unit}} : {}),
    ...((gross && (fields.executionInputMode !== "execution_total" || fields.replaces) || mode === "execution_total" && fields.replaces) && fields.price ? { executionUnitPrice: { amount: amount(fields.price).toExactString(), currency: unit } } : {}),
    ...(!fractional && fields.orderPrice ? { orderUnitPrice: { amount: amount(fields.orderPrice).toExactString(), currency: unit } } : {}),
    ...(fee ? { fee: { amount: fee.toExactString(), currency: feeUnit } } : {}),
    ...(tax ? { tax: { amount: tax.toExactString(), currency: taxUnit } } : {}),
  };
  resolveNativeTrade(event);
  return event;
}

export function tradeCashAmount(event: NativeTradeInput) {
  const resolved = resolveNativeTrade(event);
  if (!resolved.settlement) return null;
  const gross = Decimal.from(resolved.settlement.amount);
  const currency = resolved.settlement.currency;
  const costs = Decimal.from(event.fee?.currency === currency ? event.fee.amount : "0").add(event.tax?.currency === currency ? event.tax.amount : "0");
  const separateCosts = [event.fee,event.tax].flatMap(cost => cost && cost.currency !== currency ? [cost] : []);
  return { separateCosts, gross: resolved.settlement, cash: { amount: (event.type === "buy" ? gross.add(costs) : gross.sub(costs)).toExactString(), currency: resolved.settlement.currency }, costsKnown: event.fee !== undefined && event.tax !== undefined };
}

export function tradeConsideration(event: NativeTradeInput) {
  const resolved = resolveNativeTrade(event);
  return (event.fractionalOrder ? resolved.calculatedConsideration : resolved.settlement ?? resolved.calculatedConsideration) ?? null;
}

export function exactTradeAmount(value: string) {
  const [integer, fraction] = value.split(".");
  return integer.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (fraction === undefined ? "" : "." + fraction);
}
