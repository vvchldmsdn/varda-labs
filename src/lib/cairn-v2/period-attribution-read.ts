import "server-only";

import { runTenantReadTransaction } from "@/db/tenant-transaction-context";
import { ACCOUNT_HISTORY_ATTRIBUTION_SQL, joinReviewPages } from "@/db/queries/account-history-review";
import { needsRecoverySupplement, ownedRecoveredReturnSql, recoveredCurveAtClose } from "@/db/queries/period-return-recovery";
import { fxFactor, valuePosition, type FxEvidence } from "../currency-valuation";
import type { TrackedNativePosition } from "../currency-tracked-portfolio";
import { isCurrency } from "../money";
import { currentKstDate } from "../current-kst-date";
import { datedExecution, executionEvidenceAt } from "../native-execution.ts";
import type { NativeTradeInput, NativeEvent } from "../native-portfolio-ledger";
import { statementExecution } from "./statement-execution";
import type { PortfolioAnalysisScope } from "../portfolio-analysis-scope";
import { toNumber } from "../portfolio-math";
import type { TenantContext } from "../session-resolver-contract";
import { SNAPSHOT_FX_REFERENCE_MAX_AGE_MS } from "../snapshots/cutoff-fx";
import { resolveSnapshotCycle } from "../snapshots/market-calendar";
import { projectReviewedHistoryTrades, reviewedAttributionPosition, reviewedAttributionTrade } from "./reviewed-history-positions";
import { canonicalBasketIncludes, parseCanonicalClose } from "./canonical-close";
import { withinReviewedValuationDates } from "./reviewed-history-series";
import { cutoffDateForValuation, valuationDateForCutoff } from "./history-date";
import {
  buildPeriodAttribution, type AttributionAccountObservation, type AttributionPosition, type AttributionTrade,
  type PeriodAttributionRange,
} from "./period-attribution";
import { ATTRIBUTION_ACCOUNTS_SQL, ATTRIBUTION_ENDS_SQL, CANONICAL_CLOSE_SCOPE_SQL, MONTHLY_ENDS_SQL,
  PERFORMANCE_ACCOUNTS_SQL, PERFORMANCE_CASH_SQL, PERFORMANCE_ENDS_SQL, PERFORMANCE_LIVE_SCOPE_SQL, PERFORMANCE_TRADES_SQL } from "./period-attribution-sql";
import { buildPeriodPerformance, joinRecoveredPerformance, MAX_PERFORMANCE_DAYS, type PeriodPerformance, type PerformanceFlow, type PerformanceObservation, type PerformanceTrade } from "./period-performance";
import { performanceLiveFrame } from "./period-performance-live";
import { MONEY_WEIGHTED_TRADES_SQL, PERFORMANCE_INCOME_SQL } from "./period-attribution-sql";
import { projectBrokerRecoveryDisplay } from "../broker-recovery-display";
import { recordedExecutions, withRecordedPerformance, type ReceiptRow } from "./recorded-performance";
import { moneyWeighted } from "./money-weighted";
import { readPerformanceMarks } from "./period-performance-market-read";

type Row = Readonly<Record<string, unknown>>;
const text = (value: unknown) => typeof value === "string" ? value : null;

function filterClosingBasket<T extends AttributionAccountObservation>(row: T, includes?: ReturnType<typeof canonicalBasketIncludes>): T {
  if (!includes) return row;
  // Filtering must not make an incomplete original mark appear complete.
  const positions = row.positions.filter(includes);
  return { ...row, positions, expectedPositions: row.positions.length === row.expectedPositions &&
    row.positions.every(p => p.name?.trim() || p.ticker?.trim()) ? positions.length : null };
}

function nativePosition(row: TrackedNativePosition, at: string, fx: readonly FxEvidence[]): AttributionPosition {
  const obs = row.observation;
  const base = { assetId: row.id, name: row.name, ticker: row.ticker ?? null, market: row.market ?? null,
    currency: obs?.currency ?? null, quantity: obs?.quantity ?? null, fixedKrw: null };
  if (!obs || row.unsupportedReason || row.evidenceReason || obs.at !== at || obs.basis !== "raw" ||
    !obs.source?.trim() || obs.timestampBasis === "stored_valuation" || !isCurrency(obs.currency)) {
    return { ...base, price: null, fxRate: null, marketValueKrw: null };
  }
  // A cutoff stores the exact admitted FX evidence. Never consult today's FX or the current asset row.
  const rate = fxFactor(obs.currency, "KRW", at, fx, SNAPSHOT_FX_REFERENCE_MAX_AGE_MS);
  const valuation = valuePosition(obs, "KRW", fx, SNAPSHOT_FX_REFERENCE_MAX_AGE_MS);
  return { ...base, price: toNumber(obs.price), fxRate: rate.ok ? rate.value.toNumber() : null,
    marketValueKrw: valuation.ok ? valuation.value.toNumber() : null };
}

