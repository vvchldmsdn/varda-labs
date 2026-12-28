import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { importUiWithPorts } from "./helpers/import-ui-with-ports.mjs";
import {
  buildContributionOrderBasis, buildContributionOrderOptions, defaultContributionOrderSettings, defaultContributionOrderRule,
  projectContributionOrderPlan, validContributionOrderRule, validContributionWalletAmount, withFractionalOrders,
} from "../src/lib/cairn-v2/contribution-order-plan.ts";
import { calculateExplainableAdditionalContribution } from "../src/lib/additional-contribution-policy-engine.ts";
import { buildContributionOrderResult } from "../src/lib/cairn-v2/contribution-order-result.ts";
import { decodeFractionalPreferences, encodeFractionalPreferences } from "../src/lib/cairn-v2/contribution-order-preferences.ts";

const allocation = (ticker, allocationKrw, extra = {}) => ({
  allocationKey: ticker, ticker, name: ticker, accountCode: "account", accountName:"Synthetic account", market: "korea", assetType: "etf",
  currency: "KRW", allocationKrw, baseNeedKrw: allocationKrw * 2, trimAmountKrw: 0, ...extra,
});
const observedAt = "2026-11-30T01:00:00.000Z";
const holding = (row, currentPrice, quantity = 1) => ({...row, account:row.accountCode, currentPrice, quantity});
function scenario(rows, holdingRows, options = {}, usdKrwRate = 1500) {
  return buildContributionOrderBasis({cashAmountKrw:1_000_000,totalAllocatedKrw:rows.reduce((sum,row) => sum + row.allocationKrw,0), rows, ...options},
    {structure:{holdingRows,usdKrwRate,usdKrwObservedAt:observedAt}});
}

test("A requires a same-account feasible order and may convert its sale currency", () => {
  const exit = allocation("EXIT",0,{trimAmountKrw:100,requestedTrimKrw:100,trimReason:"eligible_zero_target_exit",saleBucket:"A",targetWeightPct:0});
  for (const [price,account,currency,allowed] of [[25,"account","KRW",true],[30,"account","KRW",true],
    [25,"elsewhere","KRW",false],[0.01,"account","USD",true]]) {
    const buy = allocation("BUY",100,{priorityBuyKrw:100,accountCode:account,currency});
    const basis = scenario([exit,buy],[holding(exit,100,1),holding(buy,price,0)],{cashAmountKrw:0,priorityProceedsKrw:100});
    const projected = projectContributionOrderPlan(basis,defaultContributionOrderSettings);
    assert.equal(projected.sales.length, allowed ? 1 : 0);
    assert.equal(projected.result.principalKrw,0);
    assert.equal(basis.budgetKrw,0);
    if (price === 30) {
      assert.equal(projected.conditionalBuys[0].quantity,"3");
      assert.equal(projected.reinvestmentRemainders[0].minor,10);
    }
  }
});
test("a profitable B exit can sell every unit without a feasible reinvestment or upfront buying power", () => {
  const policyRow = {
    assetType: "stock", maRuleEnabled:false, maAssetClass:"other", metadata:null,
    ma120Evidence:{status:"unavailable",distanceFromMaPct:null},
  };
  const policy = {
    cashAmountKrw:0, minimumExecutionRatioPct:80, trimDriftThresholdPct:12,
    rows:[
      {...policyRow, allocationKey:"EXIT", currentValueKrw:100, costBasisKrw:80, targetWeightBps:0, buyable:true},
      {...policyRow, allocationKey:"LOCK", currentValueKrw:200, costBasisKrw:null, targetWeightBps:10000, buyable:false},
    ],
  };
  const preview = calculateExplainableAdditionalContribution(policy);
  assert.equal(preview.status,"ready");
  const rows = preview.rows.map(row => allocation(row.allocationKey,row.allocationKrw,{...row,targetWeightPct:row.targetWeightBps/100}));
  const basis = scenario(rows, rows.map(row=>holding(row,50,row.allocationKey==="EXIT"?2:4)), {
    ...preview, rows, executionPolicy:policy,
  });
  const projected = projectContributionOrderPlan(basis,defaultContributionOrderSettings);
  assert.equal(projected.status,"ready");
  assert.equal(projected.sales.length,1);
  assert.equal(projected.sales[0].quantity,2);
  assert.equal(projected.sales[0].principalKrw,100);
  assert.equal(projected.orderBudgetKrw,0);
  assert.deepEqual(projected.conditionalBuys,[]);
});

test("a zero-cash plan needs a buyer quote to distinguish unknown quantities from an unaffordable lot", () => {
  const exit = allocation("EXIT",0,{trimAmountKrw:100,requestedTrimKrw:100,saleBucket:"A",targetWeightPct:0});
  const buy = allocation("BUY",100,{priorityBuyKrw:100});
  const strategy = {rows:[exit,buy],cashAmountKrw:0,priorityProceedsKrw:100,totalAllocatedKrw:100};
  const display = (preview, quotes) => {
    const basis = scenario(preview.rows,quotes,preview);
    const projection = projectContributionOrderPlan(basis,defaultContributionOrderSettings);
    return buildContributionOrderResult(preview,basis,projection,false);
  };
  for (const quotes of [[],[holding(exit,100)]]) {
    const missing = display(strategy,quotes);
    assert.equal(missing.plannedPrincipalKrw,null);
    assert.equal(missing.rows.find(item => item.row === buy).issue,"quote_unavailable");
    assert.equal(missing.deferredSales[0].remainingKrw,100);
  }
  const unaffordable = display(strategy,[holding(exit,100),holding(buy,300)]);
  assert.equal(unaffordable.plannedPrincipalKrw,0);
  assert.equal(unaffordable.rows.find(item => item.row === buy).issue,"no_sized_buy");
  assert.equal(unaffordable.deferredSales[0].remainingKrw,100);
  assert.equal(display({rows:[],cashAmountKrw:0,totalAllocatedKrw:0},[]).plannedPrincipalKrw,0);
});
test("keeps USD residuals in cents and returns the conditional prices in KRW", () => {
  const exit = allocation("EXIT",0,{currency:"USD",trimAmountKrw:1500,requestedTrimKrw:1500,saleBucket:"A",targetWeightPct:0});
  const buy = allocation("BUY",1500,{currency:"USD",priorityBuyKrw:1500,baseNeedKrw:1500});
  const basis = scenario([exit,buy],[holding(exit,1),holding(buy,.33,0)],{cashAmountKrw:0,priorityProceedsKrw:1500});
  const plan=projectContributionOrderPlan(basis,defaultContributionOrderSettings);
  const [order]=plan.conditionalBuys;
  assert.deepEqual([order.quantity,order.principalMinor,order.principalKrw,order.currency],["3",99,1485,"USD"]);
  assert.equal(plan.reinvestmentRemainders[0].minor,1);
});

test("A chooses the highest investable whole-lot combination within each target gap", () => {
  for (const net of [87, 100, 119, 121]) {
    const exit = allocation("EXIT",0,{trimAmountKrw:net,requestedTrimKrw:net,trimReason:"eligible_zero_target_exit",saleBucket:"A",targetWeightPct:0});
    const a = allocation("A",net-10,{priorityBuyKrw:net-10,baseNeedKrw:net});
    const b = allocation("B",10,{priorityBuyKrw:10,baseNeedKrw:80});
    const basis = scenario([exit,a,b],[holding(exit,net),holding(a,31,0),holding(b,20,0)],{cashAmountKrw:0, priorityProceedsKrw:net});
    const plan = projectContributionOrderPlan(basis,defaultContributionOrderSettings);
    let highest = 0;
    for (let i=0; i*31<=net; i++) for (let j=0; j*20<=80; j++) {
      const amount = i*31+j*20;
      if (amount<=net) highest = Math.max(highest,amount);
    }
    assert.equal(plan.conditionalBuys.reduce((sum,row)=>sum+row.principalMinor,0), highest);
    assert.equal(plan.reinvestmentRemainders[0].minor,net-highest);
    assert.equal(plan.reservedKrw,0);
    assert.equal(plan.result.principalKrw,0);
  }
});

