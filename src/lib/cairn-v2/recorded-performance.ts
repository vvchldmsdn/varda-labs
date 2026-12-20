import { Decimal, type Currency } from "../money.ts";
import { shareUnits } from "../portfolio-math.ts";
import { calculateUnitModifiedDietz } from "../investment-lab-modified-dietz.ts";
import { incomeKrw, validIncomeEvent, type NativeIncome } from "../native-income.ts";
import { performanceFrame, reconcileHoldingFlows, type PeriodPerformance,
  type PerformanceObservation, type PerformanceTrade } from "./period-performance.ts";

export type RecordedPoint = {
  start: string; opening: number; closing: number; buys: number; sells: number;
  profit: number; income: number | null; costs: number | null; netProfit: number | null;
  dailyReturnPct: number | null; returnPct: number | null;
  missingCosts: number; missingFx: boolean; uncertain: boolean; estimated: boolean;
};
export type ReceiptRow = {
  accountId: string; date: string; fixing?: string; uncertain?: boolean;
  event: { type:string; at:string; cashTracking?:string; amount:string; currency:Currency; income?: NativeIncome };
};
export type RecordedEvidence = {
  accounts: string[]; observations: PerformanceObservation[]; trades: PerformanceTrade[]; receipts: ReceiptRow[];
};
const zero = Decimal.from(0);

function fillKeys(t: PerformanceTrade, reviewed: boolean) {
  const qty = shareUnits(t.quantityDelta);
  if (!t.assetId || !qty || !t.currency || t.splitRatio || !t.price || t.price <= 0) return [];
  const key = (price:number) => JSON.stringify([t.accountId,t.date,t.assetId,t.currency,String(qty),price]);
  const keys = [key(t.price)];
  if (!reviewed || t.currency !== "USD" || qty % BigInt(100000000) === BigInt(0)) return keys;

  // A reviewed fractional fill can store a cent total divided by shares.
  // Require a round trip at BOTH the unit quote and gross precision. Matching
  // only the cent total could even join $500 and $1,000 at 0.00001 shares.
  const quantity = new Decimal(qty,BigInt(100000000));
  const quote = new Decimal(Decimal.from(t.price).minor("USD","nearest"),BigInt(100));
  if (quote.compare(t.price) === 0) return keys;
  const cents = quantity.mul(quote).minor("USD","nearest");
  const reconstructed = new Decimal(cents,BigInt(100)).div(quantity).toNumber();
  if (cents !== BigInt(0) && Math.abs(reconstructed-t.price) <= Number.EPSILON*t.price)
    keys.push(key(quote.toNumber()));
  return keys;
}

function uniqueFills(rows: PerformanceTrade[], reviewed: boolean) {
  const index = new Map<string,PerformanceTrade | null>();
  for (const row of rows) {
    for (const key of fillKeys(row,reviewed)) index.set(key,index.has(key) ? null : row);
  }
  return index;
}

/** Approval replaces principal, not independent cost evidence. Only
 * uniquely identified fills within the same service day can share costs. */
export function recordedExecutions(executions: PerformanceTrade[], replaced: Set<string>,
  approved: PerformanceTrade[], closeRates: Map<string,Set<number>>) {
  if (!replaced.size) return executions;
  const retained: PerformanceTrade[] = [], superseded: PerformanceTrade[] = [];
  for (const t of executions) (replaced.has(t.accountId+"/"+t.date) ? superseded : retained).push(t);
  const original = uniqueFills(superseded,false), reviewed = uniqueFills(approved,true);
  for (const t of approved) {
    const keys = fillKeys(t,true).filter(key => original.has(key));
    const match = keys.length === 1 && reviewed.get(keys[0]) === t ? original.get(keys[0]) : null;
    if (!match?.charges || (match.ticker && t.ticker && match.ticker !== t.ticker)) {
      retained.push(t);
      continue;
    }
    const rates = closeRates.get(t.accountId+"/"+t.date);
    // t.fxRate can be an implied ratio from the approved principal.
    // Never use that ratio to convert a separate dollar fee.
    const referenceFx = rates?.size === 1 ? [...rates][0] : undefined;
    retained.push({...t, charges:{...match.charges,referenceFx}});
  }
  return retained;
}

export function groupByAccountDate<T extends {date:string;accountId:string}>(rows: T[]) {
  const map = new Map<string,T[]>();
  for (const row of rows) {
    const key = row.accountId + "/" + row.date;
    const list = map.get(key);
    if (list) list.push(row);
    else map.set(key,[row]);
  }
  return map;
}

function chargeKey(accountId:string,date:string,kind:string,cost:{currency:Currency;amount:string}) {
  return JSON.stringify([accountId,date,kind,cost.currency,Decimal.from(cost.amount).toExactString()]);
}

