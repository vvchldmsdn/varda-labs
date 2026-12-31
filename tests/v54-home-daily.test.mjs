
import { test } from "node:test";
import assert from "node:assert/strict";
import { dailyRead, dailyWon, sortMovements, contributionPct } from "../src/components/cairn-v2/daily/daily.ts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { importUiWithPorts } from "./helpers/import-ui-with-ports.mjs";
import { compactHomeWon } from "../src/components/cairn-v2/daily/compact-won.ts";
import { plannedTradeFields } from "../src/lib/cairn-v2/contribution-trade-draft.ts";
import { contributionBrief } from "../src/lib/cairn-v2/contribution-brief.ts";
import { normalizeTradeRecordHint, tradeRecordHref } from "../src/lib/trade-record-intent.ts";
import { importWithPorts } from "./helpers/import-with-ports.mjs";

test("배분안 주문 초안은 같은 계좌·종목·거래·통화에만 적용하고 체결가를 만들지 않음",()=>{
  const selection = {accountId:"a",assetId:"b",action:"buy",currency:"USD",unit:"share"};
  const draft = {key:"a:b",rule:"fractional-shares",phase:"immediate",currency:"USD",unit:"share",quantity:"0.12345678",principalMinor:4500};
  assert.deepEqual(plannedTradeFields(draft,selection),{allocationPhase:"immediate",tradeKind:"fractional",quantity:"0.12345678"});
  for(const mismatch of [{accountId:"x"},{assetId:"x"},{action:"sell"},{currency:"KRW"},{unit:"gram"}]){
    assert.equal(plannedTradeFields(draft,{...selection,...mismatch}),null);
  }
  for(const quantity of [null,"0","-1","0.000000001","123456789012345"]){
    assert.equal(plannedTradeFields({...draft,quantity},selection),null);
  }
  assert.deepEqual(plannedTradeFields({...draft,phase:"sale",quantity:1e-8},{...selection,action:"sell"}),
    {allocationPhase:"sale",tradeKind:"fractional",quantity:"0.00000001"});
  assert.deepEqual(plannedTradeFields({...draft,phase:"settlement",rule:"whole",quantity:"2"},selection),
    {allocationPhase:"settlement",quantity:"2"});
  assert.equal(normalizeTradeRecordHint({orderDraft:draft}).orderDraft,undefined);
  assert.equal(tradeRecordHref({orderDraft:draft}),"/portfolio/ledger");
});

test("수량 미확정 금액 주문은 원화 주문액만 복사하고 평가환율로 역산하지 않음",()=>{
  for (const currency of ["USD","KRW"]) {
    const selection = {accountId:"a",assetId:"b",action:"buy",currency,unit:"share"};
    const draft = {key:"a:b",rule:"fractional-amount",phase:"settlement",currency,unit:"share",quantity:null,principalMinor:3200};
    const fields = plannedTradeFields(draft,selection);
    assert.deepEqual(fields,{allocationPhase:"settlement",tradeKind:"fractional",...(currency === "KRW" ? {orderAmountKrw:"3200"} : {})});
  }
});

test("브리핑은 배분안에 명시적으로 연결한 유효 매수만 종목별로 한 번 집계",()=>{
  const quotes=[{key:"x",assetId:"one",currency:"USD"},{key:"y",assetId:"two",currency:"USD"}];
  const comparison={status:"ready",ratio:{amounts:{x:100,y:50}},adjusted:{amounts:{x:110,y:40}}};
  const saved={id:"p",tradeIds:["a","b"],document:{version:"contribution_effect_v1",accountId:"account",
    capturedAt:"2026-07-01T00:00:00Z",quotes,comparison}};
  const trade={accountId:"account",assetId:"one",type:"buy",at:"2026-07-02T00:00:00Z",currency:"USD"};
  const trades = [{...trade,id:"a"},{...trade,id:"b"},{...trade,id:"c",assetId:"two"}];
  const read = (patch={},rows=trades)=>contributionBrief("account",{...saved,...patch},rows);
  assert.deepEqual(read(),{effectId:"p",scope:"account:account",recorded:1,total:2});
  assert.equal(read({tradeIds:[]}).recorded,0);
  assert.equal(read({tradeIds:["a","c"]}).recorded,2);
  assert.equal(read({tradeIds:["missing"]}).recorded,null);
  for (const invalid of [{accountId:"other"},{type:"sell"},{currency:"KRW"},{at:"2026-06-30T00:00:00Z"}]){
    assert.equal(read({tradeIds:["a"]},[{...trades[0],...invalid}]).recorded,null);
  }
  assert.throws(()=>contributionBrief("other",saved,trades));
  comparison.adjusted.amounts.y=0;
  assert.equal(read().total,null);
  assert.equal(read().recorded,1);
});

