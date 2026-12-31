import {createMulberry32} from "../shared-domain/simulation-prng.ts";
import {isRiskDate, shiftRiskDate} from "../portfolio-risk-calendar.ts";
import type {BasketCoverage,WeightSeries} from "../v54-weight-experiment.ts";
import type {Horizon, Lookback} from "./account-validation.ts";
import type {PersonalHistory} from "../investment-lab-personal-history.ts";
import type {Observation} from "./state-input.ts";

export type Band = {lo:number; mid:number; hi:number};
export type Distribution = {bands:Band[]; drawdown:number};
export type ReplayScore = {error:number; hit:number; width:number; drawdown:number};
export type Run = {
  id:string; origin:string; lookback:Lookback; horizon:Horizon; capital:number;
  assets:{ticker:string; weight:number}[]; rate:number|null; carried:boolean;
  model:Distribution; baseline:Distribution; frozen:number[]|null; dates:string[];
  adjusted:number[]|null; issued?:string; eligible?:boolean;
  coverage?:BasketCoverage; repriced?:boolean; adjustedReplay?:boolean;
};
export type Saved = Pick<Run,"id"|"origin"|"lookback"|"horizon"> & {median:number};
export type Report = {
  skippedWindows?:number;
  runs:Run[]; saved:Saved[]; archive:boolean; receipt?:string; issue?:"anchor"|"market"|"rates"|"outcome"|"calendar"|"disabled"|"preview";
};

// Policy levels known before the sampled return, using the shared publication
// lag and maximum age. Never backfill an earlier session with a later print.
export function policyLevels(rows:readonly Observation[], dates:string[], lag:number, age:number) {
  const sorted = rows.filter(r=>r.series==="us_fed_target_midpoint" && isRiskDate(r.date) &&
    Number.isFinite(r.value)).sort((a,b)=>b.date.localeCompare(a.date));
  const result:number[]=[];
  for (const date of dates) {
    const oldest=shiftRiskDate(date,-age), before=shiftRiskDate(date,-lag);
    const row=sorted.find(r=>r.date>=oldest && r.date<before && (!r.published || r.published<date));
    if (!row) return null;
    result.push(row.value);
  }
  return result;
}

const quantile=(sorted:number[],p:number)=>{
  const at=(sorted.length-1)*p, i=Math.floor(at);
  return sorted[i]+(sorted[Math.ceil(at)]-sorted[i])*(at-i);
};

// Joint daily bootstrap. Both variants draw the same uniforms; only the
// probabilities differ. Future observations are never accepted by this port.
export function distributions(training:WeightSeries, origin:string, lookback:Lookback, horizon:Horizon,
  weights:number[], levels:number[]|null) {
  const {prices,dates}=training;
  if(!weights.length || Math.abs(weights.reduce((s,v)=>s+v,0)-1)>1e-8 || weights.some(w=>!(w>0&&Number.isFinite(w))) ||
     prices.length!==lookback+1 || prices.length!==dates.length || dates.at(-1)!==origin ||
     dates.some((d,i)=>!isRiskDate(d)||i>0&&dates[i-1]>=d) ||
     prices.some(row=>row.length!==weights.length||row.some(p=>!(p>0&&Number.isFinite(p)))) ||
     levels && (levels.length!==dates.length||levels.some(n=>!Number.isFinite(n)))) throw Error("invalid_training");
  const growth=prices.slice(1).map((row,i)=>row.map((v,j)=>v/prices[i][j]));
  function simulate(rates:number[]|null):Distribution{
    const rng=createMulberry32(Number(origin.replaceAll("-",""))+lookback);
    let total=0;
    const cumulative=growth.map((_,i)=>total+=rates ? Math.exp(-.5*((rates[i]-rates[lookback])/.8)**2) : 1);
    if(!total)throw Error("empty_density");
    const steps=Array.from({length:horizon},()=>[] as number[]);
    const drops:number[]=[];
    for(let n=0;n<300;n++){
      const values=weights.slice();
      let peak=1,drop=0;
      for(const sample of steps){
        const draw=rng()*total;
        let l=0,r=lookback-1;
        while(l<r){const m=(l+r)>>>1;if(cumulative[m]<=draw)l=m+1;else r=m;}
        let sum=0;
        for(let j=0;j<values.length;j++)sum+=(values[j]*=growth[l][j]);
        if(!Number.isFinite(sum)||sum<=0)throw Error("invalid_path");
        sample.push(sum);
        peak=Math.max(peak,sum);
        drop=Math.max(drop,1-sum/peak);
      }
      drops.push(drop);
    }
    return {drawdown:quantile(drops.sort((a,b)=>a-b),.5),
      bands:[{lo:1,mid:1,hi:1},...steps.map(s=>{
        s.sort((a,b)=>a-b);return {lo:quantile(s,.1),mid:quantile(s,.5),hi:quantile(s,.9)};
      })]};
  }
  const baseline=simulate(null);
  return {baseline,model:levels?simulate(levels):baseline};
}

