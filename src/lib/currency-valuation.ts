import { Decimal, isCurrency, type Currency, MONEY_VERSION } from "./money.ts";

export type FxEvidence = Readonly<{
  base: Currency; quote: Currency; rate: string;
  observedAt: string; fetchedAt: string; source: string;
  kind: "spot" | "historical_spot" | "daily_reference" | "user_input" | "synthetic";
  requestedAt?: string;
  /** Shared valuation effective at one service cutoff. Collection timestamps
   * remain factual even when this rate was reconstructed after that cutoff. */
  fixing?: { id: string; serviceDate: string; referenceDate: string; cutoffAt: string;
    evidenceKind: "historical_reconstruction" | "closing_reference"; policy: string };
  /** Present only when restored from an immutable, owned valuation capture. */
  capturedAt?: string;
}>;
export type CurrencyResult<T> = { ok: true; value: T } | { ok: false; reason: "fx_missing" | "fx_stale" | "fx_invalid" | "future_evidence" | "price_basis_mismatch" | "missing_cost_evidence" | "invalid_value" };
function validCapture(row: FxEvidence, asOf: string) {
  const captured = Date.parse(row.capturedAt ?? "");
  const fetched = Date.parse(row.fetchedAt);
  return Number.isFinite(captured) && Date.parse(row.observedAt) <= fetched && fetched <= captured && captured <= Date.parse(asOf);
}

export function recordedHistoricalFx(fx: readonly FxEvidence[], asOf: string) {
  return fx.filter(row => !row.fixing && (row.kind === "daily_reference" || row.kind === "historical_spot" ||
    (row.kind === "spot" && validCapture(row, asOf))));
}

/** Dated captures keep their original pair evidence. Later backfills may fill
 * another pair, but cannot rewrite a previously captured portfolio valuation. */
export function selectValuationFxAt(at: string, asOf: string, evidence: readonly FxEvidence[], historical: boolean): readonly FxEvidence[] {
  const fixing = evidence.filter(row => row.fixing && Date.parse(row.fixing.cutoffAt) === Date.parse(at) && Date.parse(row.fetchedAt) <= Date.parse(asOf));
  if (fixing.length) return fixing;
  evidence = evidence.filter(row => !row.fixing);
  if (!historical) return evidence.filter(row => row.kind === "spot" || row.kind === "daily_reference" || row.kind === "historical_spot");
  const admitted = recordedHistoricalFx(evidence, asOf);
  const captured = admitted.filter(row => row.capturedAt === at && validCapture(row, asOf));
  return [...captured, ...admitted.filter(row => !captured.some(saved => (saved.base === row.base && saved.quote === row.quote) || (saved.base === row.quote && saved.quote === row.base)))];
}
export function fxFactor(from: Currency, to: Currency, at: string, evidence: readonly FxEvidence[], maxAgeMs: number): CurrencyResult<Decimal> {
  const time = Date.parse(at);
  if (!isCurrency(from) || !isCurrency(to) || !Number.isFinite(time) || !Number.isFinite(maxAgeMs) || maxAgeMs < 0) return { ok: false, reason: "fx_invalid" };
  const knownAt = Date.now();
  if (time > knownAt) return { ok: false, reason: "future_evidence" };
  if (from === to) return { ok: true, value: Decimal.from(1) };
  const exactFixings = evidence.filter(row => row.fixing && Date.parse(row.fixing.cutoffAt) === time && Date.parse(row.fetchedAt) <= knownAt);
  const candidates = exactFixings.length ? exactFixings : evidence.filter(row => !row.fixing);
  const matching = candidates.filter(row => (row.base === from && row.quote === to) || (row.base === to && row.quote === from));
  if (!matching.length) return { ok: false, reason: "fx_missing" };
  const valid = matching.filter(row => validFxRow(row, knownAt));
  if (!valid.length) return { ok: false, reason: "fx_invalid" };
  // Historic reconstruction may use a subsequently collected observation, but never a future observation.
  const past = valid.filter(row => (row.fixing || Date.parse(row.observedAt) <= time) && Date.parse(row.fetchedAt) <= knownAt).sort((a, b) => Date.parse(b.observedAt) - Date.parse(a.observedAt));
  if (!past.length) return { ok: false, reason: "future_evidence" };
  const row = past[0];
  if (!row.fixing && time - Date.parse(row.observedAt) > maxAgeMs) return { ok: false, reason: "fx_stale" };
  const factor = row.base === from ? Decimal.from(row.rate) : Decimal.from(1).div(row.rate);
  if (past.some(item => (row.fixing || Date.parse(item.observedAt) === Date.parse(row.observedAt)) && (item.base === from ? Decimal.from(item.rate) : Decimal.from(1).div(item.rate)).compare(factor) !== 0)) return { ok: false, reason: "fx_invalid" };
  return { ok: true, value: factor };
}

