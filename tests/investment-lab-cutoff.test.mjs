import assert from "node:assert/strict";
import { test } from "node:test";
import { projectLabCutoff } from "../src/lib/investment-lab-cutoff.ts";
import { buildInvestmentLabAnalysisScopeEvidence as scopeEvidence } from "../src/lib/investment-lab-analysis-scope.ts";
import { nativeLabDefaultWindow } from "../src/lib/investment-lab-native-period.ts";
import { buildInvestmentLabCounterfactualReadModel as compare } from "../src/lib/investment-lab-counterfactual-read-model.ts";
import { NAMED_PORTFOLIO_ACCOUNTS } from "../src/lib/portfolio-account-scope.ts";

const dates = ["2026-01-05","2026-01-06","2026-01-07","2026-01-08","2026-01-09"];
const accounts = [{id:"a",code:"brokerage",isActive:true,invested:true},
  {id:"b",code:"custom",isActive:true,invested:true,cutoffStart:dates[0]}];
const base = {scope:{kind:"all"}, accounts, events:[], requireDailyCoverage:true};
const at = "2026-01-04T22:00:00.000Z";
function mark(id, currency, quantity, price="1") {
  return {id,ownerId:"owner",accountId:"b",name:id,kind:id==="etf"?"holding":"cash",ticker:"TEST",market:"korea",
    observation:{quantity,price,currency,at,priceObservedAt:at,priceFetchedAt:at,basis:"raw",source:"fixture"}};
}
const frame = {at,boundary:"before",source:"native_ledger_cutoff_v2",scopeComplete:true,
  positions:[mark("etf","KRW","2","50"),mark("won","KRW","10"),mark("dollar","USD","0")]};
const data = {version:1,snapshotDate:dates[0],revision:0,frame,cycleEnd:at,capturedAt:at,
  availableCurrencies:["KRW"],valuationPolicy:"cutoff_latest_then_verified_close_v3",fx:[{
    rate:"1200",base:"USD",quote:"KRW",kind:"daily_reference",observedAt:at,fetchedAt:at,source:"fixture",
    fixing:{cutoffAt:at,serviceDate:dates[0]},
  }]};
const cutoff = (overrides={}) => projectLabCutoff("owner",{accountId:"b",account:"custom",snapshotDate:dates[0],
  source:"native_ledger_cutoff_v2",ruleVersion:"service_day_before_0700_v2",nativeEvidence:{...data,...overrides}});
const daily = {snapshotDate:dates[0],accountId:"a",account:"brokerage",source:"varda_manual_daily_snapshot",
  ruleVersion:"varda-manual-daily-snapshot-v1",cashValue:0,usdKrw:1200,numAssets:1};
const gold = {...daily,assetId:"gold",assetName:"금현물",assetType:"commodity",priceBasis:"manual_current",
  market:"korea",currency:"KRW",ticker:null,quantity:2,marketValueKrw:900};

test("a verified KRW cutoff contributes positions once, separately from cash and manual valuations",()=>{
  const native = cutoff();
  const evidence = scopeEvidence({...base,positions:[gold,...native.positions],provenanceRows:[daily,native.provenance]});
  assert.equal(evidence.snapshotRows.length,1);
  assert.equal(evidence.snapshotRows[0].totalMarketValue,1000);
  assert.equal(evidence.snapshotRows[0].cashValue,10);
  assert.equal(evidence.anchorPositionRows.find(r=>r.assetId==="gold").marketValueKrw,900);
  assert.throws(()=>cutoff({frame:{...frame,positions:[{...frame.positions[0],ownerId:"other"}]}}),/invalid_cutoff/);
  assert.throws(()=>cutoff({frame:{...frame,boundary:undefined}}),/invalid_cutoff/);
  assert.throws(()=>cutoff({snapshotDate:dates[1]}),/invalid_cutoff/);
  assert.equal(cutoff({availableCurrencies:["USD"]}).positions[0].marketValueKrw,null);
  assert.equal(cutoff({fx:[{...data.fx[0],fixing:undefined}]}).provenance.cashValue,null);
});

