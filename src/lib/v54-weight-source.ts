import "server-only";

import { createInitialPortfolioTargetReadPorts, getReadOnlyTenantPortfolioTargetPolicyModel } from "@/db/queries/portfolio-target-policy";
import { getLatestCommonTenantRawServiceDate, getReadOnlyTenantRawHistory } from "@/db/queries/tenant-simulation-history";
import { getReadOnlyTenantInvestmentLabAnalysisScopeEvidence } from "@/db/queries/investment-lab-scope-evidence";
import { readResearchRevision } from "@/db/queries/investment-lab";
import { buildSimulationOwnerInputCandidate } from "./shared-domain/simulation-owner-input-candidate";
import { allocateBasisPointsByValue } from "./shared-domain/basis-point-allocation";
import { SIMULATION_RESEARCH_UNIVERSE_SPECIAL_IDENTITIES } from "./shared-domain/simulation-research-universe-preflight-policy";
import { simulationExpectedServiceDates } from "./shared-domain/simulation-market-calendar";
import { resolveInvestmentLabAnchorSelection } from "./investment-lab-anchor-basket-anchor";
import { DECISION_SUPPORT_SPECIAL_HOLDING_DECISIONS } from "./portfolio-analysis-special-holding-authority";
import { closeBasis, comparableQuantity, type Mark } from "./forecast/close-basis";
import { shiftRiskDate } from "./portfolio-risk-calendar";
import type { SimulationResearchUniverseSelection } from "./simulation-research-universe-preflight";
import type { SimulationRunOptions } from "./cairn-v2/simulation-service";
import { compareWeights, weightExperimentSeries, type WeightReport, type WeightResult, type WeightAsset, type WeightSteps } from "./v54-weight-experiment";

type Scope = Pick<SimulationRunOptions, "scope" | "tenantContext" | "serviceDate">;
type Mode = { monthly: null } | { monthly: number; anchor: string };

// The selected universe is always derived from the server-authorized holdings.
// A gap outside the experiment is harmless only when provenance is intact.
// Never retry a missing observation under a different FX policy.
export type MarketCache = Map<string,Promise<{history:Awaited<ReturnType<typeof getReadOnlyTenantRawHistory>>;closes?:import("@/db/queries/tenant-simulation-history").CloseEvidence}>> & {
  replay?:import("@/db/queries/tenant-simulation-history").ReplayBatch;
};
function marketRead(selection: SimulationResearchUniverseSelection, endServiceDate:string,
  returnStepCount:90|252|504, train:boolean, cache?:MarketCache) {
  const key=JSON.stringify([selection.instruments,endServiceDate,returnStepCount]);
  const request=cache?.get(key)??(async()=>{
    let closes:import("@/db/queries/tenant-simulation-history").CloseEvidence|undefined;
    const history=await getReadOnlyTenantRawHistory({selection,endServiceDate,returnStepCount,replay:cache?.replay,
      ...(cache||train?{onCloses:(value:NonNullable<typeof closes>)=>{closes=value;}}:{})});
    return {history,closes};
  })();
  cache?.set(key,request);
  return request;
}

export async function market(selection: SimulationResearchUniverseSelection, endServiceDate: string,
  assets: WeightAsset[], steps: WeightSteps | 90 | 504, train: boolean, cache?:MarketCache) {
  const returnStepCount = steps === 504 || train && steps === 252 ? 504 : !train && steps <= 90 ? 90 : 252;
  const {history,closes}=await marketRead(selection,endServiceDate,returnStepCount,train,cache);
  if (history.status === "blocked" || !history.matrix || history.matrix.matrix.length !== returnStepCount ||
      history.requestedServiceDates.at(-1) !== endServiceDate) return null;
  const keys = assets.map(a => a.key);
  if (history.status === "incomplete" && (history.scopeAdmission.status !== "ready" ||
      history.instruments.length !== keys.length || !keys.every(key => history.instruments.some(row =>
        row.instrumentKey === key && row.provenance?.status === "complete" &&
        (row.admissionStatus === "ready" || row.admissionStatus === "price_history_incomplete" ||
          row.admissionStatus === "fx_incomplete"))))) return null;
  const series=weightExperimentSeries(history.matrix, keys, history.requestedServiceDates, steps, train);
  if(!series)return null;
  const basis=closes && closeBasis(closes,history.matrix.matrix.slice(-steps),keys);
  return basis?{...series,basis}:cache?null:series;
}

