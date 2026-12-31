import test from "node:test";
import assert from "node:assert/strict";
import {buildInvestmentLabAnalysisScopeEvidence as build} from "../src/lib/investment-lab-analysis-scope.ts";
import {sliceInvestmentLabCounterfactualInput as slice} from "../src/lib/investment-lab-period-selection.ts";
import {validateInvestmentLabReturnEvidence as check} from "../src/lib/investment-lab-return-evidence.ts";
import {LAB_CUTOFF_SOURCE} from "../src/lib/investment-lab-source-segment-authority.ts";
import {personalObservations} from "../src/lib/investment-lab-personal-history.ts";
import {buildInvestmentLabCounterfactualReadModel} from "../src/lib/investment-lab-counterfactual-read-model.ts";

const day = i => new Date(Date.UTC(2025,10,25+i)).toISOString().slice(0,10);
function sample(size=384) {
  const hash = "c".repeat(64), points = [], provenanceRows = [], positions = [];
  const asset = {key:"USD:ETF",market:"us",currency:"USD",ticker:"ETF",name:"ETF",price:10,fxRate:1300};
  const base = {accountId:"a",account:"brokerage",source:"varda_manual_daily_snapshot"};
  const comparisonApprovals = new Map([["a",{capturedRevision:3,hash,history:{
    basis:"reviewed_holdings_excluding_cash",materialized:true,points,excludedLabels:[],excludedTickers:[]}}]]);
  for (let i=0;i<size;i++) {
    const quantity = i ? 2 : 1, valueKrw=quantity*13000;
    const trades = i < 2 ? [{...asset,quantityDelta:1,flowKrw:13000}] : [];
    points.push({date:day(i),valueKrw,estimated:true,trades,returnPct:0,dailyReturnPct:0,
      segment:day(0),positions:[{...asset,quantity,valueKrw}]});
    const receipt={version:1,basis:"invested_assets_excluding_cash",currency:"KRW",date:day(i-1),
      returnPct:0,dailyReturnPct:0,reviewEstimated:true,segment:day(-1),reviewEvidenceHash:hash,
      excludedLabels:[],excludedTickers:[],revision:2,reviewedTrades:structuredClone(trades)};
    const key={...base,snapshotDate:day(i)};
    provenanceRows.push({...key,numAssets:1,totalMarketValue:valueKrw,cashValue:null,usdKrw:1300,
      closeRevision:2,ruleVersion:"broker_account_review_close_v1",receipt});
    positions.push({...key,quantity,marketValueKrw:valueKrw,unitPrice:10,markFx:1300,market:"us",currency:"USD",ticker:"ETF"});
  }
  for(const source of ["base44_import","broker_reconstructed_close_v1:old"]) {
    provenanceRows.push({...provenanceRows[1],source,ruleVersion:"broker_history_reconstruction_v1"});
    positions.push({...positions[1],source});
  }
  const events = [
    {...base,eventDate:day(0),eventType:"opening",sequence:1,nativeTrace:{reason:"opening_boundary"}},
    {...base,eventDate:day(0),eventType:"buy",sequence:2,nativeTrace:{basis:"historical_fx"}},
    {...base,eventDate:day(size-1),eventType:"sell",sequence:4,nativeTrace:{basis:"recorded_krw"}},
  ];
  return {comparisonApprovals, positions,provenanceRows,events,scope:{kind:"account",accountId:"a",accountCode:"brokerage"},
    accounts:[{id:"a",code:"brokerage",isActive:true}],requireDailyCoverage:true};
}

