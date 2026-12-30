import assert from "node:assert/strict";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { V38_MOBILE_QUERY } from "../src/components/cairn-v2/use-v38-mobile.ts";
import { importWithPorts } from "./helpers/import-with-ports.mjs";
import { importUiWithPorts } from "./helpers/import-ui-with-ports.mjs";
import { simulationExpectedCloseDate, simulationExpectedServiceDates } from "../src/lib/shared-domain/simulation-market-calendar.ts";
import { shiftRiskDate } from "../src/lib/shared-domain/portfolio-risk-calendar.ts";
import { buildSimulationOwnerResearchExecution } from "../src/lib/shared-domain/simulation-owner-research-execution.ts";
import { buildSimulationOwnerInputCandidate } from "../src/lib/shared-domain/simulation-owner-input-candidate.ts";
import { buildSimulationOwnerInputPreflightModel } from "../src/lib/shared-domain/simulation-owner-input-preflight.ts";
import { resolveSimulationResearchHorizon } from "../src/lib/shared-domain/simulation-research-horizon.ts";
import { bootstrapPathSnapshot } from "../src/lib/simulation-path-snapshot.ts";
import { packBootstrapSelection, projectBootstrapSelection } from "../src/lib/cairn-v2/selected-bootstrap-path.ts";
import { projectEconomicSelection } from "../src/lib/cairn-v2/selected-economic-path.ts";
import { packExecution, decodePath } from "../src/lib/simulation-execution-codec.ts";
import { ownerWeights, readyOwnerMatrix } from "./support/simulation-owner-ready-matrix.mjs";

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
const [{default:SimulationResultDetail},{EconomicSimulationResult}]=await importUiWithPorts([
  "src/components/cairn-v2/simulation-result-detail.tsx","src/components/cairn-v2/economic-simulation-result.tsx",
],{
  "@/components/i18n/locale-provider":{useI18n:()=>({t:ko=>ko})},
  "@/components/cairn-v2/research-disclosure":{ResearchDisclosure:({children})=>children},
});

function checkDisplayedModel(read,label) {
  const view=read.economic?EconomicSimulationResult:SimulationResultDetail;
  const markup=renderToStaticMarkup(createElement(view,{read,context:read.context,heading:false,dirty:false}));
  assert.ok(markup.includes(`data-research-fan-chart="${read.resultIdentity}"`));
  assert.ok(markup.match(/data-fan-readout[^>]*>(.*?)<\/div>/s)?.[1].includes(label),label);
  return markup;
}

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
  assert.equal(simulationExpectedCloseDate("korea","2023-11-21"),"2023-11-20");
  assert.equal(simulationExpectedCloseDate("us","2027-01-04"),"2026-12-31");
  assert.equal(simulationExpectedCloseDate("korea","2027-07-20"),"2027-07-16");
  assert.equal(simulationExpectedCloseDate("us","2018-12-06"),"2018-12-04");
  assert.equal(simulationExpectedCloseDate("korea","2014-11-21"),null);
  assert.equal(simulationExpectedCloseDate("us","2028-01-04"),null);
});

test("beta model selection keeps account and periods, rejects ambiguous requests and never substitutes another model", async()=>{
  const requested={...args,scope:"account:demo",model:"economic",currency:"KRW",marketSteps:"90",end};
  const historical={...requested,model:"bootstrap"};
  assert.notEqual(contract.simulationKey(requested),contract.simulationKey(historical));
  assert.equal(contract.simulationKey({...requested,model:undefined}),contract.simulationKey(historical));
  const [read]=await importWithPorts(["src/lib/cairn-v2/read-service.ts"],{});
  const query=new URL(urls.betaHref("/beta/simulation",requested),"https://example.test").search;
  assert.equal(contract.simulationKey(read.domainQueryContext(query)),contract.simulationKey(requested));
  assert.deepEqual(new URL(urls.originalHref("/simulation",requested),"https://example.test").searchParams.getAll("model"),["economic"]);
  let calls=0, sessions=0;
  const ports={...auth,session:()=>{sessions++;return auth.session();},
    research:()=>{calls++;throw Error("unexpected bootstrap");}, economic:()=>{calls++;throw Error("unexpected economic");}};
  for(const model of ["","unknown",["bootstrap","economic"],["economic","economic"]])
    assert.equal((await service.readBetaSimulation({...args,model},ports)).state,"invalid");
  assert.equal(sessions,0);
  const unsupported=await service.readBetaSimulation({...args,model:"economic"},ports);
  assert.equal(unsupported.economicBlocker,"economic_market_period");
  assert.equal(unsupported.context.marketSteps,args.marketSteps);
  const usd=await service.readBetaSimulation({...args,marketSteps:"90",model:"economic",currency:"USD"},ports);
  assert.equal(usd.economicBlocker,"usd_economic_policy_unvalidated");
  assert.equal(usd.context.currency,"USD");
  const denied=await service.readBetaSimulation(requested,{...ports,scopes:async()=>({state:"ready",catalog:{scopes:[scope]},resolution:{state:"denied"}})});
  assert.equal(denied.state,"unauthorized");
  assert.equal(calls,0);
});

