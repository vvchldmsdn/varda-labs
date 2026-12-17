import { currentKstDate } from "../current-kst-date.ts";
import { calculateUnitModifiedDietz } from "../investment-lab-modified-dietz.ts";
import { Decimal } from "../money.ts";
import { resolveKrwFxRate } from "../portfolio-math.ts";
import { isRiskDate } from "../portfolio-risk-calendar.ts";
import { cutoffDateForValuation, liveHistoryDate, valuationDateForCutoff } from "./history-date.ts";
import { validateAttributionRange, type PeriodAttributionRange } from "./period-attribution.ts";
import {
  holdingTradeAmount, performanceFrame, reconcileHoldingFlows,
  type PerformanceObservation, type PerformanceTrade,
} from "./period-performance.ts";

type Issue = "opening" | "closing" | "trade" | "valuation" | "capital" | "scope" | "coverage";
export type MonthlyPayout = { paidOn: string; netKrw: string | null };
export type MonthlyValuation = {
  openingDate: string;
  closingDate: string | null;
  openingValueKrw: number | null;
  closingValueKrw: number | null;
  buysKrw: number | null;
  sellsKrw: number | null;
  netBuyKrw: number | null;
  profitKrw: number | null;
  returnPct: number | null;
  incomeReturnPct: number | null;
  estimated: boolean;
  reviewed: boolean;
  issues: Issue[];
};

type Evidence = {
  accounts: { id: string }[];
  observations: PerformanceObservation[];
  trades: PerformanceTrade[];
  hasExclusions?: boolean;
};

/** A morning cutoff on D+1 closes D. Do not use the still-open day, even
 * when the request covers an entire calendar month. */
export function monthlyWindow(range: PeriodAttributionRange, now: Date) {
  const month = range.start.slice(0, 7);
  const current = currentKstDate(now).slice(0, 7);
  if (month > current || !range.start.endsWith("-01") || range.end.slice(0, 7) !== month ||
      !validateAttributionRange(range, range.end, 31)) throw new RangeError("invalid_monthly_range");
  const lastClosed = valuationDateForCutoff(liveHistoryDate(now));
  return {
    start: range.start, end: range.end < lastClosed ? range.end : lastClosed, requestedEnd: range.end,
    openingDate: valuationDateForCutoff(range.start), current: month === current,
  };
}

function measured(row: PerformanceObservation) {
  // The approved total is independent evidence, even if the instrument
  // breakdown needed to reconcile the next interval is unavailable.
  const frame = performanceFrame(row);
  const valid = frame && row.positions.every(p => resolveKrwFxRate(p.currency, p.fxRate).ok);
  const reviewed = row.reviewed?.valueKrw;
  if (row.reviewed) {
    const value = reviewed != null && Number.isFinite(reviewed) && reviewed >= 0 ? reviewed : null;
    return { row, value, frame: valid && value !== null && Math.round(frame.value) === Math.round(value) ? frame : null };
  }
  return { row, value: valid ? frame.value : null, frame: valid ? frame : null };
}

type LinkedPeriod = Extract<ReturnType<typeof calculateUnitModifiedDietz>, {status: "ready"}>["periods"][number];

/** Add income only to the interval containing its payment date. The next
 * denominator still starts with the measured securities, without cash. */
function withIncome(periods: readonly LinkedPeriod[], payouts: readonly MonthlyPayout[] | undefined) {
  if (!payouts || !periods.length) return null;
  let growth = 1;
  if (payouts.some(p => !isRiskDate(p.paidOn))) return null;
  for (const period of periods) {
    let income = Decimal.from(0);
    for (const { paidOn, netKrw } of payouts) {
      if (paidOn <= period.startServiceDate || paidOn > period.endServiceDate) continue;
      if (netKrw === null || !/^\d+(?:\.\d+)?$/.test(netKrw)) return null;
      try { income = income.add(netKrw); } catch { return null; }
    }
    growth *= 1 + period.periodReturn + income.toNumber() / period.denominator;
  }
  const pct = (growth - 1) * 100;
  return Number.isFinite(pct) ? pct : null;
}

export function buildMonthlyValuation(window: ReturnType<typeof monthlyWindow>, accountId: string,
  evidence: Evidence, payouts?: readonly MonthlyPayout[]): MonthlyValuation {
  const result = calculateMonth(window, accountId, evidence, payouts);
  // Receipts are account-wide. A payment date and amount cannot establish
  // membership in the approved subset of securities at that date.
  const end = result.closingDate;
  if (evidence.hasExclusions && end && payouts?.some(row => row.paidOn >= window.start && row.paidOn <= end)) {
    result.incomeReturnPct = null;
    result.issues.push("coverage");
  }
  return result;
}

