import test from "node:test";
import assert from "node:assert/strict";
import {
  defaultContributionOrderRule, defaultContributionOrderSettings, projectContributionOrderPlan,
} from "../src/lib/cairn-v2/contribution-order-plan.ts";

function buyer(key, price, targetKrw, priorityBuyKrw = 0, walletKey = "account:KRW") {
  return {key, name:key, ticker:key, market:"korea", accountName:"Account", walletKey, currency:"KRW", unit:"share",
    quantity:0, price, trimKrw:0, targetKrw, priorityBuyKrw, maxBuyKrw:targetKrw};
}
function sale(key, net, prioritySale, walletKey = "account:KRW") {
  return {...buyer(key, net, 0, 0, walletKey), quantity:1, trimKrw:net, fullExit:true, prioritySale};
}
function plan(rows, budgetKrw = 0, rules = {}) {
  return projectContributionOrderPlan({budgetKrw, rows, usdKrw:1300, unavailable:[]},
    {...defaultContributionOrderSettings, rules});
}

test("profitable sale proceeds are withdrawn even with same-wallet targets and no new cash", () => {
  const result = plan([sale("exit",100000,false),buyer("first",10000,50000),buyer("second",10000,30000)]);
  assert.equal(result.result.spentKrw,0);
  assert.deepEqual(result.conditionalBuys,[]);
  assert.deepEqual(result.settlementWallets.map(row=>[row.aMinor,row.bMinor]),[[0,100000]]);
});

test("withdrawal proceeds cannot bridge a loss-funded order or its fee", () => {
  const rules = {buy:{...defaultContributionOrderRule, fee:"2"}};
  const result = plan([sale("A",50,true),sale("B",60,false),buyer("buy",100,110,50)],0,rules);
  assert.equal(result.result.spentKrw,0);
  assert.deepEqual(result.sales.map(row=>row.key),["B"]);
  assert.deepEqual(result.conditionalBuys,[]);
  assert.deepEqual(result.settlementWallets.map(row=>[row.aMinor,row.bMinor]),[[0,60]]);
  assert.equal(result.reservedKrw,0);
});

test("available new cash can supplement a loss sale only within its account", () => {
  const source = sale("A",60,true);
  const target = buyer("lot",100,100);
  for (const [wallet,limit,quantity] of [["account:KRW","40","1"],["account:KRW","39",null],["another:KRW","40",null]]) {
    const result = projectContributionOrderPlan({budgetKrw:40, rows:[source,{...target,walletKey:wallet}],usdKrw:1300,unavailable:[]},
      {...defaultContributionOrderSettings,useCashLimits:true,cashByWallet:{[wallet]:limit}});
    assert.equal(result.result.spentKrw,0);
    assert.equal(result.conditionalBuys[0]?.quantity ?? null,quantity);
    assert.equal(result.reservedKrw,quantity ? 40 : 0);
    assert.deepEqual(result.sales.map(row=>row.key),quantity ? ["A"] : []);
  }
});

test("a profitable full exit's sale fee is taken out before its general proceeds reach orders", () => {
  const result = plan([sale("B",102,false),buyer("lot",100,102)],0,{
    B:{...defaultContributionOrderRule,fee:"3"},
  });
  assert.equal(result.sales[0].principalKrw,102);
  assert.equal(result.sales[0].feeMinor,3);
  assert.equal(result.conditionalBuys.length,0);
  assert.equal(result.settlementWallets[0].bMinor,99);
});

test("native settlement cannot pull proceeds or new cash across separate accounts", () => {
  const result = plan([sale("other-B",80,false,"other:KRW"),sale("A",50,true),buyer("lot",100,100,50)]);
  assert.deepEqual(result.sales.map(row=>row.key),["other-B"]);
  assert.deepEqual(result.conditionalBuys,[]);
  assert.deepEqual(result.settlementWallets.map(row=>[row.wallet,row.bMinor]),[["other:KRW",80]]);
});