// Reuse the same verified price read. Never select by the outcome, drop a
// session, change exchanges, shorten training or apply this to issued forecasts.
export async function historicalTrainingSubset(start: NonNullable<ReturnType<typeof historicalBasket>>,
  origin:string, steps:90|252|504, cache:MarketCache) {
  const {history,closes}=await marketRead(start.selection,origin,steps,false,cache);
  const {matrix,instruments,requestedServiceDates:dates}=history;
  if (!closes || history.status!=="incomplete" || history.scopeAdmission.status!=="ready" ||
      matrix?.status!=="incomplete" || matrix.blockers.length || matrix.exclusions.length ||
      matrix.matrix.length!==steps || dates.at(-1)!==origin ||
      instruments.some(i=>!i.provenance || i.provenance.issues?.some(issue=>issue==="conflicting_provider_binding")) ||
      instruments.length!==start.assets.length || matrix.instruments.length!==instruments.length ||
      new Set(matrix.instruments.map(i=>i.instrumentKey)).size!==instruments.length ||
      !start.assets.every(a=>instruments.some(i=>i.instrumentKey===a.key) &&
        matrix.instruments.some(i=>i.instrumentKey===a.key))) return null;
  const included=new Set(instruments.filter(i=>i.admissionStatus==="ready" && i.provenance?.status==="complete")
    .map(i=>i.instrumentKey));
  const assets=start.assets.filter(a=>included.has(a.key));
  if(!assets.length || assets.length===start.assets.length) return null;
  const weights=allocateBasisPointsByValue(assets.map(a=>({key:a.key,value:a.valueKrw})));
  if(!weights || assets.some(a=>!weights.get(a.key))) return null;
  const selected=start.selection.instruments.filter(i=>included.has(i.instrumentKey))
    .map(i=>({...i,weightBps:weights.get(i.instrumentKey)!}));
  if(start.selection.instruments.some(i=>!selected.some(s=>s.market===i.market)))return null;
  const keys=assets.map(a=>a.key);
  const selection={...start.selection,instruments:selected};
  const verified=closes.revalidate?.(selection);
  if(verified?.status!=="ready" || verified.matrix?.status!=="ready" ||
      verified.requestedServiceDates.length!==steps+1 || dates.length!==steps+1 ||
      verified.requestedServiceDates.some((d,i)=>d!==dates[i]))return null;
  const series=weightExperimentSeries(verified.matrix,keys,dates,steps,false);
  const basis=series && closeBasis(closes,verified.matrix.matrix,keys);
  if(!series||!basis)return null;
  const coverage={...start.coverage,
    includedRatio:start.coverage.includedRatio*assets.reduce((s,a)=>s+a.valueKrw,0)/start.capital,
    missingHistory:start.assets.filter(a=>!included.has(a.key)).map(a=>a.ticker)};
  return {selection,assets,coverage,training:{...series,basis}};
}

type Targets=Awaited<ReturnType<typeof getReadOnlyTenantPortfolioTargetPolicyModel>>;
function approvedWeights(model: Targets | null, assets:WeightAsset[]):Pick<WeightReport,"targetIssue"|"targetApproval">&{targetBps?:number[]} {
  if(!model)return {targetIssue:"unavailable" as const};
  if(model.policyValidation.status==="missing")return {targetIssue:"missing" as const};
  const mismatch={targetIssue:"mismatch" as const};
  if(model.approvedPolicy.status!=="available"||model.policyValidation.status!=="available")return mismatch;
  const totals=new Map<string,number>();
  for(const row of model.rows){
    if(!row.targetExplicit||!Number.isSafeInteger(row.targetWeightBps)||row.targetWeightBps<0)return mismatch;
    const key=[row.market,row.currency,row.ticker].join("|");
    totals.set(key,(totals.get(key)??0)+row.targetWeightBps);
  }
  const targetBps=assets.map(asset=>totals.get(asset.key)??-1);
  if(targetBps.some(n=>n<0)||targetBps.reduce((a,b)=>a+b,0)!==10000)return mismatch;
  const {effectiveServiceDate,approvalRevision,approvedAt}=model.approvedPolicy.policy;
  return {targetBps,targetApproval:{effectiveDate:effectiveServiceDate,revision:approvalRevision,approvedAt:approvedAt.toISOString()}};
}

function currentShareValues(portfolio:Targets["structure"],assets:WeightAsset[],basis:Mark[][]){
  const values:number[]=[];
  for(const [i,asset] of assets.entries()){
    const rows=portfolio.holdingRows.filter(r=>[r.market.trim().toLowerCase(),r.currency.trim().toUpperCase(),
      r.ticker?.trim().toUpperCase()].join("|")===asset.key);
    if(!rows.length || Math.abs(rows.reduce((s,r)=>s+r.currentValueKrw,0)-asset.valueKrw)>.01)return;
    const opening=basis[0][i];
    // No backcast through a possible split or from a residual KRW-only balance.
    if(basis.some((r,t)=>t&&!comparableQuantity(basis[t-1][i],r[i])))return;
    let quantity=0;
    for(const row of rows){
      const fx=row.currency==="KRW"?1:portfolio.usdKrwRate;
      if(!fx || !(row.quantity>0) || Math.abs(row.quantity*row.currentPrice*fx-row.currentValueKrw)>.01)return;
      quantity+=row.quantity;
    }
    values.push(quantity*opening.price*opening.fx);
  }
  return values;
}

