import 'server-only';
import {hash,randomUUID} from 'node:crypto';
import {resolveCurrentTenantContext} from '../auth/current-tenant-context';
import {getReadOnlyTenantPortfolioAnalysisScopeContext} from '../../db/queries/portfolio-analysis-scopes';
import {getSharedPortfolioTargetPolicyModel,getSharedTargetServiceDate} from '../shared-backend/target-policy';
import {canonicalBetaReadEpoch} from './read-freshness';
import {readTargetEditor} from './target-editor-service';
import {targetEditorKey} from './target-editor-contract';
export async function getBetaTargetEditorRead(params:Record<string,string|string[]|undefined>){
 let draftOwnerKey:string|undefined;
 const read=await readTargetEditor(params,{session:async()=>{
   const session=await resolveCurrentTenantContext();
   if(session.ok)draftOwnerKey=hash("sha256","holding-draft:"+session.tenantContext.ownerUserId);
   return session;
 },scopes:getReadOnlyTenantPortfolioAnalysisScopeContext,model:getSharedPortfolioTargetPolicyModel,serviceDate:getSharedTargetServiceDate});return {...read,draftOwnerKey:read.state==="ready"?draftOwnerKey:undefined,queryKey:targetEditorKey(read.context),readReceipt:randomUUID(),readEpoch:canonicalBetaReadEpoch(params._betaRead),readAt:new Date().toISOString()};}
