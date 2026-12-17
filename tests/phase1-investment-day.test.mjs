import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { importUiWithPorts } from "./helpers/import-ui-with-ports.mjs";
import { buildCurrentHoldingMovement } from "../src/lib/current-holding-movement.ts";
import { buildPeriodPerformance } from "../src/lib/cairn-v2/period-performance.ts";
import { projectDashboardMovementEvents } from "../src/lib/portfolio-dashboard-movement-events.ts";

const [{ HomeToday }, { movementEvidenceRows }] = await importUiWithPorts([
  "src/components/cairn-v2/home-today.tsx", "src/lib/cairn-v2/read-contract.ts",
], { "@/components/cairn-v2/home-impact": { impactTypes: ["price", "fx"], impactNames: { price: "가격", fx: "환율" } } });
const date = "2026-07-08", prior = "2026-07-07", quote = date + "T01:00:00Z";
const movementCycle = { snapshotDate: date, liveWindowStartAt: new Date(prior+"T22:00:00Z"), liveWindowEndAt: new Date(date+"T22:00:00Z") };
const account = "brokerage";
const mark = (id, quantity, price, fx = 1) => ({ id, account, assetId:id, ticker:id, name:id, assetName:id, assetType:"etf",
  market:fx === 1 ? "korea" : "us", currency:fx === 1 ? "KRW" : "USD", quantity, currentPrice:price, price, unitPrice:price,
  fxRate:fx, valueKrw:quantity*price*fx, marketValueKrw:quantity*price*fx, priceAsOf:quote, priceFetchedAt:quote, priceStatus:"ok", priceQuoteType:"live" });
const fill = (assetId, before, delta, price, fxRate = 1) => ({ eventDate:date, date, accountId:account, account, eventType:delta>0?"buy":"sell",
  assetId, ticker:assetId, assetName:assetId, currency:fxRate===1?"KRW":"USD", price, fxRate, quantityDelta:delta, amountKrw:delta*price*fxRate,
  beforeValue:{ quantity:before }, afterValue:{ quantity:before+delta }, movementWindowResolved:true, movementEffectiveAt:date+"T00:30:00Z" });