async function oneTime(input: Scope, steps: WeightSteps): Promise<WeightResult> {
  // Share the initial scope read. A policy-only failure must not hide the
  // valuation, while a failed valuation still rejects the experiment.
  const ports=createInitialPortfolioTargetReadPorts();
  const model=await ports.targets(input).catch(()=>null);
  const portfolio=model?.structure ?? await ports.structure(input);
  const candidate = buildSimulationOwnerInputCandidate({scopeKey:input.scope.key, portfolio});
  const {summary, instruments} = candidate;
  const gold = SIMULATION_RESEARCH_UNIVERSE_SPECIAL_IDENTITIES.krxGold;
  if (!candidate.selection || candidate.status !== "ready_for_historical_preflight" ||
      instruments.some(row => row.weightBps == null || row.weightBps < 0 || (row.classification !== "listed_instrument" &&
        !(row.classification === gold.classification && row.ticker === gold.ticker &&
          row.currency === gold.currency && row.market === gold.market)))) return {status:"holdings"};
  // The experiment redistributes only capital for which market returns exist.
  // A verified manual gold position is neither tradable capital nor a zero-return series.
  const listed = instruments.filter(row => row.classification === "listed_instrument");
  if (!listed.length) return {status:"holdings"};
  if (listed.length < 2) return {status:"single"};
  const goldExcluded = listed.length !== instruments.length;
  const weights = allocateBasisPointsByValue(listed.map(row => ({key:row.instrumentKey, value:row.currentValueKrw})));
  if (!weights || listed.some(row => !weights.get(row.instrumentKey))) return {status:"holdings"};
  const selection: SimulationResearchUniverseSelection = goldExcluded ? {
    ...candidate.selection,
    instruments:candidate.selection.instruments.filter(row => row.classification === "listed_instrument")
      .map(row => ({...row, weightBps:weights.get(row.instrumentKey)!})),
  } : candidate.selection;
  const end = await getLatestCommonTenantRawServiceDate({selection, serviceDate:input.serviceDate});
  if (!end || end > input.serviceDate) return {status:"missing"};
  const assets = listed.map(row => ({key:row.instrumentKey, ticker:row.ticker, name:row.name, valueKrw:row.currentValueKrw}));
  const series = await market(selection, end, assets, steps, true);
  if (!series) return {status:"missing"};
  const targets=approvedWeights(model,assets);
  const shareValues="basis" in series ? currentShareValues(portfolio,assets,series.basis) : undefined;
  const result = compareWeights({assets, series, steps, monthly:null,shareValues,targetBps:targets.targetBps,
    fountExcluded:summary.fountExcludedHoldingCount > 0 || summary.fountExcludedValuationGapCount > 0});
  if(result.status!=="ready")return result;
  const goldExcludedKrw=instruments.filter(r=>r.classification!== "listed_instrument").reduce((s,r)=>s+r.currentValueKrw,0);
  return {...result,goldExcluded,targetIssue:targets.targetIssue,targetApproval:targets.targetApproval,
    coverage:{goldExcludedKrw,includedRatio:result.capital/(result.capital+goldExcludedKrw),estimated:false,exclusions:[]}};
}

// Never substitute the current universe for a historical account. Query only
// the requested close, requiring the verified personal observation, account
// totals and the lab's dated, source-matched position basket to agree.
async function recurring(input: Scope, steps: WeightSteps, anchor: string, monthly: number): Promise<WeightResult> {
  if (anchor >= input.serviceDate || anchor < "2015-01-02") return {status:"period"};
  const evidence = await getReadOnlyTenantInvestmentLabAnalysisScopeEvidence({
    scope: input.scope, tenantContext: input.tenantContext, includeEffectiveNativeTrades:true, personalOnly:true,
    period:{startServiceDate:anchor, endServiceDate:anchor},
  });
  const start = historicalBasket(evidence, anchor);
  if (!start) return {status:"anchor"};
  const {selection, assets} = start;
  if (assets.length < 2) return {status:"single"};
  const markets = [...new Set(selection.instruments.map(i => i.market))];
  const limit = shiftRiskDate(anchor, steps * 2 + 14);
  const dates = simulationExpectedServiceDates(markets, shiftRiskDate(anchor,-1), limit < input.serviceDate ? limit : input.serviceDate);
  if (dates[0] !== anchor || !dates[steps]) return {status:"period"};
  const series = await market(selection, dates[steps], assets, steps, false);
  if (!series || series.dates.at(-steps - 1) !== anchor) return {status:"missing"};
  const targets=approvedWeights(await getReadOnlyTenantPortfolioTargetPolicyModel(input).catch(()=>null),assets);
  const result=compareWeights({assets, series, steps, monthly,targetBps:targets.targetBps,
    fountExcluded:evidence.fountAdjustment.status === "applied"});
  return result.status==="ready"?{...result,coverage:start.coverage,goldExcluded:start.coverage.goldExcludedKrw>0,
    targetIssue:targets.targetIssue,targetApproval:targets.targetApproval}:result;
}

