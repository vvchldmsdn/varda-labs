import 'server-only';
import {randomUUID} from 'node:crypto';
import {resolveCurrentTenantContext} from '@/lib/auth/current-tenant-context';
import {getReadOnlyTenantPortfolioAnalysisScopeContext} from '@/db/queries/portfolio-analysis-scopes';
import {getReadOnlyTenantInvestmentLabAnalysisScopeEvidence} from '@/db/queries/investment-lab-scope-evidence';
import {getReadOnlyTenantInvestmentLabKodexForScope} from '@/db/queries/investment-lab';
import {canonicalBetaReadEpoch} from './read-freshness';
import {displayBindingForScopes} from './display-session';
import {readBetaLab} from './lab-service';
import type {LabParams} from './lab-contract';
import {resolveSnapshotCycle} from '@/lib/snapshots/market-calendar';
export async function getBetaLabRead(p:LabParams,onAuthorized?:(binding:string, serviceDate:string)=>void){
 const readReceipt=randomUUID(),readEpoch=canonicalBetaReadEpoch(p._betaRead);
 let displayBinding:string|undefined;
 const read=await readBetaLab(p,{
  session:resolveCurrentTenantContext,scopes:async args=>{
   const result=await getReadOnlyTenantPortfolioAnalysisScopeContext(args);
   if(result.state==='ready'){
    displayBinding=displayBindingForScopes(args.tenantContext,result.catalog);
    if(result.resolution.state==='resolved')onAuthorized?.(displayBinding,resolveSnapshotCycle().snapshotDate);
   }
   return result;
  },
  evidence:args=>getReadOnlyTenantInvestmentLabAnalysisScopeEvidence({...args,includeEffectiveNativeTrades:true}),
  research:getReadOnlyTenantInvestmentLabKodexForScope,
 },p.mode==='domain' && p.run===undefined);
 return {...read,readReceipt,readEpoch,displayBinding,readAt:new Date().toISOString()};
}
