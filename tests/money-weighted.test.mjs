import assert from "node:assert/strict";
import {test} from "node:test";
import {buildPeriodPerformance} from "../src/lib/cairn-v2/period-performance.ts";
import {withRecordedPerformance} from "../src/lib/cairn-v2/recorded-performance.ts";
import {moneyWeighted} from "../src/lib/cairn-v2/money-weighted.ts";

const day = d=>new Date(Date.UTC(2024,0,31+d)).toISOString().slice(0,10);
const krw = n=>({currency:"KRW",amount:String(n)});
const mark = (d,value,quantity=1,accountId="a")=>({
  date:day(d),accountId,source:"varda_daily_snapshot_v1",expectedPositions:quantity?1:0,
  positions:quantity?[{assetId:"stock",currency:"KRW",quantity,marketValueKrw:value}]:[],
});
const leg = (d,quantityDelta,flowKrw,fee=0,tax=0)=>({
  date:day(d),accountId:"a",assetId:"stock",quantityDelta,flowKrw,currency:"KRW",
  charges:{fee:krw(fee),tax:krw(tax)},
});
const pay = (d,n,kind="dividend")=>({accountId:"a",date:day(d),
  event:{type:kind==="fee"?"fee":"dividend",...krw(n),cashTracking:"excluded",at:day(d)+"T08:00:00Z",
    income:{paidOn:day(d),kind,...(kind==="fee"?{separateExpense:true}:{})}}});
function read(observations,trades=[],receipts=[],start=0,accounts=["a"]) {
  const range={start:day(0),end:observations.at(-1).date};
  const base=buildPeriodPerformance(range,{observations,trades,cashFlows:[],accounts:accounts.map(id=>({holdings:true,id}))});
  const evidence={observations,trades,receipts,accounts};
  const series=withRecordedPerformance(base,evidence);
  const old=structuredClone(series);
  const m=moneyWeighted({...range,start:day(start)},series,evidence);
  assert.deepEqual(series,old);
  return m;
}
function near(value,n) { assert.ok(typeof value==="number" && Math.abs(value-n)<1e-7,String(value)+" vs "+n); }