function calculateMonth(window: ReturnType<typeof monthlyWindow>, accountId: string,
  evidence: Evidence, payouts?: readonly MonthlyPayout[]): MonthlyValuation {
  const { openingDate, start, end, current } = window;
  const result: MonthlyValuation = {
    openingDate, closingDate: null, openingValueKrw: null, closingValueKrw: null,
    buysKrw: null, sellsKrw: null, netBuyKrw: null, profitKrw: null, returnPct: null, incomeReturnPct: null,
    estimated: false, reviewed: false, issues: [],
  };
  if (evidence.accounts.length !== 1 || evidence.accounts[0].id !== accountId ||
      evidence.observations.some(row => row.accountId !== accountId) ||
      evidence.trades.some(row => row.accountId !== accountId)) return { ...result, issues: ["scope"] };
  const marks = evidence.observations.filter(row => row.date >= openingDate && row.date <= end)
    .sort((a,b) => a.date.localeCompare(b.date)).map(measured);
  if (marks.some(({row}, index) => row.date === marks[index - 1]?.row.date)) {
    return { ...result, issues: ["valuation"] };
  }
  const opening = marks.find(m => m.row.date === openingDate);
  const closing = marks.findLast(m => m.row.date >= start && (current || m.row.date === window.requestedEnd) && m.value !== null);
  result.openingValueKrw = opening?.value ?? null;
  result.closingValueKrw = closing?.value ?? null;
  result.closingDate = closing?.row.date ?? null;
  if (result.openingValueKrw === null) result.issues.push("opening");
  if (result.closingDate === null) result.issues.push("closing");

  const through = result.closingDate ?? end;
  const observed = marks.filter(m => m.row.date <= through);
  result.reviewed = observed.some(m => !!m.row.reviewed);
  result.estimated = observed.some(m => m.row.reviewed?.estimated || m.row.positions.some(p => p.carriedMark));
  if (!closing && (current || end < window.requestedEnd)) return result;

  const trades = evidence.trades.filter(t => t.date >= start && t.date <= through);
  result.estimated ||= trades.some(t => t.closingFx);
  if (observed.some(m => m.row.date >= start && m.row.reviewed && !m.row.reviewed.tradesKnown)) {
    result.issues.push("trade");
    return result;
  }
  // A missing calendar mark can be spanned by two observed values and ALL
  // intervening executions. An explicitly rejected mark cannot be skipped.
  const flows: Parameters<typeof reconcileHoldingFlows>[3] = [];
  if (observed.some(m => !m.frame)) result.issues.push("valuation");
  for (let i = 1; i < observed.length; i++) {
    const before = observed[i - 1], after = observed[i];
    if (before.row.source !== after.row.source) {
      result.issues.push("scope");
      return result;
    }
    if (!before.frame || !after.frame) continue;
    const legs = trades.filter(t => t.date > before.row.date && t.date <= after.row.date);
    const issue = reconcileHoldingFlows(before.frame, after.frame, legs, flows);
    if (issue) {
      result.issues.push(issue === "cash_flow" ? "valuation" : issue);
      return result;
    }
    result.estimated ||= cutoffDateForValuation(before.row.date) !== after.row.date;
  }

  let buys = 0, sells = 0;
  if (!result.issues.length) {
    for (const flow of flows) {
      if (flow.direction === "inflow") buys += flow.amount;
      else sells += flow.amount;
    }
  } else {
    // Executions can still be known without a prior month-end mark. Never
    // substitute an empty ledger for a missing reviewed statement.
    if (!trades.length) return result;
    for (const trade of trades) {
      const execution = holdingTradeAmount(trade);
      if (!execution) { result.issues.push("trade"); return result; }
      if (execution.amount > 0) buys += execution.amount;
      else sells -= execution.amount;
    }
  }
  if (!Number.isFinite(buys + sells)) { result.issues.push("trade"); return result; }
  result.buysKrw = buys;
  result.sellsKrw = sells;
  result.netBuyKrw = buys - sells;
  if (result.issues.length || result.openingValueKrw === null || result.closingValueKrw === null) return result;

  result.profitKrw = result.closingValueKrw - result.openingValueKrw - result.netBuyKrw;
  const linked = calculateUnitModifiedDietz({
    valuations: observed.map(m => ({ serviceDate: m.row.date, value: m.value! })), flows,
  });
  if (linked.status !== "ready" || !Number.isFinite(linked.totalReturn * 100)) result.issues.push("capital");
  else {
    result.returnPct = linked.totalReturn * 100;
    result.incomeReturnPct = withIncome(linked.periods, payouts);
  }
  return result;
}