function observation(row: Row, ownerId: string): AttributionAccountObservation {
  const accountId = String(row.account_id), date = String(row.date);
  const positions = Array.isArray(row.positions) ? row.positions : [];
  if (!row.frame_at) return { accountId, date, expectedPositions: toNumber(row.expected_positions), positions };
  const nativeRows = positions as TrackedNativePosition[];
  const owned = nativeRows.filter(p => p && p.accountId === accountId && p.ownerId === ownerId);
  return { accountId, date, expectedPositions: row.frame_complete === true ? nativeRows.length : null,
    positions: owned.map(p => nativePosition(p, String(row.frame_at), Array.isArray(row.native_fx) ? row.native_fx : [])) };
}

function trade(row: Row, references: readonly FxEvidence[], observed: string): PerformanceTrade {
  const base = { date: String(row.date), accountId: String(row.account_id), assetId: text(row.asset_id),
    name: text(row.name), ticker: text(row.ticker), market: text(row.market), currency: text(row.currency) };
  const unknown = { ...base, quantityDelta: null, price: null, fxRate: null, flowKrw: null };
  const action = row.native_event as { type?:string; assetId?:string; ratio?:AttributionTrade["splitRatio"] } | null;
  if (!row.uncertain && row.event_type === "split" && action?.type === "split" && action.assetId === base.assetId) {
    return { ...unknown, splitRatio: action.ratio };
  }
  const sign = row.event_type === "buy" ? 1 : row.event_type === "sell" ? -1 : null;
  if (!sign || row.uncertain) return unknown;
  if (row.native_event) {
    const event = row.native_event as NativeTradeInput & { at: string };
    const q = toNumber(event.quantity);
    if (q === null || q <= 0) return unknown;
    try {
      if (event.type !== row.event_type || event.assetId !== base.assetId || event.currency !== base.currency) return unknown;
      const execution = datedExecution(event, references, observed);
      const unit = execution.unitPrice?.toNumber() ?? null;
      const grossKrw = execution.grossKrw?.toNumber() ?? null;
      const rate = execution.fxRate?.toNumber() ?? null;
      const quantityDelta = sign < 0 ? "-" + event.quantity : event.quantity;
      const reported = event.reportedFxRate ?? event.fractionalOrder?.reportedFxRate;
      return { ...base, quantityDelta, price: unit, fxRate: rate, flowKrw: grossKrw === null ? null : sign * grossKrw,
        charges: { fee:event.fee, tax:event.tax, paymentDate:currentKstDate(new Date(event.at)),
          eventId:(event as NativeEvent).id, netSettlementKrw:event.netSettlementKrw,
          ...(reported && rate === null ? { conflictingFx:true } : { reportedFxRate:reported }) },
        ...(execution.source === "daily_reference" ? { closingFx:true } : {}) };
    } catch { return unknown; }
  }
  const q = toNumber(row.quantity_delta);
  if (q === null || Math.sign(q) !== sign) return unknown;
  const gross = row.gross as { amount?: string; currency?: string } | null;
  const nativeGross = gross?.currency === base.currency ? toNumber(gross?.amount) : null;
  const price = toNumber(row.price) ?? (nativeGross === null ? null : nativeGross / Math.abs(q));
  const grossKrw = toNumber(row.amount_krw);
  const payment = row.recovery_payment as Row | null;
  const net = payment && projectBrokerRecoveryDisplay(payment,{
    source:text(payment.source),eventDate:String(payment.date),eventType:String(row.event_type),
    quantityDelta:text(row.quantity_delta),
  })?.cashSettlement;
  return { ...base, quantityDelta: text(row.quantity_delta) ?? q, price, fxRate: toNumber(row.fx_rate),
    ...(net ? {charges:net.currency === "KRW" ? {netSettlementKrw:net.amount} : {netSettlementUsd:net.amount}} : {}),
    flowKrw: grossKrw === null ? null : sign * Math.abs(grossKrw) };
}