test("the primary basket sizes all four KRW and USD positions from the full sale amount", () => {
  const budget = 1_089_200;
  const sell = allocation("EXIT",0,{trimAmountKrw:budget, requestedTrimKrw:budget, saleBucket:"A",targetWeightPct:0});
  const rows = [
    ["KODEX",566947,730000,79625,"KRW"],["DIT",70069,90000,12370,"KRW"],
    ["VXUS",301453,400000,79.52,"USD"],["TMDX",150731,250000,96.18,"USD"],
  ].map(([key,amount,cap,price,currency]) => ({
    row:allocation(key,amount,{currency,market:currency==="USD" ? "us" : "korea",priorityBuyKrw:amount,baseNeedKrw:cap}),price,
  }));
  const basis = scenario([sell,...rows.map(x=>x.row)],[holding(sell,budget),...rows.map(x=>holding(x.row,x.price))],
    {cashAmountKrw:0,priorityProceedsKrw:budget});
  const plan = projectContributionOrderPlan(basis,{...defaultContributionOrderSettings,
    rules:{VXUS:withFractionalOrders(defaultContributionOrderRule,true)}});
  assert.equal(plan.result.principalKrw,0);
  assert.equal(plan.sales[0].principalKrw,budget);
  // Exact zero-residual solutions exist. These whole lots and USD cents
  // minimize the total absolute deviation among those solutions at 1,500 KRW/USD.
  assert.deepEqual(Object.fromEntries(plan.conditionalBuys.map(x=>[x.key,x.principalKrw])),{
    KODEX:557375, DIT:74220, VXUS:313335, TMDX:144270,
  });
  assert.equal(plan.conditionalBuys.reduce((n,x)=>n+x.spentKrw,0),budget);
  assert.deepEqual(plan.conversions.map(x=>[x.phase,x.from,x.krw,x.usdMinor]),[["settlement","KRW",457605,30507]]);
});

test("a stale fallback rate cannot fund a USD order or stop a priced KRW order", () => {
  const kr = allocation("KR",40000), us = allocation("US",60000,{currency:"USD",market:"us"});
  const basis = buildContributionOrderBasis({rows:[kr,us],cashAmountKrw:100000,totalAllocatedKrw:100000},{
    structure:{holdingRows:[holding(kr,40000),holding(us,20)],usdKrwRate:1500,usdKrwObservedAt:null},
  });
  const plan = projectContributionOrderPlan(basis,defaultContributionOrderSettings);
  assert.equal(basis.usdKrw,null);
  assert.deepEqual(basis.unavailable,["US"]);
  assert.deepEqual(plan.result.orders.filter(row=>row.principalMinor).map(row=>row.key),["KR"]);
  assert.deepEqual(plan.conversions,[]);
});

test("joint settlement converts only the shortfall after using same-account USD proceeds", () => {
  const sellKrw = allocation("SELL-KR",0,{trimAmountKrw:60000,saleBucket:"A",targetWeightPct:0});
  const sellUsd = allocation("SELL-US",0,{currency:"USD",market:"us",trimAmountKrw:40000,saleBucket:"A",targetWeightPct:0});
  const kr = allocation("KR",40000,{priorityBuyKrw:40000}), us = allocation("US",60000,{
    currency:"USD",market:"us",priorityBuyKrw:60000});
  const basis = buildContributionOrderBasis({rows:[sellKrw,sellUsd,kr,us],cashAmountKrw:0,totalAllocatedKrw:100000,priorityProceedsKrw:100000},{
    structure:{holdingRows:[holding(sellKrw,60000),holding(sellUsd,40),holding(kr,40000),holding(us,60)],usdKrwRate:1000,usdKrwObservedAt:observedAt},
  });
  const plan = projectContributionOrderPlan(basis,defaultContributionOrderSettings);
  assert.deepEqual(plan.conditionalBuys.map(x=>[x.key,x.quantity]).sort(),[["KR","1"],["US","1"]]);
  assert.deepEqual(plan.conversions.map(x=>[x.from,x.krw,x.usdMinor]),[["KRW",20000,2000]]);
  assert.equal(plan.result.spentKrw,0);
});

test("USD sale proceeds can buy a KRW lot after settlement within the same account", () => {
  const usd = allocation("SELL",0,{currency:"USD",market:"us",trimAmountKrw:90000,saleBucket:"A",targetWeightPct:0});
  const kr = allocation("KR",90000,{priorityBuyKrw:90000});
  const basis = scenario([usd,kr],[holding(usd,60),holding(kr,30000)],{cashAmountKrw:0,priorityProceedsKrw:90000});
  const plan = projectContributionOrderPlan(basis,defaultContributionOrderSettings);
  assert.equal(plan.result.spentKrw,0);
  assert.deepEqual(plan.conditionalBuys.map(x=>[x.key,x.quantity]),[["KR","3"]]);
  assert.deepEqual(plan.conversions.map(x=>[x.phase,x.from,x.krw,x.usdMinor]),[["settlement","USD",90000,6000]]);
});

test("caps and fractional eligibility apply across immediate and post-sale USD purchases together", () => {
  const sell = allocation("EXIT",0,{trimAmountKrw:100000,requestedTrimKrw:100000,saleBucket:"A",targetWeightPct:0});
  const local = allocation("KR",40000,{priorityBuyKrw:40000,baseNeedKrw:40000});
  const usd = allocation("USD",90000,{priorityBuyKrw:60000,baseNeedKrw:100000,currency:"USD",market:"us"});
  const basis = scenario([sell,local,usd],[holding(sell,100000),holding(local,40000),holding(usd,20)],{
    cashAmountKrw:30000,priorityProceedsKrw:100000});
  const rule = {...defaultContributionOrderRule,capKrw:"75000"};
  for (const [fractional,usdPrincipal] of [[false,60000],[true,75000]]) {
    const plan = projectContributionOrderPlan(basis,{...defaultContributionOrderSettings,
      rules:{USD:withFractionalOrders(rule,fractional)}});
    const buys = [...plan.result.orders,...plan.conditionalBuys];
    assert.equal(buys.filter(row=>row.key==="USD").reduce((sum,row)=>sum+row.principalKrw,0),usdPrincipal);
    assert.equal(buys.filter(row=>row.key==="KR").reduce((sum,row)=>sum+row.principalKrw,0),40000);
    assert.ok(plan.result.spentKrw <= 30000);
    assert.ok(plan.conditionalBuys.reduce((sum,row)=>sum+row.spentKrw,0) <= 100000 + plan.reservedKrw);
  }
});

test("a same-account USD purchase releases a KRW A sale on the main plan", () => {
  const policy = {
    cashAmountKrw:0,minimumExecutionRatioPct:80,trimDriftThresholdPct:12,
    rows:[["EXIT",90000,0],["BUY",90000,10000]].map(([allocationKey,currentValueKrw,targetWeightBps]) => ({
      allocationKey,currentValueKrw,costBasisKrw:null,targetWeightBps,buyable:true,assetType:"etf",
      maAssetClass:"other",maRuleEnabled:false,ma120Evidence:{status:"unavailable",distanceFromMaPct:null},metadata:null,
    })),
  };
  const preview = calculateExplainableAdditionalContribution(policy);
  const rows = preview.rows.map(row => allocation(row.allocationKey,row.allocationKrw,{
    ...row,currency:row.allocationKey==="BUY"?"USD":"KRW",targetWeightPct:row.targetWeightBps/100,
  }));
  const basis = scenario(rows,rows.map(row=>holding(row,row.allocationKey==="BUY"?20:90000,row.allocationKey==="BUY"?3:1)),{
    ...preview,rows,executionPolicy:policy,
  });
  const plan = projectContributionOrderPlan(basis,defaultContributionOrderSettings);
  assert.deepEqual(plan.sales.map(sale=>sale.key),["EXIT"]);
  assert.equal(plan.result.principalKrw,0);
  assert.deepEqual(plan.conditionalBuys.map(x=>[x.key,x.quantity]),[["BUY","3"]]);
  assert.deepEqual(plan.conversions.map(x=>[x.phase,x.from,x.krw]),[["settlement","KRW",90000]]);
});

