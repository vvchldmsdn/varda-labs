import test from 'node:test';
import {registerHooks} from 'node:module';
import {shiftRiskDate} from '../src/lib/portfolio-risk-calendar.ts';
import assert from 'node:assert/strict';
import {importWithPorts} from './helpers/import-with-ports.mjs';
import {distributions,accountPath,policyLevels,scorePath,summarizePersonalRuns} from '../src/lib/forecast/personal-paths.ts';
import {adjustedReplayPath,closeBasis,matchesOpening,frozenPath} from '../src/lib/forecast/close-basis.ts';
import {simulationExpectedServiceDates} from '../src/lib/shared-domain/simulation-market-calendar.ts';

test('personal origin with stored gold requires reconciled totals, repricing is preview-only and gaps stay gaps',async t=>{
  // The service imports its query client lazily, after importWithPorts has released its hooks.
  const hook=registerHooks({resolve(name,context,next){
    if(name==="@/db/client" && context.parentURL?.includes("/forecast/server-personal.ts?test-ports="))
      return {url:"data:text/javascript,export const sqlClient={}",shortCircuit:true};
    return next(name,context);
  }});
  t.after(()=>hook.deregister());
  const origin="2025-01-03",stamp={snapshotDate:origin,account:"brokerage",source:"approved"};
  const point={date:origin,valueKrw:1250,missing:0,components:[{estimated:false,exclusions:[]}]};
  const evidence={engineAccount:"brokerage",personalHistory:{points:[point]},snapshotRows:[{...stamp,totalMarketValue:1250}],
    anchorPositionRows:[
      {...stamp,assetType:"commodity",market:"korea",currency:"KRW",ticker:null,assetName:"금현물",quantity:1,marketValueKrw:250},
      {...stamp,assetType:"etf",market:"us",currency:"USD",ticker:"VOO",assetName:"A",quantity:2,marketValueKrw:1000},
    ]};
  let fx=100,invalidSubset=false,missingOutcome=false,reads=0,conflict=false;
  const saved=[];
  let original,changeFactor=false;
  const [{personalReport}]=await importWithPorts(["src/lib/forecast/server-personal.ts"],{
    "@/db/queries/portfolio-target-policy":{createInitialPortfolioTargetReadPorts:()=>assert.fail(),getReadOnlyTenantPortfolioTargetPolicyModel:()=>assert.fail()},
    "@/db/queries/personal-forecasts":{archiveRows:async(_owner,_scope,id)=>id&&id===original?.run.id?[{original,issued_at:origin}]:[],
      storeForecast:async (_owner,_scope,source)=>{original=source;saved.push(source.run.id);return true;}},
    "@/db/queries/investment-lab":{readResearchRevision:async()=>1},
    "@/db/queries/investment-lab-scope-evidence":{getReadOnlyTenantInvestmentLabAnalysisScopeEvidence:async()=>evidence},
    "@/lib/forecast/enabled":{forecastEnabled:()=>true},
    "./state-input":{STATE_POLICY:{lagDays:[1],maxAge:[7]},readStateHistory:async()=>Array.from({length:400},(_,i)=>({
      date:shiftRiskDate(origin,-i),series:"us_fed_target_midpoint",value:4
    }))},
    "@/db/queries/tenant-simulation-history":{
      getLatestCommonTenantRawServiceDate:()=>assert.fail(),
      getReadOnlyTenantRawHistory:async({selection:{instruments},endServiceDate,returnStepCount,onCloses})=>{
        reads++;
        const dates=simulationExpectedServiceDates(["us"],"2024-01-01",endServiceDate).slice(-returnStepCount-1);
        const mark=date=>({status:"ready",sourcePriceDate:date,sourceFxDate:date});
        const price=d=>d>origin?"6":"5";
        const listed=instruments.filter(r=>r.ticker==="VOO");
        const ready={status:"ready",requestedServiceDates:dates,matrix:{status:"ready",instruments:listed,blockers:[],exclusions:[],
          policy:{priceField:"adjusted_close_price_only"},matrix:dates.slice(1).map((serviceDate,i)=>({
            serviceDate,previousServiceDate:dates[i],cells:[{instrumentKey:"us|USD|VOO",previous:mark(dates[i]),current:mark(serviceDate),
              value:Number(price(serviceDate))/Number(price(dates[i]))-1}]}))}};
        onCloses({prices:dates.map(d=>({...listed[0],priceDate:d,closePrice:price(d),adjustedClosePrice:changeFactor&&d>origin?"5":price(d)})),
          fx:fx?dates.map(rateDate=>({rateDate,usdKrw:String(fx)})):[],
          revalidate:subset=>{
            assert.deepEqual(subset.instruments.map(r=>[r.ticker,r.weightBps]),[["VOO",10000]]);
            return invalidSubset?{...ready,status:"incomplete"}:ready;
          }});
        if(instruments.length>1){
          assert.equal(endServiceDate,origin);
          return {status:"incomplete",scopeAdmission:{status:"ready"},requestedServiceDates:dates,
            instruments:instruments.map(r=>({...r,admissionStatus:r.ticker==="VOO"?"ready":"price_history_incomplete",
              provenance:{status:"complete",issues:conflict&&r.ticker==="XYZ"?["conflicting_provider_binding"]:[]}})),
            matrix:{...ready.matrix,status:"incomplete",instruments}};
        }
        return missingOutcome && endServiceDate>origin?{status:"blocked"}:ready;
      },
    },
  });
  const request={scope:{key:"all"},tenantContext:{ownerUserId:"owner"},horizon:63,lookback:90,id:null,save:false};
  const run=future=>personalReport({...request,future,serviceDate:future?origin:"2025-06-01"});
  const [forecast]=(await run(true)).runs;
  assert.equal(forecast.capital,1000);
  assert.equal(forecast.coverage.includedRatio,.8);
  assert.equal(forecast.repriced,false);
  const save=id=>personalReport({...request,future:true,serviceDate:origin,save:true,id});
  assert.equal((await run(true)).issue,undefined);
  await save(forecast.id);
  for(const field of ["estimated","exclusions"]) {
    const old=point.components[0][field];
    point.components[0][field]=field==="estimated"?true:["excluded"];
    const blocked=await run(true);
    assert.equal(blocked.issue,"preview");
    await assert.rejects(save(blocked.runs[0].id),/forecast_changed/);
    point.components[0][field]=old;
  }
  const [past]=(await run(false)).runs;
  assert.equal(past.frozen.at(-1),1.2);
  assert.equal(past.adjusted,null);
  changeFactor=true;
  const index=(await run(false)).runs[0];
  assert.equal(index.adjustedReplay,true);
  assert.equal(index.frozen.at(-1),1);
  assert.equal(index.adjusted,null);
  assert.equal(summarizePersonalRuns([index]),null);
  const archive=await personalReport({...request,serviceDate:"2025-06-01",future:true,id:forecast.id});
  assert.equal(archive.issue,"outcome");
  assert.equal(archive.runs[0].frozen,null);
  assert.equal(archive.runs[0].adjustedReplay,undefined);
  changeFactor=false;
  point.valueKrw=1500;
  point.components[0].fountValueKrw=250;
  assert.equal((await run(true)).issue,"anchor");
  evidence.fountAdjustment={status:"applied"};
  const mixed=await run(true);
  assert.equal(mixed.issue,"preview");
  assert.equal(mixed.runs[0].coverage.includedRatio,2/3);
  assert.deepEqual(mixed.runs[0].coverage.exclusions,["FOUNT"]);
  delete point.components[0].fountValueKrw;
  point.valueKrw=1250;
  fx=120;
  const preview=await run(true);
  assert.equal(preview.issue,"preview");
  assert.equal(preview.runs[0].capital,1200);
  assert.equal(preview.runs[0].repriced,true);
  await assert.rejects(personalReport({...request,future:true,serviceDate:origin,save:true,id:preview.runs[0].id}),/forecast_changed/);
  assert.deepEqual(saved,[forecast.id]);
  fx=null;
  assert.equal((await run(true)).issue,"market");
  point.valueKrw=1000;
  assert.equal((await run(true)).issue,"anchor");
  fx=100;
  point.valueKrw=evidence.snapshotRows[0].totalMarketValue=2000;
  evidence.anchorPositionRows.push({...evidence.anchorPositionRows[1],ticker:"XYZ",assetName:"B",marketValueKrw:750});
  assert.equal((await run(true)).issue,"market");
  reads=0;
  const [partial]=(await run(false)).runs;
  assert.equal(reads,2);
  assert.equal(partial.coverage.includedRatio,.5);
  assert.equal(partial.adjustedReplay,true);
  assert.deepEqual(partial.coverage.missingHistory,["XYZ"]);
  assert.equal(partial.frozen.at(-1),1.2);
  assert.equal(partial.adjusted,null);
  assert.equal(summarizePersonalRuns([partial]),null);
  missingOutcome=true;
  const skipped=await run(false);
  assert.equal(skipped.skippedWindows,1);
  assert.equal(skipped.issue,"outcome");
  assert.deepEqual(skipped.runs,[]);
  conflict=true;
  assert.equal((await run(false)).issue,"market");
  conflict=false;
  invalidSubset=true;
  assert.equal((await run(false)).issue,"market");
  assert.deepEqual(saved,[forecast.id]);
});

