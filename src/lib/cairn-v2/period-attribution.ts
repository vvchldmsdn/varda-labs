import { calculateClosedPositionMovementKrw, calculateFxAwareSnapshotMovementKrw, reconciledOpeningUnits, resolveKrwFxRate, shareUnits, toNumber, verifiedSplitRatio } from "../portfolio-math.ts";
import { Decimal } from "../money.ts";
import { instrumentLabel } from "../instrument-display.ts";

export type PeriodAttributionRange = { start: string; end: string };
export type PeriodGapReason = "account_history" | "holding_history" | "price" | "fx" | "trade" | "valuation";
export type AttributionPosition = {
  assetId: string | null; name: string; ticker: string | null; market: string | null; currency: string | null;
  manualMark?: {at: string; unit: number} | null;
  quantity: string | number | null; price: number | null; fxRate: number | null; fixedKrw: number | null; marketValueKrw: number | null;
};
export type AttributionAccountObservation = {
  date: string; accountId: string; expectedPositions: number | null; positions: AttributionPosition[];
  reviewed?: { valueKrw: number | null; estimated: boolean; tradesKnown: boolean; materialized?: true };
};
export type AttributionTrade = {
  splitRatio?: { n: string; d: string };
  date: string; accountId: string; assetId: string | null; quantityDelta: string | number | null;
  price: number | null; fxRate: number | null; flowKrw?: number | null; currency?: string | null;
  name?: string | null; ticker?: string | null; market?: string | null;
};
export type AttributionEvidence = {
  accounts: { id: string; name: string }[];
  observations: AttributionAccountObservation[];
  trades: AttributionTrade[];
};
type ManualBasis = { manualCarry?: boolean; manualRevalued?: boolean };
type Amounts = { priceKrw: number; fxKrw: number } & ManualBasis;
type ResultAmounts = { priceKrw: number | null; fxKrw: number | null; totalKrw: number | null };
export type PeriodAttribution = ResultAmounts & {
  range: PeriodAttributionRange;
  state: "complete" | "partial" | "unavailable";
  days: { date: string; closingValueKrw: number | null; priceKrw: number | null; fxKrw: number | null; complete: boolean;
    reviewed?: boolean; estimated?: boolean }[];
  holdings: ({ key: string; account: string; name: string } & ManualBasis & ResultAmounts)[];
  gaps: { start: string; end: string; account: string | null; holding: string | null; reason: PeriodGapReason }[];
};

const DAY = 86_400_000;
export const MAX_ATTRIBUTION_DAYS = 366;
const dateAt = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const dayTime = (value: string) => Date.parse(value + "T00:00:00Z");
function validDay(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(dayTime(value)) && dateAt(dayTime(value)) === value;
}
export function validateAttributionRange(range: PeriodAttributionRange, today: string, maxDays = MAX_ATTRIBUTION_DAYS) {
  return validDay(today) && validDay(range.start) && validDay(range.end) && range.start <= range.end &&
    range.end <= today && (dayTime(range.end) - dayTime(range.start)) / DAY < maxDays;
}
export function calendarAttributionRange(preset: "thisMonth" | "lastMonth", today: string): PeriodAttributionRange {
  if (!validDay(today)) throw new RangeError("Invalid service date");
  const first = today.slice(0, 7) + "-01";
  if (preset === "thisMonth") return { start: first, end: today };
  const end = dateAt(dayTime(first) - DAY);
  return { start: end.slice(0, 7) + "-01", end };
}

const positive = (v: number | null | undefined): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;
const nonnegative = (v: number | null | undefined): v is number => v === 0 || positive(v);
const emptyAmounts = (): ResultAmounts => ({ priceKrw: null, fxKrw: null, totalKrw: null });
function addAmounts(total: ResultAmounts, value: Amounts) {
  total.priceKrw = (total.priceKrw ?? 0) + value.priceKrw;
  total.fxKrw = (total.fxKrw ?? 0) + value.fxKrw;
  total.totalKrw = total.priceKrw + total.fxKrw;
}