test("profit realization is withdrawn in its original currency and cannot fund a purchase", () => {
  const exit = allocation("EXIT",0,{trimAmountKrw:100000,requestedTrimKrw:100000,saleBucket:"B",targetWeightPct:0});
  const buy = allocation("BUY",80000,{baseNeedKrw:200000,currency:"USD"});
  const basis = scenario([exit,buy],[holding(exit,100000),holding(buy,10)],{cashAmountKrw:0});
  const plan = projectContributionOrderPlan(basis,defaultContributionOrderSettings);
  assert.equal(plan.sales.length,1);
  assert.equal(plan.result.principalKrw,0);
  assert.deepEqual(plan.conversions,[]);
  assert.equal(plan.settlementWallets.find(x=>x.currency==="KRW").bMinor,100000);
  assert.deepEqual(plan.conditionalBuys,[]);
});

test("withdrawal cash cannot complete a dollar lot funded by loss sales", () => {
  const sellA = allocation("SELL_A",0,{trimAmountKrw:40000,requestedTrimKrw:40000,saleBucket:"A",targetWeightPct:0});
  const sellB = allocation("SELL_B",0,{trimAmountKrw:30000,requestedTrimKrw:30000,saleBucket:"B",targetWeightPct:0});
  const buy = allocation("BUY",60000,{priorityBuyKrw:40000,baseNeedKrw:150000,currency:"USD"});
  const basis = scenario([sellA,sellB,buy],[holding(sellA,40000),holding(sellB,30000),holding(buy,40)],{
    cashAmountKrw:0,priorityProceedsKrw:40000,
  });
  const plan = projectContributionOrderPlan(basis,defaultContributionOrderSettings);
  assert.deepEqual(plan.sales.map(row=>row.key),["SELL_B"]);
  assert.equal(plan.settlementWallets.find(x=>x.currency==="KRW").bMinor,30000);
  assert.deepEqual(plan.conversions,[]);
  assert.deepEqual(plan.conditionalBuys,[]);
});

test("buy minimum does not veto a sale, and both sale buckets require positive net proceeds", () => {
  for (const bucket of ["A","B"]) {
    const exit = allocation("EXIT",0,{trimAmountKrw:100,requestedTrimKrw:100,saleBucket:bucket,targetWeightPct:0});
    const buy = allocation("BUY",100,{priorityBuyKrw:bucket==="A"?100:0});
    const basis = scenario([exit,buy],[holding(exit,100),holding(buy,30,0)],{cashAmountKrw:0,priorityProceedsKrw:buy.priorityBuyKrw});
    const plan = (fee) => projectContributionOrderPlan(basis,{...defaultContributionOrderSettings,rules:{EXIT:{...defaultContributionOrderRule,minimum:"200",fee}}});
    assert.equal(plan("1").sales.length,1);
    assert.equal(plan("100").sales.length,0);
    if (bucket==="A") assert.equal(plan("1").reinvestmentRemainders[0].minor,9);
  }
});

test("combines both pools for one whole unit after settlement without counting today's cash twice", () => {
  const exit = allocation("EXIT",0,{trimAmountKrw:50,requestedTrimKrw:50,trimReason:"eligible_zero_target_exit",saleBucket:"A",targetWeightPct:0});
  const buy = allocation("BUY",100,{priorityBuyKrw:50});
  const basis = scenario([exit,buy],[holding(exit,50,1),holding(buy,100,0)],{cashAmountKrw:50,priorityProceedsKrw:50});
  const plan = projectContributionOrderPlan(basis,defaultContributionOrderSettings);
  assert.equal(plan.result.principalKrw,0);
  assert.equal(plan.sales[0].principalKrw,50);
  assert.equal(plan.conditionalBuys[0].principalKrw,100);
  assert.equal(plan.reservedKrw,50);
  assert.equal(plan.newFundingUsedKrw,50);
  assert.equal(plan.result.remainingKrw,50);
  const limited = projectContributionOrderPlan(basis,{...defaultContributionOrderSettings,useCashLimits:true,cashByWallet:{"account:KRW":"49"}});
  assert.deepEqual(limited.sales,[]);
  assert.deepEqual(limited.conditionalBuys,[]);
});
test("a profitable liquidation and a limited new budget fund foreign and domestic orders exactly once", () => {
  for (const price of [10,40]) {
    const plan=executable([{key:"exit",value:100000,weight:0,price:100000},
      {key:"local",value:120000,weight:5000,price:1000},
      {key:"foreign",value:120000,weight:5000,currency:"USD",price}],100000);
    assert.equal(plan.netSaleProceedsKrw,100000);
    assert.equal(plan.sales[0].principalKrw,100000);
    assert.ok(sumBuy(plan,"foreign")>0 && sumBuy(plan,"local")>0);
    assert.ok(plan.result.principalKrw<=plan.projectedNewBudgetKrw);
    for (const key of ["local","foreign"]) {
      const value = 120000 + sumBuy(plan,key);
      assert.ok(value <= plan.amountPlan.planTotalKrw / 2);
      assert.ok(Math.abs(plan.actualWeights[key] - value * 100 / plan.actualHoldingsKrw) < 1e-9);
    }
    assert.equal(plan.unusedAmountKrw+sumBuy(plan),200000);
    assert.ok(plan.conversions.every(c=>c.accountKey==="account"));
  }
});

test("the FX holding cap uses previous USD cents before rounding them for display", () => {
  const sell = allocation("SELL",0,{trimAmountKrw:1340,requestedTrimKrw:1340,saleBucket:"A",targetWeightPct:0});
  const buy = allocation("BUY",2679,{priorityBuyKrw:1340,baseNeedKrw:3000,currency:"USD",market:"us"});
  const basis = buildContributionOrderBasis({rows:[sell,buy],cashAmountKrw:1339,totalAllocatedKrw:2679,priorityProceedsKrw:1340},
    {structure:{holdingRows:[holding(sell,1340),holding(buy,1)],usdKrwRate:1338.5,usdKrwObservedAt:observedAt}});
  const run = capKrw => projectContributionOrderPlan(basis,{...defaultContributionOrderSettings,
    rules:{BUY:{...defaultContributionOrderRule,capKrw}}});
  const plan = run("2677");
  const units = plan=>[...plan.result.orders,...plan.conditionalBuys].reduce((n,x)=>n+Number(x.quantity),0);
  assert.equal(units(plan),2);
  assert.equal(units(run("2676")),1);
});

test("each account uses only its proceeds and the remaining shared spending limit", () => {
  const rows = ["east","west"].flatMap(accountCode => [
    allocation(accountCode+"-EXIT",0,{accountCode,saleBucket:"A",targetWeightPct:0,trimAmountKrw:90000}),
    allocation(accountCode+"-USD",30000,{accountCode,market:"us",currency:"USD"}),
  ]);
  const quotes = rows.map(row => holding(row,row.currency==="USD" ? 10 : 90000));
  const basis = scenario(rows,quotes,{cashAmountKrw:0});
  const plan = projectContributionOrderPlan(basis,defaultContributionOrderSettings);
  assert.equal(plan.result.principalKrw,0);
  assert.deepEqual(plan.conversions.map(x=>[x.accountKey,x.krw]),[["east",60000],["west",60000]]);
  assert.deepEqual(plan.conditionalBuys.map(x=>[x.key,x.spentKrw]),[["east-USD",60000],["west-USD",60000]]);
  assert.deepEqual(plan.settlementWallets.filter(x=>x.currency==="KRW").map(x=>x.aMinor),[30000,30000]);
});

test("liquidation uses the held lot, preserves unspendable proceeds and never transfers them between accounts", () => {
  for (const [account,quantity,price,sold,bought] of [["other",1,100,100,100],
    ["account",.5,200,0,100],["account",1,100,100,200],["account",2.5,40,80,180]]) {
    const plan=executable([{key:"exit",value:100,weight:0,price,quantity,account},
      {key:"buy",value:0,weight:8000},{key:"hold",value:100,weight:2000,hold:true}],100,{},["hold"]);
    assert.equal(plan.netSaleProceedsKrw,sold);
    assert.equal(sumBuy(plan),bought);
    assert.equal(plan.unusedAmountKrw,100+sold-bought);
  }
});

