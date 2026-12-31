import test from "node:test";
import assert from "node:assert/strict";
import {compareWeights, weightSeries, weightExperimentSeries} from "../src/lib/v54-weight-experiment.ts";
import {shiftRiskDate} from "../src/lib/portfolio-risk-calendar.ts";
import {simulationExpectedServiceDates} from "../src/lib/shared-domain/simulation-market-calendar.ts";
import {importWithPorts} from "./helpers/import-with-ports.mjs";

const assets = [
  {key:"us|USD|VOO",ticker:"VOO",name:"A",valueKrw:750},
  {key:"korea|KRW|069500",ticker:"069500",name:"B",valueKrw:250},
];
const near = (a,b) => assert.ok(Math.abs(a-b) < 1e-8, `${a} vs ${b}`);
test("one-time experiments disclose excluded manual gold and compare only investible listed capital",async () => {
  const rows = assets.map(a => ({instrumentKey:a.key, market:a.key.split("|")[0], currency:a.key.split("|")[1],
    ticker:a.ticker, name:a.name, currentValueKrw:a.valueKrw, weightBps:a.valueKrw*8, classification:"listed_instrument"}));
  const gold = {instrumentKey:"krx-gold|KRW|GOLD_9999_1KG",market:"krx-gold",currency:"KRW",ticker:"GOLD_9999_1KG",
    classification:"physical_commodity_position",currentValueKrw:250,weightBps:2000};
  rows.push(gold);
  let reads = 0, failTargets=false, failValuation=false;
  const structure={holdingRows:rows.map(r=>({...r,quantity:1,currentPrice:r.currentValueKrw})),usdKrwRate:1};
  const [{readWeightExperiment}] = await importWithPorts(["src/lib/v54-weight-source.ts"], {
    "@/db/queries/portfolio-target-policy":{getReadOnlyTenantPortfolioTargetPolicyModel:()=>assert.fail(),
      createInitialPortfolioTargetReadPorts:()=>({
        structure:async()=>{if(failValuation)throw Error("valuation");return structure;},
        targets:async()=>{
          if(failTargets)throw Error("policy");
          return {structure,policyValidation:{status:"available"},approvedPolicy:{status:"available",policy:{
            effectiveServiceDate:"2025-01-01",approvalRevision:12,approvedAt:new Date("2024-12-31T16:05:00Z")}},
            rows:rows.map((r,i)=>({...r,targetExplicit:true,targetWeightBps:[6000,4000,0][i]}))};
        },
      })},
    "./shared-domain/simulation-owner-input-candidate":{buildSimulationOwnerInputCandidate:() => ({
      status:"ready_for_historical_preflight",summary:{fountExcludedHoldingCount:1},selection:{instruments:rows},instruments:rows,
    })},
    "@/db/queries/investment-lab":{readResearchRevision:async () => 1},
    "@/db/queries/investment-lab-scope-evidence":{getReadOnlyTenantInvestmentLabAnalysisScopeEvidence:() => assert.fail()},
    "@/db/queries/tenant-simulation-history":{
      getLatestCommonTenantRawServiceDate:async ({selection,serviceDate})=>{
        assert.deepEqual(selection.instruments.map(i=>i.weightBps),rows[1].weightBps===0?[9999,1]:[7500,2500]);
        return serviceDate;
      },
      getReadOnlyTenantRawHistory:async ({selection:{instruments},returnStepCount,endServiceDate,onCloses})=>{
        reads++;
        const dates = simulationExpectedServiceDates(["korea","us"],"2024-01-01",endServiceDate).slice(-returnStepCount-1);
        onCloses({prices:dates.flatMap(priceDate=>instruments.map(row=>({...row,priceDate,closePrice:"250",adjustedClosePrice:"250"}))),
          fx:dates.map(rateDate=>({rateDate,usdKrw:"1"}))});
        const mark=date=>({status:"ready",sourcePriceDate:date,sourceFxDate:date});
        return {status:"ready", requestedServiceDates:dates, matrix:{status:"ready",instruments,
          policy:{priceField:"adjusted_close_price_only"}, blockers:[],exclusions:[],
          matrix:dates.slice(1).map((serviceDate,i)=>({serviceDate,previousServiceDate:dates[i],
            cells:instruments.map(({instrumentKey})=>({instrumentKey,previous:mark(dates[i]),current:mark(serviceDate),value:0}))}))}};
      },
    },
  });
  const run = () => readWeightExperiment({scope:{key:"all"},serviceDate:"2025-11-25"},63,{monthly:null});
  const report = await run();
  assert.equal(report.status,"ready");
  assert.equal(report.goldExcluded,true);
  assert.equal(report.capital,1000);
  assert.equal(report.assets.length,2);
  assert.deepEqual(report.paths.find(p=>p.method==="shares").weights,[.5,.5]);
  assert.deepEqual(report.paths.find(p=>p.method==="target").weights,[.6,.4]);
  assert.deepEqual(report.targetApproval,{effectiveDate:"2025-01-01",revision:12,approvedAt:"2024-12-31T16:05:00.000Z"});
  assert.equal(report.coverage.includedRatio,.8);
  assert.equal(report.fountExcluded,true);
  failTargets=true;
  const fallback=await run();
  assert.equal(fallback.targetIssue,"unavailable");
  assert.equal(fallback.targetApproval,undefined);
  assert.deepEqual(fallback.paths,report.paths.filter(p=>p.method!=="target"));
  failValuation=true;
  await assert.rejects(run(),/valuation/);
  failValuation=false;
  const offCalendar = await readWeightExperiment({scope:{key:"all"},serviceDate:"2025-12-29"},63,{monthly:null});
  assert.equal(offCalendar.status,"missing");
  rows[0].currentValueKrw=1199920;
  rows[0].weightBps=5000;
  rows[1].currentValueKrw=80;
  rows[1].weightBps=0;
  gold.currentValueKrw=1200000;
  gold.weightBps=5000;
  assert.equal((await run()).status,"ready");
  gold.ticker = "OTHER";
  assert.equal((await run()).status,"holdings");
  assert.equal(reads,4);
});
function input(n=64) {
  const dates = Array.from({length:n},(_,i) => shiftRiskDate("2025-01-01",i));
  return {assets, steps:63, monthly:null, fountExcluded:false, series:{
    dates, prices:dates.map(() => [1,1]), carriedFxDates:[],
  }};
}