test("배분안 브리핑은 현재 세션·범위를 확인한 뒤 허용된 계좌만 조회",async()=>{
  const ids=[];
  const scopes=[{key:"account:a",kind:"account",accountId:"a"},{key:"account:b",kind:"account",accountId:"b"},{key:"all",kind:"all"}];
  const [route]=await importWithPorts(["src/app/beta/api/contribution-brief/route.ts"],{
    "@/lib/auth/current-tenant-context":{resolveCurrentTenantContext:async()=>({ok:true,tenantContext:{ownerUserId:"owner"}})},
    "@/lib/cairn-v2/server-access":{requireBetaFixtureAccess:async()=>{}},
    "@/lib/cairn-v2/display-session":{displayBindingForScopes:()=>"binding"},
    "@/db/queries/portfolio-analysis-scopes":{getReadOnlyTenantPortfolioAnalysisScopeContext:async({scope})=>({
      state:"ready",catalog:{scopes},resolution:{state:"resolved",scope:scopes.find(row=>row.key===scope)??scopes[2]},
    })},
    "@/db/queries/contribution-brief":{readContributionBrief:async(tenant,accounts)=>{ids.push([tenant.ownerUserId,accounts]);return null;}},
  });
  const get=(query,binding="binding")=>route.GET(new Request("https://example.test/beta/api/contribution-brief?"+query,{headers:{"X-Cairn-Display-Binding":binding}}));
  for(const [query,binding,status] of [["scope=account:a&scope=account:b","binding",400],["scope=account:other","binding",403],["scope=all","stale",409],["scope=portfolio:g","binding",400]]){
    assert.equal((await get(query,binding)).status,status);
    assert.equal(ids.length,0);
  }
  const ok=await get("scope=account:b");
  assert.equal(ok.status,200);
  assert.match(ok.headers.get("Cache-Control"),/no-store/);
  assert.deepEqual(await ok.json(),{latest:null});
  await get("scope=all");
  assert.deepEqual(ids,[["owner",["b"]],["owner",["a","b"]]]);
});

test("home display only shortens whole won, preserving direction, unknowns and the original unit", () => {
  for (const [input, expected] of [
    ["0", null], ["—", null], ["9,999", null], ["10,000", "1만"],
    ["-12,345", "-1.2만"], ["+124,800", "+12만"], ["33,482,910", "3,348만"],
    ["100,000,000", "1억"], ["1,234,567,890,000", "1.23조"],
    ["9007199254740992", null], ["14,567.89", null],
  ]) assert.equal(compactHomeWon(input, "원"), expected);
  assert.equal(compactHomeWon("34,000", "USD"), null);
});

const domain = {state:"ready",snapshotDate:"2026-10-02"};
const holding = {key:"a",ticker:"ABC",currency:"USD",accountLabel:"증권",identityStatus:"matched",
  priceChangeKrw:50,fxChangeKrw:-20,changeKrw:30,tradeFlowKrw:1300};
const market = {basis:"execution_adjusted_price_fx",rows:[holding],includedCount:1,excludedCount:0,partial:false,
  priceChangeKrw:50,fxChangeKrw:-20,quantityChangeKrw:1300,exclusions:[]};
const evaluate = (patch={}, extra={})=>dailyRead(domain,{market:{...market,...patch},scope:"full",changeKrw:30,...extra});

test("거래 원금을 손익에 합치지 않음",()=>{
  const read=evaluate();
  assert.equal(read.changeKrw,30);
  assert.equal(read.quantityChangeKrw,1300);
  assert.equal(read.rows[0].changeKrw,30);
});
test("가격·환율 누락은 0으로 변환하지 않음",()=>{
  const read=evaluate({priceChangeKrw:null,fxChangeKrw:null,rows:[{...holding,priceChangeKrw:0,fxChangeKrw:null}]});
  assert.equal(read.priceChangeKrw,null);
  assert.equal(read.fxChangeKrw,null);
  assert.equal(read.rows[0].fxChangeKrw,null);
  assert.equal(dailyWon(read.rows[0].priceChangeKrw),"0원");
  assert.equal(dailyWon(null),"미확인");
  assert.equal(dailyWon(NaN),"미확인");
});
test("동일 티커의 서로 다른 계좌를 분리하고 미연결 식별자를 숨김",()=>{
  const read=evaluate({rows:[holding,{...holding,key:"b",accountLabel:"연금",changeKrw:-80},{...holding,key:"c",identityStatus:"unmatched"}]});
  assert.equal(read.rows.length,3);
  assert.equal(read.largest.account,"연금");
  assert.equal(read.rows[2].name,"종목 확인 전");
});
test("부분 자료와 체결 환율 추정을 동시에 유지",()=>{
  const x=evaluate({estimatedFx:true,excludedCount:1,exclusions:[{subject:"aggregate"},{subject:"holding",ticker:"DEF",reason:"missing_current_fx"}]},{scope:"partial"});
  assert.equal(x.exclusions.length,1);
  assert.ok(x.estimated&&x.partial);
  assert.match(x.title,/소계.*추정/);
});
test("전체 손익 미확인 시 행의 합으로 복원하지 않음",()=>{
  const x=evaluate({},{scope:"unavailable",changeKrw:null});
  assert.equal(x.changeKrw,null);
  assert.equal(x.priceChangeKrw,null);
  assert.equal(x.rows[0].changeKrw,30);
});
test("원장 미확인 비교는 고정 수량으로 명시",()=>{
  const x=evaluate({basis:"current_quantity_price_fx"});
  assert.equal(x.verified,false);
  assert.equal(x.quantityChangeKrw,null);
});
test("확인가를 유지한 평가와 비교 종목 소계는 구분하고 국내 종목명을 일관되게 표시",()=>{
  const quoted = {...holding, market:"korea", ticker:"069500", name:"KODEX 200"};
  const patch = {partial:true, excludedCount:1, rows:[quoted], exclusions:[{subject:"holding",assetName:"금현물",reason:"missing_quoted_instrument"}]};
  const carried = evaluate(patch,{scope:"estimated"});
  assert.equal(carried.title,"오늘 투자손익 · 추정");
  assert.equal(carried.partial,false);
  assert.equal(carried.rows[0].name,"KODEX 200");
  assert.deepEqual(carried.exclusions,[]);
  const partial = evaluate({...patch,basis:"current_quantity_price_fx"},{scope:"partial"});
  assert.equal(partial.title,"현재 수량 기준 변동 소계");
  assert.equal(partial.exclusions[0].asset,"금현물");
});
test("권한·로딩·데이터 미연결 상태에서 표를 만들지 않음",()=>{
  for(const state of ["loading","unauthorized","unavailable"]) assert.equal(dailyRead({state},{market,scope:"full",changeKrw:30}),null);
  assert.equal(dailyRead({state:"empty"},{market:{...market,includedCount:0,rows:[]},scope:"unavailable",changeKrw:null}),null);
  assert.equal(dailyRead(undefined,null),null);
});