test("receipt separates today's zero executable buy from the post-settlement A order", async () => {
  const exit = allocation("EXIT",0,{trimAmountKrw:100,requestedTrimKrw:100,trimReason:"eligible_zero_target_exit",saleBucket:"A",targetWeightPct:0});
  const buy = allocation("BUY",100,{priorityBuyKrw:100,targetWeightPct:100});
  const preview = {rows:[exit,buy],cashAmountKrw:0,priorityProceedsKrw:100,generalProceedsKrw:0,
    totalTrimProceedsKrw:100,totalAvailableFundsKrw:100,totalAllocatedKrw:100,residualCashKrw:0};
  const basis = scenario(preview.rows,[holding(exit,100,1),holding(buy,25,0)],preview);
  const [{ContributionOrderProvider},{ContributionOrderPreview}] = await importUiWithPorts([
    "src/components/cairn-v2/contribution-order-context.tsx","src/components/cairn-v2/contribution-order-preview.tsx"],{});
  const html = renderToStaticMarkup(h(ContributionOrderProvider,{basis,result:preview},
    h(ContributionOrderPreview,{basis,preview,formatWon:n=>n+"원",onIncludeCash:()=>{}})));
  assert.match(html,/예상 매도 수량/);
  assert.match(html,/결제 전 예상 매수 원금<\/dt><dd>0원/);
  assert.match(html,/매도 결제 후 재투자 주문/);
  assert.match(html,/4주/);
});

test("defaults to whole units, then sizes the declared fractional lot as part of the same allocation", () => {
  const a=allocation("AAA",200_000), b=allocation("BBB",300_000), c=allocation("CCC",500_000);
  const basis=scenario([a,b,c],[holding(a,180_000),holding(b,250_000),holding(c,600_000,.22)]);
  const whole=projectContributionOrderPlan(basis,defaultContributionOrderSettings);
  assert.equal(whole.result.orders.every(row => /^\d+$/.test(row.quantity)),true);
  const rule = {CCC:{...defaultContributionOrderRule,kind:"fractional-shares",step:".01",minimum:"0"}};
  const {result} = projectContributionOrderPlan(basis,{...defaultContributionOrderSettings,rules:rule});
  assert.equal(result.status,"exact");
  assert.equal(result.remainingKrw,0);
  assert.deepEqual(result.orders.map(row=>[row.key,row.quantity,row.principalKrw]),[["AAA","1",180_000],["BBB","1",250_000],["CCC","0.95",570_000]]);
  const capped = projectContributionOrderPlan(basis,{...defaultContributionOrderSettings,rules:{CCC:{...rule.CCC,capKrw:"500000"}}});
  assert.ok(capped.result.orders.find(row=>row.key==="CCC").principalKrw <= 500_000);
});

test("an executable floor/ceiling basket must not hide a better lower whole-lot combination", () => {
  const high = allocation("HIGH",410000,{baseNeedKrw:600000}), low = allocation("LOW",390000,{baseNeedKrw:500000});
  const basis = scenario([high,low],[holding(high,600000),holding(low,100000)],{cashAmountKrw:800000});
  const plan = projectContributionOrderPlan(basis,defaultContributionOrderSettings);
  assert.equal(plan.result.principalKrw,800000);
  assert.deepEqual(plan.result.orders.map(o=>[o.key,o.quantity]),[["HIGH","1"],["LOW","2"]]);
  assert.equal(plan.result.remainingKrw,0);
});

test("chooses a complete two-phase basket before spending new cash or assigning a loss sale to a holding", () => {
  const loss = allocation("LOSS",0,{saleBucket:"A",trimAmountKrw:200000});
  for (const [priorityX,priorityY] of [[110000,90000],[170000,30000]]) {
    const x = allocation("X",170000,{baseNeedKrw:240000,priorityBuyKrw:priorityX});
    const y = allocation("Y",130000,{baseNeedKrw:200000,priorityBuyKrw:priorityY});
    const basis = scenario([loss,x,y],[holding(loss,200000),holding(x,100000),holding(y,200000)],{cashAmountKrw:100000,priorityProceedsKrw:200000});
    const plan = projectContributionOrderPlan(basis,defaultContributionOrderSettings);
    assert.deepEqual(plan.result.orders.map(o=>[o.key,o.quantity]),[["X","1"]]);
    assert.deepEqual(plan.conditionalBuys.map(o=>[o.key,o.quantity]),[["Y","1"]]);
    assert.equal(plan.result.spentKrw,100000);
    assert.equal(plan.reservedKrw,0);
    assert.equal(plan.settlementWallets[0].aMinor,0);
  }
});

test("preserves upstream buy caps and only relaxes a whole position when the strict set cannot be funded", () => {
  const a=allocation("AAA",200_000), b=allocation("BBB",300_000, {baseNeedKrw:300_000});
  const basis=scenario([a,b],[holding(a,180_000),holding(b,250_000)],{cashAmountKrw:500_000});
  assert.equal(projectContributionOrderPlan(basis,defaultContributionOrderSettings).result.principalKrw,430_000);
  const projected=projectContributionOrderPlan(basis,{...defaultContributionOrderSettings,useCashLimits:true,cashByWallet:{"account:KRW":"195000"}});
  assert.equal(projected.relaxed,true);
  assert.equal(projected.result.principalKrw,180_000);
});

test("caps buys by explicit funding and currencies, excludes unavailable prices and independently rounds sales down", () => {
  const a=allocation("AAA",100_000, {accountCode:"east"}), b=allocation("BBB",105_000,{currency:"USD",market:"us",baseNeedKrw:180_000});
  const sale=allocation("SALE",0,{trimAmountKrw:25_000});
  const missing=allocation("MISSING",80_000);
  const basis=scenario([a,b,sale,missing],[holding(a,50_000),holding(b,10),holding(sale,10_000,1.8)],{cashAmountKrw:210_000});
  assert.equal(basis.budgetKrw,210_000);
  assert.deepEqual(basis.unavailable,["MISSING"]);
  const settings={...defaultContributionOrderSettings,useCashLimits:true,cashByWallet:{"east:KRW":"155000","account:USD":"30"},rules:{AAA:{...defaultContributionOrderRule,fee:"5000"}}};
  const {result,sales}=projectContributionOrderPlan(basis,settings);
  assert.ok(result.orders.every(row=>row.spentMinor <= (row.currency==="USD"?3000:155_000)));
  assert.equal(result.principalKrw,195_000);
  assert.equal(result.feesKrw,5_000);
  assert.equal(result.remainingKrw,10_000);
  assert.deepEqual(sales,[{key:"SALE",quantity:1,principalKrw:10_000}]);
});

test("ignores static fractional balances when determining order support and requires an explicit fractional rule", () => {
  const a=allocation("AAA",200_000);
  const basis=scenario([a],[{...holding(a,150_000,.25),fractionalKrwValue:5000}],{cashAmountKrw:250_000});
  assert.equal(projectContributionOrderPlan(basis,defaultContributionOrderSettings).result.orders[0].quantity,"1");
  const rule = {AAA:{...defaultContributionOrderRule,kind:"fractional-amount",step:"1000"}};
  assert.equal(projectContributionOrderPlan(basis,{...defaultContributionOrderSettings,rules:rule}).status,"invalid");
});

test("uses the verified manual gold identity for whole grams without treating other commodities as shares", () => {
  const gold=allocation(null,180_000,{allocationKey:"gold",name:"금현물", accountCode:"brokerage", assetType:"commodity"});
  const commodity=allocation(null,20_000,{allocationKey:"other", name:"Other commodity",assetType:"commodity"});
  const basis=scenario([gold,commodity],[holding(gold,95_000,8),holding(commodity,10_000,2)],{cashAmountKrw:200_000});
  assert.equal(basis.rows[0].unit,"gram");
  assert.deepEqual(basis.unavailable,["Other commodity"]);
  assert.deepEqual(projectContributionOrderPlan(basis,defaultContributionOrderSettings).result.orders.map(row=>[row.key,row.quantity]),[["gold","2"]]);
});