test("weight experiment keeps start capital, distinguishes holding and rebalancing, excludes missing training", () => {
  const request = input();
  request.series.prices[31][0] = 2;
  const result = compareWeights(request);
  assert.deepEqual(result.paths.map(p => p.method),["current","equal","rebalance"]);
  const [current,equal,monthly] = result.paths;
  assert.equal(current.values[0],1000);
  assert.equal(current.values[31],1750);
  assert.equal(equal.values[31],1500);
  near(current.values.at(-1),1000);
  near(equal.drawdown,-1/3);
  near(monthly.values.at(-1),1125);
  assert.equal(monthly.range,null);
  assert.notEqual(equal.range,null);
  assert.equal(result.trainedFrom,null);
});

test("weight experiment funds every strategy after valuation and never counts deposits as performance", () => {
  const request = {...input(),monthly:100};
  const flat = compareWeights(request);
  assert.deepEqual(flat.payments,["2025-02-01","2025-03-01"]);
  for (const path of flat.paths) {
    near(path.values.at(-1),1200);
    near(path.returns.at(-1),0);
    assert.equal(path.range,null);
  }
  request.series.prices[32][0] = 2;
  const [base,split,voo,kodex] = compareWeights(request).paths;
  near(base.values[32],1925);
  near(split.values[32],1900);
  near(split.returns[32],800/1100);
  near(voo.values[32],1950);
  near(kodex.values[32],1850);
  assert.throws(() => compareWeights({...request,monthly:-100}),/invalid_payment/);
});

test("target split and shortfall use the same deposits and opening portfolio without backdating a trade",()=>{
  const request={...input(),monthly:100,targetBps:[6000,4000]};
  request.series.prices[32][0]=2;
  const result=compareWeights(request);
  const split=result.paths.find(p=>p.method==="fundTarget"),shortfall=result.paths.find(p=>p.method==="shortfall");
  near(split.values[32],1910);
  near(shortfall.values[32],1850);
  near(shortfall.returns[32],750/1100);
  for(const p of [split,shortfall]){
    assert.deepEqual(p.weights,[.75,.25]);
    near(p.values[31],1100);near(p.returns[31],0);
  }
  for(const targetBps of [[9000,0],[0,10000.1],[10000],[-1,10001]])
    assert.ok(!compareWeights({...request,targetBps}).paths.some(p=>p.method==="shortfall"));
});