function tradeMarks(ends: readonly Row[], observations: readonly PerformanceObservation[]) {
  const executionEnds = new Map<string, {date: string; at: number; saved: number; revision: number | null}>();
  for (const row of ends) {
    if (typeof row.execution_end_at !== "string") continue;
    const at = new Date(row.execution_end_at);
    if (Number.isFinite(at.getTime())) {
      executionEnds.set(String(row.account_id) + "/" + resolveSnapshotCycle(at).snapshotDate,
        { date: String(row.date), at: at.getTime(), saved: Date.parse(String(row.captured_at)), revision: toNumber(row.applied_revision) });
    }
  }
  // Translate only a recorded foreign execution at its own service-day portfolio mark.
  // This is a reporting convention, not an inferred exchange or settlement.
  const closeRates = new Map<string, Set<number>>();
  for (const [index, observation] of observations.entries()) {
    if (observation.at || observation.expectedPositions !== observation.positions.length) continue;
    const rates = new Set(observation.positions.flatMap(p => p.currency === "USD" && p.fxRate !== null &&
      Number.isFinite(p.fxRate) && p.fxRate > 0 ? [p.fxRate] : []));
    // A final sale can leave no USD position at this close. The same completed
    // portfolio snapshot retains the FX quote used by its writer.
    const portfolioRate = toNumber(ends[index].portfolio_usd_krw);
    if (portfolioRate !== null && portfolioRate > 0) rates.add(portfolioRate);
    const { frame_at: cutoff, native_fx: evidence } = ends[index];
    if (typeof cutoff === "string" && Array.isArray(evidence) &&
        Date.parse(cutoff) === Date.parse(observation.date + "T22:00:00Z")) {
      const fixes = evidence.filter((row: FxEvidence) => row?.fixing?.serviceDate === resolveSnapshotCycle(new Date(cutoff)).snapshotDate
        && Date.parse(row.fixing.cutoffAt) === Date.parse(cutoff));
      if (fixes.length) {
        const fx = fxFactor("USD","KRW",cutoff,fixes,SNAPSHOT_FX_REFERENCE_MAX_AGE_MS);
        if (!fx.ok) continue;
        rates.add(fx.value.toNumber());
      }
    }
    closeRates.set(observation.accountId + "/" + observation.date, rates);
  }
  return { executionEnds, closeRates };
}

async function loadReferences(times: string[], observed: string) {
  const { readNativeInvestmentFx } = await import("@/db/queries/native-investment-basis");
  return readNativeInvestmentFx(times, observed);
}

async function performanceTrades(trades: readonly Row[], range: PeriodAttributionRange,
  { executionEnds, closeRates }: ReturnType<typeof tradeMarks>, includes?: ReturnType<typeof canonicalBasketIncludes>,
  byNow?: (row: Row, at: unknown) => boolean, observed = new Date().toISOString(), readFx = loadReferences): Promise<PerformanceTrade[]> {
  // Read one bounded series for the entire scoped ledger. A historical mark can
  // translate a legacy flow, but is not a native fill's exchange rate.
  const admitted = trades.flatMap(row => {
    // A current holdings writer values through its actual cycle_end_at,
    // including executions exactly at that instant. A retrospective cutoff
    // uses the usual exclusive 07:00 boundary regardless of when it was saved.
    const previousClose = executionEnds.get(String(row.account_id) + "/" + String(row.date));
    const nativeEvent = row.native_event as {dateEvidence?: unknown} | null;
    const exact = typeof row.executed_at === "string" && !nativeEvent?.dateEvidence;
    // Replaying an unrelated mutation restamps every effective entry. Compare
    // the immutable operation with the capture, including a verified repair.
    const sequence = toNumber(row.original_sequence);
    const included = previousClose && (Date.parse(String(row.entered_at)) <= previousClose.saved ||
      (nativeEvent && sequence !== null && sequence > 0 && sequence <= (previousClose.revision ?? 0)));
    const date = previousClose && exact && included && Date.parse(String(row.executed_at)) <= previousClose.at
      ? previousClose.date : String(row.date);
    if (date < range.start || date > range.end || byNow && !byNow(row, exact ? row.executed_at : null)) return [];
    return [{row,date,nativeEvent}];
  });
  const times = admitted.flatMap(({row}) => {
    const event = row.native_event as (NativeTradeInput & { at: string; dateEvidence?: unknown }) | null;
    return event?.currency === "USD" && !event.executionGrossKrw && !event.reportedFxRate &&
      !event.fractionalOrder?.reportedFxRate && event.settlement?.currency !== "KRW" &&
      Number.isFinite(Date.parse(event.at)) ? [executionEvidenceAt(event.at, !!event.dateEvidence, observed)] : [];
  });
  // A failed read must reach the durable worker. Only a successful empty
  // result is evidence that the reference was unavailable.
  const references = times.length ? await readFx(times, observed) : [];
  return admitted.flatMap(({row,date,nativeEvent}) => {
    const leg:PerformanceTrade = { ...trade(row, references, observed), date };
    if (includes && !includes(leg)) return [];
    if (nativeEvent) return leg;
    const rates = closeRates.get(leg.accountId + "/" + leg.date);
    if (leg.charges && "netSettlementUsd" in leg.charges && rates?.size === 1)
      leg.charges = {...leg.charges,referenceFx:[...rates][0]};
    if (leg.currency !== "USD" || leg.flowKrw !== null || leg.fxRate !== null ||
        !leg.price || !leg.quantityDelta || rates?.size !== 1) return leg;
    return { ...leg, fxRate: [...rates][0], closingFx: true };
  });
}

