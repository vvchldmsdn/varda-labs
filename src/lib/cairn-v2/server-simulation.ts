import 'server-only';
import {randomUUID,createHash} from 'node:crypto';
import {resolveCurrentTenantContext} from '@/lib/auth/current-tenant-context';
import {getReadOnlyTenantPortfolioAnalysisScopeContext} from '@/db/queries/portfolio-analysis-scopes';
import {readBetaSimulation} from './simulation-service';
import {canonicalBetaReadEpoch} from './read-freshness';
import {getReadOnlyBetaTenantSimulationResearch} from './simulation-shared-research';
import {displayBindingForScopes} from './display-session';
import {sharedExecutionOwnerEnabled} from '@/lib/simulation-execution-availability';
import {bootstrapPathSnapshot} from '@/lib/simulation-path-snapshot';
import {registerTenantSimulationPath} from '@/lib/server/simulation-path-details';
import {packBootstrapSelection} from './selected-bootstrap-path';
import {bootstrapAssetComparison,economicAssetComparison,type SimulationAssetComparison} from './simulation-asset-comparison';
import type {PagePathSelection} from './server-path-selection';
type Params = Record<string,string|string[]|undefined>;
export async function getBetaSimulationRead(params:Params,expectedBinding?:string) {
 return (await loadSimulation(params,false,expectedBinding)).read;
}
export async function getBetaSimulationPage(params:Params){
 return loadSimulation(params,true);
}
async function loadSimulation(params:Params,pageSelection:boolean,expectedBinding?:string) {
 let selection:PagePathSelection|undefined;
 let comparison:SimulationAssetComparison|undefined;
 const readReceipt=randomUUID(),readEpoch=canonicalBetaReadEpoch(params._betaRead);
 let displayBinding:string|undefined;
 const common={session:resolveCurrentTenantContext,scopes:async(args:Parameters<typeof getReadOnlyTenantPortfolioAnalysisScopeContext>[0])=>{
  const result=await getReadOnlyTenantPortfolioAnalysisScopeContext(args);
  if(result.state==='ready'){
   displayBinding=displayBindingForScopes(args.tenantContext,result.catalog);
   if(expectedBinding&&displayBinding!==expectedBinding)throw new Error('simulation_session_changed');
  }
  return result;
 }};
 // A first page view can draw stored evidence without creating a path handle.
 const preview=expectedBinding===undefined && params.mode==='domain' && params.run===undefined;
 const read=await readBetaSimulation(params,{...common,admission:'tenant_owned_shared_history',
 economic:async options=>{
  const {readBetaEconomicSimulation}=await import('./server-economic-simulation');
  return readBetaEconomicSimulation(options,preview,pageSelection ? (packed,revisionHash)=>{
   if(displayBinding) selection={model:'economic',packed,readReceipt,displayBinding,scope:options.scope.key,
    revisionHash,issuedAt:Date.now()};
  } : undefined, pageSelection ? (result,storedId)=>{
   if(storedId || selection) comparison=economicAssetComparison(result,storedId??readReceipt);
  } : undefined);
 },
 research:async options=>{
  const enabled=!preview && sharedExecutionOwnerEnabled(process.env,options.tenantContext.ownerUserId);
  const research=await getReadOnlyBetaTenantSimulationResearch(options,enabled || pageSelection);
  if(!research.execution || research.execution.status!=='ready')return research;
  const {periods}=options;
  const evidence={
   revision:research.personalHistory?.revision??null,recordFrom:periods.recordFrom,recordTo:periods.recordTo,
   marketSteps:periods.marketSteps,horizon:periods.horizon,
  };
  let detail: Pick<import('./simulation-adapter').SimulationResearchResult,'pathDetail'|'pathDetailNotice'> =
    preview ? {} : {pathDetailNotice:'disabled'};
  if(enabled){
   try {
    const snapshot=bootstrapPathSnapshot(research.execution,research.preparedPaths,evidence);
    const registration=await registerTenantSimulationPath(options.tenantContext,snapshot);
    detail={pathDetail:registration.handle,pathDetailNotice:registration.notice};
   } catch {detail={pathDetailNotice:'storage'};}
   await research.verifyAfterStorage?.();
  }
  if(pageSelection && !detail.pathDetail && displayBinding && research.revisionHash){
   try {
    const packed=packBootstrapSelection(research.execution,research.preparedPaths,evidence);
    if(packed) selection={model:'bootstrap',packed,readReceipt,displayBinding,scope:options.scope.key,
      revisionHash:research.revisionHash,issuedAt:Date.now()};
    else detail.pathDetailNotice='selection_unavailable';
   } catch {detail.pathDetailNotice='selection_unavailable';}
  }
  if(pageSelection && (detail.pathDetail || selection)){
   comparison=bootstrapAssetComparison(research.preparedPaths,detail.pathDetail?.executionId??readReceipt,research.fxRatios);
  }
  return {...research,...detail};
 }},preview);
 // No shared/global result cache. Receipt binds this authorized request and its exact public result.
 const model=read.economic??read.model;
 const resultIdentity=model?createHash('sha256').update(JSON.stringify([readReceipt,readEpoch,displayBinding,read.context,read.periods,read.personalHistory?.revision,model])).digest('hex'):undefined;
 // Only the selected page receives aggregates. API, home and server action
 // payloads retain their existing boundaries.
 const assetComparison=model && (read.state==='ready' || read.state==='partial') ? comparison : undefined;
 return {read:{...read,readReceipt,readEpoch,displayBinding,resultIdentity,...(assetComparison && {assetComparison})},selection};
}