test("weight rankings never see evaluation returns, respect the cap and share paired markets", () => {
  const request = input(124);
  request.series.prices.forEach((row,i) => {row[0] = 1 + Math.min(i,60) / 100;});
  const first = compareWeights(request);
  const top = first.paths.find(p => p.method === "max");
  near(top.weights[0],.55);
  assert.equal(first.trainedFrom,"2025-01-01");
  assert.ok(first.paths.filter(p => p.range).every(p => p.range.every(v => Math.abs(v) < 1e-8)));
  request.series.prices.slice(61).forEach(row => {row[1] = 100;});
  const changed = compareWeights(request);
  assert.deepEqual(first.paths.map(p => p.weights),changed.paths.map(p => p.weights));
  assert.ok(changed.paths.find(p => p.method === "max").returns.at(-1) < changed.paths[1].returns.at(-1));
  assert.deepEqual(compareWeights(request),changed);
  const flat = compareWeights(input(124));
  assert.ok(!flat.paths.some(p => p.method === "sharpe"));
});

test("weight matrix matches exact instrument identities, rejects missing cells and preserves carried FX", () => {
  const keys = assets.map(a => a.key);
  const matrix = {status:"ready",policy:{priceField:"adjusted_close_price_only"},blockers:[],exclusions:[],
    instruments:keys.map(instrumentKey => ({instrumentKey})),
    matrix:[{previousServiceDate:"2025-01-02",serviceDate:"2025-01-03",cells:keys.map((instrumentKey,i) => ({
      instrumentKey,value:i ? -.25 : .15,previous:{status:"ready"},current:{status:"ready",fxCarryDays:i ? null : 1},
    }))}]};
  const series = weightSeries(matrix,[keys[1],keys[0]]);
  assert.deepEqual(series.prices,[[1,1],[.75,1.15]]);
  assert.deepEqual(series.carriedFxDates,["2025-01-03"]);
  assert.equal(weightSeries(matrix,[keys[0],"korea|KRW|VOO"]),null);
  assert.equal(weightSeries({...matrix,policy:{priceField:"raw_close_price_only"}},keys),null);
  matrix.matrix[0].cells[0].value = null;
  assert.equal(weightSeries(matrix,keys),null);
  const request = input();
  request.series.dates[4] = request.series.dates[3];
  assert.equal(compareWeights(request).status,"missing");
});

test("126-step lump sum requires exactly 126 returns, plus 60 only for rankings", () => {
  const keys = assets.map(a => a.key);
  const dates = input(253).series.dates;
  const matrix = {status:"incomplete",policy:{priceField:"adjusted_close_price_only"},blockers:[],exclusions:[],
    instruments:keys.map(instrumentKey => ({instrumentKey})),
    matrix:dates.slice(1).map((serviceDate,i) => ({serviceDate,previousServiceDate:dates[i],
      cells:keys.map((instrumentKey,j) => ({instrumentKey,value:j ? .001 : -.001,
        previous:{status:"ready"},current:{status:"ready"}})),
    }))};
  const read = () => weightExperimentSeries(matrix,keys,dates,126,true);
  const miss = i => Object.assign(matrix.matrix[i].cells[0],{value:null,current:{status:"missing",reason:"missing_fx"}});
  miss(65);
  const full = read();
  assert.deepEqual(full.dates,dates.slice(66));
  const trained = compareWeights({...input(),series:full,steps:126});
  assert.equal(trained.trainedFrom,dates[66]);
  assert.equal(trained.dates[0],dates[126]);
  assert.equal(trained.dates.at(-1),dates[252]);
  assert.ok(trained.paths.some(row => row.method === "max"));
  miss(66);
  const untrained = read();
  assert.deepEqual(untrained.dates,dates.slice(126));
  const comparison = compareWeights({...input(),series:untrained,steps:126});
  assert.equal(comparison.trainedFrom,null);
  assert.deepEqual(comparison.paths.map(p => p.method),["current","equal","rebalance"]);
  assert.equal(weightExperimentSeries({...matrix,status:"blocked"},keys,dates,126,true),null);
  assert.equal(weightExperimentSeries({...matrix,blockers:[{}]},keys,dates,126,true),null);
  assert.equal(weightExperimentSeries({...matrix,exclusions:[{}]},keys,dates,126,true),null);
  const otherDates = dates.slice();
  otherDates[150] = dates[149];
  assert.equal(weightExperimentSeries(matrix,keys,otherDates,126,true),null);
  miss(126);
  assert.equal(read(),null);
});