function roster(observation: AttributionAccountObservation) {
  const positions = new Map<string, AttributionPosition | null>();
  let known = observation.positions.length === observation.expectedPositions;
  for (const row of observation.positions) {
    if (!row.assetId) known = false;
    else if (positions.has(row.assetId)) { known = false; positions.set(row.assetId, null); }
    else positions.set(row.assetId, row);
  }
  return { positions, known, reviewed: observation.reviewed, date: observation.date };
}

type Leg = { quantityDelta: string | number; price: number; fxRate: number };
function admittedLegs(trades: AttributionTrade[], currency: string | null) {
  const legs: Leg[] = [];
  let flow = 0;
  for (const trade of trades) {
    if (trade.currency && currency && trade.currency.toUpperCase() !== currency.toUpperCase()) return null;
    const fx = resolveKrwFxRate(trade.currency ?? currency, trade.fxRate);
    const q = toNumber(trade.quantityDelta);
    if (!fx.ok || !positive(trade.price) || trade.quantityDelta === null || !q) return null;
    const executed = q * trade.price * fx.rate;
    const grossFlow = trade.flowKrw ?? executed;
    if (!Number.isFinite(grossFlow) || Math.sign(grossFlow) !== Math.sign(q)) return null;
    flow += grossFlow;
    legs.push({ quantityDelta: trade.quantityDelta, price: trade.price, fxRate: fx.rate });
  }
  return { legs, flow };
}

function verifiedManualMark(row: AttributionPosition) {
  const mark = row.manualMark;
  if (!mark || row.currency !== "KRW" || row.fxRate !== 1 || (row.fixedKrw ?? 0) !== 0 ||
      !positive(mark.unit) || !positive(row.marketValueKrw) || row.quantity === null ||
      !positive(toNumber(row.quantity)) || !shareUnits(row.quantity) ||
      Decimal.from(row.quantity).mul(mark.unit).compare(row.marketValueKrw) !== 0) return null;
  const at = Date.parse(mark.at);
  return Number.isFinite(at) && new Date(at).toISOString() === mark.at ? at : null;
}

