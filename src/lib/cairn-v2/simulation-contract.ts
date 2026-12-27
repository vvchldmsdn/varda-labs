import type {BetaContext} from './navigation';
import type {SimulationEconomicPresentation} from '../../db/queries/simulation-owner-economic';
import type {admitNativeKrwEconomic} from '../native-economic-admission';
import {resolveSimulationPathModel} from '../simulation-model-selection';
import type {SIMULATION_OWNER_RESEARCH_EXECUTION_POLICY} from '../shared-domain/simulation-owner-research-execution';
import {SIMULATION_MARKET_PERIOD_POLICY, SIMULATION_RESEARCH_HORIZON_POLICY, type SimulationMarketSteps, type SimulationResearchHorizon} from '../shared-domain/simulation-research-horizon';
export {SIMULATION_RESEARCH_HORIZON_POLICY, SIMULATION_MARKET_PERIOD_POLICY};
export const RECORD_PERIODS = ['90','365','all'] as const;
export const DEFAULT_RECORD_PERIOD = '365';
// Existing beta URLs and home previews use the historical model.
export const betaSimulationModel = (model: BetaContext['model']) => model==='adjusted'||model==='policy'?model:resolveSimulationPathModel(model ?? 'bootstrap');
export const ECONOMIC_MARKET_STEPS = 90;
export const POLICY_MARKET_STEPS = 252;
export function requiredMarketSteps(model: BetaContext['model']) {
  return model==="economic" ? ECONOMIC_MARKET_STEPS : model==="policy" ? POLICY_MARKET_STEPS : undefined;
}
export type SimulationPeriods = {
 recordPeriod: (typeof RECORD_PERIODS)[number]; recordFrom: string | null; recordTo: string;
 marketSteps: SimulationMarketSteps; marketEnd: string | null; horizon: SimulationResearchHorizon;
};
export type SimulationPersonalHistory = {
 points: readonly {date:string; valueKrw:number|null; returnPct:number|null; estimated:boolean; exclusions:readonly string[]}[];
 reasons: readonly string[]; excludedDays:number; revision:string;
};
export type OwnerSimulationModel=ReturnType<typeof import('./simulation-adapter').adaptOwnerResearch>;
export type EconomicSimulationRead = Pick<OwnerSimulationModel, 'priceFrontier' | 'marketCoverage' | 'pathDetail' | 'pathDetailNotice'> & {
 result: SimulationEconomicPresentation;
 coverage: OwnerSimulationModel['execution']['coverage'];
 instruments: OwnerSimulationModel['execution']['instruments'];
 source: OwnerSimulationModel['execution']['source'];
 excludedFount: number;
 recoveryReasons: string[];
};
export type EconomicBlocker = Exclude<ReturnType<typeof admitNativeKrwEconomic>['reason'], null> | 'economic_market_period';
export type SimulationState='idle'|'loading'|'ready'|'partial'|'empty'|'unsupported'|'invalid'|'unavailable'|'unauthorized';
export type SimulationRead={
 scenario?:import('./portfolio-scenarios').ScenarioComparison;
 scenarioError?:'needs_252'|'needs_krw'|'macro'|'unavailable';
 assetComparison?:Promise<import('./simulation-asset-comparison').SimulationAssetComparison | undefined>;
 context:BetaContext;state:SimulationState;message:string;model:OwnerSimulationModel|null;economic?:EconomicSimulationRead;economicBlocker?:EconomicBlocker;scopes:{key:string;label:string;detail:string}[];serviceDate:string|null;generatedAt:string|null;periods?:SimulationPeriods;personalHistory?:SimulationPersonalHistory|null;resultIdentity?:string;readReceipt?:string;readEpoch?:string;displayBinding?:string;policy?:typeof SIMULATION_OWNER_RESEARCH_EXECUTION_POLICY};
export const simulationKey=(c:BetaContext)=>JSON.stringify([c.mode,c.scope,c.currency,c.recordPeriod??DEFAULT_RECORD_PERIOD,c.marketSteps??String(SIMULATION_MARKET_PERIOD_POLICY.defaultSteps),c.horizon??String(SIMULATION_RESEARCH_HORIZON_POLICY.defaultHorizon),c.end??null,c.run??null,c.model??'bootstrap']);
export function blankSimulation(context:BetaContext,state:SimulationState,message:string):SimulationRead{return {context,state,message,model:null,scopes:[],serviceDate:null,generatedAt:null};}