test("전량 매도 후 현재 보유가 없어도 원장에 근거한 비교가 남음",()=>{
  const read=dailyRead({state:"empty"},{market:{...market,rows:[{...holding,currentValueKrw:0}]},scope:"full",changeKrw:30});
  assert.equal(read.changeKrw,30);
  assert.equal(read.rows[0].currentValueKrw,0);
});

test("손실 순기여는 반대 부호와 100% 초과를 보존하고 상쇄되면 생략",()=>{
  assert.equal(contributionPct(30,-20),-150);
  assert.equal(contributionPct(-50,-20),250);
  assert.equal(contributionPct(30,0),null);
  assert.equal(contributionPct(null,-20),null);
});

test("영향 순서에서 결측은 항상 마지막이고 원본 순서는 유지",()=>{
  const rows=evaluate({rows:[holding,{...holding,key:"b",changeKrw:-90,fxChangeKrw:null},{...holding,key:"c",fxChangeKrw:0}]}).rows;
  assert.deepEqual(sortMovements(rows,"impact","ko").map(r=>r.key),["b","a","c"]);
  assert.deepEqual(sortMovements(rows,"fx","ko").map(r=>r.key),["a","c","b"]);
  assert.deepEqual(sortMovements(rows,"falling","ko").map(r=>r.key),["b","a","c"]);
  assert.deepEqual(rows.map(r=>r.key),["a","b","c"]);
});

const locale = {"@/components/i18n/locale-provider":{useI18n:()=>({t:ko=>ko,locale:"ko"})}};
test("두 홈 화면의 네 동작은 같은 순서와 포커스 복귀 대상을 전달",async()=>{
  const [{HomeActions}]=await importUiWithPorts(["src/components/cairn-v2/daily/HomeActions.tsx"],locale);
  for(const historyVisible of [false,true]){
    const trigger={}, calls=[];
    const actions=HomeActions({historyVisible,onAction:(id,source)=>calls.push([id,source])});
    const buttons=actions.props.children;
    assert.equal(buttons.length,4);
    assert.deepEqual(buttons.map(b=>b.props.children[1].props.children),["오늘 변동","브리핑",historyVisible?"자산 요약":"자산 추이","추가 투자"]);
    for(const button of buttons) button.props.onClick({currentTarget:trigger});
    assert.deepEqual(calls,["today","brief","trend","contribution"].map(id=>[id,trigger]));
  }
});

test("브리핑과 종목별 상세에 같은 손익을 표시하고 권한 차단 시 민감한 행을 제거",async()=>{
  const [{DailyMovement}]=await importUiWithPorts(["src/components/cairn-v2/daily/DailyMovement.tsx"],locale);
  const view={rows:[],history:[],scopeLabel:"테스트",domain:{...domain,currentHoldingMovement:{...market,changeKrw:30}}};
  const render=briefing=>renderToStaticMarkup(createElement(DailyMovement,{view,currency:"KRW",briefing}));
  for(const mode of [true,false]){
    const html=render(mode);
    assert.match(html,/ABC/);
    assert.match(html,/\+30원/);
    assert.match(html,/\+50원/);
    assert.match(html,/-20원/);
  }
  view.domain.state="unauthorized";
  for(const mode of [true,false])assert.doesNotMatch(render(mode),/ABC|\+30원/);
});