type AttributionRequest = {
  tenantContext: TenantContext; scope: PortfolioAnalysisScope; range: PeriodAttributionRange;
};
function reviewedExecutions(row: Row, obs: PerformanceObservation) {
  const raw = (row.canonical_receipt as Row).reviewedTrades;
  const verified = projectReviewedHistoryTrades(raw);
  if (!verified || !Array.isArray(raw) || !raw.every(r => typeof r?.assetId === "string" && r.assetId)) return null;
  return verified.map((t,i) => ({ ...reviewedAttributionTrade(t,obs.date,obs.accountId),assetId:raw[i].assetId }));
}

// A reviewed statement can explicitly identify a fill keyed the next day.
// Move only its cost lookup. The principal and both original dates remain
// unchanged. The SQL window includes tomorrow even for a clipped chart.
function statementCosts(legs: PerformanceTrade[], trades: readonly Row[], ends: readonly Row[],
  replaced: Set<string>, end: string, observed: string, includes?: ReturnType<typeof canonicalBasketIncludes>) {
  const links = new Map<string, Row>();
  const following = new Set<string>();
  for (const row of ends) {
    const receipt = row.canonical_receipt as Row | null;
    if (String(row.date) > end && parseCanonicalClose(receipt,String(row.date)))
      following.add(row.account_id + "/" + row.date);
    if (receipt?.statementLinks && replaced.has(row.account_id + "/" + row.date))
      links.set(row.account_id + "/" + cutoffDateForValuation(String(row.date)),receipt);
  }
  if (!links.size) return legs;
  const inputs = [...legs];
  for (const row of trades) {
    const event = row.native_event as NativeEvent | null;
    if (event?.type !== "buy" || !event.id || event.assetId !== row.asset_id) continue;
    const key = row.account_id + "/" + row.date;
    const receipt = links.get(key);
    if (!receipt || !(replaced.has(key) || following.has(key))) continue;
    const date = String(receipt.date);
    const proof = (receipt.statementLinks as Row)[event.id];
    if (!statementExecution(event,proof,date,String(receipt.reviewEvidenceHash))) continue;
    // Match against the unmodified approved trade. Its original unit is
    // part of the reviewed principal, not the later statement quote.
    const matches = inputs.filter(t => t.accountId === row.account_id && t.charges?.eventId === event.id);
    if (matches.length === 1 && matches[0].date === row.date) {
      inputs[inputs.indexOf(matches[0])] = {...matches[0],date};
    } else if (!matches.length && String(row.date) > end) {
      const leg = trade(row,[],observed);
      if (!includes || includes(leg)) inputs.push({...leg,date});
    }
  }
  return inputs;
}
export async function readPeriodAttribution(request: AttributionRequest) {
  return buildPeriodAttribution(request.range, await readAttributionEvidence(request));
}

