// Domain-only adapter. The server authenticates the owner, resolves an immutable
// account snapshot and builds the market calendar. This file never reads "today".
export type Horizon = 63 | 126 | 252;
export type Lookback = 90 | 252 | 504;
export type Kind = 'retrospective' | 'ex-ante';
export type Window = Readonly<{
  start: string; origin: string; end: string; horizon: Horizon; lookback: Lookback;
}>;
export type Scope = Readonly<{
  ownerScopeKey: string; snapshotId: string; calendarVersion: string;
  valuationVersion: string; originKrw: number;
}>;
export type Gate = Scope & Window & Readonly<{
  /** Trusted service dates. Include the dates needed for the outcome window even before maturity. */
  axis: readonly string[]; kind: Kind; modelVersion: string; outcomeVersion: string;
  cutoffAt: string; nextOpenAt: string; maturityAt: string; asOf: string;
}>;
export type Vintage = Readonly<{
  knownAt: string; receivedAt: string; revisionId: string;
}>;
export type Forecast = Scope & Window & Readonly<{
  kind: Kind; modelVersion: string; runId: string; createdAt: string; cutoffAt: string;
  /** Server-side high water marks for ALL used rows. Null if provenance is incomplete. */
  evidence: Readonly<Record<'positions'|'market'|'macro'|'parameters', Vintage | null>>;
  // Percentage units like engine-scoring.ts. MDD is a positive loss magnitude.
  medianPct: number; lower80Pct: number; upper80Pct: number; mddP50Pct: number;
}>;
export type OutcomeRow = Readonly<{
  serviceDate: string; finalizedAt: string | null;
  /** Same initial quantities, realized KRW valuation. Null when price, FX or required events are missing. */
  frozenKrw: number | null;
  /** Already flow-adjusted by the account ledger. 1 at origin. This line is never scored. */
  accountGrowth: number | null;
}>;
export type Outcome = Scope & Readonly<{
  origin: string; outcomeVersion: string; rows: readonly OutcomeRow[];
}>;
type Issue = Readonly<{
  status: 'blocked' | 'waiting';
  reason: 'identity'|'dates'|'issuance'|'vintage'|'distribution'|'immature'|'missing'|'unconfirmed'|'valuation';
}>;
export type Score = Window & Scope & Readonly<{
  status:'scored'; kind: Kind; modelVersion:string; outcomeVersion:string; runId:string;
  observedPct:number; accountPct:number|null; mddPct:number; medianErrorPctPoints:number;
  coverage80:0|1; width80PctPoints:number; intervalScore80PctPoints:number; mddErrorPctPoints:number;
}>;
const text=(v:unknown):v is string=>typeof v==='string'&&v.trim().length>0;
const positive=(n:unknown):n is number=>typeof n==='number'&&Number.isFinite(n)&&n>0;
function isoDay(d:string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d;
}
// Normalize upstream to UTC Date.toISOString() so comparisons cannot depend on system locale.
function utc(s:string|null):s is string {
  return text(s)&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(s)
    &&Number.isFinite(Date.parse(s))&&new Date(s).toISOString()===s;
}
function ordered(axis:readonly string[]) {
  for(let i=0;i<axis.length;i++) if(!isoDay(axis[i])||(i>0&&axis[i-1]>=axis[i]))return false;
  return true;
}
const validPeriods=(h:Horizon,n:Lookback)=>[63,126,252].includes(h)&&[90,252,504].includes(n);