export function holdingImpact(before: AttributionPosition | undefined, after: AttributionPosition | undefined,
  trades: AttributionTrade[], date?: string): Amounts | PeriodGapReason {
  // An older manual entry is evidence of the retained book value only.
  // Never promote it to an observed price or use it to price an execution.
  if (before?.manualMark && after?.manualMark && (before.price === null || after.price === null)) {
    if (trades.length || !before.assetId || before.assetId !== after.assetId ||
        shareUnits(before.quantity) !== shareUnits(after.quantity)) return "trade";
    const start = verifiedManualMark(before), end = verifiedManualMark(after);
    const cutoff = date ? Date.parse(date+"T22:00:00Z") : NaN;
    if (start === null || end === null || start >= cutoff-DAY || end >= cutoff ||
        !positive(before.marketValueKrw) || !positive(after.marketValueKrw)) return "valuation";
    if (after.price === null && start === end && before.manualMark.unit === after.manualMark.unit &&
        (before.price === null || before.price === before.manualMark.unit))
      return { priceKrw: 0, fxKrw: 0, manualCarry: true };
    // A fresh input during this cycle replaces the carried opening value.
    // Attribute the change on that day only, without filling the days in between.
    if (before.price === null && after.price === after.manualMark.unit && end > start && end >= cutoff-DAY)
      return { priceKrw: after.marketValueKrw - before.marketValueKrw, fxKrw: 0, manualRevalued: true };
    return "price";
  }
  if (trades.length === 1 && before && after && trades[0].splitRatio) {
    const ratio = verifiedSplitRatio(before.quantity, after.quantity, trades[0].splitRatio);
    if (!ratio || !before.price) return "trade";
    return holdingImpact({ ...before, quantity:after.quantity, price:before.price / ratio }, after, []);
  }
  const opening = before ? before.quantity : 0;
  const closing = after ? after.quantity : 0;
  const startQty = toNumber(opening), endQty = toNumber(closing);
  if (opening == null || closing == null || !nonnegative(startQty) || !nonnegative(endQty)) return "holding_history";
  if (before && after && before.currency !== after.currency) return "valuation";
  const currency = after?.currency ?? before?.currency ?? trades[0]?.currency ?? null;
  const execution = admittedLegs(trades, currency);
  if (!execution) return "trade";
  const { legs, flow } = execution;
  if (reconciledOpeningUnits(closing, opening, legs) === null) return "trade";
  if (startQty > 0 && !positive(before?.price) || endQty > 0 && !positive(after?.price)) return "price";
  const previousFx = resolveKrwFxRate(currency, before?.fxRate);
  const currentFx = resolveKrwFxRate(currency, after?.fxRate);
  if (startQty > 0 && !previousFx.ok || endQty > 0 && !currentFx.ok) return "fx";
  const previousValue = before ? before.marketValueKrw : 0;
  const currentValue = after ? after.marketValueKrw : 0;
  if (!nonnegative(previousValue) || !nonnegative(currentValue)) return "valuation";
  // A KRW balance without shares is a manual valuation, with no observable unit price.
  if ((!startQty && previousValue > 0) || (!endQty && currentValue > 0)) return "valuation";
  if (!startQty && !endQty && !legs.length) return { priceKrw: 0, fxKrw: 0 };

  if (!endQty) return calculateClosedPositionMovementKrw(legs, flow, startQty * (before?.price ?? 0), previousValue,
    startQty && previousFx.ok ? previousFx.rate : undefined);
  const first = legs[0];
  // A proven empty opening carries no exposure. Its inert reference can be
  // the first execution. A nonempty opening always requires its own marks.
  const openingPrice = startQty ? before?.price : first?.price;
  const openingFx = startQty ? previousFx.ok && previousFx.rate : first?.fxRate;
  if (!positive(openingPrice) || !openingFx) return "price";
  if (!positive(after?.price)) return "price";
  if (!currentFx.ok) return "fx";
  const movement = calculateFxAwareSnapshotMovementKrw({ previousQuantity: opening, quantity: closing,
    previousPrice: openingPrice, currentPrice: after.price, previousFxRate: openingFx, currentFxRate: currentFx.rate,
    previousValueKrw: previousValue, currentValueKrw: currentValue, trades: legs, tradeFlowKrw: flow });
  return movement.priceChangeKrw === null || movement.fxChangeKrw === null ? "valuation" :
    { priceKrw: movement.priceChangeKrw, fxKrw: movement.fxChangeKrw };
}

type Roster = ReturnType<typeof roster>;
function closingHoldingValue(roster: Roster | null | undefined) {
  if (roster?.reviewed) return roster.reviewed.valueKrw;
  if (!roster?.known) return null;
  let value = 0;
  for (const position of roster.positions.values()) {
    if (!position || !nonnegative(position.marketValueKrw)) return null;
    value += position.marketValueKrw;
  }
  return Number.isFinite(value) ? value : null;
}
function accountImpact(before: Roster | null | undefined, after: Roster | null | undefined,
  trades: AttributionTrade[], record: (id: string, name: string, value: Amounts) => void,
  gap: (reason: PeriodGapReason, id?: string, name?: string) => void) {
  if (!before || !after) { gap("account_history"); return; }
  const reviewOverlay = (row: NonNullable<Roster>) => !!row.reviewed && !row.reviewed.materialized;
  if (reviewOverlay(before) !== reviewOverlay(after)) { gap("account_history"); return; }
  if (after.reviewed && !after.reviewed.tradesKnown) { gap("trade"); return; }
  if (!before.known || !after.known) gap("holding_history");
  const byAsset = new Map<string, AttributionTrade[]>();
  for (const trade of trades) {
    // Without an identity this execution could belong to any position in this account.
    if (!trade.assetId) { gap("trade"); return; }
    const list = byAsset.get(trade.assetId);
    if (list) list.push(trade);
    else byAsset.set(trade.assetId, [trade]);
  }
  const ids = new Set([...before.positions.keys(), ...after.positions.keys(), ...byAsset.keys()]);
  for (const id of ids) {
    const start = before.positions.get(id), end = after.positions.get(id);
    const name = instrumentLabel(end ?? start ?? byAsset.get(id)?.[0] ?? {});
    // An absent row means zero exposure only when the whole roster is accounted for.
    if (start === null || end === null || (!start && !before.known) || (!end && !after.known)) {
      gap("holding_history", id, name);
      continue;
    }
    const effect = holdingImpact(start, end, byAsset.get(id) ?? [], after.date);
    if (typeof effect === "string") gap(effect, id, name);
    else record(id, name, effect);
  }
}

