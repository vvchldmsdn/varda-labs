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

test("net general proceeds buy same-wallet holdings at zero contribution and preserve ordinary cash reductions", () => {
  const result = plan([sale("exit",100000,false),buyer("first",10000,50000),buyer("second",10000,30000)]);
  assert.equal(result.result.spentKrw,0);
  assert.deepEqual(result.conditionalBuys.map(row=>[row.key,row.quantity]),[["first","5"],["second","3"]]);
  assert.deepEqual(result.settlementWallets.map(row=>[row.aMinor,row.bMinor]),[[0,20000]]);
});

test("a priority and a general sale jointly fund a single order, fee and wallet debit", () => {
  const rules = {buy:{...defaultContributionOrderRule, fee:"2"}};
  const result = plan([sale("A",50,true),sale("B",60,false),buyer("buy",100,110,50)],0,rules);
  assert.equal(result.result.spentKrw,0);
  assert.equal(result.sales.length,2);
  assert.deepEqual(result.conditionalBuys.map(row=>[row.quantity,row.principalMinor,row.feeMinor]),[["1",100,2]]);
  assert.deepEqual(result.settlementWallets.map(row=>[row.aMinor,row.bMinor]),[[0,8]]);
  assert.equal(result.reservedKrw,0);
});

test("new cash bridges a general-sale lot only across the same wallet", () => {
  const source = sale("B",60,false);
  const target = buyer("lot",100,100);
  for (const [wallet,limit,quantity] of [["account:KRW","40","1"],["account:KRW","39",null],["another:KRW","40",null]]) {
    const result = projectContributionOrderPlan({budgetKrw:40, rows:[source,{...target,walletKey:wallet}],usdKrw:1300,unavailable:[]},
      {...defaultContributionOrderSettings,useCashLimits:true,cashByWallet:{[wallet]:limit}});
    assert.equal(result.result.spentKrw,0);
    assert.equal(result.conditionalBuys[0]?.quantity ?? null,quantity);
    assert.equal(result.reservedKrw,quantity ? 40 : 0);
    assert.equal(result.settlementWallets[0].bMinor,quantity ? 0 : 60);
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

test("new cash remains uncommitted when pending B already bridges the priority lot", () => {
  const result = plan([sale("A",50,true),sale("B",50,false),buyer("lot",100,100,50)],50);
  assert.equal(result.result.spentKrw,0);
  assert.equal(result.result.remainingKrw,50);
  assert.equal(result.immediateOrderBudgetKrw,0);
  assert.equal(result.reservedKrw,0);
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

test("the ordinary budget covers fees on today's purchase before any general sale is reinvested", () => {
  const rows = [sale("exit",100,false),buyer("buy",50,100)];
  const result = projectContributionOrderPlan({budgetKrw:55, ordinaryBudgetKrw:100, rows, usdKrw:1300, unavailable:[]},
    {...defaultContributionOrderSettings,rules:{buy:{...defaultContributionOrderRule,fee:"5"}}});
  assert.deepEqual(result.result.orders.map(row=>[row.principalKrw,row.feeKrw]),[[50,5]]);
  assert.equal(result.conditionalBuys.length,0);
  assert.equal(result.settlementWallets[0].bMinor,100);
});