test("beta economic paths use admitted owner inputs once, no storage on preview, and discard stale or missing evidence", async()=>{
  const matrix=readyOwnerMatrix(), weights=ownerWeights([5000,2500,2500]);
  const cutoff=matrix.requestedServiceDates.at(-1);
  const params={...args,model:"economic",marketSteps:"90",end:cutoff};
  const factorRows=matrix.requestedServiceDates.flatMap((date,i)=>[
    ["usdkrw",1300+Math.sin(i/5)*6],["us_10y_yield",4+Math.sin(i/7)*0.08],["us_10y2y_curve",0.2+Math.cos(i/9)*0.04],
  ].map(([factorKey,value])=>({factorKey,value,factorDate:date,periodEndDate:date,releaseDate:date})));
  let duringStorage=false,reads=0,writes=0,bootstrap=0,revision=0,changed=false,missing=false,allowed=true;
  const [economic]=await importWithPorts(["src/lib/cairn-v2/server-economic-simulation.ts"],{
    "@/db/queries/currency-tracked-portfolio":{getTrackedCurrencyEvidence:()=>{throw Error("unexpected native lookup");}},
    "@/db/queries/native-portfolio-ledger":{requiresNativePortfolioSurface:async()=>false},
    "@/db/queries/investment-lab":{readResearchRevision:async()=>changed?++revision:revision},
    "@/lib/cairn-v2/simulation-shared-research":{readSimulationPersonalHistory:async()=>null,readSimulationMarketResearch:async (options,flags)=>{
      reads++;assert.equal(options.tenantContext,tenantContext);assert.equal(options.scope,scope);
      assert.equal(flags.economicBaseline,true);assert.equal(options.endServiceDate,cutoff);
      return {inputPreflight:{summary:{fountExcludedHoldingCount:0,fountExcludedValuationGapCount:0}},
        execution:{account:"all",status:"ready",instruments:weights,coverage:{modeledCurrentValuePct:100,omittedWeightBps:0}},
        parametricFactorInput:{matrix,weights,horizon:options.periods.horizon}};
    }},
    "@/db/queries/simulation-regime-evidence":{loadSimulationFactorRows:async date=>{assert.equal(date,cutoff);return missing?[]:factorRows;}},
    "@/lib/simulation-execution-availability":{sharedExecutionOwnerEnabled:()=>allowed},
    "@/lib/server/simulation-path-details":{registerTenantSimulationPath:async(tenant,snapshot)=>{
      writes++;if(duringStorage)revision++;assert.equal(tenant,tenantContext);assert.equal(snapshot.model,"economic");
      assert.equal(snapshot.horizon,63);assert.equal(snapshot.currency,"KRW");return {handle:{model:"economic"}};
    }},
  });
  const packets=[];
  const run=(preview=false,onSelection)=>service.readBetaSimulation({...params,run:preview?undefined:"1"},{
    ...auth,research:()=>{bootstrap++;throw Error("unexpected bootstrap");},
    economic:options=>economic.readBetaEconomicSimulation(options,preview,onSelection),
  },preview);
  const first=await run(true,(packed,hash)=>packets.push({packed,hash}));
  assert.equal(first.state,"ready");assert.equal(first.model,null);assert.equal(reads,1);assert.equal(writes,0);
  assert.equal(first.economic.result.source.stateAsOfServiceDate,cutoff);
  assert.equal(first.economic.result.displayPaths.pathCount,1000);
  checkDisplayedModel({...first,resultIdentity:"economic-preview"},"경제지표");
  assert.equal(Object.hasOwn(first.economic.result,"prepared"),false);
  assert.equal(packets.length,1);
  assert.equal(JSON.stringify(first).includes(packets[0].packed),false);
  assert.equal(packets[0].hash.length,64);
  const line=first.economic.result.displayPaths.values.slice(64,128);
  assert.equal(projectEconomicSelection(packets[0].packed,"preview",1,line).factors.length,3);
  const saved=await run(false,()=>packets.push(null));assert.equal(saved.economic.pathDetail.model,"economic");assert.equal(writes,1);
  assert.equal(packets.length,1);
  duringStorage=true;
  const crossed=await run();assert.equal(writes,2);assert.equal(crossed.economic,undefined);assert.match(crossed.message,/원장이 변경/);
  duringStorage=false;allowed=false;
  assert.equal((await run()).economic.pathDetailNotice,"disabled");
  const withoutStore=await run(false,(packed,hash)=>packets.push({packed,hash}));
  assert.equal(withoutStore.economic.pathDetail,undefined);
  assert.equal(packets.length,2);
  assert.equal(projectEconomicSelection(packets[1].packed,"new",1,line).model,"economic");
  allowed=true;missing=true;
  const unavailable=await run();
  assert.equal(unavailable.state,"unavailable");assert.equal(unavailable.model,null);
  assert.equal(unavailable.economic.result.reason,"current_factor_state_missing");
  changed=true;
  const stale=await run();assert.equal(stale.economic,undefined);assert.match(stale.message,/원장이 변경/);
  assert.equal(bootstrap,0);assert.equal(writes,2);
});