export function accountPath(history:PersonalHistory|undefined, dates:string[]){
  if(!history||!dates.length)return null;
  const points=new Map(history.points.map(p=>[p.date,p]));
  const path:number[]=[];
  let growth=1;
  // Include intervening calendar days too, including trades on a day when
  // none of the original instruments traded. Require a single linked chain.
  const first=points.get(dates[0])?.components[0];
  if(!first?.segment)return null;
  for(let day=dates[0];day<=dates.at(-1)!;day=shiftRiskDate(day,1)){
    const p=points.get(day), c=p?.components[0];
    if(!p||!c||p.missing||p.components.length!==1||c.basis!=="invested_assets_excluding_cash"||
       c.segment!==first.segment||c.estimated||c.exclusions.length)return null;
    if(day!==dates[0]){
      if(c.dailyReturnPct===null||!Number.isFinite(c.dailyReturnPct)||c.dailyReturnPct< -100)return null;
      growth*=1+c.dailyReturnPct/100;
    }
    if(day===dates[path.length])path.push(growth);
  }
  return path.length===dates.length?path:null;
}

// Descriptive retrospective errors and immutable personal issues only.
// The account line is deliberately not an argument to this function.
export function scorePath(d:Distribution,frozen:number[]):ReplayScore {
  if(frozen.length!==d.bands.length || frozen[0]!==1 || frozen.some(x=>!Number.isFinite(x)||x<0))
    throw Error("incomplete_outcome");
  let peak=1,drop=0;
  for(const value of frozen){peak=Math.max(peak,value);drop=Math.max(drop,1-value/peak);}
  const {lo,mid,hi}=d.bands.at(-1)!;
  const end=frozen.at(-1)!;
  return {error:100*Math.abs(end-mid),width:100*(hi-lo),hit:Number(end>=lo-1e-12&&end<=hi+1e-12),
    drawdown:100*Math.abs(drop-d.drawdown)};
}

export function previewOnly(run:Pick<Run,"coverage"|"repriced"|"adjustedReplay">){
  return !!(run.adjustedReplay || run.repriced || run.coverage?.estimated || run.coverage?.exclusions.length || run.coverage?.missingHistory?.length);
}
export function summarizePersonalRuns(runs:Run[]){
  const matched=runs.filter(r=>!previewOnly(r)&&!r.issued&&r.frozen&&r.rate!==null).sort((a,b)=>a.origin.localeCompare(b.origin));
  if(!matched.length)return null;
  if(matched.some((r,i)=>r.horizon!==matched[0].horizon||r.lookback!==matched[0].lookback||
     i>0&&matched[i-1].dates.at(-1)!>r.origin))throw Error("mixed_or_overlapping_sample");
  return (["model","baseline"] as const).map(k=>{
    const rows=matched.map(r=>scorePath(r[k],r.frozen!));
    const sum=(key:keyof ReplayScore)=>rows.reduce((s,v)=>s+v[key],0);
    return {count:rows.length,hits:sum("hit"),error:sum("error")/rows.length,
      width:sum("width")/rows.length,drawdown:sum("drawdown")/rows.length};
  });
}