test("personal replay checks individual published holdings without requesting or inventing trades",()=>{
  const input=sample(4);
  input.events=[];
  for(const row of input.provenanceRows)delete row.receipt.reviewedTrades;
  for(const p of input.comparisonApprovals.get("a").history.points)delete p.trades;
  const read=()=>build({...input,holdingsOnly:true});
  const result=read();
  assert.equal(result.snapshotRows.length,4);
  assert.equal(result.anchorPositionRows.length,4);
  assert.ok(result.snapshotRows.every(r=>r.source===LAB_CUTOFF_SOURCE));
  assert.deepEqual(result.eventRows,[]);
  assert.ok(build(input).snapshotRows.every(r=>r.source!==LAB_CUTOFF_SOURCE));
  const history=()=>personalObservations({marks:input.positions,selected:input.positions,
    rows:input.provenanceRows,whole:input.provenanceRows,expected:()=>["a"],
    approvals:input.comparisonApprovals,requireReviewRevision:true});
  assert.equal(history().excludedDays,0);
  input.provenanceRows[2].receipt.revision++;
  assert.equal(history().excludedDays,1);
  input.provenanceRows[1].receipt.reviewEvidenceHash="f".repeat(64);
  input.positions[3].quantity++;
  assert.deepEqual(read().snapshotRows.filter(r=>r.source===LAB_CUTOFF_SOURCE).map(r=>r.snapshotDate),[day(0)]);
});

test("384 reviewed closes use one account basket, one flow after the anchor, and no invented balance",()=>{
  const source=sample(), result=build(source);
  assert.equal(result.snapshotRows.length,384);
  assert.equal(result.snapshotRows[1].totalMarketValue,26000);
  assert.equal(result.snapshotRows[1].cashValue,null);
  assert.equal(result.snapshotRows[1].source,LAB_CUTOFF_SOURCE);
  assert.equal(source.provenanceRows[1].ruleVersion,"broker_account_review_close_v1");
  assert.deepEqual(result.eventRows.map(e=>e.eventType),["buy","buy","sell"]);
  assert.deepEqual(result.nativeTradeEvidence.blocked,[]);
  assert.equal(result.nativeTradeEvidence.valued.length,1);
  const selected=slice({...result,closeRows:[],vooCloseRows:[],fxRows:[]},{
    status:"selected",selectedStartServiceDate:day(0),selectedEndServiceDate:day(382)});
  assert.equal(selected.eventRows.length,1);
  assert.equal(selected.eventRows[0].eventDate,day(0));
  assert.equal(selected.eventRows[0].flowServiceDate,day(1));
  assert.equal(selected.eventRows[0].amountKrw,13000);
  const input={account:"brokerage",serviceDates:selected.snapshotRows.map(r=>r.snapshotDate),...selected};
  assert.equal(check(input).status,"ready");
  assert.equal(check(input).cashEvidenceRows,0);
  assert.equal(check({...input,snapshotRows:selected.snapshotRows.slice(1)}).status,"blocked");
  const two = slice({...result,closeRows:[day(-1),day(0)].map(priceDate=>({
    priceDate,closePrice:10,adjustedClosePrice:10,source:"price_fixture"})),vooCloseRows:[],fxRows:[]},
    {status:"selected",selectedStartServiceDate:day(0),selectedEndServiceDate:day(1)});
  const model=buildInvestmentLabCounterfactualReadModel(two,{account:"brokerage"});
  assert.equal(model.status,"ready",model.blockers.join());
  assert.equal(model.coverage.appliedFlowRows,1);
  assert.equal(model.coverage.ignoredThroughAnchorRows,0);
  assert.equal(model.summary.scenarioEndValueKrw,26000);
  assert.equal(model.rows[0].hasPendingExecution,false);
  assert.equal(model.returnEstimate.status,"ready");
  assert.equal(model.returnEstimate.scenarioReturn,0);
});

test("conflicting source, trade, revision or projected performance cannot claim a reviewed comparison",()=>{
  for(const change of [
    x=>x.provenanceRows[1].receipt.reviewedTrades[0].flowKrw++,
    x=>x.provenanceRows[1].receipt.reviewEvidenceHash="a".repeat(64),
    x=>x.provenanceRows[1].receipt.revision++,
    x=>x.events[1].sequence=4,
    x=>x.provenanceRows.push({...x.provenanceRows[1]}),
    x=>x.positions[1].markFx++,
    x=>x.comparisonApprovals.get("a").history.materialized=false,
    x=>x.comparisonApprovals.get("a").history.points[1].dailyReturnPct=x.provenanceRows[1].receipt.dailyReturnPct=5,
  ]) {
    const source=sample(3);
    change(source);
    const result=build(source);
    assert.ok(result.snapshotRows.every(r=>r.source!==LAB_CUTOFF_SOURCE));
    assert.equal(result.nativeTradeEvidence.blocked[0].reason,"opening_boundary");
  }
});
