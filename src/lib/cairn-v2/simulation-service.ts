import {domainContext,domainQueryValid,type BetaReadPorts} from './read-service';
import {betaSimulationModel, blankSimulation, DEFAULT_RECORD_PERIOD, ECONOMIC_MARKET_STEPS, POLICY_MARKET_STEPS, RECORD_PERIODS, type SimulationPeriods,type SimulationPersonalHistory,type SimulationRead} from './simulation-contract';
import {adaptOwnerResearch,ownerSimulationState,type SimulationResearchResult} from './simulation-adapter';
import {resolveSimulationMarketSteps,resolveSimulationResearchHorizon} from '../shared-domain/simulation-research-horizon';
import {shiftRiskDate} from '../portfolio-risk-calendar';
import {resolveSimulationOwnerExecutionEndSelection} from '../simulation-owner-research-execution';
import {resolveSnapshotCycle} from '../snapshots/market-calendar';
import type {getReadOnlyTenantSimulationOwnerResearch} from '../../db/queries/simulation-owner-research';
export type SimulationRunOptions = Extract<Parameters<typeof getReadOnlyTenantSimulationOwnerResearch>[0], {serviceDate:string}> & {periods:SimulationPeriods; scenario?:import('./portfolio-scenarios').PortfolioMode};
type RunResult = (SimulationResearchResult | { execution: null }) & {personalHistory:SimulationPersonalHistory|null;scenario?:SimulationRead['scenario'];scenarioError?:SimulationRead['scenarioError']};
type EconomicRun = Pick<SimulationRead, 'economic'|'economicBlocker'|'personalHistory'|'state'|'message'>;
export type SimulationPorts=Pick<BetaReadPorts,'session'|'scopes'|'now'> & {
 research:(options:SimulationRunOptions)=>Promise<RunResult>;
 economic?:(options:SimulationRunOptions)=>Promise<EconomicRun>;
 admission?:'tenant_owned_shared_history';
};
export async function readBetaSimulation(params:Record<string,string|string[]|undefined>,ports:SimulationPorts,preview=false):Promise<SimulationRead> {
 const context=domainContext(params),result=blankSimulation(context,'unavailable','현재 보유 연구 조회 실패 · 다른 읽기 화면은 독립적으로 유지됩니다');
 const selected=betaSimulationModel(params.model);
 if(!selected)return {...result,state:'invalid',message:'계산 모형을 하나 선택해 주세요.'};
 const marketSteps=resolveSimulationMarketSteps(params.marketSteps);
 const recordPeriod=RECORD_PERIODS.find(period=>period===(params.recordPeriod??DEFAULT_RECORD_PERIOD));
 const {horizon}=resolveSimulationResearchHorizon(params.horizon);
 if(!domainQueryValid(params)||!marketSteps||!recordPeriod||!horizon||(params.end!==undefined&&resolveSimulationOwnerExecutionEndSelection({suppliedValue:params.end,latestCommonStoredServiceDate:null}).status!=='valid')||(params.run!==undefined&&params.run!=='1'))return {...result,state:'invalid',message:'기간·기준일·실행 조건 오류 · 중복/지원 외 입력을 대체하지 않습니다'};
 try {
  const session=await ports.session();if(!session.ok)return {...result,state:session.failure.httpStatus===401||session.failure.httpStatus===403?'unauthorized':'unavailable',message:'사용자 확인 전 · 연구 조회/계산하지 않음'};
  const scopes=await ports.scopes({scope:params.scope,tenantContext:session.tenantContext});if(scopes.state!=='ready')return result;
  result.scopes=scopes.catalog.scopes.map(s=>({key:s.key,label:s.label,detail:s.kind==='all'?'소유 범위 전체':s.kind==='account'?'소유 계좌':'소유 분석 범위'}));
  if(scopes.resolution.state!=='resolved')return {...result,state:'unauthorized',message:'허용되지 않은 조회 범위 · 연구 조회/계산하지 않음'};
  const now=ports.now?.()??new Date();result.context={...context,scope:scopes.resolution.scope.key};result.serviceDate=resolveSnapshotCycle(now).snapshotDate;result.generatedAt=now.toISOString();
  const marketEnd=typeof params.end==='string'?params.end:null;
  if(marketEnd && marketEnd>result.serviceDate)return {...result,state:'invalid',message:'시장 기준일은 현재 마감일 이전으로 선택해 주세요.'};
  result.periods={marketSteps,marketEnd,horizon,recordPeriod,recordTo:result.serviceDate,
   recordFrom:recordPeriod==='all'?null:shiftRiskDate(result.serviceDate,1-Number(recordPeriod))};
  if(params.run!=='1'&&!preview)return {...result,state:'idle',message:'조건을 확인한 뒤 연구 실행 · 아직 계산하지 않음'};
  // One authorized port call supplies preflight and execution. Shared service uses stored scoped evidence only.
  const options={scope:scopes.resolution.scope,tenantContext:session.tenantContext,serviceDate:result.serviceDate,endServiceDate:params.end,horizon:params.horizon,periods:result.periods,now};
  if(selected==='economic'){
   if(context.currency!=='KRW')return {...result,state:'unsupported',economicBlocker:'usd_economic_policy_unvalidated',message:'경제지표 경로는 원화 기준으로만 계산할 수 있습니다.'};
   if(marketSteps!==ECONOMIC_MARKET_STEPS)return {...result,state:'unsupported',economicBlocker:'economic_market_period',message:'경제지표 경로는 과거 시장 수익률 90개를 사용합니다.'};
   if(!ports.economic)return result;
   return {...result,...await ports.economic(options)};
  }
  const scenario=selected==='policy'||selected==='adjusted'?selected:undefined;
  if(scenario==='policy'&&context.currency!=='KRW')return {...result,state:'unsupported',scenarioError:'needs_krw',message:'정책금리 경로는 원화 기준으로 계산합니다.'};
  if(scenario==='policy'&&marketSteps!==POLICY_MARKET_STEPS)return {...result,state:'unsupported',scenarioError:'needs_252',message:'정책금리 경로는 시장 수익률 252개가 필요합니다.'};
  const research=await ports.research(scenario?{...options,scenario}:options);
  result.personalHistory=research.personalHistory;
  if(scenario&& (research.scenarioError||research.execution?.status==='ready'&&research.scenario?.mode!==scenario)){
   const scenarioError=research.scenarioError??'unavailable';
   return {...result,scenarioError,message:scenarioError==='macro'?'기준일의 경제지표 또는 함께 관측된 구간이 부족합니다.':'선택한 모형을 계산할 수 없습니다.'};
  }
  if(!research.execution)return result;
  if(scenario)result.scenario=research.scenario;
  const model=adaptOwnerResearch(research,result.scenario);return {...result,...ownerSimulationState(model),model};
 }catch(error){
  if(error instanceof Error && error.message==='lab_revision_changed') return {...result,message:'원장이 변경되어 다시 계산해야 합니다.'};
  return result;
 }
}
