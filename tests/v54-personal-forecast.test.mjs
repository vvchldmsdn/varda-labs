import test from 'node:test';
import assert from 'node:assert/strict';
import {importWithPorts} from './helpers/import-with-ports.mjs';
import {distributions,accountPath,policyLevels,scorePath,summarizePersonalRuns} from '../src/lib/forecast/personal-paths.ts';
import {closeBasis,matchesOpening,frozenPath} from '../src/lib/forecast/close-basis.ts';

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
});
test('no revised opening, FX gap, or unsupported quantity change can produce a held result',()=>{
  const assets=[{quantity:1,valueKrw:100}];
  const mark=price=>({price,fx:1,adjustment:1});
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