test("mobile model selection waits for matching URL and read before dismissing the sheet, without replaying a run", async()=>{
  const previous={...args,currency:"KRW",marketSteps:"90",end,model:"bootstrap"};
  let context=previous, committed=previous, draft, dismissed=0;
  const [{BetaSimulation}]=await importUiWithPorts(["src/components/cairn-v2/beta-simulation.tsx"],{
    "next/dynamic": { default: () => () => null },
    react:{useLayoutEffect(){},useState:value=>typeof value==="string"?[draft??value,next=>{draft=next;}]:[value,()=>{}],useTransition:()=>[false,fn=>fn()],
      useSyncExternalStore:(_sub,_read,server)=>server(),useMemo:fn=>fn()},
    "next/navigation":{useRouter:()=>({}),usePathname:()=>"/beta/simulation",useSearchParams:()=>new URLSearchParams(context)},
    "next/link":{default:()=>null,useLinkStatus:()=>({pending:false})},
    "@/components/i18n/locale-provider":{useI18n:()=>({t:ko=>ko})},
    "@/components/cairn-v2/beta-provider":{useBetaExistingCrudAvailable:()=>false,useBetaReadFreshness:()=>null,useBetaPreferences:()=>({})},
    "@/components/cairn-v2/beta-shell":{BetaShell:()=>null},
    "@/components/cairn-v2/use-beta-context":{useBetaContext:()=>[context,next=>{context=next;}]},
    "@/components/cairn-v2/use-v38-mobile":{V38_MOBILE_QUERY,useV38Mobile:()=>true},
    "@/components/holding-analysis-recovery":{HoldingAnalysisRecovery:()=>null},
    "@/components/recovery/recovery-notice":{RecoveryNotice:()=>null},
    "@/components/cairn-v2/simulation-result-detail":{default:()=>null},
  });
  const nodes=value=>Array.isArray(value)?value.flatMap(nodes):value?.props?[value,...nodes(value.props.children)]:[];
  const screen=()=>nodes(BetaSimulation({read:{context:committed,scopes:[],state:"ready",resultIdentity:committed.model,
    ...(committed.model==="economic" ? {economic:{result:{status:"ready"}}} : {model:{execution:{status:"ready"}}})}}));
  const sheet=()=>screen().find(node=>node.props.slot==="main").props;
  const form=()=>{
    const picker=screen().find(node=>node.type?.name==="ModelPicker");
    return picker.type(picker.props);
  };
  const buttons=()=>nodes(form()).filter(node=>node.type==="button");
  const pick=label=>buttons().find(node=>nodes(node).some(n=>n.type==="b"&&n.props.children===label)).props;
  const apply=()=>form().props.onSubmit({preventDefault(){},currentTarget:{closest:()=>({dispatchEvent(){dismissed++;}})}});
  assert.equal(pick("과거 수익률")["aria-pressed"],true);
  for (const [label,model,marketSteps] of [["경제지표","economic","90"],["변동성 조정","adjusted","90"],
    ["정책금리 연동","policy","252"],["과거 수익률","bootstrap","252"],["경제지표","economic","90"]]) {
    const last=sheet().completed;
    pick(label).onClick();
    assert.equal(context,committed);
    assert.ok(screen().some(node=>node.props["data-result-identity"]===committed.model));
    apply();
    assert.deepEqual(context,{...previous,model,marketSteps,run:undefined});
    assert.equal(dismissed,0);
    assert.equal(sheet().completed,undefined);
    assert.ok(screen().some(node=>node.props["data-simulation-state"]==="loading"));
    assert.ok(!screen().some(node=>node.props["data-result-identity"]));
    assert.ok(buttons().every(button=>button.props.disabled));
    const query=new URL(urls.betaHref("/beta/simulation",context),"https://example.test").searchParams;
    assert.deepEqual(query.getAll("model"),[model]);
    assert.equal(query.has("run"),false);
    committed=context;
    assert.ok(sheet().completed && sheet().completed!==last);
    assert.equal(sheet().buttonLabel,label);
    assert.ok(screen().some(node=>node.props["data-result-identity"]===model));
    draft=undefined;
    assert.equal(pick(label)["aria-pressed"],true);
  }
  apply();
  assert.equal(dismissed,1,"the already-applied choice can close immediately");
  assert.equal(context,committed);
});