// A fee entered separately uses the calendar date. A pre-07:00 fill can
// belong to the preceding service day, even across valuation intervals.
export function chargeKeys(trades:PerformanceTrade[]) {
  const keys = new Set<string>();
  for (const {accountId,date,charges} of trades) {
    if (!charges) continue;
    for (const kind of ["fee","tax"] as const) {
      const cost = charges[kind];
      if (!cost) continue;
      keys.add(chargeKey(accountId,date,kind,cost));
      if (charges.paymentDate && charges.paymentDate !== date)
        keys.add(chargeKey(accountId,charges.paymentDate,kind,cost));
    }
  }
  return keys;
}

export function adjustments(trades: PerformanceTrade[], receipts: ReceiptRow[], chargesIndex?: Set<string>) {
  let income = zero, costs = zero, missingCosts = 0, knownCosts = 0;
  let uncertain = false, incomeFx = false, costFx = false, estimated = false;
  for (const trade of trades) {
    if (trade.splitRatio) continue;
    estimated ||= !!trade.closingFx;
    const charges = trade.charges;
    for (const cost of [charges?.fee,charges?.tax]) {
      if (cost == null) { missingCosts++; continue; }
      const amount = Decimal.from(cost.amount);
      if (amount.compare(0)<0) { uncertain = true; continue; }
      knownCosts++;
      if (cost.currency === "KRW" || amount.compare(0) === 0) costs = costs.add(amount);
      else {
        // Do not infer a reported FX rate from a gross/settlement ratio.
        const rate = charges?.conflictingFx ? null :
          charges?.reportedFxRate ?? charges?.referenceFx ?? (trade.closingFx ? trade.fxRate : null);
        if (cost.currency !== "USD" || !rate || Decimal.from(rate).compare(0)<=0) costFx = true;
        else {
          estimated ||= !charges?.reportedFxRate;
          costs = costs.add(amount.mul(rate));
        }
      }
    }
  }
  // A receipt batch can span several days. Index only when a separate
  // expense needs a duplicate check, once per batch rather than per fee.
  let deductions: Set<string> | undefined;
  for (const {event,fixing,date,accountId,uncertain: unmatched} of receipts) {
    if (event.income?.void) continue;
    if (unmatched || !validIncomeEvent(event) || event.income?.paidOn !== date ||
        (event.type === "fee" && event.income.separateExpense !== true)) {
      uncertain = true;
      continue;
    }
    if (event.type === "fee" && !event.income.separatePayment) {
      // A subsequent execution correction may introduce the same charge.
      // Require an explicit decision on the expense before counting both.
      const kind = event.income.kind === "fee" ? "fee" : "tax";
      const sameCost = chargesIndex?.has(chargeKey(accountId,date,kind,event));
      if (!deductions) {
        deductions = new Set();
        for (const r of receipts) {
          const income = r.event.income;
          if (r.event.type!=="dividend" || !income || income.void || income.separatePayment) continue;
          for (const amount of [income.withholding,income.otherDeduction]) {
            if (!amount) continue;
            try {
              deductions.add(chargeKey(r.accountId,r.date,"deduction",{currency:r.event.currency,amount}));
            } catch { uncertain = true; }
          }
        }
      }
      const sameTax = deductions.has(chargeKey(accountId,date,"deduction",event));
      if (sameCost || sameTax) { uncertain=true; continue; }
    }
    const amount = incomeKrw(event,fixing);
    if (amount === null) {
      if (event.type === "fee") costFx = true;
      else incomeFx = true;
      continue;
    }
    estimated ||= event.currency === "USD" && !event.income.actualKrw && !event.income.reportedFxRate;
    if (event.type === "fee") { costs = costs.add(amount); knownCosts++; }
    else income = income.add(amount);
  }
  return {income,costs,missingCosts,knownCosts,incomeFx,costFx,uncertain,estimated};
}

function anchor(date:string,value:Decimal) {
  return {start:date, opening:value, buys:zero, sells:zero, dailySum:zero, netSum:zero,
    ...adjustments([],[]), growth:1 as number|null, changed:false};
}

/** Read-only parallel series. A valid opening already includes all events on
 * its date. Validate units with the original engine before using gross flows.
 * No additional cash balance or hypothetical reinvestment is ever created. */
