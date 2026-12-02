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
it('the reference floor sets N to 85000 and both final 50% target caps bind',()=>{
 const r=calc([row('A',.9),row('B',.7)]);
 assert.equal(r.status,'ready');assert.equal(r.minimumExecutionTargetKrw,85000);
 // Reference preferences retain 80,000, then the 85% minimum sets N = 85,000.
 assert.equal(r.initialNewBudgetKrw,85000);
 assert.deepEqual(r.rows.map(x=>x.baseNeedKrw),[42500,42500]);
 assert.deepEqual(r.rows.map(x=>x.modifierBreakdown.penalizedAllocationKrw),[38250,29750]);
 assert.deepEqual(r.rows.map(x=>x.modifierBreakdown.topupAllocationKrw),[4250,12750]);
 assert.deepEqual(amounts(r),{A:42500,B:42500});assert.equal(r.residualCashKrw,15000);
});
it('equal preferences with identical remaining headroom share the top-up equally',()=>{
 const r=calc([row('A',.7),row('B',.7)]);
 assert.deepEqual(amounts(r),{A:42500,B:42500});assert.equal(r.residualCashKrw,15000);
 assert.deepEqual(r.rows.map(x=>x.modifierBreakdown.topupAllocationKrw),[12750,12750]);
 assert.ok(r.rows.every(x=>x.modifierBreakdown.topupScore===70 && x.modifierBreakdown.topupEligible));
});
const roomy=(a,b)=>[row('A',a,{currentValueKrw:100000,targetWeightBps:2000}),row('B',b,{currentValueKrw:100000,targetWeightBps:2000}),row('C',.5,{currentValueKrw:100000,targetWeightBps:2000}),row('D',.5,{currentValueKrw:100000,targetWeightBps:2000}),row('over',1,{currentValueKrw:600000,targetWeightBps:2000})];
it('least reduced candidate receives the top-up first',()=>{
 const r=calc(roomy(.9,.85));
 assert.deepEqual(r.rows.slice(0,2).map(x=>x.modifierBreakdown.topupScore),[90,85]);
 // Four 21,250 base grants. B keeps round(21,250 × .85), C/D each keep half.
 assert.deepEqual(amounts(r),{A:45687,B:18063,C:10625,D:10625,over:0});assert.equal(r.residualCashKrw,15000);
});
it('remaining shortfall passes to the next candidate when higher-ranked targets fill',()=>{
 const r=calc(['A','B','C','D'].map((k,i)=>row(k,[.9,.85,.5,.5][i],{currentValueKrw:250000,targetWeightBps:2500})));
 assert.deepEqual(r.rows.map(x=>x.modifierBreakdown.topupAllocationKrw),[2125,3187,10625,10625]);
 assert.deepEqual(amounts(r),{A:21250,B:21250,C:21250,D:21250});assert.equal(r.residualCashKrw,15000);assert.equal(r.minimumExecutionSatisfied,true);
});
it('score ties and odd minor units are key deterministic under row reordering',()=>{
 const rows=roomy(.9,.9),r=calc(rows,100001),back=calc([...rows].reverse(),100001);
 // ceil(100001 × .85) = 85001. C/D retain 10625 apiece. The equal-ranked A/B
 // share the remaining 63751, with the indivisible won resolved deterministically.
 assert.deepEqual(amounts(r),{A:31876,B:31875,C:10625,D:10625,over:0});
 assert.deepEqual(amounts(r),amounts(back));assert.equal(r.residualCashKrw,15000);
});
it('redistributes after the small candidate caps instead of losing its unused share',()=>{
 const r=calc([row('A',.9,{currentValueKrw:215000,targetWeightBps:2000}),row('B',.85,{currentValueKrw:100000,targetWeightBps:2000}),row('C',.5,{currentValueKrw:100000,targetWeightBps:2000}),row('D',.5,{currentValueKrw:100000,targetWeightBps:2000}),row('over',1,{currentValueKrw:485000,targetWeightBps:2000})]);
 // At final T=1085000, available rooms are 2000/117000/117000/117000.
 // C and D each retain round(28,173 × .5); B gets the balance once A fills.
 assert.deepEqual(amounts(r),{A:2000,B:54826,C:14087,D:14087,over:0});assert.equal(r.residualCashKrw,15000);
});
