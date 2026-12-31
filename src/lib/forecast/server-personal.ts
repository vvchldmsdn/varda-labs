import "server-only";
import {createHash} from "node:crypto";
import {archiveRows,storeForecast,type ArchiveOriginal} from "@/db/queries/personal-forecasts";
import {getReadOnlyTenantInvestmentLabAnalysisScopeEvidence} from "@/db/queries/investment-lab-scope-evidence";
import {readResearchRevision} from "@/db/queries/investment-lab";
import {historicalBasket,historicalTrainingSubset,market,type MarketCache} from "../v54-weight-source";
import {adjustedReplayPath,frozenPath,matchesOpening} from "./close-basis";
import {shiftRiskDate} from "../portfolio-risk-calendar";
import {SIMULATION_MARKET_CALENDAR,simulationExpectedServiceDates} from "../shared-domain/simulation-market-calendar";
import type {SimulationRunOptions} from "../cairn-v2/simulation-service";
import {forecastEnabled} from "./enabled";
import {readStateHistory,STATE_POLICY} from "./state-input";
import {accountPath,distributions,policyLevels,previewOnly,type Report,type Run} from "./personal-paths";
import type {Lookback,Horizon} from "./account-validation";

type Input=Pick<SimulationRunOptions,"scope"|"tenantContext"|"serviceDate"> & {
  horizon:Horizon; lookback:Lookback; future:boolean; id:string|null; save:boolean; signal?:AbortSignal;
};
const version="personal_joint_fed_midpoint_300_v1";
const hash=(v:unknown)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
const calendar=SIMULATION_MARKET_CALENDAR.version;
const calendarEnd=shiftRiskDate(SIMULATION_MARKET_CALENDAR.sourceDateTo,1);
const through=(date:string)=>date<calendarEnd?date:calendarEnd;
const markets=(selection:ArchiveOriginal["selection"])=>[...new Set(selection.instruments.map(i=>i.market))];
async function observed(original:ArchiveOriginal,serviceDate:string,cache:MarketCache,mode:"archive"|"past"|"subset"="archive") {
  const {run,assets,selection}=original;
  if(original.calendar!==calendar||original.version!==version)return null;
  const axis=simulationExpectedServiceDates(markets(selection),shiftRiskDate(run.origin,-1),through(serviceDate));
  if(axis[0]!==run.origin||!axis[run.horizon])return null;
  const outcome=await market(selection,axis[run.horizon],assets,run.horizon,false,cache);
  if(!outcome||!("basis" in outcome)||outcome.dates.length!==run.horizon+1||
    outcome.dates.some((d,i)=>d!==axis[i]))return null;
  // A change in adjustment factors cannot establish continuous share counts.
  // Use an explicitly hypothetical index only for retrospective comparisons.
  const held=mode==="subset"?null:frozenPath(assets,outcome.basis,original.opening,run.capital);
  const frozen=held??(mode==="archive"?null:adjustedReplayPath(assets,outcome.basis,original.opening,run.capital));
  if(!frozen)return null;
  return {frozen,...(!held?{adjustedReplay:true}:{}),dates:outcome.dates,carried:run.carried||!!outcome.carriedFxDates.length};
}