export async function readAttributionEvidence({ tenantContext, scope, range }: AttributionRequest, mode: "attribution" | "monthly" = "attribution") {
  const monthly = mode === "monthly";
  if (scope.kind === "portfolio_group") throw new Error("period_attribution_group_unsupported");
  const account = scope.kind === "account" ? scope.accountId : null;
  const period = [account, range.start, range.end];
  // A previous valuation day is needed to calculate the first day's impact.
  // Its next-morning cutoff is the valuation range's start date.
  const [accounts, ends, events, reviews, scopes] = await runTenantReadTransaction(tenantContext.ownerUserId, tx => [
    tx.query(ATTRIBUTION_ACCOUNTS_SQL, [account]),
    tx.query(monthly ? MONTHLY_ENDS_SQL : ATTRIBUTION_ENDS_SQL, period),
    tx.query(PERFORMANCE_TRADES_SQL, period),
    ...(account ? [tx.query(ACCOUNT_HISTORY_ATTRIBUTION_SQL, [tenantContext.ownerUserId, account, range.start, cutoffDateForValuation(range.end)]),
      tx.query(CANONICAL_CLOSE_SCOPE_SQL,[account, range.end])] : []),
  ], "RepeatableRead");
  const review = account && joinReviewPages(reviews ?? [], "attribution");
  const scopeReceipt = parseCanonicalClose(scopes?.[0]?.receipt, String(scopes?.[0]?.date));
  const includes = scopeReceipt && (scopeReceipt.excludedLabels.length || scopeReceipt.excludedTickers.length)
    ? canonicalBasketIncludes(scopeReceipt) : undefined;
  const canonicalDays = new Set<string>();
  let hasExclusions = !!includes || !!(review && (review.excludedLabels.length || review.excludedTickers?.length));
  const savedTrades: AttributionTrade[] = [];
  const observations = ends.map((row): PerformanceObservation => {
    const base = observation(row, tenantContext.ownerUserId);
    const exactFrame = !row.frame_at || Date.parse(String(row.frame_at)) === Date.parse(base.date + "T22:00:00Z");
    const obs = { ...base, source: row.frame_at ? "native_ledger_cutoff" : String(row.source),
      expectedPositions: !monthly || exactFrame ? base.expectedPositions : null,
      recoveryOpeningKrw: toNumber(row.recovery_opening_krw) };
    const receipt = parseCanonicalClose(row.canonical_receipt, obs.date);
    if (monthly && row.canonical_receipt != null && !receipt) {
      return { ...obs, expectedPositions: null, reviewed: { valueKrw: null, estimated: false, tradesKnown: false } };
    }
    if (!receipt) return filterClosingBasket(obs, includes);
    hasExclusions ||= !!(receipt.excludedLabels.length || receipt.excludedTickers.length);
    const verified = reviewedExecutions(row, obs);
    const known = !!verified;
    if (verified) savedTrades.push(...verified);
    canonicalDays.add(obs.accountId + "/" + obs.date);
    return { ...obs, reviewed: { valueKrw: toNumber(row.close_value), estimated: receipt.reviewEstimated, tradesKnown: known, materialized: true as const } };
  });
  const executions = await performanceTrades(events, range, tradeMarks(ends, observations), includes);
  const trades = [...executions.filter(row => !canonicalDays.has(row.accountId + "/" + row.date)), ...savedTrades];
  const owned = accounts.map(a => ({ id: String(a.id), name: String(a.name) }));
  if (monthly && ((reviews?.length && !review) || (scopes?.length && !scopeReceipt))) {
    // Invalid approved evidence must not silently give authority to the original ledger.
    return { accounts: [], observations: [], trades: [] };
  }
  if (review && accounts.some(row => row.id === account)) {
    const matches = (row: {accountId: string; date: string}) => row.accountId === account &&
      withinReviewedValuationDates(review, row.date) && !canonicalDays.has(row.accountId + "/" + row.date);
    const overlay = review.points.filter(p => !canonicalDays.has(account + "/" + valuationDateForCutoff(p.date)));
    const reviewedObservations = overlay.map(point => ({
      date: valuationDateForCutoff(point.date), source: review.source, accountId: account, expectedPositions: point.positions?.length ?? null,
      positions: point.positions?.map(reviewedAttributionPosition) ?? [],
      reviewed: { valueKrw: point.valueKrw, estimated: point.estimated, tradesKnown: !!point.trades },
    } satisfies PerformanceObservation));
    return {
      accounts: owned, hasExclusions,
      observations: [...observations.filter(row => !matches(row)), ...reviewedObservations],
      trades: [...trades.filter(row => !matches(row)),
        ...overlay.flatMap(point => (point.trades ?? []).map(row => reviewedAttributionTrade(row, valuationDateForCutoff(point.date), account)))],
    };
  }
  return { accounts: owned, observations, trades, hasExclusions };
}

function performanceObservation(row: Row, ownerId: string): PerformanceObservation {
  const result = observation(row, ownerId);
  if (!row.frame_at) return { ...result, source: String(row.source), recoveryOpeningKrw: toNumber(row.recovery_opening_krw) };
  const positions: TrackedNativePosition[] = Array.isArray(row.positions) ? row.positions : [];
  const cash = positions.filter(p => p?.kind === "cash");
  // Both balances (including explicit zero) are stored by the native cutoff writer.
  // A holdings subtotal is never a proxy for an account with cash.
  const cashComplete = cash.length === 2 && ["KRW", "USD"].every(currency => cash.some(p =>
    p.id === "cash:" + result.accountId + ":" + currency && p.observation?.currency === currency &&
    p.observation.source === "native_ledger_cash" && p.observation.price === "1"));
  const cutoff = Date.parse(String(row.frame_at));
  const valid = cashComplete && cutoff === Date.parse(result.date + "T22:00:00Z") &&
    Array.isArray(row.available_currencies) && row.available_currencies.includes("KRW");
  return { ...result, source: "native_ledger_cutoff", at: String(row.frame_at),
    expectedPositions: valid ? result.expectedPositions : null };
}