async function checkPortfolioVariants(captured) {
  const { inspectSimulationStep } = await import("../src/lib/simulation-point-inspection.ts");
  const { compareSimulationAssets } = await import("../src/lib/cairn-v2/simulation-asset-comparison.ts");
  const axis = captured.preparedPaths.matrix.requestedServiceDates;
  const levels = axis.map((_, i) => ({ usRate: 4 + Math.floor(i / 70) / 4,
    krRate: 3, fx: 1300 + i, inflation: 2.1, production: Math.sin(i/40) }));
  const features = { axis, states: levels.slice(0,-1), current: levels.at(-1), currentDates:Array(5).fill(axis.at(-2)) };
  let reads=0, changed=false, missing=false, allowed=true;
  const [server]=await importWithPorts(["src/lib/cairn-v2/server-simulation.ts"],{
    "@/lib/auth/current-tenant-context":{ resolveCurrentTenantContext: auth.session },
    "@/db/queries/portfolio-analysis-scopes":{ getReadOnlyTenantPortfolioAnalysisScopeContext: async()=>allowed?auth.scopes():{state:"ready",catalog:{scopes:[]},resolution:{state:"denied"}} },
    "@/lib/cairn-v2/display-session":{ displayBindingForScopes:()=> "binding" },
    "@/lib/cairn-v2/simulation-shared-research":{getReadOnlyBetaTenantSimulationResearch:async options=>{
      assert.equal(options.scope,scope);
      return {...captured,verifyAfterStorage: async()=>{ if(changed) throw Error("lab_revision_changed"); }};
    }},
    "@/lib/cairn-v2/server-portfolio-scenarios":{readScenarioFactors:async()=>{reads++;return missing?{...features,current:null}:features;}},
    "@/lib/simulation-execution-availability":{sharedExecutionOwnerEnabled:()=>true},
    "@/lib/server/simulation-path-details":{registerTenantSimulationPath:()=>assert.fail("writes forbidden")},
  });
  const run = (model, overrides={})=>server.getBetaSimulationPage({...args,currency:"KRW",model,...overrides});
  assert.equal((await run("policy",{marketSteps:"90"})).read.scenarioError,"needs_252");
  assert.equal((await run("policy",{currency:"USD"})).read.scenarioError,"needs_krw");
  assert.equal((await run(["adjusted","policy"])).read.state,"invalid");
  allowed=false;
  assert.equal((await run("policy")).read.state,"unauthorized");
  allowed=true;
  const historical=(await run("bootstrap",{run:undefined})).read;
  assert.equal(historical.state,"ready");
  assert.equal(historical.scenario,undefined);
  const markup=checkDisplayedModel(historical,"과거 수익률");
  for (const text of ["평가 1일","공통 수익률 252개","63단계","1,000개 경로",historical.model.execution.source.firstServiceDate,end])
    assert.ok(markup.includes(text),text);
  for (const mode of ["adjusted","policy"]) {
    const {read,selection}=await run(mode,{run:undefined});
    assert.equal(read.state,"ready",read.message);
    assert.equal(read.context.model,mode);
    assert.equal(read.scenario.mode,mode);
    assert.equal(read.model.execution.policy.modelVersion,read.scenario.version);
    assert.notDeepEqual(read.model.execution.terminal,historical.model.execution.terminal);
    assert.notDeepEqual(read.model.execution.bands,historical.model.execution.bands);
    checkDisplayedModel(read,mode==="policy"?"정책금리 연동":"변동성 조정");
    assert.equal(read.scenario.reference.median,captured.execution.terminal.p50ReturnPct);
    assert.equal(read.model.pathDetail,undefined);
    assert.ok(selection.packed.length<600000);
    assert.ok(!JSON.stringify(read).includes(selection.packed));
    const values=read.model.execution.displayPaths.values;
    for (const path of [0,491,999]){
      const line=values.slice(path*64,path*64+64);
      const detail=projectBootstrapSelection(selection.packed,read.readReceipt,path,line);
      assert.equal(detail.modelVersion,read.scenario.version);
      assert.equal(detail.runEvidence.revision,"rev-1");
      const point=inspectSimulationStep(detail,17,130000);
      assert.equal(point.factors.length,mode==="policy"?5:0);
      const [asset]=compareSimulationAssets(await read.assetComparison,detail,17);
      assert.equal(asset.pathCount,1000);
      assert.equal(asset.fxReturnPct===null,mode==="adjusted");
      assert.ok(Math.abs(detail.portfolio[17]-line[17])<0.0001);
      assert.equal(projectBootstrapSelection(selection.packed,read.readReceipt,path,[101,...line.slice(1)]),null);
    }
  }
  assert.equal(reads,1);
  missing=true;
  const blocked=await run("policy");
  assert.equal(blocked.read.scenarioError,"macro");
  assert.equal(blocked.read.model,null);
  assert.equal(blocked.selection,undefined);
  changed=true;
  const stale=await run("adjusted");
  assert.equal(stale.read.model,null);
  assert.equal(stale.selection,undefined);
}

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
    await checkPortfolioVariants(captured);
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
    const selection=packBootstrapSelection(captured.execution,captured.preparedPaths,evidence);
    assert.deepEqual(projectBootstrapSelection(selection,packed.id,0,captured.execution.displayPaths.values.slice(0,127)),detail);
    assert.deepEqual(detail.marketPeriod,{from:dates.at(-253),to:end,steps:252});
    assert.deepEqual(detail.runEvidence,evidence);
    assert.equal(detail.seed,second.model.execution.assumptions.seed);
    assert.equal(detail.modelVersion,second.model.execution.policy.modelVersion);
    assert.equal(detail.draws.length,126);
    assert.ok(detail.draws.every(draw=>draw.from>=detail.marketPeriod.from && draw.to<=end));
    const longer=await service.readBetaSimulation({...args,marketSteps:"504",end},ports);
    const longSelection=packBootstrapSelection(captured.execution,captured.preparedPaths,{...evidence,marketSteps:504,horizon:63});
    const lastPath=projectBootstrapSelection(longSelection,"long",999,captured.execution.displayPaths.values.slice(-64));
    assert.equal(lastPath.marketPeriod.steps,504);
    assert.equal(lastPath.draws.length,63);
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

