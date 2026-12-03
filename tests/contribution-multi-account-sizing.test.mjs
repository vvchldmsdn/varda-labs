import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultContributionOrderRule, defaultContributionOrderSettings, projectContributionOrderPlan } from "../src/lib/cairn-v2/contribution-order-plan.ts";

function buy(key, account, price, targetKrw = 41, maxBuyKrw = 50, currency = "KRW") {
  return { key, walletKey: account + ":" + currency, accountName: account, name: key, ticker: key, market: currency,
    currency, unit: "share", targetKrw, maxBuyKrw, trimKrw: 0, quantity: 0, price };
}

function plan(rows, settings = defaultContributionOrderSettings, usdKrw = 1000) {
  return projectContributionOrderPlan({ rows, budgetKrw: 100, minimumPrincipalKrw: 80, usdKrw, unavailable: [] }, settings);
}

test("two accounts share one 80 floor and one 82 preference across native lots", () => {
  const rows = [buy("P", "a", 8), buy("Q", "b", 12)];
  for (const ordered of [rows, [...rows].reverse()]) {
    const { result } = plan(ordered);
    assert.equal(result.status, "exact");
    assert.deepEqual(result.orders.map(row => [row.key, row.quantity, row.principalKrw]), [["P", "6", 48], ["Q", "3", 36]]);
    assert.equal(result.principalKrw, 84);
    assert.equal(result.remainingKrw, 16);
  }
});

test("shared principal uses neither fees nor cash from an unfunded account", () => {
  const rows = [buy("P", "a", 8), buy("Q", "b", 12)];
  const settings = { useCashLimits: true, cashByWallet: { "a:KRW": "43", "b:KRW": "51" },
    rules: { P: { ...defaultContributionOrderRule, fee: "3" }, Q: { ...defaultContributionOrderRule, fee: "3" } } };
  const { result } = plan(rows, settings);
  assert.equal(result.status, "exact");
  assert.equal(result.principalKrw, 80);
  assert.deepEqual(result.orders.map(row => row.spentMinor), [35,51]);
  assert.equal(result.feesKrw, 6);
  const funded = plan(rows, { ...settings, cashByWallet: { "a:KRW": "100" } }).result;
  assert.deepEqual(funded.orders.map(row => row.key), ["P"]);
});

test("foreign asset orders are settled from cash in their own accounts", () => {
  const rows = [buy("P", "a", 8), buy("Q", "b", "0.012", 41, 50, "USD")];
  const settings = { useCashLimits: true, cashByWallet: { "a:KRW": "50", "b:USD": "0.05" }, rules: {} };
  const { result, conversions } = plan(rows, settings);
  assert.equal(result.status, "exact");
  assert.ok(result.spentKrw <= 100);
  assert.ok(result.orders.find(row => row.key === "Q").spentMinor <= 5);
  assert.deepEqual(conversions, []);
});

test("a mixed-wallet fallback reserves each account's whole-won FX debit", () => {
  const usdKrw = 48.6, budgetKrw = 32;
  const rows = [buy("AK", "a", 5, 11, 12), buy("AU", "a", 0.1, 8, 13, "USD"),
    buy("BK", "b", 3, 11, 8), buy("BU", "b", 0.06, 8, 17, "USD")];
  const settings = { useCashLimits: true, cashByWallet: { "a:KRW": "18", "a:USD": "0.13", "b:KRW": "10", "b:USD": "0.05" }, rules: {} };
  const { result, conversions } = projectContributionOrderPlan({ rows, budgetKrw, minimumPrincipalKrw: 25, usdKrw, unavailable: [] }, settings);
  const nativeCost = result.orders.reduce((sum, order) => sum + order.spentMinor * (order.currency === "USD" ? usdKrw / 100 : 1), 0);
  const fxCost = conversions.reduce((sum, fx) => sum + (fx.from === "KRW" ? 1 : -1) * (fx.krw - fx.usdMinor * usdKrw / 100), 0);
  assert.equal(result.status, "approximate");
  assert.ok(result.principalKrw > 0);
  assert.ok(nativeCost + fxCost <= budgetKrw);
});
