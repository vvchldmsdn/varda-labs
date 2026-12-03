import assert from 'node:assert/strict';
import { it } from 'node:test';
import { importWithPorts } from './helpers/import-with-ports.mjs';
import { contributionModifierOrder, roundedContributionPenalty } from '../src/lib/additional-contribution-modifiers.ts';

// Fixed-coefficient unit check, deliberately NOT a provider/raw-factor test.
// Only factor resolution is substituted; raw allocation, score, caps, rounding,
// minimum and redistribution all execute the production engine.
const known=value=>({status:'ready',value,source:'synthetic-fixed-coefficients',asOf:'2026-09-27T00:00:00Z'});
const row=(key,penalty,extra={})=>({allocationKey:key,assetType:'etf',buyable:true,costBasisKrw:null,currentValueKrw:500000,targetWeightBps:5000,maAssetClass:'broad_index',maRuleEnabled:false,fxExposureType:'DOMESTIC',riskContribution:known(penalty),...extra});
const [engine]=await importWithPorts(['src/lib/additional-contribution-policy-engine.ts'],{
 './additional-contribution-modifiers.ts':{
  contributionModifierOrder, roundedContributionPenalty,
  unavailableContributionModifiers:()=>({}),
  resolveContributionMultipliers:({riskContribution})=>({fx:known(1),rc:riskContribution,performance:known(1),penaltyMult:riskContribution.value}),
 },
});
const calc=(rows,cash=100000)=>engine.calculateExplainableAdditionalContribution({rows,buyOnly:true,cashAmountKrw:cash,minimumExecutionRatioPct:85,trimDriftThresholdPct:12,modifiers:{fundingBasis:'KRW'}});
const amounts=r=>Object.fromEntries(r.rows.map(x=>[x.allocationKey,x.allocationKrw]));
it('the stronger preference fills its fixed-denominator gap when the combined preference falls below the minimum',()=>{
 const r=calc([row('A',.9),row('B',.7)]);
 assert.equal(r.status,'ready');assert.equal(r.minimumExecutionTargetKrw,85000);
 // A 50,000-won base per holding yields 80,000 total after the signals; A fills the 5,000 shortfall.
 assert.equal(r.planTotalKrw,1100000);
 assert.deepEqual(r.rows.map(x=>x.baseNeedKrw),[50000,50000]);
 assert.deepEqual(r.rows.map(x=>x.modifierBreakdown.penalizedAllocationKrw),[45000,35000]);
 assert.deepEqual(r.rows.map(x=>x.modifierBreakdown.topupAllocationKrw),[5000,0]);
 assert.deepEqual(amounts(r),{A:50000,B:35000});assert.equal(r.residualCashKrw,15000);
});
it('equal preferences with identical remaining headroom share the top-up equally',()=>{
 const r=calc([row('A',.7),row('B',.7)]);
 assert.deepEqual(amounts(r),{A:42500,B:42500});assert.equal(r.residualCashKrw,15000);
 assert.deepEqual(r.rows.map(x=>x.modifierBreakdown.topupAllocationKrw),[7500,7500]);
 assert.ok(r.rows.every(x=>x.modifierBreakdown.topupScore===70 && x.modifierBreakdown.topupEligible));
});
const roomy=(a,b)=>[row('A',a,{currentValueKrw:100000,targetWeightBps:2000}),row('B',b,{currentValueKrw:100000,targetWeightBps:2000}),row('C',.5,{currentValueKrw:100000,targetWeightBps:2000}),row('D',.5,{currentValueKrw:100000,targetWeightBps:2000}),row('over',1,{currentValueKrw:600000,targetWeightBps:2000})];
it('least reduced candidate receives the top-up first',()=>{
 const r=calc(roomy(.9,.85));
 assert.deepEqual(r.rows.slice(0,2).map(x=>x.modifierBreakdown.topupScore),[90,85]);
 // Four 25,000-won grants retain 68,750 after signals. A receives the 16,250 top-up.
 assert.deepEqual(amounts(r),{A:38750,B:21250,C:12500,D:12500,over:0});assert.equal(r.residualCashKrw,15000);
});
it('remaining shortfall passes to the next candidate when higher-ranked targets fill',()=>{
 const r=calc(['A','B','C','D'].map((k,i)=>row(k,[.9,.85,.5,.5][i],{currentValueKrw:250000,targetWeightBps:2500})));
 assert.deepEqual(r.rows.map(x=>x.modifierBreakdown.topupAllocationKrw),[2500,3750,5000,5000]);
 assert.deepEqual(amounts(r),{A:25000,B:25000,C:17500,D:17500});assert.equal(r.residualCashKrw,15000);assert.equal(r.minimumExecutionSatisfied,true);
});
it('score ties and odd minor units are key deterministic under row reordering',()=>{
 const rows=roomy(.9,.9),r=calc(rows,100001),back=calc([...rows].reverse(),100001);
 // C and D each retain 12,500. The equal-ranked A and B share the remaining 60,001.
 assert.deepEqual(amounts(r),{A:30001,B:30000,C:12500,D:12500,over:0});
 assert.deepEqual(amounts(r),amounts(back));assert.equal(r.residualCashKrw,15000);
});
it('redistributes after the small candidate caps instead of losing its unused share',()=>{
 const r=calc([row('A',.9,{currentValueKrw:215000,targetWeightBps:2000}),row('B',.85,{currentValueKrw:100000,targetWeightBps:2000}),row('C',.5,{currentValueKrw:100000,targetWeightBps:2000}),row('D',.5,{currentValueKrw:100000,targetWeightBps:2000}),row('over',1,{currentValueKrw:485000,targetWeightBps:2000})]);
 // At C+A=1,100,000 the gaps are 5,000 and 120,000 each. C and D retain half of their
 // whole-won base grants. B receives the remaining top-up after A reaches 5,000.
 assert.deepEqual(amounts(r),{A:5000,B:47123,C:16439,D:16438,over:0});assert.equal(r.residualCashKrw,15000);
});