test("the page transports all 1,000 paths losslessly and keeps exceptional values on the original transport",async()=>{
  const {packSimulationChart,unpackSimulationChart}=await import("../src/lib/cairn-v2/simulation-chart-transfer.ts");
  const values=Array.from({length:127000},(_,i)=>Number((100+12*Math.sin(i/37)).toPrecision(7)));
  const displayPaths={pathCount:1000,horizon:126,values};
  for(const read of [{model:{execution:{displayPaths}}},{economic:{result:{displayPaths}}}]){
    const payload=packSimulationChart(read);
    assert.equal(payload.chart.byteLength,508000);
    assert.ok(payload.chart.byteLength < JSON.stringify(values).length/2);
    assert.deepEqual(unpackSimulationChart(payload.read,payload.chart),read);
    assert.equal(values.length,127000);
  }
  const samplePaths=Array.from({length:12},(_,pathIndex)=>({pathIndex,
    points: Array.from({length:127},(_,stepIndex)=>({stepIndex,indexValue:100+Math.sin(stepIndex+pathIndex)}))
  }));
  const execution={samplePaths,displayPaths};
  for (const read of [{model:{execution}},{economic:{result:execution}}]) {
    const payload=packSimulationChart(read);
    assert.equal(payload.samples.byteLength,12*127*8);
    assert.deepEqual(unpackSimulationChart(payload.read,payload.chart,payload.samples),read);
    assert.throws(()=>unpackSimulationChart(payload.read,payload.chart,payload.samples.slice(1)),/invalid_sample_count/);
  }
  const irregular={model:{execution:{displayPaths,samplePaths:[{pathIndex:2,points:samplePaths[2].points.slice(1)}]}}};
  const fallback=packSimulationChart(irregular);
  assert.equal(fallback.samples,undefined);
  assert.deepEqual(unpackSimulationChart(fallback.read,fallback.chart),irregular);
  for(const value of [0.0000001,-3,10000,1.23456789]){
    const read={model:{execution:{displayPaths:{values:[value]}}}};
    assert.equal(packSimulationChart(read).read,read);
    assert.equal(packSimulationChart(read).chart,undefined);
  }
});

