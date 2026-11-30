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
function scenario(rows, holdingRows, options = {}) {
  return buildContributionOrderBasis({cashAmountKrw:1_000_000,totalAllocatedKrw:rows.reduce((sum,row) => sum + row.allocationKrw,0), rows, ...options},
    {structure:{holdingRows,usdKrwRate:1500,usdKrwObservedAt:observedAt}});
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
    rows:[["EXIT",90000,0],["BUY",100000,10000]].map(([allocationKey,currentValueKrw,targetWeightBps]) => ({
      allocationKey,currentValueKrw,costBasisKrw:null,targetWeightBps,buyable:true,assetType:"etf",
      maAssetClass:"other",maRuleEnabled:false,ma120Evidence:{status:"unavailable",distanceFromMaPct:null},metadata:null,
    })),
  };
  const preview = calculateExplainableAdditionalContribution(policy);
  const rows = preview.rows.map(row => allocation(row.allocationKey,row.allocationKrw,{
    ...row,currency:row.allocationKey==="BUY"?"USD":"KRW",targetWeightPct:row.targetWeightBps/100,
  }));
  const basis = scenario(rows,rows.map(row=>holding(row,row.allocationKey==="BUY"?20:90000)),{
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
  assert.equal(plan.result.remainingKrw,50);
  const limited = projectContributionOrderPlan(basis,{...defaultContributionOrderSettings,useCashLimits:true,cashByWallet:{"account:KRW":"49"}});
  assert.deepEqual(limited.sales,[]);
  assert.deepEqual(limited.conditionalBuys,[]);
});
test("a whole-lot upfront order exhausts the common ordinary budget across settlement and FX", () => {
  const policy = {
    cashAmountKrw:100000, minimumExecutionRatioPct:50, trimDriftThresholdPct:12,
    rows:[["EXIT",0],["KR",5000],["US",5000]].map(([key, weight]) => ({
      allocationKey:key, targetWeightBps:weight, currentValueKrw:100000, costBasisKrw:80000,
      assetType:"etf", maAssetClass:"thematic", maRuleEnabled:true, buyable:true, metadata:null,
      ma120Evidence:{status:"below_ma",distanceFromMaPct:-8},
    })),
  };
  const allocationPlan = calculateExplainableAdditionalContribution(policy);
  assert.equal(allocationPlan.generalProceedsKrw,100000);
  assert.equal(allocationPlan.totalAllocatedKrw,50000);
  const rows = allocationPlan.rows.map(row => allocation(row.allocationKey,row.allocationKrw,{
    ...row, targetWeightPct:row.targetWeightBps/100,
    ...(row.allocationKey==="US" ? {currency:"USD", market:"us"} : {}),
  }));
  for (const [usdPrice,upfront] of [[10,45000],[40,0]]) {
    const basis = scenario(rows, rows.map(row => holding(row,row.currency==="USD" ? usdPrice : 100000)), {
      ...allocationPlan, rows, executionPolicy:policy,
    });
    const plan = projectContributionOrderPlan(basis,{...defaultContributionOrderSettings,useCashLimits:true,
      cashByWallet:{"account:KRW":"100000","account:USD":"0"}});
    assert.equal(plan.result.principalKrw,upfront);
    assert.equal(plan.sales[0].principalKrw,100000);
    assert.deepEqual(plan.conditionalBuys,[]);
    assert.equal(plan.settlementWallets[0].bMinor,100000);
    assert.deepEqual(plan.conversions.map(x=>[x.phase,x.krw]),usdPrice === 10 ? [["immediate",45000]] : []);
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

test("a deferred exit releases its target gap for ordinary funds under the original buying rules", () => {
  const inputRow = (key, value, weight, buyable) => ({
    allocationKey:key, currentValueKrw:value, targetWeightBps:weight, buyable, costBasisKrw:value,
    maRuleEnabled:true, maAssetClass:"thematic", assetType:"etf", metadata:null,
    ma120Evidence:{status:"below_ma", distanceFromMaPct:-5},
  });
  for (const [sellerWallet, heldQuantity, sellerPrice, sale, settledBuy, contingentBuy] of [
    ["other",1,100,0,50,0], ["account",0.5,200,0,50,0], ["account",1,100,100,0,100],
    ["account",2.5,40,80,0,80], ["account",2.5,40.25,80.5,0,80],
  ]) {
    const policy = {cashAmountKrw:100, minimumExecutionRatioPct:0, trimDriftThresholdPct:12,
      rows:[inputRow("EXIT",100,0,true), inputRow("BUY",80,6000,true), inputRow("LOCK",20,4000,false)]};
    const initial = calculateExplainableAdditionalContribution(policy);
    assert.equal(initial.totalAllocatedKrw,100);
    const rows = initial.rows.map(row => allocation(row.allocationKey,row.allocationKrw,{...row,
      targetWeightPct:row.targetWeightBps/100,accountCode:row.allocationKey==="EXIT"?sellerWallet:"account"}));
    const preview = {...initial, rows, executionPolicy: policy};
    const basis = scenario(rows, rows.map(row => holding(row,row.allocationKey==="EXIT"?sellerPrice:1,heldQuantity)), preview);
    assert.equal(basis.budgetKrw,0); // A initially occupies the buyer's entire target gap.
    const projected = projectContributionOrderPlan(basis,defaultContributionOrderSettings);
    assert.equal(projected.status,"ready");
    assert.equal(projected.sales.reduce((sum,order)=>sum+order.principalKrw,0),sale);
    assert.equal(projected.result.principalKrw,settledBuy);
    assert.equal(projected.conditionalBuys.reduce((sum,order)=>sum+order.principalKrw,0),contingentBuy);
    const displayed = buildContributionOrderResult(preview,basis,projected,false);
    assert.equal(displayed.orderBudgetKrw,settledBuy);
    assert.equal(displayed.heldBackKrw,100-settledBuy);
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
  assert.match(html,/재투자할 매도대금<\/dt><dd>100원/);
  assert.match(html,/현재 주문 가능 원금<\/dt><dd>0원/);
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
      assert.ok(markup.includes("지금 매수할 수 있는 금액</span><strong>" + won(sized.principalKrw) + "</strong>"));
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
      assert.doesNotMatch(detailRows[i].summary,/목표 매수액|주문 수량 조정/);
    }
    const missingRow = detailRows.find(row => row.key==="MISSING");
    assert.match(missingRow.summary, /단가·환율·단위 확인 필요/);
    assert.match(missingRow.summary, /수량 미확정/);
    assert.doesNotMatch(missingRow.summary, /0주|>0원</);
    const fractionRow = detailRows.find(row => row.key==="FRACTION");
    assert.ok(fractionRow.summary.includes(rules.FRACTION ? "0.9주" : "예산·주문 단위 적용 후 매수 수량 없음"));
    assert.ok(fractionRow.breakdown.includes("<dt>목표 매수액</dt><dd>125,000원"));
  }
});