async function readInputs(input:Input,report:Report,revision:string){
  const {scope,tenantContext,serviceDate,lookback,horizon,future}=input;
  const from=shiftRiskDate(serviceDate,future?-14:-Math.min(3650,horizon*13+30));
  const evidence=await getReadOnlyTenantInvestmentLabAnalysisScopeEvidence({
    scope,tenantContext,includeEffectiveNativeTrades:true,personalOnly:true,reviewedHoldings:!future,
    period:{startServiceDate:from,endServiceDate:serviceDate},
  });
  const history=evidence.personalHistory;
  if(!history){report.issue="anchor";return;}
  const points=new Map(history.points.map(p=>[p.date,p]));
  const dates=[...points.keys()].filter(d=>d>=from&&d<=serviceDate).sort().reverse();
  function byDate<T extends {snapshotDate:string}>(rows:readonly T[]){
    const map=new Map<string,T[]>();
    for(const row of rows){
      const list=map.get(row.snapshotDate)??[];
      list.push(row);map.set(row.snapshotDate,list);
    }
    return map;
  }
  const snapshots=byDate(evidence.snapshotRows),positions=byDate(evidence.anchorPositionRows);
  // A complete outcome block can finish at the following block's origin.
  // Filter by actual exchanges after resolving each historical basket.
  const axes=new Map<string,readonly string[]>();
  const axisFor=(keys:string[])=>{
    const key=keys.sort().join(",");
    if(!axes.has(key))axes.set(key,simulationExpectedServiceDates(keys,shiftRiskDate(from,-1),through(shiftRiskDate(serviceDate,15))));
    return axes.get(key)!;
  };
  const starts: Array<NonNullable<ReturnType<typeof historicalBasket>>&{origin:string;next:string;end:string}>=[];
  const union=axisFor(["us","korea"]);
  const indexes=new Map(union.map((d,i)=>[d,i]));
  let boundary=serviceDate;
  for(const origin of dates){
    if(!future && origin>=boundary)continue;
    if(!future && shiftRiskDate(origin,horizon)>boundary)continue;
    const j=indexes.get(origin);
    if(j===undefined||(!future&&(!union[j+horizon]||union[j+horizon]>boundary)))continue;
    const basket=historicalBasket({...evidence,personalHistory:{...history,points:[points.get(origin)!]},
      snapshotRows:snapshots.get(origin)??[],anchorPositionRows:positions.get(origin)??[]},origin);
    if(!basket)continue;
    const axis=axisFor(markets(basket.selection));
    const i=axis.indexOf(origin);
    if(i<0)continue;
    if(future){
      if(!axis[i+1]||axis[i+1]<=serviceDate)continue;
    }else if(!axis[i+horizon]||axis[i+horizon]>boundary)continue;
    starts.push({...basket,origin,next:axis[i+1],end:axis[i+horizon]});
    boundary=origin;
    if(future||starts.length===8)break;
  }
  if(!starts.length){report.issue=serviceDate>=calendarEnd?"calendar":"anchor";return;}
  const asOf=new Date().toISOString();
  const cache:MarketCache=new Map();
  if(!future)cache.replay={signal:input.signal,windows:starts.flatMap(({selection,origin,end})=>[
    {selection,endServiceDate:origin,returnStepCount:lookback},
    {selection,endServiceDate:end,returnStepCount:horizon===63?90:252},
  ])};
  const state= (async()=>{
    if(!forecastEnabled()){report.issue="disabled";return [];}
    const {sqlClient}=await import("@/db/client");
    return readStateHistory((q,p)=>sqlClient.query(q,p,{fetchOptions:{signal:AbortSignal.timeout(6500)}}),
      asOf,shiftRiskDate(starts.at(-1)!.origin,-lookback*2-40),starts[0].origin);
  })().catch(()=>{report.issue??="disabled";return [];});
  for(const start of starts){
    input.signal?.throwIfAborted();
    cache.clear();
    const {origin,next}=start;
    const full=await market(start.selection,origin,start.assets,lookback,false,cache);
    const subset=!future && !full ? await historicalTrainingSubset(start,origin,lookback,cache) : null;
    const {selection,assets:stored,coverage}=subset??start;
    const training=subset?.training??(full && "basis" in full ? full : null);
    if(!training){report.issue="market";continue;}
    const opening=training.basis.at(-1)!;
    // A different closing basis is a separate hypothetical comparison.
    // Use the exact recorded quantities with independently sourced marks,
    // and never issue or score this path as an observed account valuation.
    const repriced=!matchesOpening(stored,opening);
    const assets=repriced ? stored.map((a,i)=>({...a,valueKrw:a.quantity!*opening[i].price*opening[i].fx})) : stored;
    const capital=assets.reduce((s,a)=>s+a.valueKrw,0);
    if(!Number.isFinite(capital)||!matchesOpening(assets,opening)){report.issue="anchor";continue;}
    const levels=policyLevels(await state,training.dates,STATE_POLICY.lagDays[0],STATE_POLICY.maxAge[0]);
    const weights=assets.map(a=>a.valueKrw/capital);
    const samples=distributions(training,origin,lookback,horizon,weights,levels);
    // Preserve the receipt of existing fully listed forecasts on retry.
    const identity=[version,calendar,revision,scope.key,training,assets,levels,horizon,lookback];
    const inputs=coverage.goldExcludedKrw>0 || previewOnly({coverage,repriced})
      ? hash([...identity,coverage,repriced]) : hash(identity);
    const run:Run={...samples,id:hash([inputs,tenantContext.ownerUserId]),origin,lookback,horizon,capital,
      assets:assets.map((a,i)=>({ticker:a.ticker,weight:weights[i]})),rate:levels?.at(-1)??null,
      carried:!!training.carriedFxDates.length,dates:[],frozen:null,adjusted:null,coverage,repriced};
    // Use the first possible regular session for the original exchanges.
    // A late save remains readable but cannot become an advance score.
    const day=shiftRiskDate(next,-1);
    const nextOpen=new Date(day+(markets(selection).includes("korea")?"T08:00:00+09:00":"T04:00:00-04:00")).toISOString();
    const source={run,selection,assets,version,calendar,inputs,nextOpen,opening};
    if(future){
      if(!simulationExpectedServiceDates(markets(selection),origin,through(shiftRiskDate(origin,horizon*2+20)))[horizon-1])report.issue="calendar";
      if(!levels)report.issue??="rates";
      if(previewOnly(run))report.issue="preview";
      if(input.save){
        if(report.issue||run.id!==input.id||revision!==await readResearchRevision(input))throw Error("forecast_changed");
        const created=await storeForecast(tenantContext,scope.key,source);
        if(!created && !(await archiveRows(tenantContext,scope.key,run.id)).length)throw Error("forecast_changed");
        report.receipt=run.id;
      }
      run.eligible=!report.issue&&asOf<nextOpen;
    }else{
      input.signal?.throwIfAborted();
      const outcome=await observed(source,serviceDate,cache,subset?"subset":"past");
      if(!outcome){report.issue="outcome";continue;}
      Object.assign(run,outcome);
      if(!previewOnly(run)&&!coverage.goldExcludedKrw)run.adjusted=accountPath(evidence.personalHistory,outcome.dates);
    }
    report.runs.push(run);
  }
  await state;
  if(!future && starts.length>report.runs.length)report.skippedWindows=starts.length-report.runs.length;
}

export async function personalReport(input:Input):Promise<Report>{
  const {tenantContext,scope,id,future}=input;
  const report:Report={runs:[],saved:[],archive:false};
  const revision=await readResearchRevision(input);
  if(future && id && !input.save){
    const [entry]=await archiveRows(tenantContext,scope.key,id);
    if(!entry?.original)throw Error("not_found");
    const {run,nextOpen}=entry.original;
    const issued=new Date(entry.issued_at).toISOString();
    const outcome=await observed(entry.original,input.serviceDate,new Map());
    if(calendar!==entry.original.calendar)report.issue="calendar";
    else if(!outcome&&simulationExpectedServiceDates(markets(entry.original.selection),run.origin,through(input.serviceDate)).length>=run.horizon)
      report.issue="outcome";
    report.runs.push({...run,...outcome,issued,eligible:issued<nextOpen});
  }else await readInputs(input,report,revision);
  if(!input.save&&revision!==await readResearchRevision(input))throw Error("forecast_changed");
  if(future){
    const rows=await archiveRows(tenantContext,scope.key).catch(()=>null);
    report.archive=!!rows;
    report.saved=(rows??[]).map(({id,origin,horizon,lookback,median})=>({id,origin,horizon,lookback,median}));
  }
  return report;
}
