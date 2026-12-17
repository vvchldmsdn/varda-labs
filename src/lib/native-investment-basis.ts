import { Decimal } from "./money.ts";
import { nativeTradeImpactAt, projectNativeInvestmentEvent, resolveStoredNativeTrade, type NativeEvent, type NativePortfolioState } from "./native-portfolio-ledger.ts";
import { costLotsInReportingCurrency, type FxEvidence } from "./currency-valuation.ts";
import { datedExecution, executionEvidenceAt as evidenceAt, TRADE_REFERENCE_AGE_MS } from "./native-execution.ts";

export type InvestmentEntry = { id: string; accountId: string; recordedAt?: string | Date | null; data: { event: NativeEvent | { type: "opening"; at: string }; state: NativePortfolioState; effect?: unknown } };
export type InvestmentAccount = { id: string; state: NativePortfolioState | null; revision?: number };
export type InvestmentReadBoundary = { asOf?: string; boundary?: "before" | "inclusive" };
export const INVESTMENT_BASIS = "executed_consideration_excluding_cash_v1";

/** Effective, owner-filtered records only. Replay is in memory; original cash,
 * events and snapshots are never rewritten. Missing opening/order stays missing. */
export function projectInvestmentAccount(account: InvestmentAccount, entries: readonly InvestmentEntry[], options: InvestmentReadBoundary = {}) {
  if (!account.state) return null;
  const until = options.asOf === undefined ? Infinity : Date.parse(options.asOf);
  if (Number.isNaN(until)) throw new Error("investment_invalid_boundary");
  // Current holdings include every confirmed execution. Only a historical
  // cutoff inside a broker date needs proof of its intraday order.
  if (Number.isFinite(until) && entries.some(({accountId,data:{event}}) => {
    if (accountId !== account.id || event.type === "opening" || !event.dateEvidence) return false;
    const start = Date.parse(nativeTradeImpactAt(event.at, event.dateEvidence));
    return until < start + 86400000 && (until > start || options.boundary === "inclusive" && until === start);
  })) throw new Error("investment_execution_order_unknown");
  const rows = entries.filter(row => row.accountId === account.id && (Date.parse(row.data.event.at) < until || (options.boundary === "inclusive" && Date.parse(row.data.event.at) === until)))
    .toSorted((a, b) => a.data.state.sequence - b.data.state.sequence);
  if (!rows.length && until <= Date.parse(account.state.startedAt)) return null;
  const opening = rows[0];
  if (!opening || opening.data.event.type !== "opening" || opening.data.state.sequence !== 0 || opening.data.state.accountId !== account.id || opening.data.state.startedAt !== account.state.startedAt) throw new Error("investment_opening_missing");
  let state = structuredClone(opening.data.state);
  const projected: InvestmentEntry[] = [structuredClone(opening)];
  const seen = new Set([opening.id]);
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    if (seen.has(row.id) || row.data.state.accountId !== account.id || row.data.event.type === "opening" || row.data.state.sequence <= rows[i - 1].data.state.sequence) throw new Error("investment_ledger_ambiguous");
    seen.add(row.id);
    // A revision may change durable sequence numbers. Effective row order and
    // recorded final quantities remain authoritative, not synthetic cash.
    const result = projectNativeInvestmentEvent(state, { ...row.data.event, sequence: state.sequence + 1 });
    if (!result.ok) throw new Error("investment_" + result.reason);
    state = result.next;
    if (!sameQuantities(state, row.data.state)) throw new Error("investment_quantity_mismatch");
    projected.push({ ...row, data: { ...row.data, state, effect: result } });
  }
  // Voiding the sole fill leaves the immutable opening at seq 0. Only a
  // matching revision can advance the current command marker on that state.
  const openingOnly = options.asOf === undefined && rows.length === 1 && account.revision === account.state.sequence
    && account.state.at === state.at && account.state.cash.KRW === state.cash.KRW && account.state.cash.USD === state.cash.USD;
  const sourceSequence = openingOnly ? account.state.sequence : rows.at(-1)!.data.state.sequence;
  if (options.asOf === undefined && (!sameQuantities(state, account.state) || sourceSequence !== account.state.sequence)) throw new Error("investment_state_changed");
  return { basis: INVESTMENT_BASIS, state, entries: projected, sourceSequence };
}