export function historicalBasket(evidence: Awaited<ReturnType<typeof getReadOnlyTenantInvestmentLabAnalysisScopeEvidence>>, anchor: string) {
  const point = evidence.personalHistory?.points.find(p => p.date === anchor);
  const snapshots = evidence.snapshotRows.filter(row => row.snapshotDate === anchor);
  if (!point || point.valueKrw === null || point.missing || !point.components.length ||
      !Number.isFinite(point.valueKrw) || !snapshots.length ||
      snapshots.some(row => row.totalMarketValue == null || !(Number(row.totalMarketValue) > 0))) return null;
  const basket = resolveInvestmentLabAnchorSelection({includeQuantities:true,account:evidence.engineAccount, requestedAnchorDate:anchor,
    serviceDates:[anchor, shiftRiskDate(anchor,1)], snapshotRows:snapshots, positionRows:evidence.anchorPositionRows});
  if (basket.status !== "ready" || basket.selectedAnchorDate !== anchor) return null;
  const manual=basket.instruments.filter(i=>i.valuationModel==="stored_manual");
  if(manual.some(i=>i.productKey!==DECISION_SUPPORT_SPECIAL_HOLDING_DECISIONS.decisions.krxGold.productKey ||
      !(i.storedMarketValueKrw>0)))return null;
  const goldExcludedKrw=manual.reduce((sum,i)=>sum+i.storedMarketValueKrw,0);
  const listed=basket.instruments.filter(i=>i.valuationModel==="listed_close");
  const assets: WeightAsset[] = [];
  for (const item of listed) {
    if (!item.ticker || !/^[A-Z0-9][A-Z0-9._^-]{0,49}$/.test(item.ticker))
      return null;
    assets.push({key:[item.market,item.currency,item.ticker].join("|"), name:item.label, ticker:item.ticker, valueKrw:item.storedMarketValueKrw, quantity:item.storedQuantity});
  }
  const capital = assets.reduce((s,r) => s + r.valueKrw, 0);
  // Personal observations include managed holdings. The lab snapshot already
  // excludes them. Only reconcile using identified marks for this exact scope/day.
  const managed=point.components.reduce((sum,c)=>sum+(c.fountValueKrw??0),0);
  const scoped=capital+goldExcludedKrw;
  const full=scoped+managed;
  if (!assets.length || !Number.isFinite(full) || managed<0 ||
      (managed>0 && evidence.fountAdjustment?.status!=="applied") ||
      Math.abs(full - point.valueKrw) > .01 ||
      Math.abs(scoped - snapshots.reduce((s,r) => s + Number(r.totalMarketValue), 0)) > .01) return null;
  const coverage: NonNullable<WeightReport["coverage"]>={goldExcludedKrw,includedRatio:capital/full,estimated:point.components.some(c=>c.estimated),
    exclusions:[...new Set([...point.components.flatMap(c=>c.exclusions),...(managed>0?["FOUNT"]:[])])]};
  const weights = allocateBasisPointsByValue(assets.map(a => ({key:a.key, value:a.valueKrw})));
  if (!weights || assets.some(a => !weights.get(a.key))) return null;
  const selection: SimulationResearchUniverseSelection = {
    status:"valid", rawValue:"server-derived-historical-basket", issues:[], totalWeightBps:10_000,
    instruments:listed.map(({market,currency},i) => ({
      instrumentKey:assets[i].key, market, currency, ticker:assets[i].ticker,
      weightBps:weights.get(assets[i].key)!, classification:"listed_instrument" as const,
    })),
  };
  return {selection, assets, capital, coverage};
}

export async function readWeightExperiment(input: Scope, steps: WeightSteps, mode: Mode) {
  const revision = await readResearchRevision(input);
  const report = await (mode.monthly === null
    ? oneTime(input, steps) : recurring(input, steps, mode.anchor, mode.monthly));
  if (revision !== await readResearchRevision(input)) throw new Error("lab_revision_changed");
  return report;
}
