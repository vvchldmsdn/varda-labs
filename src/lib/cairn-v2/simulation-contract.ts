import type {BetaContext} from './navigation';
import type {SIMULATION_OWNER_RESEARCH_EXECUTION_POLICY} from '../shared-domain/simulation-owner-research-execution';
import {SIMULATION_MARKET_PERIOD_POLICY, SIMULATION_RESEARCH_HORIZON_POLICY, type SimulationMarketSteps, type SimulationResearchHorizon} from '../shared-domain/simulation-research-horizon';
export {SIMULATION_RESEARCH_HORIZON_POLICY, SIMULATION_MARKET_PERIOD_POLICY};
export const RECORD_PERIODS = ['90','365','all'] as const;
export const DEFAULT_RECORD_PERIOD = '365';
export type SimulationPeriods = {
 recordPeriod: (typeof RECORD_PERIODS)[number]; recordFrom: string | null; recordTo: string;
 marketSteps: SimulationMarketSteps; marketEnd: string | null; horizon: SimulationResearchHorizon;
};
export type SimulationPersonalHistory = {
 points: readonly {date:string; valueKrw:number|null; returnPct:number|null; estimated:boolean; exclusions:readonly string[]}[];
 reasons: readonly string[]; excludedDays:number; revision:string;
};
export type OwnerSimulationModel=ReturnType<typeof import('./simulation-adapter').adaptOwnerResearch>;
export type SimulationState='idle'|'loading'|'ready'|'partial'|'empty'|'unsupported'|'invalid'|'unavailable'|'unauthorized';
export type SimulationRead={context:BetaContext;state:SimulationState;message:string;model:OwnerSimulationModel|null;scopes:{key:string;label:string;detail:string}[];serviceDate:string|null;generatedAt:string|null;periods?:SimulationPeriods;personalHistory?:SimulationPersonalHistory|null;resultIdentity?:string;readReceipt?:string;readEpoch?:string;displayBinding?:string;policy?:typeof SIMULATION_OWNER_RESEARCH_EXECUTION_POLICY};
export const simulationKey=(c:BetaContext)=>JSON.stringify([c.mode,c.scope,c.currency,c.recordPeriod??DEFAULT_RECORD_PERIOD,c.marketSteps??String(SIMULATION_MARKET_PERIOD_POLICY.defaultSteps),c.horizon??String(SIMULATION_RESEARCH_HORIZON_POLICY.defaultHorizon),c.end??null,c.run??null]);
export function blankSimulation(context:BetaContext,state:SimulationState,message:string):SimulationRead{return {context,state,message,model:null,scopes:[],serviceDate:null,generatedAt:null};}