test("the new cash needed after a loss sale is reserved while profitable proceeds are withdrawn", () => {
  const result = plan([sale("A",50,true),sale("B",50,false),buyer("lot",100,100,50)],50);
  assert.equal(result.result.spentKrw,0);
  assert.equal(result.result.remainingKrw,50);
  assert.equal(result.immediateOrderBudgetKrw,0);
  assert.equal(result.reservedKrw,50);
  assert.equal(result.settlementWallets[0].bMinor,50);
  assert.deepEqual(result.conditionalBuys.map(row=>row.quantity),["1"]);
});

test("a shared cash supplement is reserved once across competing wallets", () => {
  const rows = [
    sale("A1",50,true,"one:KRW"),buyer("buy1",100,100,50,"one:KRW"),
    sale("A2",50,true,"two:KRW"),buyer("buy2",100,100,50,"two:KRW"),
  ];
  const result = plan(rows,50);
  assert.equal(result.sales.length,1);
  assert.equal(result.result.spentKrw,0);
  assert.equal(result.conditionalBuys.reduce((sum,row)=>sum+row.spentKrw,0),100);
  assert.equal(result.reservedKrw,50);
  assert.equal(result.approximateReinvestment,true);
});

test("new money covers today's fee and the entire profitable sale stays in cash", () => {
  const rows = [sale("exit",100,false),buyer("buy",50,100)];
  const result = projectContributionOrderPlan({budgetKrw:55, ordinaryBudgetKrw:100, rows, usdKrw:1300, unavailable:[]},
    {...defaultContributionOrderSettings,rules:{buy:{...defaultContributionOrderRule,fee:"5"}}});
  assert.deepEqual(result.result.orders.map(row=>[row.principalKrw,row.feeKrw]),[[50,5]]);
  assert.equal(result.conditionalBuys.length,0);
  assert.equal(result.settlementWallets[0].bMinor,100);
});

test("a second ticket fee cannot silently reduce combined principal or spend unreceived proceeds", () => {
  const rows = [sale("sold",40,true),buyer("buy",25,100)];
  const rule = {buy:{...defaultContributionOrderRule,fee:"2"}};
  const result = plan(rows,62,rule);
  assert.equal(result.result.spentKrw,0);
  assert.deepEqual(result.conditionalBuys.map(row => [row.quantity,row.principalMinor,row.feeMinor]),[["4",100,2]]);
  assert.equal(result.reservedKrw,62);
  assert.equal(result.immediateOrderBudgetKrw,0);
  assert.equal(result.settlementWallets[0].aMinor,0);
});

test("at equal settlement principal and target error, selects the basket that can spend settled funds earlier", () => {
  const rows = [sale("sold",8,true),...[[6,15,18],[2,2,2],[4,1,4]].map(([price,target,cap],index) => ({
    ...buyer(String(index),price,target),maxBuyKrw:cap,
  }))];
  const result = plan(rows,11);
  assert.equal(result.result.spentKrw,10);
  assert.equal(result.conditionalBuys.reduce((sum,row) => sum+row.principalKrw,0),8);
  assert.equal(result.reservedKrw,0);
  assert.equal(result.result.allocationErrorKrw,6);
});

test("net profitable USD proceeds stay in cents while new won buy an eligible same-account lot", () => {
  const usd = {...sale("EXIT",103,false),price:1.03,trimKrw:1339,currency:"USD",walletKey:"account:USD"};
  const result = plan([usd,buyer("BUY",50,100)],100,{EXIT:{...defaultContributionOrderRule,fee:"0.03"}});
  assert.equal(result.result.spentKrw,100);
  assert.equal(result.sales[0].feeMinor,3);
  assert.deepEqual(result.conditionalBuys,[]);
  assert.deepEqual(result.conversions,[]);
  assert.deepEqual(result.settlementWallets.map(row => [row.currency,row.bMinor]),[["USD",100]]);
});