test("offers account-specific options for held and planned assets before a cash amount or order exists", () => {
  const stock = {accountId:"east", accountCode:"east-code", accountName:"East", assetId:"a", assetName:"VOO",
    ticker:"VOO", assetType:"etf", market:"us", currency:"USD", buyability:"buyable", currentValueKrw:420};
  const options = buildContributionOrderOptions({rows:[
    stock,
    {...stock, accountId:"west", accountCode:"west-code", accountName:"West", currentValueKrw:0},
    {...stock, assetId:"s", buyability:"locked"},
    {...stock, assetId:"g", accountCode:"brokerage", assetName:"금현물", ticker:null, assetType:"commodity", market:"korea", currency:"KRW"},
  ]});
  assert.deepEqual(options.map(row => [row.key, row.walletKey, row.unit, row.canBuy, row.canSell]),[
    ["east:a","east-code:USD","share",true,true], ["west:a","west-code:USD","share",true,false],
    ["east:s","east-code:USD","share",false,true], ["east:g","brokerage:KRW","gram",true,true],
  ]);
});

test("uses the same capability for fractional buys and sells and never spends projected proceeds", () => {
  const sale = allocation("SALE",0,{trimAmountKrw:100_000, currency:"USD", market:"us"});
  const buy = allocation("NEW",80_000);
  const basis = scenario([sale,buy],[holding(sale,200,.8),holding(buy,80_000,0)],{cashAmountKrw:0});
  const fractional = withFractionalOrders(defaultContributionOrderRule, true);
  const whole = withFractionalOrders(fractional, false);
  const project = rule => projectContributionOrderPlan(basis,{...defaultContributionOrderSettings,rules:{SALE:rule}});
  assert.deepEqual(project(whole).sales,[]);
  const expectedSale = [{key:"SALE", quantity:.333333, principalKrw:99_999.9}];
  assert.deepEqual(project(fractional).sales,expectedSale);
  assert.deepEqual(project({...fractional, step:".05"}).sales,expectedSale);
  const amountBuy = {...fractional, kind:"fractional-amount", step:"0.50"};
  assert.equal(withFractionalOrders(amountBuy,true), amountBuy);
  assert.deepEqual(project(amountBuy).sales, expectedSale);
  assert.equal(project(fractional).result.principalKrw,0);
  const limitedByHolding = scenario([sale],[holding(sale,200,.1234569)]);
  assert.deepEqual(projectContributionOrderPlan(limitedByHolding, {...defaultContributionOrderSettings,rules:{SALE:fractional}}).sales,
    [{key:"SALE", quantity:.123456, principalKrw:37_036.8}]);
  assert.equal(whole.kind,"whole");
  assert.equal(validContributionOrderRule(fractional, "KRW", "gram"),false);
  assert.equal(validContributionWalletAmount("10.12","USD"),true);
  assert.equal(validContributionWalletAmount("10.12","KRW"),false);
});

test("matches unheld planned quotes to their own option and allocation even for a shared ticker across accounts", () => {
  const candidate = (accountId, assetId, price) => ({
    accountId, assetId, accountCode:accountId, accountName:accountId, assetName:"New ETF", ticker:"NEW", assetType:"etf",
    market:"us", currency:"USD", buyability:"buyable", currentValueKrw:0, currentPrice:price,
  });
  const model = {structure:{holdingRows:[],usdKrwRate:1500,usdKrwObservedAt:observedAt}, rows:[candidate("east","e",10),candidate("west","w",11)]};
  model.plannedMaRows = model.rows;
  const options = buildContributionOrderOptions(model);
  const rows = model.rows.map((row,index) => allocation(row.ticker,40_000,{...row,allocationKey:options[index].key}));
  const basis = buildContributionOrderBasis({cashAmountKrw:80_000,totalAllocatedKrw:80_000,rows},model);
  assert.deepEqual(basis.rows.map(row => [row.key,row.price]),[["east:e",10],["west:w",11]]);
  assert.deepEqual(basis.unavailable,[]);
  const {result} = projectContributionOrderPlan(basis,{...defaultContributionOrderSettings,
    rules:{[options[0].key]:withFractionalOrders(defaultContributionOrderRule,true)}});
  assert.match(result.orders[0].quantity,/\./);
  assert.match(result.orders[1].quantity,/^\d+$/);
});

test("stores only fractional capabilities for eligible share identities and revalidates them when restored", () => {
  const share = {key:"east:a",unit:"share",currency:"USD",canBuy:true,canSell:true};
  const gold = {...share,key:"east:g",unit:"gram"};
  const rule = {...withFractionalOrders(defaultContributionOrderRule,true), fee:"21", capKrw:"750000"};
  const raw = encodeFractionalPreferences({"east:a":rule,"east:g":rule,"unrelated":rule},[share,gold]);
  assert.deepEqual(JSON.parse(raw),{"east:a":{kind:"fractional-shares",step:"0.000001",minimum:"0"}});
  assert.deepEqual(decodeFractionalPreferences(raw,[share]),{"east:a":{...rule,fee:"",capKrw:""}});
  assert.deepEqual(decodeFractionalPreferences(raw,[{...share,key:"west:a"}]),{});
  assert.deepEqual(decodeFractionalPreferences(raw,[{...share,canBuy:false}]),{"east:a":{...rule,fee:"",capKrw:""}});
  assert.deepEqual(decodeFractionalPreferences(raw,[{...share,canBuy:false,canSell:false}]),{});
  assert.deepEqual(decodeFractionalPreferences(raw,[{...share,unit:"gram"}]),{});
  assert.deepEqual(decodeFractionalPreferences(raw.replace("0.000001","0"),[share]),{});
  assert.deepEqual(decodeFractionalPreferences("invalid",[share]),{});
});

test("migrates sell-only, buy-only and dual device preferences into one capability", () => {
  const share = {key:"east:a",unit:"share",currency:"USD",canBuy:true,canSell:true};
  const restore = (entry, option = share) => decodeFractionalPreferences(JSON.stringify({[option.key]:entry}),[option]);
  const defaultFractional = withFractionalOrders(defaultContributionOrderRule,true);
  assert.deepEqual(restore({kind:"whole",fractionalSell:true,step:"",minimum:""}),{[share.key]:defaultFractional});
  assert.deepEqual(restore({kind:"whole",fractionalSell:false}),{});
  const amount = {kind:"fractional-amount",step:"0.01",minimum:"5.00"};
  for (const fractionalSell of [false,true]) {
    assert.deepEqual(restore({...amount,fractionalSell}),{[share.key]:{...defaultContributionOrderRule,...amount}});
  }
  const planned = {...share,canSell:false};
  assert.deepEqual(restore({...amount,fractionalSell:false},planned),{[share.key]:{...defaultContributionOrderRule,...amount}});
  assert.deepEqual(restore({kind:"whole",fractionalSell:true},{...share,currency:null}),{});
  assert.deepEqual(restore({kind:"whole",fractionalSell:true},{...share,unit:"gram"}),{});
});

test("mobile order choices keep fractional trading and sale exclusions separate by account", async () => {
  const [{ContributionOrderOptions}] = await importUiWithPorts([
    "src/components/cairn-v2/contribution-order-options.tsx",
  ], {});
  const share = {ticker:"ABC", label:"ABC", market:"us", unit:"share", currency:"USD", canBuy:true, canSell:true};
  const options = ["East","West"].map(key => ({...share, key, accountName:key, walletKey:key+":USD"}));
  options.push({...share, ticker:null, label:"Gold", market:"korea", unit:"gram", currency:"KRW", key:"gold", accountName:"East", walletKey:"East:KRW"});
  const settings = {...defaultContributionOrderSettings, rules:{East:withFractionalOrders(defaultContributionOrderRule,true)}};
  const html = renderToStaticMarkup(h(ContributionOrderOptions, {options, settings, excluded:["West"], tension:true}));
  const list = html.split("</section>")[0];
  assert.doesNotMatch(list, /role="switch"/);
  const inputs = list.match(/<input[^>]*type="checkbox"[^>]*>/g);
  assert.equal(inputs.length,5);
  assert.deepEqual(inputs.map(tag => tag.includes("checked=")),[true,false,false,true,false]);
  assert.match(inputs[0],/East/);
  assert.match(inputs[3],/West/);
  assert.match(inputs[4],/name="excludeSell"/);
  assert.match(list,/1g/);
});