test("home navigation avoids a redundant redirect, preserves invalid/duplicate input and keeps model selection on simulation only",async()=>{
  const [{betaHref},{withHomeContributionDefault,homeSearchWithDefault},{resolveFrontendChoice}]=await importWithPorts([
    "src/lib/cairn-v2/navigation.ts","src/lib/cairn-v2/home-read.ts","src/lib/cairn-v2/frontend-choice.ts"],{});
  const context={mode:"domain",scope:"all",currency:"USD",fixture:"standard",model:"economic"};
  const home=ctx=>new URL(betaHref("/beta",ctx),"https://example.test").searchParams;
  assert.equal(homeSearchWithDefault(home(context)),null);
  const short = new URLSearchParams('mode=domain&scope=all&scope=other&_betaRead=epoch');
  const canonical = homeSearchWithDefault(short);
  assert.equal(short.has('cashAmountKrw'),false);
  assert.deepEqual(canonical.getAll('scope'),['all','other']);
  assert.equal(canonical.get('_betaRead'),'epoch');
  assert.equal(canonical.get('cashAmountKrw'),withHomeContributionDefault({mode:'domain'}).cashAmountKrw);
  for (const params of [{mode:'domain',cashAmountKrw:['','1']},{mode:['domain','domain']},{mode:'sample'}]) {
    assert.equal(withHomeContributionDefault(params),params);
  }
  assert.equal(homeSearchWithDefault(new URLSearchParams('mode=domain&mode=domain')),null);
  assert.equal(homeSearchWithDefault(new URLSearchParams('mode=domain&cashAmountKrw=&cashAmountKrw=abc')),null);
  assert.equal(home(context).get("cashAmountKrw"),"1000000");
  assert.deepEqual(home({...context,cashAmountKrw:["", "broken"]}).getAll("cashAmountKrw"),["","broken"]);
  assert.equal(home(context).has("model"),false);
  const choice=ctx=>resolveFrontendChoice({feature:"simulation",current:"beta",context:ctx,admittedScopeKeys:["all"]});
  const original=new URL(choice({...context,model:"bootstrap"}).originalHref,"https://example.test");
  assert.equal(original.searchParams.get("model"),"bootstrap");
  assert.equal(original.searchParams.get("currency"),"USD");
  assert.equal(choice({...context,marketSteps:"504"}).originalHref,null);
  assert.equal(choice({...context,model:["bootstrap","economic"]}).originalHref,null);
});
