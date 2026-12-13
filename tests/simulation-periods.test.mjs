import assert from "node:assert/strict";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { importWithPorts } from "./helpers/import-with-ports.mjs";
import { importUiWithPorts } from "./helpers/import-ui-with-ports.mjs";
import { simulationExpectedCloseDate, simulationExpectedServiceDates } from "../src/lib/shared-domain/simulation-market-calendar.ts";
import { shiftRiskDate } from "../src/lib/shared-domain/portfolio-risk-calendar.ts";
import { buildSimulationOwnerResearchExecution } from "../src/lib/shared-domain/simulation-owner-research-execution.ts";
import { buildSimulationOwnerInputCandidate } from "../src/lib/shared-domain/simulation-owner-input-candidate.ts";
import { buildSimulationOwnerInputPreflightModel } from "../src/lib/shared-domain/simulation-owner-input-preflight.ts";
import { resolveSimulationResearchHorizon } from "../src/lib/shared-domain/simulation-research-horizon.ts";
import { bootstrapPathSnapshot } from "../src/lib/simulation-path-snapshot.ts";
import { packExecution, decodePath } from "../src/lib/simulation-execution-codec.ts";

const scope = {kind:"all", key:"all", label:"Synthetic"};
const tenantContext = {ownerUserId:"test-owner"};
const now = new Date("2026-12-13T01:00:00Z");
const args = {mode:"domain", scope:scope.key, run:"1", horizon:"63", marketSteps:"252", recordPeriod:"all"};
const auth = {
  session:async()=>({ok:true,tenantContext}),
  scopes:async()=>({state:"ready",catalog:{scopes:[scope]},resolution:{state:"resolved",scope}}),
  now:()=>now,
};
const holding = {
  assetType:"etf",market:"us",currency:"USD",ticker:"AAA",name:"Synthetic",account:"brokerage",
  quantity:1,currentPrice:100,currentValueKrw:130000,
};
const portfolio = {holdingRows:[holding],exclusions:[]};
const end = "2026-12-12";
const dates = simulationExpectedServiceDates(["us"],"2024-01-01",end);
const [service,contract,urls,home] = await importWithPorts([
  "src/lib/cairn-v2/simulation-service.ts","src/lib/cairn-v2/simulation-contract.ts",
  "src/lib/cairn-v2/navigation.ts","src/lib/cairn-v2/home-simulation-read.ts",
],{});

test("simulation periods survive navigation and reject ambiguity, unauthorized scopes and future dates before reads",async()=>{
  const context = {...args,currency:"KRW"};
  for (const href of [urls.betaHref("/beta/simulation",context),home.homeSimulationRequest(context)]) {
    const q = new URL(href,"https://example.test").searchParams;
    for (const field of ["recordPeriod","marketSteps","horizon"]) assert.equal(q.get(field),args[field]);
  }
  const key = contract.simulationKey(context);
  for (const change of [{marketSteps:"504"},{recordPeriod:"90"},{horizon:"126"},{scope:"account:other"}])
    assert.notEqual(contract.simulationKey({...context,...change}),key);
  let calls=0;
  const ports={...auth,research:async()=>{calls++;throw Error("forbidden");}};
  for (const change of [{marketSteps:"365"},{marketSteps:["90","90"]},{marketSteps:"0252"},{horizon:"504"},
    {recordPeriod:["all"]},{recordPeriod:"unknown"},{end:"2026-12-14"}]) {
    assert.equal((await service.readBetaSimulation({...args,...change},ports)).state,"invalid");
  }
  const denied=await service.readBetaSimulation(args,{...ports,scopes:async()=>({state:"ready",catalog:{scopes:[scope]},resolution:{state:"denied"}})});
  assert.equal(denied.state,"unauthorized");
  assert.equal((await service.readBetaSimulation({...args,run:undefined},ports)).state,"idle");
  assert.equal(calls,0);
  const direct={mode:"domain",scope:scope.key,currency:"KRW"};
  const blocked=await service.readBetaSimulation(direct,{...ports,scopes:async()=>({state:"ready",catalog:{scopes:[scope]},resolution:{state:"denied"}})},true);
  assert.equal(blocked.state,"unauthorized");
  assert.equal(calls,0);
  const preview=await service.readBetaSimulation(direct,{...auth,research:async o=>{
    calls++;assert.equal(o.scope,scope);assert.equal(o.periods.marketSteps,90);assert.equal(o.periods.horizon,63);
    return {execution:null,personalHistory:null};
  }},true);
  assert.equal(calls,1);assert.equal(preview.state,"unavailable");assert.equal(preview.context.run,undefined);
});