test("home and detail render the same executable orders from the shared calculation, including persisted fractional lots", async () => {
  const tooExpensive = allocation("WHOLE-EXPENSIVE", 310_000, {baseNeedKrw:310_000});
  const whole = allocation("WHOLE", 315_000, {baseNeedKrw:360_000});
  const fractional = allocation("FRACTION", 125_000, {baseNeedKrw:180_100});
  const missing = allocation("MISSING", 50_000);
  const rows = [tooExpensive, missing, fractional, whole].map(row => ({
    ...row, strategicAllocationKrw:row.allocationKrw, action:"buy", trimReason:"not_overweight",
    currentWeightPct:0, postTopupWeightPct:10, targetWeightPct:25, ruleSteps:[],
  }));
  const basis = scenario(rows, [holding(tooExpensive,400_000), holding(whole,120_000), holding(fractional,200_000)]);
  const result = {
    rows, cashAmountKrw:1_000_000, totalAvailableFundsKrw:1_000_000, totalTrimProceedsKrw:0,
    totalAllocatedKrw:800_000, residualCashKrw:200_000, postTopupTotalKrw:1_000_000,
    calculationParameters:{minimumExecutionRatioPct:80}, minimumExecutionEvidenceAvailable:true, minimumExecutionSatisfied:true,
  };
  const options = rows.map(row => ({key:row.allocationKey, unit:"share", currency:"KRW", canBuy:true, canSell:true}));
  let stored = "";
  const [{ContributionHome}, {ContributionDetail}, {ContributionOrderProvider}] = await importUiWithPorts([
    "src/components/cairn-v2/home-contribution.tsx", "src/components/cairn-v2/planning-details.tsx",
    "src/components/cairn-v2/contribution-order-context.tsx",
  ], {
    // Supply the device storage snapshot while rendering both real consumers under the real provider.
    "@/lib/cairn-v2/contribution-order-preferences":{
      encodeFractionalPreferences,
      decodeFractionalPreferences:(_snapshot, eligible) => decodeFractionalPreferences(stored, eligible),
    },
    "next/navigation":{useRouter:() => ({}), usePathname:() => "/beta", useSearchParams:() => new URLSearchParams()},
    "next/link":{default:({href, children}) => h("a", {href}, children)},
  });
  const context = {scope:"all", mode:"domain", currency:"KRW", fixture:"standard", cashAmountKrw:"1000000"};
  const view = {domain:{state:"ready", planning:{targets:{rows:[]}, contribution:{
    state:"ready", inputKrw:1_000_000, result, orderBasis:basis, orderOptions:options,
  }}}};
  function surfaces() {
    const html = renderToStaticMarkup(h(ContributionOrderProvider, {basis, result, options, scope:"all", binding:"test", currency:"KRW"},
      h("section", {id:"home-surface"}, h(ContributionHome, {view})),
      h("section", {id:"detail-surface"}, h(ContributionDetail, {view, context}))));
    return html.split('<section id="detail-surface">');
  }
  const won = value => value.toLocaleString("ko-KR") + "원";
  const fractionalRule = {...withFractionalOrders(defaultContributionOrderRule, true), step:"0.001"};
  for (const rules of [{}, {FRACTION:fractionalRule}]) {
    stored = encodeFractionalPreferences(rules, options);
    const {result: sized} = projectContributionOrderPlan(basis, {...defaultContributionOrderSettings, rules});
    const [home, detail] = surfaces();
    const bar = markup => markup.match(/role="img" aria-label="([^"]+)"/)?.[1];
    assert.ok(bar(home));
    assert.equal(bar(detail), bar(home));
    for (const markup of [home, detail]) {
      assert.ok(markup.includes("예상 총매수 원금</span><strong>" + won(sized.principalKrw) + "</strong>"));
      for (const [label, amount] of [["주문 후 잔액",sized.remainingKrw],["전략 유보금",200_000]]) {
        if (amount > 0) assert.ok(markup.includes("<dt>" + label + "</dt><dd>" + won(amount) + "</dd>"));
      }
    }
    assert.equal(sized.principalKrw + sized.feesKrw + sized.remainingKrw + 200_000, 1_000_000);
    const homeRows = [...home.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/g)].map(match => match[1]);
    const detailRows = [...detail.matchAll(/<summary data-holding-key="([^"]+)">([\s\S]*?)<\/summary>([\s\S]*?)<\/details>/g)]
      .map(([,key,summary,breakdown])=>({key,summary,breakdown}));
    assert.equal(homeRows.length, 2);
    assert.equal(detailRows.length, rows.length);
    // Compare by account-specific executable order; the largest target does not dictate the order sizes.
    const ranked = sized.orders.toSorted((a,b) => b.principalKrw - a.principalKrw);
    for (const [i, order] of ranked.filter(order => order.principalKrw > 0).slice(0, 2).entries()) {
      const ticker = "<strong>" + order.key + "</strong>";
      assert.equal(detailRows[i].key,order.key);
      assert.ok(homeRows[i].includes(ticker) && detailRows[i].summary.includes(ticker));
      for (const row of [homeRows[i],detailRows[i].summary]) {
        assert.ok(row.includes(order.quantity + "주"));
        assert.ok(row.includes(won(order.principalKrw)));
      }
      assert.doesNotMatch(detailRows[i].summary,/목표 매수액|수량 조정 전 배분액|주문 수량 조정/);
    }
    const missingRow = detailRows.find(row => row.key==="MISSING");
    assert.match(missingRow.summary, /단가·환율·단위 확인 필요/);
    assert.match(missingRow.summary, /수량 미확정/);
    assert.doesNotMatch(missingRow.summary, /0주|>0원</);
    const fractionRow = detailRows.find(row => row.key==="FRACTION");
    assert.ok(fractionRow.summary.includes(rules.FRACTION ? "0.9주" : "예산·주문 단위 적용 후 매수 수량 없음"));
    assert.ok(fractionRow.breakdown.includes("<dt>수량 조정 전 배분액</dt><dd>125,000원</dd>"));
  }
});
// Exercise the same amount -> quote -> lot -> final-valuation path used by the calculator.
function executable(rows, cashAmountKrw, rules = {}, excludedSellKeys = [], usdKrwRate=1500) {
  const policy = {cashAmountKrw, minimumExecutionRatioPct:80, trimDriftThresholdPct:12, excludedSellKeys,
    rows:rows.map(({key,value,weight,distance=0,hold=false}) => ({
      allocationKey:key, currentValueKrw:value, targetWeightBps:weight, costBasisKrw:null, metadata:null,
      buyable:true, buyHold:hold, maRuleEnabled:true, maAssetClass:"other", assetType:"etf",
      ma120Evidence:{status:distance<0?"below_ma":"above_ma",distanceFromMaPct:distance},
    }))};
  const preview = calculateExplainableAdditionalContribution(policy);
  assert.equal(preview.status,"ready");
  const lookup = new Map(rows.map(r=>[r.key,r]));
  const allocations = preview.rows.map(r=>allocation(r.allocationKey,r.allocationKrw,{...r,
    targetWeightPct:r.targetWeightBps/100, accountCode:lookup.get(r.allocationKey).account ?? "account",
    currency:lookup.get(r.allocationKey).currency ?? "KRW"}));
  const basis = scenario(allocations, allocations.map(r=>{
    const {price=1,quantity}=lookup.get(r.allocationKey);
    return holding(r,price,quantity ?? r.currentValueKrw/(price*(r.currency==="USD"?usdKrwRate:1)));
  }),{...preview,rows:allocations,executionPolicy:policy},usdKrwRate);
  const plan = projectContributionOrderPlan(basis,{...defaultContributionOrderSettings,rules});
  assert.equal(plan.status,"ready");
  const receipt=buildContributionOrderResult({...preview,calculationPolicy:preview.policy,rows:allocations},basis,plan,false);
  return {...plan,receipt};
}
function sumBuy(plan, key) {
  return [...plan.result.orders,...plan.conditionalBuys].filter(r=>!key||r.key===key).reduce((n,r)=>n+r.principalKrw,0);
}
function portfolio(values, prices=[1,1,1,1], distances=[0,0,-3,0]) {
  return ["X","Y","P","Q"].map((key,i)=>({key,value:values[i]*10000,weight:[0,2000,5000,3000][i],price:prices[i],distance:distances[i]}));
}
test("fixed C+A determines sales; pooled funds are reduced once and an unchanged portfolio does not trade again",()=>{
  for (const [cash,values,distances,expected] of [
    [1000000,[100,260,430,210],[0,0,-3,0],[1000000,1290000,916000,1174000,200000]],
    [0,[100,260,430,210],[0,0,-3,0],[0,1500000,600000,900000,0]],
    [1000000,[100,245,445,210],[0,0,-3,-3],[1000000,1000000,840000,960000,200000]],
    [0,[0,231,521.6,327.4],[0,0,-3,0],[0,0,0,0,0]],
  ]) {
    const plan=executable(portfolio(values,undefined,distances),cash);
    assert.deepEqual([plan.projectedNewBudgetKrw,plan.netSaleProceedsKrw,sumBuy(plan,"P"),sumBuy(plan,"Q"),plan.unusedAmountKrw],expected);
  }
});
test("the 1m plan sizes P and Q from net proceeds and reports weights on invested holdings",async()=>{
  const plan=executable(portfolio([100,260,430,210],[1000000,1000,4000,2000]),1000000);
  assert.deepEqual([plan.amountPlan.initialNewBudgetKrw,plan.projectedNewBudgetKrw,plan.amountPlan.planTotalKrw],
    [1000000,1000000,11000000]);
  assert.deepEqual(plan.sales.map(sale=>[sale.key,sale.principalKrw]).sort(),
    [["X",1000000],["Y",290000]]);
  assert.equal(plan.netSaleProceedsKrw,1290000);
  assert.equal(plan.amountPlan.buyBudgetKrw,2290000);
  assert.equal(plan.amountPlan.minimumExecutionTargetKrw,2090000);
  assert.deepEqual([sumBuy(plan,"P") / 4000, sumBuy(plan,"Q") / 2000],[229,587]);
  assert.equal(sumBuy(plan),2090000);
  assert.equal(plan.actualHoldingsKrw,10800000);
  assert.ok(2100000+sumBuy(plan,"Q")<=plan.amountPlan.planTotalKrw*0.3);
  assert.ok(Math.abs(plan.actualWeights.Q - 3274000/10800000*100) < 1e-9);
  assert.ok(plan.actualWeights.Q > 30);
  assert.equal(plan.unusedAmountKrw,200000);

  const q = {allocationKey:"Q", name:"Q", action:"buy", targetWeightPct:30, currentWeightPct:21};
  const [{AdditionalContributionAllocationTable}] = await importUiWithPorts(["src/components/cairn-v2/reused/allocation-list.tsx"], {
    "@/components/cairn-v2/contribution-order-context": {useContributionOrderResult:()=>({
      rows:[{row:q,plannedPrincipalKrw:sumBuy(plan,"Q")}], sales:[], revised:true,
      postOrderWeights:new Map(Object.entries(plan.actualWeights)), investedAfterOrdersKrw:plan.actualHoldingsKrw,
    })},
  });
  const html = renderToStaticMarkup(h(AdditionalContributionAllocationTable,{preview:{rows:[q]}}));
  assert.match(html,/\+0\.31481%p/);
});