export function buildPeriodAttribution(range: PeriodAttributionRange, evidence: AttributionEvidence): PeriodAttribution {
  if (!validateAttributionRange(range, range.end)) throw new RangeError("Invalid attribution period");
  const records = new Map<string, Roster | null>();
  for (const row of evidence.observations) {
    const key = row.date + "/" + row.accountId;
    records.set(key, records.has(key) ? null : roster(row));
  }
  const trades = new Map<string, AttributionTrade[]>();
  for (const row of evidence.trades) {
    const key = row.date + "/" + row.accountId;
    const list = trades.get(key);
    if (list) list.push(row);
    else trades.set(key, [row]);
  }
  const gaps: PeriodAttribution["gaps"] = [], days: PeriodAttribution["days"] = [];
  const latestGap = new Map<string, PeriodAttribution["gaps"][number]>();
  const holdings = new Map<string, PeriodAttribution["holdings"][number]>();
  const totals = emptyAmounts();
  for (let time = dayTime(range.start); time <= dayTime(range.end); time += DAY) {
    const date = dateAt(time), prior = dateAt(time - DAY);
    const subtotal = emptyAmounts();
    let closingValueKrw: number | null = evidence.accounts.length ? 0 : null;
    let complete = true;
    let reviewed = false, estimated = false;
    function addGap(reason: PeriodGapReason, account: string | null, accountId: string, id = "", holding: string | null = null) {
      complete = false;
      const key = JSON.stringify([reason, accountId, id]);
      const previous = latestGap.get(key);
      if (previous?.end === date) return;
      if (previous?.end === prior) previous.end = date;
      else {
        const issue = { start: date, end: date, reason, account, holding };
        latestGap.set(key, issue); gaps.push(issue);
      }
    }
    if (!evidence.accounts.length) addGap("account_history", null, "");
    for (const account of evidence.accounts) {
      const key = date + "/" + account.id;
      const closing = records.get(key);
      reviewed ||= closing?.reviewed !== undefined;
      estimated ||= closing?.reviewed?.estimated === true;
      const accountValue = closingHoldingValue(closing);
      if (accountValue === null) closingValueKrw = null;
      else if (closingValueKrw !== null) closingValueKrw += accountValue;
      accountImpact(records.get(prior + "/" + account.id), closing, trades.get(key) ?? [],
        (id, name, effect) => {
          const key = account.id + "/" + id;
          const line = holdings.get(key) ?? { key, name, account: account.name, ...emptyAmounts() };
          if (effect.manualCarry) { line.manualCarry = true; estimated = true; }
          if (effect.manualRevalued) { line.manualRevalued = true; estimated = true; }
          addAmounts(line, effect); holdings.set(key, line); addAmounts(subtotal, effect);
        }, (reason, id, name) => addGap(reason, account.name, account.id, id, name));
    }
    // A confirmed empty account does not prove that an unobserved sibling
    // had zero movement. An entirely observed empty scope does prove zero.
    if (complete && subtotal.priceKrw === null) addAmounts(subtotal, { priceKrw: 0, fxKrw: 0 });
    if (subtotal.priceKrw !== null && subtotal.fxKrw !== null)
      addAmounts(totals, { priceKrw: subtotal.priceKrw, fxKrw: subtotal.fxKrw });
    days.push({ date, closingValueKrw: Number.isFinite(closingValueKrw) ? closingValueKrw : null,
      priceKrw: subtotal.priceKrw, fxKrw: subtotal.fxKrw, complete, ...(reviewed ? { reviewed, estimated } : estimated ? { estimated } : {}) });
  }
  const rows = [...holdings.values()].sort((a,b) => Math.abs(b.totalKrw ?? 0) - Math.abs(a.totalKrw ?? 0) || a.key.localeCompare(b.key));
  return { range, ...totals, state: totals.totalKrw === null ? "unavailable" : gaps.length ? "partial" : "complete", days, holdings: rows, gaps };
}
