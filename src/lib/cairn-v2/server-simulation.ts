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
export async function getBetaSimulationRead(params:Record<string,string|string[]|undefined>,expectedBinding?:string) {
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
 const read=await readBetaSimulation(params,{...common,admission:'tenant_owned_shared_history',research:async options=>{
  const enabled=!preview && sharedExecutionOwnerEnabled(process.env,options.tenantContext.ownerUserId);
  const research=await getReadOnlyBetaTenantSimulationResearch(options,enabled);
  if(!research.execution || research.execution.status!=='ready')return research;
  if(preview)return research;
  if(!enabled)return {...research,pathDetailNotice:'disabled'};
  try {
   const {periods}=options;
   const snapshot=bootstrapPathSnapshot(research.execution,research.preparedPaths,{
    revision:research.personalHistory?.revision??null,recordFrom:periods.recordFrom,recordTo:periods.recordTo,
    marketSteps:periods.marketSteps,horizon:periods.horizon,
   });
   const registration=await registerTenantSimulationPath(options.tenantContext,snapshot);
   return {...research,pathDetail:registration.handle,pathDetailNotice:registration.notice};
  } catch {return {...research,pathDetailNotice:'storage'};}
 }},preview);
 // No shared/global result cache. Receipt binds this authorized request and its exact public result.
 return {...read,readReceipt,readEpoch,displayBinding,resultIdentity:read.model?createHash('sha256').update(JSON.stringify([readReceipt,readEpoch,displayBinding,read.context,read.periods,read.personalHistory?.revision,read.model])).digest('hex'):undefined};
}
