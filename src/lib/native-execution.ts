import { Decimal } from "./money.ts";
import { nativeTradeServiceDate, resolveStoredNativeTrade, type NativeTradeInput } from "./native-portfolio-ledger.ts";
import { fxFactor, type FxEvidence } from "./currency-valuation.ts";

export const TRADE_REFERENCE_AGE_MS = 3 * 86400000;

// Date-only executions use a sorting midpoint. Before that time admit only
// evidence already observed in this same service day.
export function executionEvidenceAt(at: string, dateOnly: boolean, observed: string) {
  return dateOnly && Date.parse(at) > Date.parse(observed) &&
    nativeTradeServiceDate(Date.parse(at)) === nativeTradeServiceDate(Date.parse(observed)) ? observed : at;
}

export function datedExecution(event: NativeTradeInput & { at: string; dateEvidence?: unknown },
  references: readonly FxEvidence[], asOf: string) {
  const at = executionEvidenceAt(event.at, !!event.dateEvidence, asOf);
  const rate = event.currency === "USD" && !event.executionGrossKrw && !event.reportedFxRate &&
    !event.fractionalOrder?.reportedFxRate && event.settlement?.currency !== "KRW"
    ? fxFactor("USD", "KRW", at, references.filter(r => r.kind === "daily_reference" && !r.fixing), TRADE_REFERENCE_AGE_MS) : null;
  return nativeExecution(event, rate?.ok ? rate.value : null);
}

export type NativeExecutionSource = "krw" | "reported_gross" | "legacy_gross" | "reported_fx" | "daily_reference" | "unavailable";

/** Unsigned, fee-exclusive execution evidence. The caller must admit a dated
 * reference for this fill before passing it in. No live quote or cash fallback.
 * Pre-existing settlement is the legacy ledger's gross-before-costs field. */
export function nativeExecution(event: NativeTradeInput, dailyReferenceFx?: Decimal | number | string | null) {
  const resolved = resolveStoredNativeTrade(event);
  const native = resolved.calculatedConsideration ??
    (resolved.settlement?.currency === event.currency ? resolved.settlement : null);
  const nativeGross = native ? Decimal.from(native.amount) : null;
  const unitPrice = resolved.executionUnitPrice ? Decimal.from(resolved.executionUnitPrice.amount)
    : nativeGross?.div(event.quantity) ?? null;
  if (resolved.legacyFxConflict) {
    return { grossKrw: null, fxRate: null, unitPrice, nativeGross, source: "unavailable" as const };
  }
  const reported = event.reportedFxRate ?? event.fractionalOrder?.reportedFxRate;
  let grossKrw = resolved.grossKrw === null ? null : Decimal.from(resolved.grossKrw);
  // A gross / native ratio is an effective conversion for attribution only.
  // It is never stored as a broker-reported exchange rate.
  let fxRate = event.currency === "KRW" ? Decimal.from(1)
    : grossKrw && nativeGross ? grossKrw.div(nativeGross) : reported ? Decimal.from(reported) : null;
  let source: NativeExecutionSource = event.executionGrossKrw ? "reported_gross"
    : event.settlement?.currency === "KRW" ? "legacy_gross" : event.currency === "KRW" ? "krw"
    : reported ? "reported_fx" : "unavailable";
  if (!grossKrw && nativeGross && dailyReferenceFx != null) {
    const rate = Decimal.from(dailyReferenceFx);
    if (rate.compare(0) > 0) {
      fxRate = rate;
      grossKrw = nativeGross.mul(rate);
      source = "daily_reference";
    }
  }
  return { grossKrw, fxRate, unitPrice, nativeGross, source };
}
