import type { AccountHistoryReview, ReviewedHistoryPoint } from "../db/queries/account-history-review";
import { CANONICAL_REVIEW_RULE, canonicalBasketIncludes, parseCanonicalClose } from "./cairn-v2/canonical-close.ts";
import { matchesDecisionSupportSpecialHolding } from "./portfolio-analysis-special-holding-authority.ts";
import { reviewedPositionKey } from "./cairn-v2/reviewed-history-positions.ts";
import { INVESTMENT_LAB_CURRENT_SNAPSHOT_SOURCE as manual, LAB_CUTOFF_SOURCE, isLabWriterRule } from "./investment-lab-source-segment-authority.ts";
import type { InvestmentLabScopePositionCandidate, InvestmentLabScopeSnapshotProvenance } from "./investment-lab-analysis-scope";

export type ApprovedHistory = Map<string, {hash:string; history:AccountHistoryReview; capturedRevision?:number}>;
type Mark = InvestmentLabScopePositionCandidate & { unitPrice?: string | number | null; markFx?: string | number | null };
type Row = InvestmentLabScopeSnapshotProvenance & {closeRevision?:number; totalMarketValue?: string | number | null; receipt?: unknown; snapshotId?: string};
type Component = {
  account: string; source: string; ruleVersion: string; valueKrw: number;
  returnPct: number | null; dailyReturnPct: number | null; segment: string | null;
  estimated: boolean; exclusions: string[]; basis: string; fountValueKrw?: number;
};
type Point = {date:string; valueKrw:number|null; returnPct:number|null; components:Component[]; missing:number};
export type PersonalHistory = {points:Point[]; excludedDays:number; reasons:string[]; revision:string};
const dayBefore = (day:string) => new Date(Date.parse(day) - 86400000).toISOString().slice(0,10);
const same = (a:unknown,b:unknown) => JSON.stringify(a) === JSON.stringify(b);
const near = (a:unknown,b:number,tolerance=0.01) => a != null && Math.abs(Number(a)-b)<=tolerance;
const key = (r:{snapshotDate:string;accountId:string|null;source?:string|null}) => JSON.stringify([r.snapshotDate,r.accountId,r.source]);

export function verifyClose(row:Row, marks:Mark[], approval:{hash:string;history:AccountHistoryReview;capturedRevision?:number}, p:ReviewedHistoryPoint, requireRevision=false) {
  if (requireRevision && (!approval.history.materialized || approval.history.basis!=="reviewed_holdings_excluding_cash" ||
      approval.capturedRevision == null || !Number.isSafeInteger(approval.capturedRevision) ||
      row.closeRevision == null || !Number.isSafeInteger(row.closeRevision) || row.closeRevision<0 ||
      row.closeRevision>approval.capturedRevision || (row.receipt as {revision?:unknown}|null)?.revision!==row.closeRevision)) return null;
  const receipt = parseCanonicalClose(row.receipt, dayBefore(row.snapshotDate));
  if (!receipt || !p.positions || p.valueKrw === null || !near(row.totalMarketValue,p.valueKrw) ||
      receipt.reviewEvidenceHash !== approval.hash || p.returnPct !== receipt.returnPct ||
      p.dailyReturnPct !== receipt.dailyReturnPct || p.estimated !== receipt.reviewEstimated ||
      receipt.segment !== (p.segment && dayBefore(p.segment)) ||
      !same(approval.history.excludedTickers, receipt.excludedTickers) ||
      !same(approval.history.excludedLabels, receipt.excludedLabels)) return null;
  const accepted = canonicalBasketIncludes(receipt);
  const originals = new Map(p.positions.map(position=>[position.key, position]));
  for (const mark of marks) {
    const id = reviewedPositionKey(mark.ticker ?? null, mark.market ?? "", mark.currency ?? "");
    const original = id && originals.get(id);
    if (!original || !accepted({name:mark.assetName,ticker:mark.ticker}) ||
        !near(mark.quantity,original.quantity,1e-8) || !near(mark.unitPrice,original.price,1e-6) ||
        !near(mark.markFx,original.fxRate,1e-6) || !near(mark.marketValueKrw,original.valueKrw)) return null;
    originals.delete(id);
  }
  return originals.size ? null : receipt;
}

/** Use the original account identity before strategy-specific remapping. A
 * partial basket can show its own value, never the parent account's return. */