export function withRecordedPerformance(base: PeriodPerformance, evidence: RecordedEvidence): PeriodPerformance {
  const {accounts} = evidence;
  if (base.basis !== "invested_assets_excluding_cash" || !accounts.length ||
      new Set(accounts).size !== accounts.length) return base;
  const marks = groupByAccountDate(evidence.observations), legs = groupByAccountDate(evidence.trades), receipts = groupByAccountDate(evidence.receipts);
  const chargesIndex = evidence.receipts.some(r=>r.event.type==="fee") ? chargeKeys(evidence.trades) : undefined;
  let previous: {date:string; value:Decimal; frames: Map<string,NonNullable<ReturnType<typeof performanceFrame>>>} | undefined;
  let interval: string[] = [];
  let total: ReturnType<typeof anchor> | undefined;
  const points = [];
  for (const point of base.points) {
    if (previous) interval.push(point.date);
    const frames = new Map<string,NonNullable<ReturnType<typeof performanceFrame>>>();
    const flows: Parameters<typeof reconcileHoldingFlows>[3] = [];
    const dayTrades: PerformanceTrade[] = [], paid: ReceiptRow[] = [];
    let value = zero, broken = false, estimate = false, rejected = false;
    for (const account of accounts) {
      const key = account + "/" + point.date;
      const rows = marks.get(key), row = rows?.[0];
      if (!row) continue;
      if (rows?.length !== 1 || row.positions.some(p=>p.adjusted)) { rejected = true; break; }
      const frame = performanceFrame(row);
      if (!frame || (row.reviewed && (row.reviewed.valueKrw == null ||
          Math.round(row.reviewed.valueKrw) !== Math.round(frame.value)))) { rejected = true; break; }
      frames.set(account,frame);
      value = value.add(frame.value);
      estimate ||= !!row.reviewed?.estimated || row.positions.some(p=>p.carriedMark);
      if (!previous) continue;
      const before = previous.frames.get(account)!;
      const trades = interval.flatMap(date=>legs.get(account+"/"+date) ?? []);
      if (row.reviewed?.tradesKnown === false || (before.source !== frame.source && !frame.liveAsOf && !row.canonicalClose) ||
          reconcileHoldingFlows(before,frame,trades,flows)) broken = true;
      dayTrades.push(...trades);
      for (const date of interval) paid.push(...receipts.get(account+"/"+date) ?? []);
    }
    if (frames.size !== accounts.length) {
      if (rejected) { previous = undefined; total = undefined; interval=[]; }
      points.push(point);
      continue;
    }
    if (!previous || !total || broken) {
      total = anchor(point.date,value);
      total.estimated = estimate;
      previous = {value,frames,date:point.date};
      interval=[];
      points.push(point);
      continue;
    }
    const change = adjustments(dayTrades,paid,chargesIndex);
    let daily = value.sub(previous.value);
    for (const flow of flows) {
      if (flow.direction === "inflow") {
        total.buys = total.buys.add(flow.amount);
        daily = daily.sub(flow.amount);
      } else {
        total.sells = total.sells.add(flow.amount);
        daily = daily.add(flow.amount);
      }
    }
    const delta = change.income.sub(change.costs);
    total.dailySum = total.dailySum.add(daily);
    total.netSum = total.netSum.add(daily).add(delta);
    total.costs = total.costs.add(change.costs);
    total.income = total.income.add(change.income);
    total.knownCosts += change.knownCosts;
    total.missingCosts += change.missingCosts;
    total.estimated ||= estimate || change.estimated;
    total.incomeFx ||= change.incomeFx;
    total.costFx ||= change.costFx;
    total.uncertain ||= change.uncertain;
    total.changed ||= delta.compare(0) !== 0;
    const profit = value.sub(total.opening).sub(total.buys).add(total.sells);
    const net = profit.add(total.income).sub(total.costs);
    if (total.dailySum.compare(profit) || total.netSum.compare(net)) throw new Error("recorded_performance_mismatch");

    // One-day EOD flows have zero weight. For a gap keep the engine's
    // calendar-weighted principal and never invent intermediate daily returns.
    let denominator=previous.value.toNumber();
    let link=point.dailyReturnPct;
    if (interval.length>1) {
      const calculation=calculateUnitModifiedDietz({valuations:[
        {serviceDate:previous.date,value:denominator},{serviceDate:point.date,value:value.toNumber()},
      ],flows});
      if (calculation.status==="ready" && point.returnPct!==null) {
        denominator=calculation.periods[0].denominator;
        link=calculation.totalReturn*100;
      }
    }
    const changePct = denominator>0 && link!==null && !change.incomeFx && !change.costFx && !change.uncertain
      ? link + delta.div(denominator).toNumber()*100 : null;
    const dailyReturnPct = interval.length===1 ? changePct : null;
    if (changePct === null || point.returnPct === null || point.segment !== total.start ||
        changePct < -100 || !Number.isFinite(changePct)) total.growth = null;
    else if (total.growth !== null) total.growth *= 1 + changePct/100;
    const pct = total.growth == null ? null : total.changed ? (total.growth-1)*100 : point.returnPct;
    const missingFx = total.incomeFx || total.costFx;
    const recorded: RecordedPoint = {
      start:total.start,opening:total.opening.toNumber(),closing:value.toNumber(),
      buys:total.buys.toNumber(),sells:total.sells.toNumber(),profit:profit.toNumber(),
      income:total.incomeFx || total.uncertain ? null : total.income.toNumber(),
      costs:total.costFx || total.uncertain || (total.missingCosts && !total.knownCosts) ? null : total.costs.toNumber(),
      netProfit:missingFx || total.uncertain ? null : net.toNumber(),
      missingFx,missingCosts:total.missingCosts,uncertain:total.uncertain,estimated:total.estimated,
      dailyReturnPct:Number.isFinite(dailyReturnPct) ? dailyReturnPct : null,returnPct:Number.isFinite(pct) ? pct : null,
    };
    points.push({...point,recorded});
    previous = {value,frames,date:point.date};
    interval=[];
  }
  return {...base,points};
}