// Return only full, non-overlapping outcome blocks ending at a specified completed service date.
// One shared boundary snapshot is intentional. No calendar-day arithmetic or guessed holidays.
export function validationWindows(axis:readonly string[],through:string,horizon:Horizon,lookback:Lookback):Window[] {
  if(!ordered(axis)||!validPeriods(horizon,lookback)||!axis.includes(through))throw new Error('invalid_service_axis_or_period');
  const out:Window[]=[];
  for(let i=axis.indexOf(through);i>=horizon+lookback;i-=horizon){
    out.push({start:axis[i-horizon-lookback],origin:axis[i-horizon],end:axis[i],horizon,lookback});
  }
  return out;
}
function sameScope(g:Scope,x:Scope){
  return (['ownerScopeKey','snapshotId','calendarVersion','valuationVersion'] as const).every(k=>text(g[k])&&g[k]===x[k])
    &&positive(g.originKrw)&&g.originKrw===x.originKrw;
}
export function scoreWindow(g:Gate,f:Forecast,o:Outcome|null):Score|Issue {
  const blocked=(reason:Issue['reason']):Issue=>({status:'blocked',reason});
  const wait=(reason:Issue['reason']):Issue=>({status:'waiting',reason});
  if(!sameScope(g,f)||!text(f.runId)||!text(g.modelVersion)||!text(g.outcomeVersion)||f.modelVersion!==g.modelVersion||
     !['retrospective','ex-ante'].includes(g.kind)||f.kind!==g.kind||
     (o&&(!sameScope(g,o)||o.outcomeVersion!==g.outcomeVersion||o.origin!==g.origin)))return blocked('identity');
  const {axis,lookback,horizon,origin,start,end,cutoffAt,asOf}=g;
  const idx=axis.indexOf(origin);
  if(!ordered(axis)||!validPeriods(horizon,lookback)||idx<lookback||idx+horizon>=axis.length||
     axis[idx-lookback]!==start||axis[idx+horizon]!==end||f.start!==start||f.origin!==origin||f.end!==end||
     f.lookback!==lookback||f.horizon!==horizon||f.cutoffAt!==cutoffAt||
     ![cutoffAt,asOf,g.nextOpenAt,g.maturityAt,f.createdAt].every(utc)||
     !(cutoffAt<g.nextOpenAt&&g.nextOpenAt<g.maturityAt))return blocked('dates');
  if(f.createdAt<cutoffAt||f.createdAt>asOf||
     (g.kind==='ex-ante'&&f.createdAt>=g.nextOpenAt))return blocked('issuance');
  for(const k of ['positions','market','macro','parameters'] as const){
    const v=f.evidence?.[k];
    if(!v||!utc(v.knownAt)||!utc(v.receivedAt)||!text(v.revisionId)||
       v.knownAt>cutoffAt||v.receivedAt>cutoffAt)return blocked('vintage');
  }
  const {lower80Pct:lo,upper80Pct:hi,medianPct:mid,mddP50Pct}=f;
  if(![lo,mid,hi,mddP50Pct].every(Number.isFinite)||lo< -100||lo>mid||mid>hi||mddP50Pct<0||mddP50Pct>100)
    return blocked('distribution');
  if(asOf<g.maturityAt)return wait('immature');
  if(!o||!o.rows.length)return wait('missing');
  if(o.rows.length>horizon+1)return blocked('dates');
  if(o.rows.length<horizon+1){
    let previous=idx-1;
    for(const row of o.rows){
      const day=axis.indexOf(row?.serviceDate);
      if(day<=previous||day>idx+horizon)return blocked('dates');
      previous=day;
    }
    return wait('missing');
  }
  let peak=g.originKrw,mddPct=0,last=g.originKrw,accountComplete=true;
  for(let i=0;i<o.rows.length;i++){
    const r=o.rows[i];
    if(!r||r.serviceDate!==axis[idx+i])return blocked('dates');
    if(!r.finalizedAt||r.frozenKrw==null)return wait('missing');
    if(!utc(r.finalizedAt))return blocked('dates');
    if(r.finalizedAt>asOf)return wait('unconfirmed');
    if(i===horizon&&r.finalizedAt<g.maturityAt)return blocked('dates');
    if(!Number.isFinite(r.frozenKrw)||r.frozenKrw<0||(i===0&&r.frozenKrw!==g.originKrw))
      return blocked('valuation');
    if(!Number.isFinite(r.accountGrowth)||r.accountGrowth==null||r.accountGrowth<0||(i===0&&r.accountGrowth!==1))
      accountComplete=false;
    last=r.frozenKrw;
    peak=Math.max(peak,last);
    mddPct=Math.max(mddPct,100*(1-last/peak));
  }
  const observedPct=100*(last/g.originKrw-1);
  const difference=Math.max(0,lo-observedPct,observedPct-hi);
  const miss=difference<1e-10?0:difference;
  const width=hi-lo,interval=width+10*miss;
  if(!Number.isFinite(interval)||!Number.isFinite(observedPct))return blocked('valuation');
  const account=o.rows[horizon].accountGrowth;
  const accountPct=accountComplete&&account!=null?100*(account-1):null;
  return {status:'scored',start,origin,end,horizon,lookback,ownerScopeKey:g.ownerScopeKey,snapshotId:g.snapshotId,
    calendarVersion:g.calendarVersion,valuationVersion:g.valuationVersion,originKrw:g.originKrw,
    kind:f.kind,modelVersion:f.modelVersion,outcomeVersion:o.outcomeVersion,runId:f.runId,
    observedPct,accountPct:accountPct!=null&&Number.isFinite(accountPct)?accountPct:null,mddPct,
    medianErrorPctPoints:Math.abs(observedPct-mid),coverage80:miss===0?1:0,
    width80PctPoints:width,intervalScore80PctPoints:interval,mddErrorPctPoints:Math.abs(mddPct-mddP50Pct)};
}

// Supply one score per origin. Reject silent duplication of seeds, versions or overlapping samples.
export function summarizeWindows(scored:readonly Score[]){
  if(!scored.length)return null;
  const sorted=[...scored].sort((a,b)=>a.origin.localeCompare(b.origin));
  const first=sorted[0];
  const common=['ownerScopeKey','kind','horizon','lookback','modelVersion','outcomeVersion','valuationVersion','calendarVersion'] as const;
  if(sorted.some((r,i)=>r.status!=='scored'||common.some(k=>r[k]!==first[k])||i>0&&sorted[i-1].end>r.origin))
    throw new Error('mixed_or_overlapping_sample');
  const avg=(read:(s:Score)=>number)=>sorted.reduce((n,s)=>n+read(s),0)/sorted.length;
  return {count:sorted.length,coverage80:avg(r=>r.coverage80),medianErrorPctPoints:avg(r=>r.medianErrorPctPoints),
    width80PctPoints:avg(r=>r.width80PctPoints),intervalScore80PctPoints:avg(r=>r.intervalScore80PctPoints),
    mddErrorPctPoints:avg(r=>r.mddErrorPctPoints)};
}
