import { Decimal } from "../money.ts";
import type { PeriodAttributionRange } from "./period-attribution.ts";
import { holdingTradeAmount, performanceFrame, type PeriodPerformance, type PerformanceTrade } from "./period-performance.ts";
import { adjustments, chargeKeys, groupByAccountDate, withRecordedPerformance, type RecordedEvidence } from "./recorded-performance.ts";
import { solveXirr, verifiesXirr } from "./xirr.ts";

type Status = ReturnType<typeof solveXirr>["status"] | "short_period" | "missing_valuation" | "missing_fx" | "incomplete_history";
type Result = {
  startDate?: string; endDate?: string; elapsedDays?: number;
  status: Status;
  cumulativeReturnPct: number | null;
  annualizedReturnPct: number | null;
  annualizedStatus: Status;
};
export type MoneyWeighted = {
  basis: "invested_assets_excluding_cash"; currency: "KRW";
  startDate: string; endDate: string; elapsedDays: number; asOf: string | null;
  standard: Result; withIncomeAndCosts: Result;
  quality: {
    estimated: boolean; estimatedValuation: boolean; carriedMarks: boolean; provisional: boolean;
    confirmedCostsOnly: true;
    estimatedFx: boolean | null; missingFx: boolean | null; missingCosts: boolean | null; actualSettlements: number | null;
  };
};

const days = (from:string, to:string) => (Date.parse(to+"T00:00:00Z")-Date.parse(from+"T00:00:00Z"))/86400000;
const zero = Decimal.from(0);
function unavailable(status:Exclude<Status,"ready">): Result {
  return {status, annualizedStatus:status, cumulativeReturnPct:null, annualizedReturnPct:null};
}

type Calendar = Map<string,Decimal>;
function add(ledger:Calendar, date:string, amount:Decimal) {
  ledger.set(date,(ledger.get(date) ?? zero).add(amount));
}
// Both bases use the same selected events and valuations. A dividend paid
// after liquidation must not annualize a short trade on the gross basis.
function measure(ledger:Calendar):Result {
  const dates = [...ledger].filter(([,v])=>v.compare(0)!==0).map(([d])=>d).sort();
  if (dates.length<2) return unavailable("insufficient_data");
  const startDate = dates[0], endDate = dates[dates.length-1], elapsedDays = days(startDate,endDate);
  return {startDate,endDate,elapsedDays,...rates(ledger,elapsedDays)};
}
function rates(ledger:Calendar, elapsed:number):Result {
  if (elapsed < 30) return unavailable("short_period");
  try {
    const flows = Array.from(ledger,([date,value]) => ({date,amountKrw:value.toExactString()}));
    const root = solveXirr(flows);
    if (root.status !== "ready") return unavailable(root.status);
    const cumulative = 100*Math.expm1(root.logRate*(elapsed/365));
    const annual = elapsed < 365 ? null : 100*Math.expm1(root.logRate);
    if (!Number.isFinite(cumulative) || cumulative <= -100 ||
        (annual !== null && (!Number.isFinite(annual) || annual <= -100))) return unavailable("unresolved");
    if (!verifiesXirr(flows,Math.log1p(cumulative/100)*365/elapsed) ||
        (annual !== null && !verifiesXirr(flows,Math.log1p(annual/100)))) return unavailable("unresolved");
    return {status:"ready", cumulativeReturnPct:cumulative, annualizedReturnPct:annual,
      annualizedStatus:annual === null ? "short_period" : "ready"};
  } catch {
    return unavailable("unresolved");
  }
}

