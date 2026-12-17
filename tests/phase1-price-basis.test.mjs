import { test } from "node:test";
import assert from "node:assert/strict";
import { projectLabNativeEvents } from "../src/lib/investment-lab-native-events.ts";
import { buildInvestmentLabReturnEstimate } from "../src/lib/investment-lab-return-estimate.ts";
import { normalizeNativeResearchHistory } from "../src/lib/native-research-history.ts";
import { reportingReturnSeries } from "../src/lib/currency-valuation.ts";

test("the lab uses the same gross trade amount for actual and benchmark flows before falling back to dated FX", () => {
  const at = "2026-01-05T10:00:00.000Z";
  const event = { type: "buy", assetId: "asset", quantity: "0.12", currency: "USD", at,
    executionUnitPrice: { currency: "USD", amount: "590" }, settlementStatus: "unconfirmed",
    fractionalOrder: { amountKrw: "100000" }, fee: { amount: "100", currency: "KRW" }, netSettlementKrw: "99220" };
  const row = { accountId: "account", account: "brokerage", linkedAssetId: event.assetId, sequence: 1 };
  const rate = { base: "USD", quote: "KRW", rate: "1350", kind: "daily_reference", source: "fixture", observedAt: at, fetchedAt: at };
  const project = (patch, fx = [rate]) => projectLabNativeEvents([{ ...row, event: { ...event, ...patch } }], fx)[0];
  assert.equal(project({ reportedFxRate: "1400" }).amountKrw, "99120");
  assert.equal(project({ executionGrossKrw: "99120" }, []).amountKrw, "99120");
  assert.equal(project({ type: "sell", netSettlementKrw: undefined, fractionalOrder: { amountKrw: "100000", reportedFxRate: "1400" } }).amountKrw, "99120");
  assert.equal(project({}).amountKrw, "95580");
  assert.equal(project({}, []).amountKrw, null);
  assert.equal(project({ executionGrossKrw: "100000", reportedFxRate: "1400" }).amountKrw, null);
  assert.deepEqual(projectLabNativeEvents([{ ...row, event: { type: "dividend", at, amount: "2", currency: "USD" } }], [rate]), []);
});

test("ex-dividend fixture: matching raw closes show the price drop and a distinct adjusted series blocks the comparison", () => {
  const dates = ["2026-01-06", "2026-01-07"];
  const prices = ["2026-01-05", "2026-01-06"];
  // A synthetic 2-unit distribution lowers the raw close from 100 to 98.
  // An adjusted series of 98 to 98 must not turn this price loss into zero.
  const estimate = adjusted => buildInvestmentLabReturnEstimate({
    account: "brokerage", boundaryFlows: [], appliedFlows: [], eventRows: [],
    actualRows: dates.map((serviceDate, i) => ({ serviceDate, totalMarketValueKrw: i ? 98 : 100 })),
    scenarioRows: dates.map((serviceDate, i) => ({ serviceDate, valuationPriceDate: prices[i], investedMarketValueKrw: adjusted ? 100 : i ? 98 : 100 })),
    snapshotRows: dates.map(snapshotDate => ({ snapshotDate, account: "brokerage", cashValue: null, valuationBasis: "invested_positions_only" })),
    priceRows: prices.map((priceDate, i) => ({ priceDate, closePrice: i ? 98 : 100, adjustedClosePrice: 98,
      priceBasis: adjusted ? "provider_adjusted_close" : "kis_raw_close" })),
  });
  const raw = estimate(false);
  assert.equal(raw.status, "ready");
  assert.ok(Math.abs(raw.actualReturn + 0.02) < 1e-12);
  assert.equal(raw.actualReturn, raw.scenarioReturn);
  const mismatch = estimate(true);
  assert.deepEqual(mismatch.blockers, ["price_basis_mismatch"]);
  assert.equal(mismatch.differencePercentagePoints, null);
});

test("native research normalizes a 2-for-1 split once and leaves the ex-dividend decline in price returns", () => {
  const fetchedAt = "2026-01-09T00:00:00Z";
  const prices = ["200", "100", "98"].map((value, i) => ({
    exchangeDate: "2026-01-0" + (5 + i), value, source: "twelve_data", session: "regular",
    currency: "USD", basis: "raw", instrumentKey: "example", fetchedAt,
  }));
  const data = { status: "admitted", refreshDue: false, corporateActionCoverage: "complete", prices, corporateActions: [
    { type: "split", date: "2026-01-06", fromFactor: "2", toFactor: "1", source: "twelve_data", fetchedAt },
    { type: "dividend", date: "2026-01-07", amount: "2", source: "twelve_data", fetchedAt },
  ] };
  const history = normalizeNativeResearchHistory("example", data, fetchedAt);
  assert.deepEqual(history.points.map(row => row.price), ["100", "100", "98"]);
  const returns = reportingReturnSeries(history.points, "USD", [], 0);
  assert.deepEqual(returns.value.map(row => row.return), [0, -0.02]);
  assert.deepEqual(normalizeNativeResearchHistory("example", { ...data, corporateActionCoverage: "unknown" }, fetchedAt).points, []);
});