test("weight experiment API rejects scope substitution, stale display and malformed inputs before market reads", async () => {
  const binding = "b".repeat(64);
  const calls = [];
  const [{GET}] = await importWithPorts(["src/app/beta/api/weight-experiment/route.ts"], {
    "@/lib/cairn-v2/server-access":{requireBetaFixtureAccess:async () => {}},
    "@/lib/auth/current-tenant-context":{resolveCurrentTenantContext:async () => ({ok:true,tenantContext:{ownerUserId:"owner"}})},
    "@/db/queries/portfolio-analysis-scopes":{getReadOnlyTenantPortfolioAnalysisScopeContext:async () =>
      ({state:"ready",catalog:{},resolution:{state:"resolved",scope:{key:"all"}}})},
    "@/lib/cairn-v2/home-simulation-read":{SIMULATION_BINDING_HEADER:"X-Cairn-Display-Binding"},
    "@/lib/cairn-v2/display-session":{displayBindingForScopes:() => binding},
    "@/lib/snapshots/market-calendar":{resolveSnapshotCycle:() => ({snapshotDate:"2026-01-01"})},
    "@/lib/v54-weight-source":{readWeightExperiment:async (...args) => {calls.push(args);return {status:"single"};}},
  });
  const fetch = (params,headers={}) => GET(new Request("https://example.invalid/?"+params,
    {headers:{"X-Cairn-Display-Binding":binding,...headers}}));
  const query = "scope=all&steps=63";
  for (const extra of ["&owner=other","&steps=63","&anchor=2025-01-01","&scope=other"]) {
    assert.equal((await fetch(query+extra)).status,400);
  }
  assert.equal((await fetch(query,{"X-Cairn-Monthly-Krw":"100"})).status,400);
  assert.equal((await fetch("scope=other&steps=63")).status,403);
  assert.equal((await fetch(query,{"X-Cairn-Display-Binding":"c".repeat(64)})).status,409);
  assert.equal(calls.length,0);
  const response = await fetch(query+"&anchor=2025-01-01",{"X-Cairn-Monthly-Krw":"100"});
  assert.equal(response.status,200);
  assert.equal(response.headers.get("Cache-Control"),"private, no-store");
  assert.equal(calls[0][0].tenantContext.ownerUserId,"owner");
  assert.deepEqual(calls[0][2],{monthly:100,anchor:"2025-01-01"});
});

