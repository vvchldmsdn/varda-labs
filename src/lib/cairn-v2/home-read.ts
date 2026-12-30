import {DEFAULT_HOME_CONTRIBUTION} from './navigation';
import type {DomainRead} from './read-contract';
import type { SimulationRead } from './simulation-contract';
type Params=Record<string,string|string[]|undefined>;
// Only the missing home input receives a default. Explicit invalid/duplicate
// inputs and all other query values still reach the existing validators.
export function withHomeContributionDefault(params:Params):Params {
 return params.mode==='domain' && params.cashAmountKrw===undefined
   ? {...params,cashAmountKrw:DEFAULT_HOME_CONTRIBUTION} : params;
}

export function homeSearchWithDefault(search: URLSearchParams) {
 if (search.getAll('mode').length!==1 || search.get('mode')!=='domain' || search.has('cashAmountKrw')) return null;
 const next=new URLSearchParams(search);
 next.set('cashAmountKrw',DEFAULT_HOME_CONTRIBUTION);
 return next;
}
export async function readBetaHome(params:Params,ports:{domain:(params:Params,options:{includeHeatmap:boolean;includeCurrentValue:boolean;historyWindow:"recent"})=>Promise<DomainRead>;simulation?:(params:Params)=>Promise<SimulationRead>}){
 const read=await ports.domain(params,{includeHeatmap:true,includeCurrentValue:true,historyWindow:"recent"});
 // Research is requested by the dialog only; the initial home never reads its
 // multi-year evidence or computes paths that the user has not asked to see.
 return {read};
}