function validFxRow(row: FxEvidence, knownAt: number) {
    try { return row.base !== row.quote && row.source.trim() && Number.isFinite(Date.parse(row.observedAt)) && Number.isFinite(Date.parse(row.fetchedAt)) && Date.parse(row.observedAt) <= Date.parse(row.fetchedAt) &&
      (row.kind !== "historical_spot" || (Number.isFinite(Date.parse(row.requestedAt ?? "")) && Date.parse(row.observedAt) <= Date.parse(row.requestedAt!) && Date.parse(row.requestedAt!) <= knownAt)) && Decimal.from(row.rate).compare(0) > 0; } catch { return false; }
}

function appendRate<K>(index: Map<K, FxEvidence[]>, key: K, row: FxEvidence) {
  const bucket = index.get(key);
  if (bucket) bucket.push(row);
  else index.set(key, [row]);
}

// One valuation run only. Keep every tie for fxFactor's conflict check, and
// leave unusual pairs / future evidence to the complete evidence path.
function indexObservations(rows: readonly FxEvidence[]) {
  const byTime = new Map<number, FxEvidence[]>();
  const now = Date.now();
  for (const row of rows) {
    if (!isUsdKrw(row) || Date.parse(row.fetchedAt) > now || Date.parse(row.requestedAt ?? "") > now) return () => rows;
    if (validFxRow(row, now)) appendRate(byTime, Date.parse(row.observedAt), row);
  }
  const times = [...byTime.keys()].sort((a, b) => a - b);
  return (at: string) => {
    const t = Date.parse(at);
    let lo = 0, hi = times.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (times[mid] <= t) lo = mid + 1;
      else hi = mid;
    }
    // Preserve missing / invalid / future distinctions before the first observation.
    return lo ? byTime.get(times[lo - 1])! : rows;
  };
}
function isUsdKrw(row: FxEvidence) {
  return (row.base === "USD" && row.quote === "KRW") || (row.base === "KRW" && row.quote === "USD");
}

export function indexHistoricalFx(evidence: readonly FxEvidence[], asOf: string) {
  const admitted = recordedHistoricalFx(evidence, asOf);
  const fixings = new Map<number, FxEvidence[]>();
  const captures = new Map<string, FxEvidence[]>();
  const cutoff = Date.parse(asOf);
  for (const row of evidence) {
    if (!row.fixing) continue;
    const at = Date.parse(row.fixing.cutoffAt);
    if (Number.isFinite(at) && Date.parse(row.fetchedAt) <= cutoff) appendRate(fixings, at, row);
  }
  const singlePair = admitted.every(isUsdKrw);
  for (const row of admitted) {
    if (row.capturedAt && validCapture(row, asOf)) appendRate(captures, row.capturedAt, row);
  }
  const observations = indexObservations(admitted);
  let daily: ReturnType<typeof indexObservations> | undefined;
  return {
    admitted,
    valuation(at: string) {
      if (!singlePair) return selectValuationFxAt(at, asOf, evidence, true);
      return fixings.get(Date.parse(at)) ?? captures.get(at) ?? observations(at);
    },
    acquisition(at: string, dateOnly: boolean) {
      if (!dateOnly) return observations(at);
      daily ??= indexObservations(admitted.filter(rate => rate.kind === "daily_reference"));
      return daily(at);
    },
  };
}
export function convertMoney(amount: string | number | Decimal, from: Currency, to: Currency, at: string, evidence: readonly FxEvidence[], maxAgeMs: number): CurrencyResult<Decimal> {
  const factor = fxFactor(from, to, at, evidence, maxAgeMs);
  if (!factor.ok) return factor;
  try { return { ok: true, value: Decimal.from(amount).mul(factor.value) }; } catch { return { ok: false, reason: "invalid_value" }; }
}
export type ValuationObservation = { quantity: string; price: string; currency: Currency; at: string; priceObservedAt?: string; priceFetchedAt?: string; basis: "raw"; source: string;
  priceKind?: "live" | "realtime" | "delayed" | "close";
  /** A dated official close is a session observation, not an invented tick time. */
  priceReferenceDate?: string;
  timestampBasis?: "collection" | "provider" | "daily_close" | "stored_valuation";
  manualRecordedAt?: string;
};
export function valuePosition(row: ValuationObservation, reporting: Currency, fx: readonly FxEvidence[], maxAgeMs: number): CurrencyResult<Decimal> {
  if (row.basis !== "raw") return { ok: false, reason: "price_basis_mismatch" };
  try {
    if (Decimal.from(row.quantity).compare(0) < 0 || Decimal.from(row.price).compare(0) <= 0 || !row.source || !Number.isFinite(Date.parse(row.at))) return { ok: false, reason: "invalid_value" };
    if (row.priceObservedAt !== undefined && (!Number.isFinite(Date.parse(row.priceObservedAt)) || Date.parse(row.priceObservedAt) > Date.parse(row.at))) return { ok: false, reason: "future_evidence" };
    if (Decimal.from(row.quantity).compare(0) === 0) return { ok: true, value: Decimal.from(0) };
    return convertMoney(Decimal.from(row.quantity).mul(row.price), row.currency, reporting, row.at, fx, maxAgeMs);
  } catch { return { ok: false, reason: "invalid_value" }; }
}
/** q0 * (p1-p0) * f0; FX absorbs the price/FX cross term, matching existing movement policy. */
export function decomposeCurrencyMovement(before: ValuationObservation, after: ValuationObservation, reporting: Currency, fx: readonly FxEvidence[], maxAgeMs: number) {
  if (before.currency !== after.currency || before.basis !== "raw" || after.basis !== "raw") return { ok: false as const, reason: "price_basis_mismatch" };
  const v0 = valuePosition(before, reporting, fx, maxAgeMs), v1 = valuePosition(after, reporting, fx, maxAgeMs);
  if (!v0.ok) return v0; if (!v1.ok) return v1;
  if (Date.parse(after.at) < Date.parse(before.at)) return { ok: false as const, reason: "invalid_value" };
  const f0 = fxFactor(before.currency, reporting, before.at, fx, maxAgeMs), f1 = fxFactor(after.currency, reporting, after.at, fx, maxAgeMs);
  if (!f0.ok) return f0; if (!f1.ok) return f1;
  const q0 = Decimal.from(before.quantity), q1 = Decimal.from(after.quantity), p0 = Decimal.from(before.price), p1 = Decimal.from(after.price);
  const start = q0.mul(p0).mul(f0.value), end = q1.mul(p1).mul(f1.value);
  const price = q0.mul(p1.sub(p0)).mul(f0.value);
  const exchange = q0.mul(p1).mul(f1.value.sub(f0.value));
  const position = q1.sub(q0).mul(p1).mul(f1.value);
  return { ok: true as const, value: { start, end, price, exchange, position, total: end.sub(start), version: MONEY_VERSION, reporting } };
}
export function costInReportingCurrency(cost: { amount: string; currency: Currency; at: string; source: string } | null, reporting: Currency, fx: readonly FxEvidence[], maxAgeMs: number) {
  if (!cost || !cost.source || !Number.isFinite(Date.parse(cost.at))) return { ok: false as const, reason: "missing_cost_evidence" };
  return convertMoney(cost.amount, cost.currency, reporting, cost.at, fx.filter(row => row.kind !== "user_input"), maxAgeMs);
}