test("a missing or duplicated closing ledger, or missing positions within a daily account, cannot become a subtotal",()=>{
  const native = cutoff();
  for (const provenanceRows of [[daily],[daily,native.provenance,native.provenance],
    [{...daily,numAssets:2},native.provenance]]) {
    const e=scopeEvidence({...base,positions:provenanceRows.length===1?[gold]:[gold,...native.positions],provenanceRows});
    assert.ok(e.snapshotRows.every(row=>row.totalMarketValue===null));
  }
});

test("direct and whole-account historical membership preserve missing values and separate unconfirmed cash",()=>{
  const member = targetId=>({targetId,validFrom:dates[0],validTo:dates[2]});
  const group = {...base,scope:{kind:"portfolio_group"},positions:[gold],provenanceRows:[daily],
    accountMemberships:[member("a")],directMemberships:[member("b")]};
  assert.equal(scopeEvidence(group).snapshotRows[0].totalMarketValue,null);
  const cleared = [accounts[0],{...accounts[1],invested:false,emptySince:dates[0]}];
  assert.equal(scopeEvidence({...group,accounts:cleared}).snapshotRows[0].cashValue,0);
  const whole = scopeEvidence({...group,accounts:cleared,accountMemberships:[member("a"),member("b")]});
  assert.equal(whole.snapshotRows[0].cashValue,null);
  assert.equal(whole.snapshotRows[0].totalMarketValue,900);
});

test("default uses a complete segment and stops before unexecutable trades, explicit dates stay unchanged",()=>{
  const rows=dates.map((snapshotDate,i)=>({...daily,snapshotDate,totalMarketValue:i===0?null:900+i}));
  const e={snapshotRows:rows,engineAccount:"brokerage",requireDailyCoverage:true,eventRows:[{eventType:"buy",eventDate:dates[4]}]};
  const prices=dates.slice(0,-1).map(priceDate=>({priceDate}));
  const window=nativeLabDefaultWindow(e,undefined,prices);
  assert.deepEqual(window.request,{startServiceDate:dates[1],endServiceDate:dates[3]});
  assert.deepEqual(window.context.reasons,["snapshot_gap","close_pending"]);
  assert.equal(nativeLabDefaultWindow(e,{startServiceDate:dates[0],endServiceDate:dates[4]},prices),null);
  const named=rows.slice(1).flatMap((row,i)=>NAMED_PORTFOLIO_ACCOUNTS.slice(0,i===3?1:undefined).map(account=>({...row,account})));
  const gap=nativeLabDefaultWindow({...e,engineAccount:"all",snapshotRows:named,eventRows:[]},undefined,prices);
  assert.equal(gap.request.endServiceDate,dates[3]);
});

test("the comparison uses dated manual amounts and rejects a sale financed by a different account",()=>{
  const native=cutoff();
  const positions=dates.flatMap((snapshotDate,i)=>[{...gold,snapshotDate,marketValueKrw:900+i*10},
    {...native.positions[0],snapshotDate}]);
  const provenanceRows=dates.flatMap(snapshotDate=>[{...daily,snapshotDate},{...native.provenance,snapshotDate}]);
  const run=amountKrw=>{
    const e=scopeEvidence({...base,positions,provenanceRows,events:[{accountId:"b",account:"custom",assetId:"etf",
      eventType:"sell",amountKrw,eventDate:dates[1],sequence:2,isCorrection:false}]});
    return compare({...e,closeRows:["2026-01-04",...dates].map(priceDate=>({priceDate,adjustedClosePrice:100})),
      vooCloseRows:[],fxRows:[]},{account:e.engineAccount,saleFunding:e.saleFunding});
  };
  assert.deepEqual(run(50).rows.map(r=>r.actualMarketValueKrw),[1000,1010,1020,1030,1040]);
  assert.ok(run(150).blockers.includes("account_composition_incomplete"));
});
