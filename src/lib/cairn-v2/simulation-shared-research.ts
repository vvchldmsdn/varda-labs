import 'server-only';
import {createHash} from 'node:crypto';
import {simulationPriceFrontier} from '@/lib/shared-domain/market-data/kis-history-finalization';
import {getReadOnlyTenantPortfolioStructureForScope} from '@/db/queries/portfolio-structure';
import {getReadOnlyPersonalHistory,readResearchRevision} from '@/db/queries/investment-lab';
import {getLatestCommonTenantRawServiceDate,getReadOnlyTenantRawHistory} from '@/db/queries/tenant-simulation-history';
import {buildSimulationOwnerInputCandidate} from '@/lib/shared-domain/simulation-owner-input-candidate';
import {buildSimulationOwnerInputPreflightModel} from '@/lib/shared-domain/simulation-owner-input-preflight';
import {buildSimulationOwnerResearchExecution,resolveSimulationOwnerExecutionEndSelection,SIMULATION_OWNER_RESEARCH_EXECUTION_POLICY} from '@/lib/shared-domain/simulation-owner-research-execution';
import {prepareSimulationResearchPaths} from '@/lib/shared-domain/simulation-research-execution-core';
import {lazyValue} from '@/lib/lazy-value';
import {resolveSimulationResearchHorizon} from '@/lib/shared-domain/simulation-research-horizon';
import type {SimulationRunOptions} from './simulation-service';
import {buildPrivateOwnerRawHistory} from '@/lib/shared-domain/simulation-private-owner-raw-history';
import {verifiedSimulationManualGold} from './simulation-manual-gold';

export function readSimulationPersonalHistory({scope,serviceDate,tenantContext,periods}:SimulationRunOptions) {
 return getReadOnlyPersonalHistory({scope,serviceDate,tenantContext,from:periods.recordFrom??undefined,to:periods.recordTo})
    .then(({revision,points,reasons,excludedDays})=>({revision,points:points.map(({date,valueKrw,returnPct,components})=>({
      date,valueKrw,returnPct,estimated:components.some(row=>row.estimated),exclusions:[...new Set(components.flatMap(row=>row.exclusions))],
    })),reasons,excludedDays}))
    .catch(error=>{if(error instanceof Error && error.message==='lab_revision_changed') throw error; return null;});
}

// Align only stored-market-data admission with the existing shared service.
// The session/scope-authorized structure defines the universe; never a global
// active-owner catalog. No provider, path registration, storage, or page wrapper.
// Record history and market input share only the authorized scope. An unavailable
// history read must never provide fallback prices or hide an independent result.
export async function getReadOnlyBetaTenantSimulationResearch(options:SimulationRunOptions, retainPathDetail = false) {
 const before=await readResearchRevision(options);
 const [personalHistory, research]=await Promise.all([
  readSimulationPersonalHistory(options),
  readSimulationMarketResearch(options,{retainPathDetail}).catch(()=>null),
 ]);
 if(before!==await readResearchRevision(options)) throw new Error('lab_revision_changed');
 return research ? {...research,personalHistory,revisionHash:createHash('sha256').update(String(before)).digest('hex'),verifyAfterStorage:async()=>{
  if(before!==await readResearchRevision(options)) throw new Error('lab_revision_changed');
 }} : {execution:null,personalHistory};
}

export async function readSimulationMarketResearch(options: SimulationRunOptions,
 { retainPathDetail = false, economicBaseline = false }: { retainPathDetail?: boolean; economicBaseline?: boolean }) {
 const portfolio=await getReadOnlyTenantPortfolioStructureForScope({scope:options.scope,serviceDate:options.serviceDate,tenantContext:options.tenantContext});
 const candidate=buildSimulationOwnerInputCandidate({scopeKey:options.scope.key,portfolio});
 const latest=options.endServiceDate===undefined&&candidate.selection
  ?await getLatestCommonTenantRawServiceDate({selection:candidate.selection,serviceDate:options.serviceDate}):null;
 const endSelection=resolveSimulationOwnerExecutionEndSelection({suppliedValue:options.endServiceDate,latestCommonStoredServiceDate:latest});
 // Missing latest evidence still gets diagnostics, never permission to execute.
 const history=candidate.selection&&endSelection.status!=='invalid'
  ?await getReadOnlyTenantRawHistory({selection:candidate.selection,endServiceDate:endSelection.endServiceDate??options.serviceDate,returnStepCount:options.periods.marketSteps}):null;
 const inputPreflight=buildSimulationOwnerInputPreflightModel({candidate,historicalPreflight:history});
 const horizonSelection=resolveSimulationResearchHorizon(options.horizon);
 const matrix=history?.matrix??null;
 // The engine requests these draws only after its admission checks. The snapshot
 // and chart consume the same prepared execution, including its exact row draws.
 const prepared=lazyValue(() => retainPathDetail && matrix?.status==='ready' && horizonSelection.horizon!==null
  ? prepareSimulationResearchPaths({matrix,horizon:horizonSelection.horizon,seed:SIMULATION_OWNER_RESEARCH_EXECUTION_POLICY.seed,
     pathCount:SIMULATION_OWNER_RESEARCH_EXECUTION_POLICY.pathCount,expectedBlockLength:SIMULATION_OWNER_RESEARCH_EXECUTION_POLICY.expectedBlockLength})
  : undefined);
 // A scenario keeps the baseline statistics, but supplies its own chart.
 const execution=buildSimulationOwnerResearchExecution({candidate,inputPreflight,endSelection,horizonSelection,marketSteps:options.periods.marketSteps,matrix,includeDisplayPaths:!economicBaseline && !options.scenario,get preparedPaths(){return prepared();}});
 return Object.freeze({inputPreflight,execution,preparedPaths:execution.status==='ready'?prepared():undefined,
 fxRatios:retainPathDetail && execution.status==='ready'?history?.fxRatios:undefined,
 // Both models use the same price view, date ceiling, FX and approved weights.
 // The admitted matrix stays server-side and is never part of the public adapter.
 parametricFactorInput:economicBaseline && execution.status==='ready' && matrix?.status==='ready'
   ? {account:candidate.account,matrix,weights:execution.executionWeights,horizon:execution.assumptions.horizon}
   : null,
 verifiedManualGold:verifiedSimulationManualGold(portfolio,candidate,options.now??new Date()),
 priceFrontier:simulationPriceFrontier({endServiceDate:execution.source?.endServiceDate??null,
 hasUs:candidate.selection?.instruments.some(row=>row.market==='us'&&row.weightBps>0)??false,
 isLatest:endSelection.source==='latest_common_stored',now:options.now??new Date()}),
 marketCoverage:history?{carriedFxDays: [...new Set(history.matrix?.matrix.flatMap(r=>r.cells.flatMap(c=>
   [...(c.previous.fxCarryDays?[r.previousServiceDate]:[]),...(c.current.fxCarryDays?[r.serviceDate]:[])])))],
   calendar:history.calendar,common:history.common,blockers:[...new Set(history.matrix?.blockers.map(row=>row.reason))]}:null,
 historyRecovery:history?.verifiedEndServiceDate?{requestedEndServiceDate:history.requestedEndServiceDate,verifiedEndServiceDate:history.verifiedEndServiceDate}:null,
 pricePolicy:history?.policy??buildPrivateOwnerRawHistory({requireAdjusted:true,requireExactFx:options.periods.marketSteps!==90,returnStepCount:options.periods.marketSteps,requestedEndServiceDate:'',instruments:[],priceRows:[],fxRows:[]}).policy});
}