export function personalObservations(input:{
  rows: readonly Row[]; marks: readonly Mark[]; selected: readonly Mark[]; whole: readonly Row[];
  expected: (date:string)=>string[]; approvals:ApprovedHistory; from?:string; to?:string;
  requireReviewRevision?:boolean;
}): Omit<PersonalHistory,"revision"> {
  const buckets = new Map<string,Mark[]>(), selected = new Set(input.selected);
  const whole = new Set(input.whole);
  for (const mark of input.marks) {
    const k = key(mark), bucket = buckets.get(k) ?? [];
    bucket.push(mark);
    buckets.set(k,bucket);
  }
  const days = new Map<string,Map<string,Row[]>>();
  for (const row of input.rows) {
    const date = row.snapshotDate;
    if (input.to && date > input.to) continue;
    if (!whole.has(row) && !buckets.get(key(row))?.some(mark=>selected.has(mark))) continue;
    const accounts = days.get(date) ?? new Map<string,Row[]>();
    const list = accounts.get(row.accountId) ?? [];
    list.push(row);
    accounts.set(row.accountId,list);
    days.set(date,accounts);
  }
  const reasons = new Set<string>();
  const approved = new Map([...input.approvals].map(([id,a])=>[id,new Map(a.history.points.map(p=>[p.date,p]))]));
  const points:Point[] = [];
  let excludedDays=0;
  // Never bridge a missing or superseded previous snapshot. A saved daily
  // return may stand alone. Compounding needs a verified segment opening.
  const previous=new Map<string,{day:string;id:string;component:Component}>();
  for (const [date, accounts] of [...days].sort(([a],[b])=>a.localeCompare(b))) {
    const components:Component[]=[];
    const missing=new Set([...input.expected(date),...accounts.keys()]);
    for (const [id, candidates] of accounts) {
      const reviewed = candidates.filter(r=>r.source===manual && r.ruleVersion===CANONICAL_REVIEW_RULE);
      const choices=reviewed.length ? reviewed : candidates.filter(r=>(r.source===manual || r.source===LAB_CUTOFF_SOURCE) && isLabWriterRule(r));
      if (choices.length!==1) {
        reasons.add(choices.length ? "같은 계좌·마감에 복수의 유효한 출처" : "승인된 마감 근거 부족");
        continue;
      }
      const row=choices[0], marks=buckets.get(key(row)) ?? [];
      const subset=marks.filter(mark=>selected.has(mark));
      if (row.source===manual && marks.length!==row.numAssets || !whole.has(row) && !subset.length ||
          marks.some(mark=>mark.marketValueKrw==null || !(Number(mark.marketValueKrw)>=0) || !Number.isFinite(Number(mark.marketValueKrw)))) {
        reasons.add("종목 평가 또는 수량 근거 부족");
        continue;
      }
      const approval=input.approvals.get(id), p=approved.get(id)?.get(date);
      const receipt=reviewed.length && approval && p ? verifyClose(row,marks,approval,p,input.requireReviewRevision) : null;
      if (reviewed.length && !receipt) {
        reasons.add("마감 검토 이력과 현재 원장·평가 근거 재확인 필요");
        continue;
      }
      const full=whole.has(row);
      const included=full ? marks : subset;
      const valueKrw=included.reduce((sum,r)=>sum+Number(r.marketValueKrw),0);
      const fountValueKrw=included.reduce((sum,r)=>matchesDecisionSupportSpecialHolding(r,"fount") ?
        sum+Number(r.marketValueKrw) : sum,0);
      if (full && row.source===manual && !near(row.totalMarketValue,valueKrw,1)) {
        reasons.add("계좌 합계와 종목 평가 불일치");
        continue;
      }
      const confirmed=full ? receipt : null;
      components.push({account:row.account,source:row.source,ruleVersion:row.ruleVersion!,valueKrw,
        ...(fountValueKrw>0 ? {fountValueKrw} : {}),
        returnPct:confirmed?.returnPct ?? null,dailyReturnPct:confirmed?.dailyReturnPct ?? null,
        segment:confirmed?.segment ?? null,estimated:receipt?.reviewEstimated ?? false,
        exclusions:!receipt ? [] : full ? [...receipt.excludedLabels,...receipt.excludedTickers] :
          receipt.excludedLabels.length || receipt.excludedTickers.length ? ["계좌 마감 제외 항목 있음"] : [],
        basis:"invested_assets_excluding_cash"});
      const current=components.at(-1)!;
      const link=previous.get(id);
      if (full && !confirmed && row.receipt && typeof row.receipt==="object" && link && link.day===dayBefore(date)) {
        const v=row.receipt as Record<string,unknown>;
        const basis=row.source===manual ? "invested_assets_excluding_cash" : "portfolio_including_cash";
        if (v.version===1 && v.currency==="KRW" && v.date===dayBefore(date) && v.basis===basis &&
            typeof v.revision==="number" && v.revision===row.closeRevision && v.previousSnapshotId===link.id &&
            typeof v.dailyReturnPct==="number" && Number.isFinite(v.dailyReturnPct)) {
          current.dailyReturnPct=v.dailyReturnPct;
          current.basis=basis;
          if (link.component.returnPct!==null && typeof v.returnPct==="number" &&
              typeof v.segment==="string" && v.segment===link.component.segment && typeof v.reviewEstimated==="boolean" &&
              near(v.returnPct, (100+link.component.returnPct)*(1+v.dailyReturnPct/100)-100,1e-6)) {
            current.returnPct=v.returnPct;
            current.segment=v.segment;
            current.estimated=v.reviewEstimated;
          }
        }
      }
      if (row.snapshotId && full) previous.set(id,{day:date,id:row.snapshotId,component:current});
      missing.delete(id);
    }
    if (input.from && date<input.from) continue;
    if (missing.size) {excludedDays++;reasons.add("일부 계좌의 마감 미확인 · 전체 합계 제외");}
    points.push({date,components,missing:missing.size,
      valueKrw:missing.size ? null : components.reduce((sum,c)=>sum+c.valueKrw,0),
      returnPct:!missing.size && components.length===1 ? components[0].returnPct : null});
  }
  return {points,excludedDays,reasons:[...reasons]};
}
