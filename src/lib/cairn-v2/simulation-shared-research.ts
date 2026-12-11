import 'server-only';
import {simulationPriceFrontier} from '@/lib/shared-domain/market-data/kis-history-finalization';
import {getReadOnlyTenantPortfolioStructure,getReadOnlyTenantPortfolioStructureForScope} from '@/db/queries/portfolio-structure';
import {getLatestCommonTenantRawServiceDate,getReadOnlyTenantRawHistory} from '@/db/queries/tenant-simulation-history';
import {buildSimulationOwnerInputCandidate} from '@/lib/shared-domain/simulation-owner-input-candidate';
import {buildSimulationOwnerInputPreflightModel} from '@/lib/shared-domain/simulation-owner-input-preflight';
import {buildSimulationOwnerResearchExecution,resolveSimulationOwnerExecutionEndSelection,SIMULATION_OWNER_RESEARCH_EXECUTION_POLICY} from '@/lib/shared-domain/simulation-owner-research-execution';
import {prepareSimulationResearchPaths} from '@/lib/shared-domain/simulation-research-execution-core';
import {lazyValue} from '@/lib/lazy-value';
import {resolveSimulationResearchHorizon} from '@/lib/shared-domain/simulation-research-horizon';
import type {getReadOnlyTenantSimulationOwnerResearch} from '@/db/queries/simulation-owner-research';
import {buildPrivateOwnerRawHistory} from '@/lib/shared-domain/simulation-private-owner-raw-history';

// Align only stored-market-data admission with the existing shared service.
// The session/scope-authorized structure defines the universe; never a global
// active-owner catalog. No provider, path registration, storage, or page wrapper.
// Both frontends execute the same generated historical domain: adjusted calendar,
// 90 observations, fixed seed, 1,000 genuine paths. Tenant reads remain local.
export async function getReadOnlyBetaTenantSimulationResearch(options:Parameters<typeof getReadOnlyTenantSimulationOwnerResearch>[0], retainPathDetail = false) {
 const portfolio=options.scope
  ?await getReadOnlyTenantPortfolioStructureForScope({scope:options.scope,serviceDate:options.serviceDate,tenantContext:options.tenantContext})
  :await getReadOnlyTenantPortfolioStructure({account:options.account,tenantContext:options.tenantContext});
 const candidate=options.scope?buildSimulationOwnerInputCandidate({scopeKey:options.scope.key,portfolio}):buildSimulationOwnerInputCandidate({account:portfolio.selectedAccount,portfolio});
 const latest=options.endServiceDate===undefined&&candidate.selection
  ?await getLatestCommonTenantRawServiceDate({selection:candidate.selection}):null;
 const endSelection=resolveSimulationOwnerExecutionEndSelection({suppliedValue:options.endServiceDate,latestCommonStoredServiceDate:latest});
 const history=candidate.selection&&endSelection.status==='valid'
  ?await getReadOnlyTenantRawHistory({selection:candidate.selection,endServiceDate:endSelection.endServiceDate,returnStepCount:90}):null;
 const inputPreflight=buildSimulationOwnerInputPreflightModel({candidate,historicalPreflight:history});
 const horizonSelection=resolveSimulationResearchHorizon(options.horizon);
 const matrix=history?.matrix??null;
 // The engine requests these draws only after its admission checks. The snapshot
 // and chart consume the same prepared execution, including its exact row draws.
 const prepared=lazyValue(() => retainPathDetail && matrix?.status==='ready' && horizonSelection.horizon!==null
  ? prepareSimulationResearchPaths({matrix,horizon:horizonSelection.horizon,seed:SIMULATION_OWNER_RESEARCH_EXECUTION_POLICY.seed,
     pathCount:SIMULATION_OWNER_RESEARCH_EXECUTION_POLICY.pathCount,expectedBlockLength:SIMULATION_OWNER_RESEARCH_EXECUTION_POLICY.expectedBlockLength})
  : undefined);
 const execution=buildSimulationOwnerResearchExecution({candidate,inputPreflight,endSelection,horizonSelection,matrix,includeDisplayPaths:true,get preparedPaths(){return prepared();}});
 return Object.freeze({inputPreflight,execution,preparedPaths:execution.status==='ready'?prepared():undefined,
 priceFrontier:simulationPriceFrontier({endServiceDate:execution.source?.endServiceDate??null,
 hasUs:candidate.selection?.instruments.some(row=>row.market==='us'&&row.weightBps>0)??false,
 isLatest:endSelection.source==='latest_common_stored',now:options.now??new Date()}),
 historyRecovery:history&&'verifiedEndServiceDate' in history&&history.verifiedEndServiceDate?{requestedEndServiceDate:history.requestedEndServiceDate,verifiedEndServiceDate:history.verifiedEndServiceDate as string}:null,pricePolicy:history?.policy??buildPrivateOwnerRawHistory({requireAdjusted:true,requestedEndServiceDate:'',instruments:[],priceRows:[],fxRows:[]}).policy});
}