// The recorded series proves continuity (quantities, splits, reviewed fills,
// recording revisions). Its anchor can predate the requested window. Never
// substitute a more recent valid segment for a broken requested period.
export function moneyWeighted(range:PeriodAttributionRange, series:PeriodPerformance,
  evidence?:RecordedEvidence):MoneyWeighted {
  const {start,end} = range;
  const quality: MoneyWeighted["quality"] = {estimated:false, estimatedValuation:false, carriedMarks:false,
    confirmedCostsOnly:true, estimatedFx:null, provisional:false, missingFx:null, missingCosts:null, actualSettlements:null};
  const result:MoneyWeighted = {basis:"invested_assets_excluding_cash",currency:"KRW",
    startDate:start,endDate:end,elapsedDays:days(start,end),asOf:null,quality,
    standard:unavailable("incomplete_history"),withIncomeAndCosts:unavailable("incomplete_history")};
  const fail = (status:Exclude<Status,"ready">) => {
    if (status === "missing_fx") quality.missingFx = true;
    return {...result,standard:unavailable(status),withIncomeAndCosts:unavailable(status)};
  };
  try {
    if (!evidence || series.basis !== result.basis || !evidence.accounts.length) return result;
    const accounts = new Set(evidence.accounts);
    if (accounts.size !== evidence.accounts.length) return result;
    if (evidence.trades.length + evidence.receipts.length > 50000) return fail("unresolved");
    const marks = groupByAccountDate(evidence.observations);
    let opening = zero, closing = zero;
    const currencies = new Map<string,string>();
    for (const row of evidence.observations) {
      if (row.date < start || row.date > end || !accounts.has(row.accountId)) continue;
      quality.estimatedValuation ||= !!row.reviewed?.estimated;
      for (const p of row.positions) {
        quality.carriedMarks ||= !!p.carriedMark;
        if (p.currency) currencies.set(row.accountId+"/"+p.assetId,p.currency);
      }
    }
    quality.estimated = quality.estimatedValuation || quality.carriedMarks;
    const live = new Set<string | undefined>();
    for (const account of accounts) {
      for (const date of [start,end]) {
        const rows = marks.get(account+"/"+date);
        if (rows?.length !== 1 || rows[0].positions.some(p=>p.adjusted)) return fail("missing_valuation");
        const row = rows[0], frame = performanceFrame(row);
        if (!frame || (row.reviewed && (row.reviewed.valueKrw == null ||
          Math.round(row.reviewed.valueKrw) !== Math.round(frame.value)))) return fail("missing_valuation");
        if (date === start) opening = opening.add(frame.value);
        else {
          closing = closing.add(frame.value);
          live.add(row.liveAsOf);
        }
      }
    }
    if (live.size > 1) return fail("missing_valuation");
    result.asOf = [...live][0] ?? null;
    quality.provisional = result.asOf !== null;
    if (result.elapsedDays < 1) return fail("short_period");
    if (quality.provisional) {
      const prior = new Date(Date.parse(end+"T00:00:00Z")-86400000).toISOString().slice(0,10);
      for (const account of accounts) {
        const rows = marks.get(account+"/"+prior);
        if (rows?.length !== 1 || rows[0].liveAsOf || !performanceFrame(rows[0])) return fail("missing_valuation");
      }
    }

    const selected = (r:{accountId:string;date:string}) => accounts.has(r.accountId) && r.date > start && r.date <= end;
    const trades = evidence.trades.filter(selected);
    const paid = evidence.receipts.filter(r=>selected(r) && !r.event.income?.void);
    const gross: Calendar = new Map(), net: Calendar = new Map();
    let first = opening.compare(0) ? start : end, last = closing.compare(0) ? end : start;
    // Until the selected flows have been examined, cost/FX coverage is
    // unknown. A missing close must not appear to certify zero missing fees.
    let uncertain = false, missingFx = false, estimatedFx = false, missingCosts = false, actualSettlements = 0;
    const netOnly = new Map<PerformanceTrade,number>();
    const include = (date:string) => {
      if (date < first) first = date;
      if (date > last) last = date;
    };
    const apply = (date:string, delta:ReturnType<typeof adjustments>) => {
      uncertain ||= delta.uncertain;
      missingFx ||= delta.incomeFx || delta.costFx;
      estimatedFx ||= delta.estimated;
      missingCosts ||= delta.missingCosts > 0;
      add(net,date,delta.income.sub(delta.costs));
    };
    for (const trade of trades) {
      if (trade.splitRatio) continue;
      const currency = trade.currency ?? currencies.get(trade.accountId+"/"+trade.assetId);
      const execution = holdingTradeAmount(trade,currency);
      const {date,charges} = trade;
      if (!execution) {
        if (currency !== "USD" || !trade.price || trade.fxRate != null || trade.flowKrw != null ||
            !trade.quantityDelta || trade.price <= 0) return result;
        if (!charges?.netSettlementKrw || charges.conflictingFx) return fail("missing_fx");
        const signed = Number(charges.netSettlementKrw)*Math.sign(Number(trade.quantityDelta));
        if (!holdingTradeAmount({...trade,flowKrw:signed},currency)) return result;
        netOnly.set(trade,signed);
      }
      include(date);
      if (execution) add(gross,date,zero.sub(execution.amount));
      estimatedFx ||= !!trade.closingFx;
      // Only the explicit net field includes broker charges. Legacy
      // settlement and approved principal are gross. Never use order KRW.
      if (charges?.netSettlementUsd != null) {
        missingCosts = true;
        if (!charges.referenceFx || charges.referenceFx <= 0) missingFx = true;
        else {
          estimatedFx = true;
          actualSettlements++;
          const amount = Decimal.from(charges.netSettlementUsd).mul(charges.referenceFx);
          add(net,date,Number(trade.quantityDelta)>0 ? zero.sub(amount) : amount);
        }
      } else if (charges?.netSettlementKrw != null) {
        const settled = Decimal.from(charges.netSettlementKrw);
        if (settled.compare(0)<=0 || charges.conflictingFx) uncertain = true;
        actualSettlements++;
        missingCosts ||= !charges.fee || !charges.tax;
        add(net,date,Number(trade.quantityDelta) > 0 ? zero.sub(settled) : settled);
      } else if (execution) {
        add(net,date,zero.sub(execution.amount));
        apply(date,adjustments([trade],[]));
      }
    }
    const keys = paid.some(r=>r.event.type==="fee") ? chargeKeys(evidence.trades) : undefined;
    for (const batch of groupByAccountDate(paid).values()) {
      const date = batch[0].date;
      const delta = adjustments([],batch,keys);
      if (delta.income.compare(0) || delta.costs.compare(0)) include(date);
      apply(date,delta);
    }
    quality.missingFx = missingFx || netOnly.size > 0;
    quality.estimatedFx = estimatedFx;
    quality.missingCosts = missingCosts;
    quality.actualSettlements = actualSettlements;
    quality.estimated ||= estimatedFx;
    // A KRW bank settlement can prove the net outlay without proving gross
    // principal or FX. Only in this case, repeat the same unit continuity
    // checks with the net legs. Never publish that series as gross results.
    const checked = netOnly.size ? withRecordedPerformance({
      ...series,points:series.points.filter(p=>p.date>=start).map(p=>({...p,recorded:undefined})),
    }, {...evidence, receipts:[],trades:trades.map(t=>({
      ...t,charges:undefined,flowKrw:netOnly.get(t) ?? t.flowKrw,
    }))}) : series;
    const terminal = checked.points.find(p=>p.date===end);
    if (!terminal?.recorded || terminal.recorded.start > start) return result;
    if (first > last) return fail("insufficient_data");
    // Empty days before first funding and after final liquidation do not
    // extend the holding period. Keep gaps between sales and re-entry and
    // late payments in the common window for both bases.
    result.startDate = first;
    result.endDate = last;
    result.elapsedDays = days(first,last);
    for (const ledger of [gross,net]) {
      if (opening.compare(0)) add(ledger,start,zero.sub(opening));
      if (closing.compare(0)) add(ledger,end,closing);
    }
    result.standard = netOnly.size ? unavailable("missing_fx") : measure(gross);
    result.withIncomeAndCosts = uncertain ? unavailable("incomplete_history")
      : missingFx ? unavailable("missing_fx") : measure(net);
    return result;
  } catch {
    // Failure of this optional metric must not mask the existing series.
    return fail("unresolved");
  }
}