test("a large indivisible holding does not cascade its unused room to other planning caps",()=>{
  const plan = executable([{key:"P",value:4900000,weight:4900,price:980000},
    {key:"Q",value:5100000,weight:5100,price:100}],1000000);
  assert.equal(plan.amountPlan.totalAllocatedKrw,1000000);
  assert.deepEqual([sumBuy(plan,"P"),sumBuy(plan,"Q"),plan.unusedAmountKrw],[0,510000,490000]);
  assert.ok(Math.abs(plan.actualWeights.Q - 5610000/10510000*100) < 1e-9);
  assert.ok(plan.constraints.includes("order_increments"));
  assert.ok(plan.constraints.includes("minimum_new_budget_unmet"));
  assert.ok(!plan.constraints.includes("quantity_search_limit"));
});

test("a zero initial allocation can absorb an affordable lot up to its fixed cap",()=>{
  const rows=[{key:"keep",value:10000,weight:0,price:1},{key:"large",value:0,weight:9000,price:2},{key:"small",value:0,weight:1000,price:1}];
  for (const order of [rows,[...rows].reverse()]) {
    const plan=executable(order,1,{},["keep"]);
    assert.equal(plan.amountPlan.rows.find(row=>row.allocationKey==="small").allocationKrw,0);
    assert.equal(sumBuy(plan,"small"),1);
  }
  assert.equal(sumBuy(executable(rows.map(row=>({...row,hold:row.key==="small"})),1,{},["keep"])),0);
});

test("replacing the last holding uses fixed purchase caps even when one target cannot fit a whole share",()=>{
  const plan=executable([{key:"exit",weight:0,value:10000,price:10000},
    {key:"p",value:0,weight:5000,price:4000},{key:"q",value:0,weight:5000,price:6000}],0);
  assert.deepEqual([plan.netSaleProceedsKrw,sumBuy(plan,"p"),sumBuy(plan,"q"),plan.actualWeights,plan.unusedAmountKrw],
    [10000,4000,0,{exit:0,p:100,q:0},6000]);
});
test("initial construction uses fixed purchase caps for a partial or fully funded whole-lot basket",()=>{
  const rows=[{key:"p",value:0,weight:5000,price:4000},{key:"q",value:0,weight:5000,price:6000}];
  const plan=executable(rows,10000);
  assert.deepEqual([sumBuy(plan),plan.unusedAmountKrw,plan.actualHoldingsKrw,plan.actualWeights],[4000,6000,4000,{p:100,q:0}]);
  assert.ok(plan.constraints.includes("order_increments"));
  const funded=executable(rows,24000);
  assert.deepEqual([sumBuy(funded,"p"),sumBuy(funded,"q"),funded.unusedAmountKrw],[12000,12000,0]);
});

test("whole lots first minimize the principal floor shortfall, then the distance to the preferred principal",()=>{
  // The unrounded preference is 82. A 76-won basket misses the 80-won floor, while 95 clears it.
  const rows=[{key:"P",value:0,weight:10000,price:19,distance:-2.7}];
  const floorFirst=executable(rows,100);
  assert.equal(sumBuy(floorFirst),95);
  // With ten-won lots, 80 meets the floor and is closer to 82 than 90 or 100.
  const nearest=executable([{...rows[0],price:10}],100);
  assert.equal(sumBuy(nearest),80);
  assert.equal(nearest.unusedAmountKrw,20);
});
test("an explicit purchase cap limits actual buys under the fixed input budget", () => {
  const p = {key:"P", value:0, weight:10000, price:1};
  const rules = {P: {...defaultContributionOrderRule, capKrw:"25000"}};
  const plan = executable([p], 100000, rules);
  assert.equal(plan.projectedNewBudgetKrw, 100000);
  assert.equal(sumBuy(plan), 25000);
  assert.equal(plan.unusedAmountKrw, 75000);
  const liquidation = executable([p, {key:"X", value:70000, weight:0, price:1}], 100000, rules);
  assert.equal(liquidation.netSaleProceedsKrw, 70000);
  assert.equal(sumBuy(liquidation), 25000);
  assert.equal(liquidation.unusedAmountKrw, 145000);
});
test("v8 sizes one whole lot from combined resources; unknown or unaffordable lots retain the exit",()=>{
  for(const [price,expected] of [[2000000,2000000],[2000001,0]]) {
    const plan=executable([{key:"sell",value:1000000,price:1000000,weight:0},{key:"buy",value:0,price,weight:10000}],1000000);
    assert.deepEqual([plan.sales[0].quantity,sumBuy(plan),plan.unusedAmountKrw],[1,expected,2000000-expected]);
    assert.equal(plan.result.principalKrw,0);
  }
});
test("v8 full liquidation, excluded exits, sale fees and invalid nonpositive proceeds",()=>{
  const rows=[{key:"exit",value:100,weight:0,price:100}];
  const projection=executable(rows,10,{exit:{...defaultContributionOrderRule,fee:"3"}});
  assert.deepEqual([projection.unusedAmountKrw,projection.netSaleProceedsKrw,projection.estimatedFeesKrw,projection.actualWeights],[107,97,3,null]);
  const excluded=executable(rows,0,{},["exit"]);
  assert.deepEqual([excluded.sales,excluded.actualWeights,excluded.unusedAmountKrw],[[],{exit:100},0]);
  const noProceeds=executable(rows,0,{exit:{...defaultContributionOrderRule,fee:"100"}});
  assert.deepEqual([noProceeds.sales,noProceeds.netSaleProceedsKrw,noProceeds.unusedAmountKrw],[[],0,0]);
});
test("v8 prohibits cross-account reinvestment and reuses the native sale currency in the same account",()=>{
  for(const account of ["east","west"]) {
    const plan=executable([{key:"sell",value:150000,weight:0,currency:"USD",account:"east",price:10},
      {key:"buy",value:0,weight:10000,currency:"USD",account,price:10}],0);
    assert.equal(plan.sales[0].quantity,10);
    assert.deepEqual(plan.conversions,[]);
    assert.equal(sumBuy(plan),account==="east"?150000:0);
    assert.equal(plan.unusedAmountKrw,account==="east"?0:150000);
  }
});
test("v8 holds all purchases from a held target and retains a liquidation",()=>{
  const plan=executable([{key:"exit",value:100,weight:0},{key:"partial",value:800,weight:3000},{key:"hold",value:100,weight:7000,hold:true}],100);
  assert.deepEqual(plan.sales.map(s=>s.key),["exit"]);
  assert.equal(sumBuy(plan),0);
  assert.equal(plan.unusedAmountKrw,200);
});

