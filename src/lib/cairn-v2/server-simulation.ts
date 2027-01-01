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
import {readScenarioFactors} from './server-portfolio-scenarios';
import {portfolioScenarios,portfolioVersions,type ScenarioComparison} from './portfolio-scenarios';
import {summarizeAssetGrowth,bootstrapAssetComparison,economicAssetComparison,type SimulationAssetComparison} from './simulation-asset-comparison';
import type {PagePathSelection} from './server-path-selection';
import {resolveSnapshotCycle} from '@/lib/snapshots/market-calendar';
type Authorized = (binding: string, serviceDate: string) => void;
type Params = Record<string,string|string[]|undefined>;
export async function getBetaSimulationRead(params:Params,expectedBinding?:string) {
 return (await loadSimulation(params,false,expectedBinding)).read;
}
export async function getBetaSimulationPage(params:Params,onAuthorized?:Authorized){
 return loadSimulation(params,true,undefined,onAuthorized);
}
async function loadSimulation(params:Params,pageSelection:boolean,expectedBinding?:string,onAuthorized?:Authorized) {
 let selection:PagePathSelection|undefined;
 const pending:{compare?:()=>Promise<SimulationAssetComparison|undefined>}={};
 const readReceipt=randomUUID(),readEpoch=canonicalBetaReadEpoch(params._betaRead);
 let displayBinding:string|undefined;
 const common={session:resolveCurrentTenantContext,scopes:async(args:Parameters<typeof getReadOnlyTenantPortfolioAnalysisScopeContext>[0])=>{
  const result=await getReadOnlyTenantPortfolioAnalysisScopeContext(args);
  if(result.state==='ready'){
   displayBinding=displayBindingForScopes(args.tenantContext,result.catalog);
   if(expectedBinding&&displayBinding!==expectedBinding)throw new Error('simulation_session_changed');
   if(result.resolution.state==='resolved')onAuthorized?.(displayBinding,resolveSnapshotCycle().snapshotDate);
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
   if(storedId || selection) pending.compare=()=>economicAssetComparison(result,storedId??readReceipt);
  } : undefined);
 },
 research:async options=>{
  const enabled=!options.scenario && !preview && sharedExecutionOwnerEnabled(process.env,options.tenantContext.ownerUserId);
  const research=await getReadOnlyBetaTenantSimulationResearch(options,enabled || pageSelection || !!options.scenario);
  if(!research.execution || research.execution.status!=='ready')return research;
  const {periods}=options;
  const evidence={
   revision:research.personalHistory?.revision??null,recordFrom:periods.recordFrom,recordTo:periods.recordTo,
   marketSteps:periods.marketSteps,horizon:periods.horizon,
  };
  if(options.scenario){
   const mode=options.scenario;
   const base=research.execution, prepared=research.preparedPaths;
   if(prepared?.status!=='ready'||!base.terminal||!research.revisionHash)
     return {execution:null,personalHistory:research.personalHistory,scenarioError:'unavailable' as const};
   const {matrix,assumptions}=prepared;
   const features=mode==='policy'?await readScenarioFactors(matrix).catch(()=>null):undefined;
   if(features===null)return {execution:null,personalHistory:research.personalHistory,scenarioError:'unavailable' as const};
   let trial;
   try{
    trial=portfolioScenarios({...assumptions,matrix,features,weights:base.executionWeights,mode,
      samplePathCount:base.policy.samplePathCount,retainAssets:pageSelection});
   }catch(error){
    const scenarioError=error instanceof Error&&error.message.includes('macro')?'macro' as const:'unavailable' as const;
    return {execution:null,personalHistory:research.personalHistory,scenarioError};
   }
   const {summary,draw,assetGrowth}=trial;
   const {bands,samplePaths,displayPaths,terminal}=summary;
   const execution={...base,bands,samplePaths,displayPaths,terminal};
   const scenario:ScenarioComparison={mode,version:portfolioVersions[mode],
     reference:{median:base.terminal.p50ReturnPct,loss:base.terminal.lossProbabilityPct,drawdown:base.terminal.maxDrawdownP50Pct},
     observed:draw.observed,effectiveCount:draw.effectiveCount,dates:features?.currentDates??[]};
   await research.verifyAfterStorage?.();
   if(pageSelection && displayBinding && assetGrowth){
    const packed=packBootstrapSelection(execution,prepared,evidence,{mode,draw,features});
    if(packed){
     selection={model:'bootstrap',packed,readReceipt,displayBinding,scope:options.scope.key,
        revisionHash:research.revisionHash,issuedAt:Date.now()};
     const {seed,horizon,pathCount}=assumptions;
     const assets=matrix.instruments.map(r=>({key:r.instrumentKey,currency:r.currency}));
     const fx=mode==='policy'?research.fxRatios:undefined;
     pending.compare=()=>summarizeAssetGrowth({executionId:readReceipt,model:'bootstrap',seed,horizon,pathCount,assets,fx},
       (path,step,asset)=>assetGrowth[(path*(horizon+1)+step)*assets.length+asset]);
    }
   }
   return {...research,execution,scenario,...(pageSelection&&!selection&&{pathDetailNotice:'selection_unavailable' as const})};
  }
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
   const {preparedPaths,fxRatios}=research;
   const executionId=detail.pathDetail?.executionId??readReceipt;
   pending.compare=()=>bootstrapAssetComparison(preparedPaths,executionId,fxRatios);
  }
  return {...research,...detail};
 }},preview);
 // No shared/global result cache. Receipt binds this authorized request and its exact public result.
 const model=read.economic??read.model;
 const resultIdentity=model?createHash('sha256').update(JSON.stringify([readReceipt,readEpoch,displayBinding,read.context,read.periods,read.personalHistory?.revision,read.scenario,model])).digest('hex'):undefined;
 // Let Flight start sending the chart before the per-asset statistics. Only
 // this page's authorized run owns the inputs. Never replay or re-query them.
 const assetComparison=pending.compare && model && (read.state==='ready' || read.state==='partial')
   ? pending.compare().catch(()=>undefined) : undefined;
 return {read:{...read,readReceipt,readEpoch,displayBinding,resultIdentity,...(assetComparison && {assetComparison})},selection};
}