function run(positionRows, holdings, eventRows) {
  const market = buildCurrentHoldingMovement({ holdings, positionRows, eventRows, priceRows:[], baselineDate:date,
    usdKrwRate:holdings.find(h=>h.currency==="USD")?.fxRate ?? 1300, movementCycle });
  const {rows} = movementEvidenceRows({ holdings, todayMovement:{ contributionRows:market.rows, exclusions:market.exclusions } });
  return { ...market, rows };
}
const base = mark("VXUS",10,1000000);
const stable = mark("B",1,100000);
const cases = [
  ["A",[base],[mark("VXUS",11,1000000)],[fill("VXUS",10,1,1000000)],0,1000000,0],
  ["B",[base],[mark("VXUS",11,11020000/11)],[fill("VXUS",10,1,1000000)],20000,1000000,.2],
  ["C",[base],[mark("VXUS",7,1000000)],[fill("VXUS",10,-3,1000000)],0,-3000000,0],
  ["D",[mark("D",2,100,1300)],[mark("D",1,108,1350)],[fill("D",2,-1,110,1320)],31000,-145200,31000/260000*100],
  ["E",[stable],[stable],[fill("E",0,1,100,1400),fill("E",1,-1,101,1410)],2410,-2410,2.41],
  ["F-buy",[],[mark("F",1,103000)],[fill("F",0,1,100000)],3000,100000,null],
  ["F-sell",[mark("F",1,103000)],[],[fill("F",1,-1,105000)],2000,-105000,2000/103000*100],
  ["F-mixed",[],[mark("F",1,141000)],[fill("F",0,2,140000),fill("F",2,-1,142000)],3000,138000,null],
  ["G",[],[mark("G",.12,590,1400)],[fill("G",0,.12,590,1400)],0,99120,null],
  ["I",[mark("I",1,100,1300)],[mark("I",1,100,1400)],[],10000,0,10000/130000*100],
];
const close = (n,expected) => expected===null ? assert.equal(n,null) : assert.ok(Number.isFinite(n)&&Math.abs(n-expected)<1e-7, n+" vs "+expected);
for (const [id, before, after, events, profit, net, pct] of cases) test(id+" home, rows and daily performance", () => {
  const m = run(before,after,events);
  close(m.changeKrw,profit); close(m.returnPct,pct);
  close(m.valuationChangeKrw,profit+net); close(m.quantityChangeKrw,net);
  close(m.rows.reduce((n,r)=>n+r.changeKrw,0),profit);
  assert.ok(m.rows.every(r=>r.name&&r.account===account));
  assert.ok(m.priceChangeKrw!==null && m.fxChangeKrw!==null);
  close(m.priceChangeKrw+m.fxChangeKrw,profit);
  if (id==="I") assert.deepEqual([m.priceChangeKrw,m.fxChangeKrw],[0,10000]);
  const observations = [before,after].map((positions,i)=>({date:i?date:prior, accountId:account, positions,
    source:"manual_daily",expectedPositions:positions.length}));
  const period = buildPeriodPerformance({start:prior,end:date},{accounts:[{id:account,holdings:true}],observations,trades:events,cashFlows:[]});
  close(period.points.at(-1).dailyReturnPct,pct);
});
test("A reviewed and ordinary 07:00 closes show identical profit on desktop and mobile", () => {
  const [,before,after,events]=cases[0], m=run(before,after,events);
  for(const reviewed of [false,true]) for(const mobile of [false,true]) {
    const view={totalKrw:11000000,rows:[],domain:{state:"ready",valueState:"ready",currentHoldingMovement:m,refreshedAt:quote,
      accountHistoryReview:reviewed?{points:[{date,valueKrw:10000000}]}:undefined,moneyBasis:{dashboard:{usdKrwRate:1300}}}};
    const html=renderToStaticMarkup(createElement(HomeToday,{view,currency:"KRW",onMobileDetail:mobile?()=>{}:undefined}));
    assert.doesNotMatch(html,/1,000,000|10\.00%/); assert.match(html,/0\.00%/);
  }
});
test("J only a verified ratio can normalize the opening units",()=>{
  const before=[mark("J",1,100000)],after=[mark("J",2,50000)];
  const splits=[{id:"split",account,accountId:account,assetId:"J",ratio:{n:"2",d:"1"},at:date+"T00:30:00Z"}];
  const events=projectDashboardMovementEvents({splits,positions:before,assets:[],rows:[],serviceDate:date,now:new Date(quote)});
  assert.equal(run(before,after,events).changeKrw,0);
  assert.equal(run(before,after,[]).changeKrw,null);
  const observations = [before,after].map((positions,i)=>({date:i?date:prior, accountId:account, positions,
    source:"manual_daily",expectedPositions:positions.length}));
  const performance = trades => buildPeriodPerformance({start:prior,end:date},
    {accounts:[{id:account,holdings:true}],observations,trades,cashFlows:[]}).points.at(-1).dailyReturnPct;
  assert.equal(performance([{...events[0],accountId:account,date}]),0);
  assert.equal(performance([]),null);
});
test("verified gross and endpoint values cover USD profit without fabricating FX attribution",()=>{
  const opening={...mark("fx",1,100,1300),fxRate:null};
  for(const withTrade of [false,true]){
    const m=run([opening],[mark("fx",withTrade?2:1,100,1410)],withTrade?[fill("fx",1,1,100,1400)]:[]);
    assert.equal(m.changeKrw,withTrade?12000:11000);
    assert.equal(m.priceChangeKrw,null);assert.equal(m.fxChangeKrw,null);
  }
});
test("a subtotal never borrows the whole return",()=>{
  const m=run([base,stable],[base,{...stable,priceStatus:"failed",priceAsOf:null,priceFetchedAt:null}],[]);
  assert.equal(m.changeKrw,0);assert.equal(m.partial,true);assert.equal(m.returnPct,null);
});
