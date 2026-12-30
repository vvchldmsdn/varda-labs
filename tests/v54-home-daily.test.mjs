
import { test } from "node:test";
import assert from "node:assert/strict";
import { dailyRead, dailyWon, sortMovements, contributionPct } from "../src/components/cairn-v2/daily/daily.ts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { importUiWithPorts } from "./helpers/import-ui-with-ports.mjs";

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