/** Weighted-average disposal keeps each acquisition's original date and currency. */
export function costLotsInReportingCurrency(lots: readonly { amount: string; currency: Currency; at: string; source: string; remaining: { n: string; d: string }; dateEvidence?: { precision: "date_only" } }[] | null, reporting: Currency, fx: readonly FxEvidence[] | ReturnType<typeof indexHistoricalFx>, maxAgeMs: number, asOf: string) {
  if (!lots) return { ok: false as const, reason: "missing_cost_evidence" };
  try {
    let total = Decimal.from(0);
    for (const lot of lots) {
      if (Date.parse(lot.at) > Date.parse(asOf)) return { ok: false as const, reason: "future_evidence" };
      const fraction = new Decimal(BigInt(lot.remaining.n), BigInt(lot.remaining.d));
      if (fraction.compare(0) < 0 || fraction.compare(1) > 0) return { ok: false as const, reason: "invalid_value" };
      const rates = "acquisition" in fx ? fx.acquisition(lot.at, !!lot.dateEvidence)
        : lot.dateEvidence ? fx.filter(rate => rate.kind === "daily_reference") : fx;
      const converted = costInReportingCurrency(lot, reporting, rates, maxAgeMs);
      if (!converted.ok) return converted;
      total = total.add(converted.value.mul(fraction));
    }
    return { ok: true as const, value: total };
  } catch { return { ok: false as const, reason: "invalid_value" }; }
}

export type NativeReturnPoint = { at: string; price: string; currency: Currency; basis: "raw_price" | "split_adjusted" | "total_return"; dataset: string };
/** Every date is translated before calculating returns; never convert a KRW return or path. */
export function reportingReturnSeries(points: readonly NativeReturnPoint[], reporting: Currency, fx: readonly FxEvidence[], maxAgeMs: number) {
  if (points.length < 2) return { ok: false as const, reason: "insufficient_history" };
  const values: Decimal[] = [];
  for (let i = 0; i < points.length; i++) {
    const point = points[i];
    if (point.basis !== points[0].basis || point.dataset !== points[0].dataset || point.currency !== points[0].currency || !point.dataset || !Number.isFinite(Date.parse(point.at)) || (i > 0 && Date.parse(point.at) <= Date.parse(points[i - 1].at))) return { ok: false as const, reason: "price_basis_mismatch" };
    const value = convertMoney(point.price, point.currency, reporting, point.at, fx, maxAgeMs);
    if (!value.ok) return value;
    if (value.value.compare(0) <= 0) return { ok: false as const, reason: "invalid_value" };
    values.push(value.value);
  }
  return { ok: true as const, value: values.slice(1).map((value, index) => ({ at: points[index + 1].at, return: value.div(values[index]).sub(1).toNumber() })), reporting, basis: points[0].basis, dataset: points[0].dataset, version: MONEY_VERSION };
}