test("ordinary trims leave room for the fresh-money floor after an explicit liquidation",()=>{
  // T=1100. The overweight position could sell 302 but the sole buyer may only take 110.
  // The 20 exit and 80 fresh floor leave capacity for only 10 of the ordinary trim.
  const plan=executable([{key:"exit",value:20,weight:0},{key:"over",value:880,weight:5000},
    {key:"buy",value:100,weight:5000}],100,{buy:{...defaultContributionOrderRule,capKrw:"110"}});
  assert.deepEqual(plan.sales.map(s=>[s.key,s.principalKrw]).sort(),[["exit",20],["over",10]]);
  assert.equal(plan.amountPlan.minimumExecutionTargetKrw,110);
  assert.deepEqual([sumBuy(plan),plan.unusedAmountKrw,plan.receipt.minimumShortfallKrw],[110,20,0]);
});

test("phase assignment preserves the chosen lots and charges fixed fees per actual ticket",()=>{
  const fee={...defaultContributionOrderRule,fee:"2"};
  const exit={key:"exit",value:100,weight:0,price:100};
  const one=executable([exit,{key:"p",value:0,weight:10000,price:10}],100,{p:fee});
  assert.deepEqual([sumBuy(one),one.estimatedFeesKrw,one.unusedAmountKrw],[190,2,8]);
  assert.deepEqual([one.result.orders.length,one.conditionalBuys[0].quantity],[0,"19"]);

  const two=executable([exit,{key:"p",value:0,weight:5000,price:10},
    {key:"q",value:0,weight:5000,price:10}],100,{p:fee,q:fee});
  assert.deepEqual([sumBuy(two),two.estimatedFeesKrw,two.unusedAmountKrw],[190,4,6]);
  assert.deepEqual([two.result.principalKrw,two.conditionalBuys[0].principalKrw],[90,100]);
  assert.notEqual(two.result.orders[0].key,two.conditionalBuys[0].key);
});

test("after sizing, smaller ordinary sales may fill the fresh floor without giving up any purchases",()=>{
  const rows=[{key:"over",value:900,weight:5000,price:1},{key:"buy",value:100,weight:5000,price:100}];
  const rules={buy:{...defaultContributionOrderRule,capKrw:"110"}};
  // The continuous proposal uses a 30 sale and expects to buy 110. One executable lot costs 100.
  const plan=executable(rows,100,rules);
  assert.deepEqual([plan.netSaleProceedsKrw,sumBuy(plan),plan.receipt.minimumShortfallKrw],[20,100,0]);
  assert.ok(plan.constraints.includes("partial_sale_deferred"));
  // If a 100-won sale is what makes a 200-won lot affordable, preserve it intact.
  const coarseSeller={...rows[0],price:100};
  const exactLot=executable([coarseSeller,{...rows[1],price:200}],100,{buy:{...rules.buy,capKrw:"200"}});
  assert.deepEqual([exactLot.netSaleProceedsKrw,sumBuy(exactLot)],[100,200]);
  // Removing the only sale eliminates a 175-won purchase. Keep the validated basket and report the 5-won gap.
  const rollback=executable([coarseSeller,{...rows[1],price:175}],100,{buy:{...rules.buy,capKrw:"200"}});
  assert.deepEqual([rollback.netSaleProceedsKrw,sumBuy(rollback),rollback.receipt.minimumShortfallKrw],[100,175,5]);
  // A stranded liquidation in another account doesn't consume the 80 of fresh principal already invested here.
  const separated=executable([{key:"away",value:100,weight:0,price:100,account:"other"},...rows],
    100,{buy:{...rules.buy,capKrw:"200"}});
  assert.deepEqual(separated.sales.map(s=>[s.key,s.principalKrw]).sort(),[["away",100],["over",20]]);
  assert.equal(sumBuy(separated),100);
});

test("splitting a converted order cannot add a second won of FX rounding for identical quantities",()=>{
  const plan=executable([{key:"exit",value:13,weight:0,price:13},
    {key:"buy",value:0,weight:10000,price:0.01,currency:"USD"}],15,{},[],1333);
  assert.deepEqual([plan.result.orders.length,plan.conditionalBuys[0].quantity],[0,"2"]);
  assert.deepEqual(plan.conversions.map(c=>[c.krw,c.usdMinor]),[[27,2]]);
  assert.equal(plan.unusedAmountKrw,1);
  assert.ok(Math.abs(plan.estimatedFeesKrw-0.34)<1e-9);
});

test("v8 zero-contribution rebalancing deducts modeled fees once from matching proceeds",()=>{
  const terms=fee=>({...defaultContributionOrderRule,fee:String(fee)});
  const plan=executable([{key:"exit",value:100,weight:0,price:100},{key:"buy",value:0,weight:10000,price:1}],0,
    {exit:terms(3),buy:terms(2)});
  assert.deepEqual([plan.netSaleProceedsKrw,plan.estimatedFeesKrw,sumBuy(plan),plan.unusedAmountKrw],[97,5,95,0]);
  assert.equal(plan.actualHoldingsKrw,95);
  assert.equal(plan.amountPlan.minimumExecutionTargetKrw,97);
  assert.equal(plan.receipt.revised,true);
  assert.equal(plan.receipt.minimumShortfallKrw,2);
  assert.equal(plan.receipt.investedAfterOrdersKrw,95);
  assert.ok(plan.constraints.includes("order_costs"));
});

test("v8 uses a seller's valuation for lot selection and its quoted proceeds for buy funding",()=>{
  const plan=executable([{key:"exit",value:100,weight:0,quantity:1,price:110},{key:"buy",value:0,weight:10000}],0);
  assert.deepEqual([plan.amountPlan.buyBudgetKrw,plan.netSaleProceedsKrw,plan.actualHoldingsKrw,sumBuy(plan),plan.unusedAmountKrw],
    [110,110,100,100,10]);
  const partial=executable([{key:"sell",value:800,weight:5000,quantity:80,price:5},
    {key:"buy",value:200,weight:5000,quantity:200,price:1}],0);
  assert.ok(partial.sales[0].quantity<=28);
  assert.ok(partial.actualWeights.sell>=50);
  assert.equal(partial.sales[0].quantity*5,partial.netSaleProceedsKrw);
});

test("a liquidation fee changes net proceeds but not C+A or the ordinary sale trigger",()=>{
  const rows=portfolio([100,245,445,210],undefined,[0,0,-3,-3]);
  const plan=executable(rows,1000000,{X:{...defaultContributionOrderRule,fee:"1"}});
  assert.equal(plan.projectedNewBudgetKrw,1000000);
  assert.equal(plan.amountPlan.planTotalKrw,11000000);
  assert.deepEqual(plan.sales.map(s=>s.key),["X"]);
  assert.equal(plan.netSaleProceedsKrw,999999);
  assert.equal(plan.amountPlan.minimumExecutionTargetKrw,1799999);
  assert.equal(plan.estimatedFeesKrw,1);
  assert.equal(plan.unusedAmountKrw+sumBuy(plan),1000000+plan.netSaleProceedsKrw);
});