export function investmentEventKey(e: NativeEvent) {
  return e.type === "buy" || e.type === "sell" ? JSON.stringify([e.type,e.at,e.assetId,e.currency,e.quantity,e.price ?? null,e.executionUnitPrice ?? null,e.executionTotal ?? null,e.settlement ?? null,e.settlementStatus ?? null,e.fee ?? null,e.tax ?? null,
    e.executionGrossKrw ?? null, e.reportedFxRate ?? e.fractionalOrder?.reportedFxRate ?? null]) : null;
}

/** Preserve finite decimals. A recurring lot fraction only reaches a Number
 * at the legacy reporting boundary, after computing the exact sale result. */
function reportingAmount(amount: Decimal) {
  try { return amount.toExactString(); }
  catch { return amount.toNumber().toString(); }
}

function sameQuantities(a: NativePortfolioState, b: NativePortfolioState) {
  return a.positions.length === b.positions.length && a.positions.every(p => b.positions.some(q => p.assetId === q.assetId && p.currency === q.currency && Decimal.from(p.quantity).compare(q.quantity) === 0));
}

/** Uses acquisition/execution-time FX, never today's FX for historical costs.
 * KRW is the existing legacy return DTO basis. Native exact evidence stays in
 * the replay; its public number boundary is unchanged. */
export function investmentKrwEvidence(projected: NonNullable<ReturnType<typeof projectInvestmentAccount>>, fx: readonly FxEvidence[], asOf: string) {
  const historical = fx.filter(row => row.kind === "daily_reference" && !row.fixing);
  const cost = (lots: Parameters<typeof costLotsInReportingCurrency>[0], at: string) => {
    const admitted = lots?.map(lot => {
      const observed = evidenceAt(lot.at, !!lot.dateEvidence, at);
      return observed === lot.at ? lot : { ...lot, at: observed };
    }) ?? null;
    return costLotsInReportingCurrency(admitted, "KRW", historical, TRADE_REFERENCE_AGE_MS, at);
  };
  const estimated = (lots: Parameters<typeof cost>[0]) =>
    lots?.some(lot => lot.source === "reviewed_flow_estimate" || lot.currency === "USD");
  const positions = projected.state.positions.map(p => {
    const c = cost(p.costLots, asOf);
    return { assetId: p.assetId, currency: p.currency, quantity: p.quantity, costKrw: c.ok ? reportingAmount(c.value) : null,
      ...(c.ok && estimated(p.costLots) && { costEstimated: true }) };
  });
  const trades = projected.entries.flatMap(row => {
    const e = row.data.event;
    if (e.type !== "buy" && e.type !== "sell") return [];
    const execution = resolveStoredNativeTrade(e), total = execution.legacyFxConflict ? null : execution.settlement ?? execution.calculatedConsideration;
    const at = evidenceAt(e.at, !!e.dateEvidence, asOf);
    const { grossKrw, source } = datedExecution(e, historical, asOf);
    const effect = row.data.effect as { realized?: { disposedCostLots: Parameters<typeof cost>[0] } | null };
    const disposed = effect?.realized ? cost(effect.realized.disposedCostLots, at) : null;
    const remaining = cost(row.data.state.positions.find(p => p.assetId === e.assetId)?.costLots ?? null, asOf);
    return [{ id: row.id, eventKey: investmentEventKey(e), amountKrw: grossKrw ? reportingAmount(grossKrw) : null,
      executionSource: source,
      costKrw: disposed?.ok ? reportingAmount(disposed.value) : null,
      ...(disposed?.ok && estimated(effect?.realized?.disposedCostLots ?? null) && { costEstimated: true }),
      realizedPnlKrw: disposed?.ok && grossKrw ? reportingAmount(grossKrw.sub(disposed.value)) : null,
      remainingCostKrw: remaining.ok ? reportingAmount(remaining.value) : null,
      consideration: total, basis: INVESTMENT_BASIS }];
  });
  return { positions, trades, basis: INVESTMENT_BASIS, sourceSequence: projected.sourceSequence };
}