test("market calendar covers historic exceptions and preserves unknown boundaries",()=>{
  assert.equal(simulationExpectedCloseDate("korea","2024-10-02"),"2024-09-30");
  assert.equal(simulationExpectedCloseDate("korea","2025-01-31"),"2025-01-24");
  assert.equal(simulationExpectedCloseDate("korea","2025-06-04"),"2025-06-02");
  assert.equal(simulationExpectedCloseDate("us","2025-01-10"),"2025-01-08");
  assert.equal(simulationExpectedCloseDate("korea","2023-11-21"),null);
  assert.equal(simulationExpectedCloseDate("us","2027-01-04"),null);
});

test("PGlite adjusted history, independent user records, exact engine rows and retained path evidence agree",async()=>{
  const pg=new PGlite();
  try {
    await pg.exec(`create table asset_price_snapshots(market text,currency text,ticker text,date date,
      close_price numeric,source text,provider_symbol text,provider_exchange text,fetched_at timestamptz,
      is_sample boolean,adjusted_close_price numeric,adjusted_close_basis text,adjusted_close_provider text,
      adjusted_close_source text,adjusted_close_fetched_at timestamptz);
      create table fx_rates(date date,usdkrw numeric,status text,is_sample boolean);`);
    await pg.query(`insert into asset_price_snapshots
      select 'us','USD','AAA',d,500+i,'kis_price','AAA','NAS',d+2,false,
        100+(i%20),'provider_adjusted_close_v1','kis','kis_price:adjusted_v1',d+2
      from unnest($1::date[]) with ordinality r(d,i)`,[dates.map(day=>shiftRiskDate(day,-1))]);
    await pg.exec("insert into fx_rates select date,1300+(date-'2024-01-01'::date), 'ok',false from asset_price_snapshots");
    const queries=[],recordReads=[]; let changed=false,revisionReads=0;
    const [research,dal] = await importWithPorts([
      "src/lib/cairn-v2/simulation-shared-research.ts","src/db/queries/tenant-simulation-history.ts",
    ],{
      "@/db/client":{db:drizzle(pg)},
      "@/db/queries/shared-market-history-cache":{readSharedMarketHistory:async(key,query)=>{queries.push([key,query.toSQL().params]);return await query;}},
      "@/db/queries/portfolio-structure":{getReadOnlyTenantPortfolioStructureForScope:async options=>{
        assert.equal(options.scope,scope);assert.equal(options.tenantContext,tenantContext);return portfolio;
      }},
      "@/db/queries/investment-lab":{readResearchRevision:async()=>changed ? ++revisionReads : 1,getReadOnlyPersonalHistory:async options=>{
        recordReads.push(options);
        return {points:[{date:"2026-12-12",valueKrw:9000000,returnPct:null,components:[]}],excludedDays:0,reasons:[],revision:"rev-1"};
      }},
    });
    const candidate=buildSimulationOwnerInputCandidate({scopeKey:"all",portfolio});
    const matrixInputs={selection:candidate.selection,endServiceDate:end};
    await assert.rejects(dal.getReadOnlyTenantRawHistory({...matrixInputs,returnStepCount:505}),/invalid_simulation_market_scan/);
    assert.equal(queries.length,0);
    const baseline=await dal.getReadOnlyTenantRawHistory(matrixInputs);
    assert.equal(baseline.matrix.matrix.length,90);
    const inputPreflight=buildSimulationOwnerInputPreflightModel({candidate,historicalPreflight:baseline});
    const wrong=buildSimulationOwnerResearchExecution({candidate,inputPreflight,marketSteps:252,matrix:baseline.matrix,
      endSelection:{status:"valid",source:"query",endServiceDate:end},horizonSelection:resolveSimulationResearchHorizon("63")});
    assert.equal(wrong.reason,"input_matrix_shape_mismatch");
    let captured;
    const ports={...auth,research:async options=>captured=await research.getReadOnlyBetaTenantSimulationResearch(options,true)};
    const first=await service.readBetaSimulation(args,ports);
    assert.equal(first.state,"ready");
    assert.equal(first.personalHistory.points[0].returnPct,null);
    assert.equal(recordReads[0].from,undefined);
    assert.equal(recordReads[0].to,"2026-12-13");
    assert.equal(recordReads[0].scope,scope);
    assert.equal(recordReads[0].tenantContext,tenantContext);
    assert.equal(first.model.execution.assumptions.horizon,63);
    assert.equal(first.model.execution.source.firstServiceDate,dates.at(-253));
    assert.equal(first.model.execution.source.lastServiceDate,end);
    assert.equal(first.model.execution.source.returnStepCount,252);
    assert.equal(first.model.execution.policy.sourceReturnStepCount,252);
    assert.equal(first.model.pricePolicy.returnStepCount,252);
    assert.equal(captured.preparedPaths.matrix.matrix.length,252);
    const last=captured.preparedPaths.matrix.matrix.at(-1).cells[0];
    const fx=day=>1300+(Date.parse(day)-Date.parse("2024-01-01"))/86400000;
    const expectedKrw=(100+dates.length%20)*fx("2026-12-11")/((100+(dates.length-1)%20)*fx("2026-12-10"))-1;
    assert.ok(Math.abs(last.value-expectedKrw)<1e-12);
    assert.equal(last.current.sourceFxDate,"2026-12-11");
    const second=await service.readBetaSimulation({...args,horizon:"126",recordPeriod:"90"},ports);
    assert.equal(second.model.execution.assumptions.horizon,126);
    assert.equal(recordReads[1].from,"2026-09-15");
    assert.deepEqual(first.model.execution.source,second.model.execution.source);
    assert.deepEqual(queries.slice(2,4),queries.slice(4,6));
    const evidence={marketSteps:252,horizon:126,revision:"rev-1",recordFrom:"2026-09-15",recordTo:"2026-12-13"};
    const makeSnapshot=change=>bootstrapPathSnapshot(captured.execution,captured.preparedPaths,{...evidence,...change});
    assert.equal(makeSnapshot({marketSteps:504}),null);
    const packed=packExecution("owner",makeSnapshot({}));
    assert.notEqual(packed.binding,packExecution("owner",makeSnapshot({revision:"rev-2"})).binding);
    const detail=decodePath({...packed,executionId:packed.id},0,packed.common,packed.chunks[0]);
    assert.deepEqual(detail.marketPeriod,{from:dates.at(-253),to:end,steps:252});
    assert.deepEqual(detail.runEvidence,evidence);
    assert.equal(detail.seed,second.model.execution.assumptions.seed);
    assert.equal(detail.modelVersion,second.model.execution.policy.modelVersion);
    assert.equal(detail.draws.length,126);
    assert.ok(detail.draws.every(draw=>draw.from>=detail.marketPeriod.from && draw.to<=end));
    const longer=await service.readBetaSimulation({...args,marketSteps:"504",end},ports);
    assert.equal(longer.model.execution.source.returnStepCount,504);
    assert.equal(longer.model.execution.source.firstServiceDate,dates.at(-505));
    assert.notEqual(longer.model.execution.source.inputMatrixHash,first.model.execution.source.inputMatrixHash);
    assert.equal(longer.model.execution.assumptions.horizon,63);
    assert.notDeepEqual(queries.slice(2,4),queries.slice(6,8));
    await pg.exec("delete from fx_rates where date='2026-12-10'; update asset_price_snapshots set adjusted_close_price=null where date='2026-12-09'");
    const partial=await service.readBetaSimulation({...args,end},ports);
    assert.equal(partial.state,"unavailable");
    assert.equal(partial.model.execution.source,null);
    assert.equal(partial.model.candidate.requestedEndServiceDate,end);
    assert.ok(partial.model.candidate.instruments[0].storedCoverage.reasons.includes("stale_fx"));
    assert.ok(partial.model.candidate.instruments[0].storedCoverage.reasons.includes("missing_trading_day_price"));
    assert.equal(partial.model.marketCoverage.common.to,"2026-12-09");
    assert.equal(partial.model.historyRecovery.verifiedEndServiceDate,"2026-12-09");
    assert.equal(partial.personalHistory.points.length,1);
    assert.equal(queries.length,10,"one bounded price and FX scan per request");
    changed=true;
    const raced=await service.readBetaSimulation({...args,end},ports);
    assert.equal(raced.model,null);
    assert.match(raced.message,/원장이 변경/);
    const [ui]=await importUiWithPorts(["src/components/cairn-v2/simulation-period-summary.tsx"],{
      "@/components/i18n/locale-provider":{useI18n:()=>({t:ko=>ko})},
    });
    const markup=renderToStaticMarkup(createElement(ui.SimulationPeriodSummary,{read:partial}));
    for(const text of ["AAA","9,000,000","—","확정 조정 종가 부족","해당 날짜의 원·달러 환율 부족","252개 요청","63단계 요청","경로 미생성"]) assert.ok(markup.includes(text),text);
  } finally {await pg.close();}
});