test("monthly replay uses the exact owned starting basket and rejects missing, conflicting and revised closes", async () => {
  const anchor = "2025-01-03";
  const point = {date:anchor, valueKrw:1000, missing:0, components:[{estimated:false,exclusions:[]}]};
  const stamp = {snapshotDate:anchor,account:"brokerage",source:"approved"};
  const evidence = {
    engineAccount:"brokerage", personalHistory:{points:[point]}, fountAdjustment:{status:"not_applicable"},
    snapshotRows:[{...stamp,totalMarketValue:1000}],
    anchorPositionRows:assets.map(a => {
      const [market,currency] = a.key.split("|");
      return {...stamp,market,currency,ticker:a.ticker,assetName:a.name,quantity:1,marketValueKrw:a.valueKrw};
    }),
  };
  const calls = [];
  let revision = 1, change = false, gap = null;
  const [{readWeightExperiment}] = await importWithPorts(["src/lib/v54-weight-source.ts"], {
    "@/db/queries/portfolio-target-policy":{createInitialPortfolioTargetReadPorts:()=>assert.fail(),getReadOnlyTenantPortfolioTargetPolicyModel:async () => ({policyValidation:{status:"missing"}})},
    "@/db/queries/investment-lab":{readResearchRevision:async () => revision},
    "@/db/queries/investment-lab-scope-evidence":{getReadOnlyTenantInvestmentLabAnalysisScopeEvidence:async request => {
      assert.equal(request.tenantContext.ownerUserId,"tenant");
      assert.equal(request.scope.key,"account-1");
      assert.deepEqual(request.period,{startServiceDate:anchor,endServiceDate:anchor});
      if (change) revision++;
      return evidence;
    }},
    "@/db/queries/tenant-simulation-history":{
      getLatestCommonTenantRawServiceDate:() => assert.fail("current date lookup"),
      getReadOnlyTenantRawHistory:async ({selection,returnStepCount,endServiceDate}) => {
        calls.push(selection);
        const dates = simulationExpectedServiceDates(["korea","us"],"2024-01-01",endServiceDate).slice(-returnStepCount-1);
        const {instruments} = selection;
        const status = gap ? "incomplete" : "ready";
        return {status,requestedServiceDates:dates,scopeAdmission:{status:"ready"},
          instruments:instruments.map(row => ({...row,provenance:{status:gap === "source" ? "incomplete" : "complete"},
            admissionStatus:gap ? "price_history_incomplete" : "ready"})), matrix:{
          status,policy:{priceField:"adjusted_close_price_only"},blockers:[],exclusions:[],instruments,
          matrix:dates.slice(1).map((serviceDate,i) => ({serviceDate,previousServiceDate:dates[i],
            cells:instruments.map(({instrumentKey},j) => {
              const missing = j === 0 && (gap && dates[i] < anchor || gap === "within" && dates[i] === anchor);
              return {instrumentKey,value:missing ? null : 0,previous:missing ? {status:"missing",reason:"missing_price"}
                : {status:"ready"},current:{status:"ready"}};
            }),
          })),
        }};
      },
    },
  });
  const run = (steps=63) => readWeightExperiment({scope:{key:"account-1"},tenantContext:{ownerUserId:"tenant"},serviceDate:"2026-01-01"},
    steps,{monthly:200,anchor});
  const result = await run();
  assert.equal(result.status,"ready");
  assert.equal(result.dates[0],anchor);
  assert.equal(result.capital,1000);
  assert.deepEqual(calls[0].instruments.map(i => [i.instrumentKey,i.weightBps]),[["korea|KRW|069500",2500],["us|USD|VOO",7500]]);
  point.missing = 1;
  assert.equal((await run()).status,"anchor");
  point.missing = 0;
  point.valueKrw = 999;
  assert.equal((await run()).status,"anchor");
  assert.equal(calls.length,1);
  point.valueKrw = 1000;
  for (const steps of [63,126]) {
    gap = "before";
    const replay = await run(steps);
    assert.equal(replay.status,"ready");
    assert.equal(replay.dates.length,steps + 1);
    assert.equal(replay.dates[0],anchor);
    gap = "within";
    assert.equal((await run(steps)).status,"missing");
    gap = "source";
    assert.equal((await run(steps)).status,"missing");
  }
  assert.equal(calls.length,7);
  gap = null;
  const gold={...stamp,market:"korea",currency:"KRW",ticker:null,assetName:"금현물",assetType:"commodity",quantity:1,marketValueKrw:250};
  evidence.anchorPositionRows.push(gold);
  evidence.fountAdjustment.status="applied";
  assert.equal((await run()).status,"anchor");
  evidence.snapshotRows[0].totalMarketValue=point.valueKrw=1250;
  const listed=await run();
  assert.equal(listed.capital,1000);
  assert.equal(listed.goldExcluded,true);
  assert.equal(listed.fountExcluded,true);
  point.valueKrw=1350;
  assert.equal((await run()).status,"anchor");
  point.valueKrw=1250;
  assert.equal(listed.coverage.includedRatio,.8);
  assert.deepEqual(calls.at(-1).instruments,calls[0].instruments);
  assert.equal(listed.targetIssue,"missing");
  point.components[0]={estimated:true,exclusions:["excluded"]};
  assert.deepEqual((await run()).coverage,{estimated:true,exclusions:["excluded"],goldExcludedKrw:250,includedRatio:.8});
  gold.assetName="UNKNOWN";
  assert.equal((await run()).status,"anchor");
  gold.assetName="금현물";
  change = true;
  await assert.rejects(run(),/lab_revision_changed/);
});