function performanceFlows(rows: readonly Row[], ends: readonly Row[], accounts: readonly Row[]): PerformanceFlow[] {
  const withinScope = new Set(accounts.map(a => a.id));
  const fx = new Map<string, FxEvidence[]>();
  for (const end of ends) if (Array.isArray(end.native_fx)) {
    fx.set(String(end.account_id) + "/" + String(end.date), end.native_fx);
  }
  const transfers = new Map<unknown, Row[]>();
  for (const row of rows) if (row.type === "transfer") {
    const pair = transfers.get(row.transfer_id) ?? [];
    pair.push(row); transfers.set(row.transfer_id, pair);
  }
  const flows: PerformanceFlow[] = [];
  for (const row of rows) {
    const date = String(row.date), at = String(row.at), accountId = String(row.account_id);
    const sign = row.type === "deposit" || row.direction === "in" ? 1 : -1;
    const leg = Array.isArray(row.legs) && row.legs.length === 1 ? row.legs[0] : null;
    const amount = toNumber(row.amount);
    const admitted = leg && amount !== null && amount > 0 && leg.currency === row.currency &&
      leg.kind === (row.type === "transfer" ? "transfer" : "external") && toNumber(leg.delta) === sign * amount;
    if (!admitted || !isCurrency(row.currency) ||
        row.type === "transfer" && (!text(row.peer) || !text(row.transfer_id) || !["in", "out"].includes(String(row.direction)))) {
      flows.push({ date, accountId, at, amountKrw: null }); continue;
    }
    if (row.type === "transfer" && withinScope.has(row.peer)) {
      const pair = transfers.get(row.transfer_id) ?? [];
      if (pair.length !== 2 || !pair.some(other => other.account_id === row.peer && other.peer === row.account_id &&
        other.at === row.at && other.currency === row.currency && toNumber(other.amount) === amount && other.direction !== row.direction)) {
        flows.push({ date, accountId, at, amountKrw: null });
      }
      continue;
    }
    const previous = new Date(Date.parse(date + "T00:00:00Z") - 86_400_000).toISOString().slice(0,10);
    const closeFx = fx.get(accountId + "/" + date) ?? [];
    const cutoff = date + "T22:00:00Z";
    const fixing = closeFx.filter(item => item.fixing && Date.parse(item.fixing.cutoffAt) === Date.parse(cutoff));
    const evidence = [...(fx.get(accountId + "/" + previous) ?? []), ...closeFx].filter(item => !item.fixing);
    // The event time still weights the cash flow. Translate its native amount at
    // this day's shared reporting rate without treating it as a currency trade.
    const rate = fixing.length ? fxFactor(row.currency, "KRW", cutoff, fixing, SNAPSHOT_FX_REFERENCE_MAX_AGE_MS)
      : fxFactor(row.currency, "KRW", at, row.date_only ? evidence.filter(item => item.kind === "daily_reference") : evidence,
        SNAPSHOT_FX_REFERENCE_MAX_AGE_MS);
    flows.push({ date, accountId, at, amountKrw: rate.ok ? sign * amount * rate.value.toNumber() : null });
  }
  return flows;
}