test("MWR calendar policy across Feb 29, annual disclosure and a clipped recovery segment",()=>{
  for(const d of [29,30,364,365,366]) {
    const m=read([mark(0,1e5),mark(d,110000)]);
    assert.equal(m.elapsedDays,d);
    const s=m.standard;
    if(d<30) assert.equal(s.cumulativeReturnPct,null); else near(s.cumulativeReturnPct,10);
    if(d<365) {
      assert.equal(s.annualizedReturnPct,null);
      assert.equal(s.annualizedStatus,"short_period");
    } else near(s.annualizedReturnPct,100*(1.1**(365/d)-1));
  }
  const m=read([mark(0,50000),mark(40,100000,2),mark(405,110000,2)],
    [leg(40,1,50000,200)],[pay(40,5000)],40);
  near(m.withIncomeAndCosts.annualizedReturnPct,10);
  assert.equal(m.elapsedDays,365);
});
test("MWR empty opening, additional buys, partial exit, re-entry and last sale use actual dates",()=>{
  const trades=[leg(10,2,200),leg(20,1,100),leg(30,-1,-100),leg(40,-2,-200),
    leg(80,2,200),leg(80,-1,-100),leg(375,-1,-100)];
  const m=read([mark(0,0,0),mark(40,0,0),mark(80,100),mark(400,0,0)],trades);
  assert.deepEqual([m.startDate,m.endDate,m.elapsedDays],[day(10),day(375),365]);
  near(m.standard.cumulativeReturnPct,0);
  near(m.withIncomeAndCosts.annualizedReturnPct,0);
  const first=read([mark(0,0,0),mark(395,110)],[leg(30,1,100)]);
  near(first.standard.annualizedReturnPct,10);
  const sold=read([mark(0,100),mark(365,0,0)],[leg(365,-1,-110,1,2)]);
  near(sold.withIncomeAndCosts.annualizedReturnPct,7);
  const late=read([mark(0,100),mark(365,0,0)],[leg(29,-1,-110)],[pay(365,1)]);
  assert.equal(late.standard.status,"short_period");
  assert.equal(late.standard.elapsedDays,29);
  assert.equal(late.withIncomeAndCosts.elapsedDays,365);
  const bad=pay(365,1,"fee");delete bad.event.income;
  assert.equal(read([mark(0,100),mark(365,0,0)],[leg(29,-1,-110)],[bad]).elapsedDays,29);
  assert.equal(read([mark(0,10000000),mark(365,1)]).standard.status,"unresolved");
});
test("MWR includes net distribution once on reinvestment and confirmed separate costs only",()=>{
  const marks=[mark(0,10000),mark(365,11000,2)];
  const receipt=pay(365,1000,"distribution");
  receipt.event.income.withholding="100";
  const t=leg(365,1,1000,10,5);
  const m=read(marks,[t],[receipt,pay(365,20,"fee")]);
  near(m.standard.annualizedReturnPct,0);
  near(m.withIncomeAndCosts.annualizedReturnPct,9.65);
  assert.equal(m.quality.missingCosts,false);
  const bad=read(marks,[t],[pay(365,10,"fee")]);
  assert.equal(bad.withIncomeAndCosts.status,"incomplete_history");
  near(bad.standard.annualizedReturnPct,0);
  const usd=pay(365,1);usd.event.currency="USD";
  const missing=read(marks,[t],[usd]);
  assert.equal(missing.withIncomeAndCosts.status,"missing_fx");
  near(missing.standard.annualizedReturnPct,0);
  assert.equal(missing.quality.missingFx,true);
  const estimated=read(marks,[t],[{...usd,fixing:"1300"}]);
  assert.equal(estimated.quality.estimatedFx,true);
  near(estimated.withIncomeAndCosts.annualizedReturnPct,12.85);
  const tax=pay(365,100,"fee");
  assert.equal(read(marks,[t],[receipt,tax]).withIncomeAndCosts.status,"incomplete_history");
  tax.event.income.separatePayment=true;
  near(read(marks,[t],[receipt,tax]).withIncomeAndCosts.annualizedReturnPct,8.85);
});
test("MWR fractional FX principal and actual settlement never double count an embedded fee",()=>{
  const marks=[mark(0,10000),mark(365,24000,"1.25")];
  marks.forEach(m=>{m.positions[0].currency="USD";});
  const t={...leg(365,"0.25",null,30),price:40,currency:"USD",fxRate:1300,closingFx:true};
  t.charges.netSettlementKrw="13030";
  const m=read(marks,[t]);
  near(m.standard.annualizedReturnPct,10);
  near(m.withIncomeAndCosts.annualizedReturnPct,9.7);
  assert.equal(m.quality.actualSettlements,1);
  const unpriced=read(marks,[{...t,charges:undefined,fxRate:null}]);
  assert.equal(unpriced.standard.status,"missing_fx");
  const netOnly=read(marks,[{...t,fxRate:null}]);
  assert.equal(netOnly.standard.status,"missing_fx");
  near(netOnly.withIncomeAndCosts.annualizedReturnPct,9.7);
  assert.equal(read(marks,[{...t,quantityDelta:"0.24",fxRate:null}]).withIncomeAndCosts.status,"incomplete_history");
  const partial=read(marks,[{...t,charges:undefined}]);
  assert.equal(partial.quality.missingCosts,true);
  near(partial.withIncomeAndCosts.annualizedReturnPct,10);
  const settled=referenceFx=>read(marks,[{...t,charges:{netSettlementUsd:"10.10",referenceFx}}]);
  near(settled(1300).withIncomeAndCosts.annualizedReturnPct,8.7);
  near(settled(1400).withIncomeAndCosts.annualizedReturnPct,-1.4);
  assert.equal(settled(undefined).withIncomeAndCosts.status,"missing_fx");
});
test("MWR manual marks, provisional tip, split, missing close, unexplained movement and aggregate accounts",()=>{
  const start=mark(0,100), end=mark(365,100);
  end.positions[0].carriedMark=true;
  end.liveAsOf=day(365)+"T02:00:00Z";
  const incomplete=read([start,end]);
  assert.equal(incomplete.standard.status,"missing_valuation");
  assert.equal(incomplete.quality.missingCosts,null);
  assert.equal(incomplete.quality.actualSettlements,null);
  assert.equal(incomplete.quality.estimatedFx,null);
  const m=read([start,mark(364,100),end]);
  assert.ok(m.quality.carriedMarks && m.quality.estimated && m.quality.provisional);
  near(m.standard.annualizedReturnPct,0);
  const changed=read([start,mark(365,120)]);
  near(changed.standard.annualizedReturnPct,20);
  assert.equal(changed.quality.provisional,false);
  const split=read([start,mark(365,120,2)],[{...leg(365,null,null),splitRatio:{n:"2",d:"1"}}]);
  near(split.standard.annualizedReturnPct,20);
  assert.equal(read([start,mark(365,120,2)]).standard.status,"incomplete_history");
  assert.equal(read([start,{...end,expectedPositions:2}]).standard.status,"missing_valuation");
  assert.equal(read([start,mark(365,120)],[],[],1).standard.status,"missing_valuation");
  const all=read([start,mark(0,200,1,"b"),mark(365,120),mark(365,210,1,"b")],[],
    [{...pay(365,5000),accountId:"foreign"}],0,["a","b"]);
  near(all.withIncomeAndCosts.annualizedReturnPct,10);
  assert.ok(!JSON.stringify(all).includes("stock"));
});