test("adjusted replay keeps opening weights and dated FX separate from actual held quantities",()=>{
  const assets=[{valueKrw:200,quantity:1},{valueKrw:100,quantity:1}];
  const start=[{price:2,fx:100,adjustment:.5},{price:100,fx:1,adjustment:1}];
  const end=[{price:1,fx:110,adjustment:1},{price:90,fx:1,adjustment:1}];
  const rows=[start,[start[0],end[1]],end];
  assert.equal(frozenPath(assets,rows,start,300),null);
  assert.deepEqual(adjustedReplayPath(assets,rows,start,300),[1,290/300,310/300]);
  assert.equal(adjustedReplayPath(assets,rows,[{...start[0],adjustment:.4},start[1]],300),null);
  assert.equal(adjustedReplayPath(assets,[start,[{...end[0],fx:0},end[1]]],start,300),null);
});

test('replay holds the joint row and never trains on future returns',()=>{
  for(const n of [90,252,504]){
    const dates=Array.from({length:n+1},(_,i)=>new Date(Date.UTC(2024,0,1+i)).toISOString().slice(0,10));
    const data={dates,prices:dates.map(()=>[1,1])};
    for(const h of [63,126,252]){
      const x=distributions(data,dates.at(-1),n,h,[.4,.6],dates.map(()=>3));
      assert.equal(x.model.bands.length,h+1);
      assert.deepEqual(x.baseline,x.model);
      assert.deepEqual(scorePath(x.model,Array(h+1).fill(1)),{error:0,width:0,hit:1,drawdown:0});
    }
    assert.throws(()=>distributions(data,dates.at(-2),n,63,[.4,.6],null));
  }
});
test('two-phase comparison never admits saved or overlapping forecasts into the replay score',()=>{
  const source={model:{drawdown:0,bands:[{lo:1,mid:1,hi:1},{lo:1,mid:1.05,hi:1.1}]},rate:3,origin:"2026-01-01",dates:["2026-01-01","2026-01-02"],frozen:[1,1.1],adjusted:[1,.1]};
  source.baseline=source.model;
  const [scores]=summarizePersonalRuns([source,{...source,issued:"2026-01-01"}]);
  assert.equal(scores.count,1);assert.equal(scores.hits,1);assert.ok(Math.abs(scores.error-5)<1e-8);
  assert.throws(()=>summarizePersonalRuns([source,source]));
  for(const flags of [{repriced:true},{coverage:{estimated:true,exclusions:[]}},{coverage:{estimated:false,exclusions:["excluded"]}}])
    assert.equal(summarizePersonalRuns([{...source,...flags}]),null);
});
test('no revised opening, FX gap, or unsupported quantity change can produce a held result',()=>{
  const assets=[{quantity:1,valueKrw:100}];
  const mark=price=>({price,fx:1,adjustment:1});
  const before=[{...mark(105),adjustment:100/105}];
  assert.equal(frozenPath([{quantity:20,valueKrw:2100}],[before,[mark(100)]],before,2100),null);
  const basis=[mark(100)];
  assert.ok(matchesOpening(assets,basis));
  assert.deepEqual(frozenPath(assets,[basis,[mark(121)]],basis,100),[1,1.21]);
  assert.equal(frozenPath(assets,[[mark(110)],[mark(121)]],basis,100),null);
  assert.equal(frozenPath(assets,[basis,[{...mark(50),adjustment:2}]],basis,100),null);
  const input={prices:[{market:'us',ticker:'T',currency:'USD',priceDate:'2026-01-02',closePrice:'10',adjustedClosePrice:'10'}],fx:[]};
  const point={status:'ready',sourcePriceDate:'2026-01-02',sourceFxDate:'2026-01-02'};
  const matrix=[{cells:[{instrumentKey:'us|USD|T',previous:point,current:point}]}];
  assert.equal(closeBasis(input,matrix,['us|USD|T']),null);
  input.fx.push({rateDate:'2026-01-02',usdKrw:'1400'});
  assert.equal(closeBasis(input,matrix,['us|USD|T'])[0][0].fx,1400);
});
test('date-specific publication cutoff, continuous cash-excluded returns and missing day',()=>{
  const rate={date:'2026-01-01',series:'us_fed_target_midpoint',value:3};
  assert.equal(policyLevels([rate],['2026-01-03'],2,12),null);
  assert.deepEqual(policyLevels([rate],['2026-01-04'],2,12),[3]);
  assert.equal(policyLevels([{...rate,published:'2026-01-04'}],['2026-01-04'],2,12),null);
  const dates=['2026-01-01','2026-01-02','2026-01-03'];
  const points=dates.map(date=>({date,components:[{segment:'a',dailyReturnPct:10,exclusions:[],basis:"invested_assets_excluding_cash"}]}));
  assert.ok(Math.abs(accountPath({points},dates)[2]-1.21)<1e-10);
  assert.equal(accountPath({points:points.slice(1)},dates),null);
  points[1].components[0].estimated=true;
  assert.equal(accountPath({points},dates),null);
});
test('private forecast endpoint accepts only same-origin, empty, bound saves and independently acknowledges the receipt',async()=>{
  const id="a".repeat(64),binding="b".repeat(64),calls=[];
  const [{GET,POST}]=await importWithPorts(["src/app/beta/api/personal-forecast/route.ts"],{
    "@/lib/cairn-v2/server-access":{requireBetaFixtureAccess:async()=>{}},
    "@/lib/auth/current-tenant-context":{resolveCurrentTenantContext:async()=>({ok:true,tenantContext:{ownerUserId:'owner'}})},
    "@/db/queries/portfolio-analysis-scopes":{getReadOnlyTenantPortfolioAnalysisScopeContext:async()=>({state:'ready',catalog:{},resolution:{state:'resolved',scope:{key:'all'}}})},
    "@/lib/cairn-v2/home-simulation-read":{SIMULATION_BINDING_HEADER:"X-Cairn-Display-Binding"},
    "@/lib/cairn-v2/display-session":{displayBindingForScopes:()=>binding},
    "@/lib/snapshots/market-calendar":{resolveSnapshotCycle:()=>({snapshotDate:"2026-01-01"})},
    "@/lib/forecast/server-personal":{personalReport:async a=>{calls.push(a);return {saved:[],archive:false,receipt:a.id};}}
  });
  const send=(method,body,extra="",headers={})=>(method==='POST'?POST:GET)(new Request('https://example.invalid/?scope=all&lookback=252&horizon=252&mode=future'+extra,{method,body,headers:{origin:'https://example.invalid',"X-Cairn-Forecast":id,"X-Cairn-Display-Binding":binding,...headers}}));
  assert.equal((await send('POST','1')).status,403);
  assert.equal((await send('POST','', '',{origin:'https://other.invalid'})).status,403);
  assert.equal((await send('GET',undefined,'&scope=a')).status,400);
  assert.equal((await send('GET',undefined,'',{"X-Cairn-Display-Binding":id})).status,409);
  assert.equal(calls.length,0);
  assert.equal((await send('POST','')).status,200);
  assert.equal(calls[0].tenantContext.ownerUserId,'owner');
  assert.equal(calls[0].save,true);
  assert.equal((await send('GET')).headers.get('Cache-Control'),'private, no-store');
  assert.equal(calls[1].save,false);
});