type PerformanceReadRequest = {
  includeMoneyWeighted?: boolean;
  includeRecorded?: boolean;
  tenantContext: TenantContext; scope: PortfolioAnalysisScope; range: PeriodAttributionRange;
  readFx?: typeof loadReferences;
  readPaymentFx?: typeof import("@/db/queries/daily-valuation-fx").readPaymentFixings;
  now?: Date; includeLive?: boolean; onClosedEvidence?: (rows: readonly {date: string; snapshotId: string}[]) => void;
};
export async function readPeriodPerformance(request: PerformanceReadRequest) {
  return performanceRange(request, true, false, request.includeMoneyWeighted ? request.range : undefined);
}
async function performanceRange({ tenantContext, scope, range, now = new Date(), includeLive = true, onClosedEvidence, readFx, readPaymentFx, includeRecorded }: PerformanceReadRequest,
  canExpand: boolean, supplements = false, measurement?: PeriodAttributionRange): Promise<PeriodPerformance> {
  if (scope.kind === "portfolio_group") throw new Error("period_performance_group_unsupported");
  const account = scope.kind === "account" ? scope.accountId : null;
  const params = [account, range.start, range.end];
  const serviceDay = resolveSnapshotCycle(now).snapshotDate;
  const open = includeLive && range.start <= serviceDay && serviceDay <= range.end &&
    now.getTime() > Date.parse(serviceDay + "T07:00:00+09:00");
  const readRecovery = includeLive && account !== null;
  // A price-only revision leaves quantities unchanged. Read the validity
  // of the saved closes and their effective fills at one database snapshot.
  const closeParams = includeRecorded && account && range.end < serviceDay
    ? [account,range.start,cutoffDateForValuation(range.end)] : params;
  const [accounts, allEnds, trades, cash, ...extra] = await runTenantReadTransaction(tenantContext.ownerUserId, tx => [
    tx.query(PERFORMANCE_ACCOUNTS_SQL, [account]), tx.query(PERFORMANCE_ENDS_SQL, closeParams),
    tx.query(measurement ? MONEY_WEIGHTED_TRADES_SQL : PERFORMANCE_TRADES_SQL, params), tx.query(PERFORMANCE_CASH_SQL, params),
    ...(open ? [tx.query(PERFORMANCE_LIVE_SCOPE_SQL, [account])] : []),
    ...(readRecovery ? [tx.query(ownedRecoveredReturnSql(true, supplements), [tenantContext.ownerUserId, account, range.start, range.end])] : []),
    ...(account ? [tx.query(CANONICAL_CLOSE_SCOPE_SQL, [account, range.end])] : []),
    ...(includeRecorded ? [tx.query(PERFORMANCE_INCOME_SQL, params)] : []),
  ], "RepeatableRead");
  const ends = allEnds.filter(row => String(row.date) <= range.end);
  const payments = includeRecorded ? extra.pop() ?? [] : [];
  const guards = open ? extra[0] : undefined;
  const recoveryRow = readRecovery ? extra[open ? 1 : 0]?.[0] : undefined;
  const scopeRow = account ? extra.at(-1)?.[0] : undefined;
  const receipt = parseCanonicalClose(scopeRow?.receipt, String(scopeRow?.date));
  // Stored returns can resume from a corrected close. Its payment and
  // expense adjustments must instead be replayed from the same opening.
  const withinLimit = (date: string) => Date.parse(range.end) - Date.parse(date) < MAX_PERFORMANCE_DAYS * 86_400_000;
  const opening = includeRecorded && receipt?.segment && withinLimit(receipt.segment)
    ? receipt.segment : receipt?.date;
  if (canExpand && opening && opening < range.start && withinLimit(opening)) {
    const full = await performanceRange({ tenantContext, scope, range: {start:opening,end:range.end}, now, includeLive, onClosedEvidence, readFx, readPaymentFx, includeRecorded }, false, false, measurement);
    return { ...full, range, points: full.points.filter(p => p.date >= range.start),
      gaps: full.gaps.filter(g => g.end >= range.start).map(g => ({ ...g,start: g.start < range.start ? range.start : g.start })) };
  }
  if (!receipt && !supplements && needsRecoverySupplement(recoveryRow)) {
    // Repeat the owner-scoped snapshot as a unit. Do not splice an older
    // endpoint into a newer trade revision if a correction raced the read.
    return performanceRange({tenantContext, scope, range, now, includeLive, onClosedEvidence, readFx, readPaymentFx, includeRecorded}, canExpand, true, measurement);
  }
  const recovery = account && !receipt ? recoveredCurveAtClose(recoveryRow, ends, account) : null;
  onClosedEvidence?.(ends.flatMap(row => typeof row.snapshot_id === "string" ? [{ date: String(row.date), snapshotId: row.snapshot_id }] : []));
  const includes = receipt && (receipt.excludedLabels.length || receipt.excludedTickers.length) ? canonicalBasketIncludes(receipt) : undefined;
  const observations = ends.map(row => {
    const obs = performanceObservation(row, tenantContext.ownerUserId);
    const saved = account && parseCanonicalClose(row.canonical_receipt, obs.date);
    return saved ? { ...obs, canonicalClose:saved, recoveryOpeningKrw:toNumber(row.close_value) } : filterClosingBasket(obs, includes);
  });
  if (recovery) {
    const opening = observations.find(o => o.accountId === account && o.date === recovery.baseDate);
    if (opening && !opening.at) opening.recoveryOpeningKrw = recovery.points[0].valueKrw;
  }
  const fxEnds: Row[] = [...ends];
  const marks = tradeMarks(ends, observations);
  const { executionEnds, closeRates } = marks;
  const holdings = accounts.every(row => row.holdings === true);
  if (open && accounts.length && guards?.length && (holdings || accounts.every(row => row.holdings === false)) &&
      accounts.every(a => guards.some(row => row.account_id === a.id)) &&
      accounts.every(a => ends.some(row => row.account_id === a.id && String(row.date) < serviceDay)) &&
      !ends.some(row => row.date === serviceDay) &&
      accounts.every(a => (executionEnds.get(a.id + "/" + serviceDay)?.at ?? 0) < now.getTime())) {
    // Market data and the current ledger are re-read with server-owned scope.
    // A failed price read only affects the provisional tip.
    const latest = new Map<string, { at: string; observation: PerformanceObservation }>();
    for (const [i, observation] of observations.entries()) {
      if (observation.date < serviceDay && observation.expectedPositions === observation.positions.length &&
          typeof ends[i].captured_at === "string") latest.set(observation.accountId, { at: String(ends[i].captured_at), observation });
    }
    const evidence = await readPerformanceMarks(tenantContext, scope, now, holdings, latest).catch(() => null);
    const live = evidence && performanceLiveFrame(evidence, tenantContext.ownerUserId, guards, holdings, serviceDay, now.toISOString());
    if (live) {
      observations.push(...live.observations.map(row => filterClosingBasket(row, includes)));
      for (const observation of live.observations) {
        if (live.portfolioUsdKrw !== null) closeRates.set(observation.accountId + "/" + serviceDay, new Set([live.portfolioUsdKrw]));
        fxEnds.push({ account_id: observation.accountId, date: serviceDay, native_fx: live.fx });
      }
    }
  }
  const byNow = (row: Row, at: unknown) => !open || row.date !== serviceDay || at == null || Date.parse(String(at)) <= now.getTime();
  const executions = holdings ? await performanceTrades(trades, range, marks, includes, byNow, now.toISOString(), readFx) : [];
  const result = buildPeriodPerformance(range, {
    accounts: accounts.map(a => ({ id: String(a.id), holdings: a.holdings === true })),
    observations, trades: executions,
    cashFlows: performanceFlows(cash.filter(row => byNow(row, row.at)), fxEnds, accounts),
  });
  const base = recovery && account ? joinRecoveredPerformance(result, recovery, account, observations) : result;
  if (!holdings || !includeRecorded || (scopeRow && !receipt))
    return measurement ? {...base, moneyWeighted:moneyWeighted(measurement,base)} : base;
  // Approved statements replace all executions on that date, never augment them.
  const replaced = new Set<string>(), approved: PerformanceTrade[] = [];
  const reviewed = observations.map((obs,i) => {
    if (!obs.canonicalClose) return obs;
    const rows = reviewedExecutions(ends[i], obs);
    replaced.add(obs.accountId + "/" + obs.date);
    if (rows) approved.push(...rows);
    return { ...obs, reviewed:{valueKrw:obs.recoveryOpeningKrw ?? null, estimated:obs.canonicalClose.reviewEstimated, tradesKnown:!!rows} };
  });
  const receipts: ReceiptRow[] = payments.flatMap(row => {
    const asset = {name:text(row.name),ticker:text(row.ticker)};
    if (includes && !includes(asset)) return [];
    return [{ accountId:String(row.account_id),date:String(row.date),event:row.event as ReceiptRow["event"],
      uncertain:!!includes && !asset.name && !asset.ticker }];
  });
  const unpaidFx = receipts.filter(({event,uncertain})=> !uncertain && event.currency==="USD" &&
    event.income && !event.income.actualKrw && !event.income.reportedFxRate);
  if (unpaidFx.length) {
    const dates = [...new Set(unpaidFx.map(row=>cutoffDateForValuation(row.date)))];
    const lookup = readPaymentFx ?? (await import("@/db/queries/daily-valuation-fx")).readPaymentFixings;
    const rates = await lookup(dates).catch(()=>[]);
    const byDate = new Map(rates.map(r=>[valuationDateForCutoff(r.day),r.rate]));
    for (const payment of unpaidFx) payment.fixing = byDate.get(payment.date);
  }
  const evidence = {accounts:accounts.map(a=>String(a.id)),observations:reviewed,receipts,
    trades:recordedExecutions(statementCosts(executions,trades,allEnds,replaced,range.end,now.toISOString(),includes), replaced, approved, closeRates)};
  const recorded = withRecordedPerformance(base,evidence);
  return measurement ? {...recorded, moneyWeighted:moneyWeighted(measurement,recorded,evidence)} : recorded;
}
