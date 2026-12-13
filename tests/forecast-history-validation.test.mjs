import assert from "node:assert/strict";
import { test } from "node:test";
import { comparePortfolioWindow } from "../src/lib/forecast/scenario-validation.ts";
import { runHistoricalValidation } from "../src/lib/forecast/history-validation.ts";
import { STATE_POLICY } from "../src/lib/forecast/state-input.ts";
import {
  historicalWindows,
  researchAxis,
  researchWindow,
  RETRO_END,
  runStudy,
} from "../src/lib/forecast/study.ts";
import { shiftRiskDate as shift } from "../src/lib/shared-domain/portfolio-risk-calendar.ts";
import { simulationExpectedServiceDates } from "../src/lib/shared-domain/simulation-market-calendar.ts";

const axis = researchAxis(RETRO_END);
const start = axis.at(-310);
function references() {
  const priceRows = [];
  for (const [market, ticker, currency, providerExchange, source] of [
    ["korea", "069500", "KRW", "KRX", "kis_domestic_itemchartprice"],
    ["us", "VOO", "USD", "AMS", "kis_overseas_dailyprice:AMS"],
  ]) {
    const days = simulationExpectedServiceDates([market], start, RETRO_END);
    for (const [i, day] of days.entries()) {
      const priceDate = shift(day, -1);
      const fetchedAt = shift(day, 1) + "T10:00:00Z";
      priceRows.push({
        market,
        ticker,
        currency,
        priceDate,
        providerExchange,
        source,
        fetchedAt,
        providerSymbol: ticker,
        closePrice: 100 + (i % 20),
        adjustedClosePrice: 100 + (i % 20),
        adjustedCloseProvider: "kis",
        adjustedCloseBasis: "provider_adjusted_close_v1",
        adjustedCloseSource: source + ":adjusted_v1",
        adjustedCloseFetchedAt: fetchedAt,
      });
    }
  }
  // The final source day is missing. A training window may carry the previous
  // quote, but scoring the exact same matrix as an outcome is forbidden.
  const fxRows = [];
  for (let rateDate = shift(start, -1); rateDate < shift(RETRO_END, -1); rateDate = shift(rateDate, 1))
    fxRows.push({ rateDate, usdKrw: "1350", status: "ok" });
  const observations = [];
  for (const [i, series] of STATE_POLICY.factors.entries()) {
    for (let date = "2024-01-01"; date < RETRO_END; date = shift(date, 1)) {
      if (i >= 3 && !date.endsWith("-01")) continue;
      observations.push({
        series,
        date,
        value: [5, 3, 1350, 100, 120][i],
        published: null,
        received: "2026-12-12T11:00:00Z",
        fingerprint: series + date,
      });
    }
  }
  return { priceRows, fxRows, observations, factors: [] };
}

function readOnly(data, calls) {
  return async (sql, params) => {
    assert.match(sql, /^select /i);
    calls.push({ sql, params });
    if (sql.includes("to_regclass")) return [{ installed: true }];
    if (sql.includes("from cairn_market.simulation_prices")) return data.priceRows;
    if (sql.includes("from fx_rates")) return data.fxRows;
    if (sql.includes("from global_market_factors")) return data.factors;
    if (sql.includes("from cairn_forecast.observations")) return data.observations;
    assert.fail("unexpected read");
  };
}

test("one read-only batch covers both versions without moving origins or counting paired seeds twice", async () => {
  const data = references();
  const calls = [];
  const seen = new Set();
  const result = await runHistoricalValidation(readOnly(data, calls), {
    onWindow(window) {
      const { version, cutoff, horizon, scores, features, training, outcome, weights }=window;
      const macro = version === STATE_POLICY.version;
      assert.equal(training.matrix.length, macro ? 252 : 90);
      assert.equal(training.requestedServiceDates.at(-1), cutoff);
      assert.equal(outcome.requestedServiceDates[0], cutoff);
      assert.equal(outcome.matrix.length, horizon);
      assert.deepEqual(
        weights.map((w) => w.weightBps),
        [5000, 5000],
      );
      assert.deepEqual(
        scores.map((s) => s.seedMode),
        ["primary", "alternate"],
      );
      assert.equal(scores[0].outcomeMatrixHash, scores[1].outcomeMatrixHash);
      assert.equal(scores[0].factorHash, scores[1].factorHash);
      assert.equal(Boolean(features), macro);
      if (macro) assert.ok(features.currentDates.every((d) => d < cutoff));
      if(macro && ![...seen].some(k=>k.startsWith(version+"/"))){
        const paired=comparePortfolioWindow(window,"policy");
        assert.equal(paired.length,2);
        assert.ok(paired.every(p=>Number.isFinite(p.crps)&&Number.isFinite(p.brier)));
        assert.throws(()=>comparePortfolioWindow({...window,scores:[scores[0],scores[0]]},"policy"),/comparison_window/);
        assert.throws(()=>comparePortfolioWindow({...window,scores:[{...scores[0],inputMatrixHash:"bad"},scores[1]]},"policy"),/comparison_evidence/);
        assert.throws(()=>comparePortfolioWindow({...window,features:{...features,current:{...features.current,fx:1200}}},"policy"),/comparison_evidence/);
      }
      seen.add([version, horizon, cutoff].join("/"));
    },
  });
  assert.equal(calls.length, 5);
  assert.equal(result.groups.length, 6);
  assert.equal(
    result.groups.reduce((sum, group) => sum + group.scored, 0),
    seen.size,
  );
  for (const group of result.groups) {
    const { version, horizon, attempted, scored, blocked, comparisons, matched } = group;
    const macro = version === STATE_POLICY.version;
    assert.equal(attempted, historicalWindows(axis, horizon, macro ? 252 : 90).length);
    assert.equal(attempted, scored + blocked.training + blocked.outcome + blocked.macro);
    if (horizon === 21) {
      assert.ok(scored > 0);
      assert.equal(blocked.outcome, 1);
      assert.equal(group.last, axis.at(-22));
      assert.equal(group.commonCount, macro ? scored : 0);
      assert.equal(matched?.count ?? null, macro ? scored : null);
    }
    for (const model of comparisons) {
      assert.equal(model.count, scored);
      assert.equal(model.nonOverlappingCount, scored);
      assert.equal(model.seedSensitivity.count, scored);
    }
  }
});

test("cutoff and vintage bounds survive a shared input batch", () => {
  const rows = references();
  assert.ok(researchWindow(rows, axis, RETRO_END, 90, true));
  assert.equal(researchWindow(rows, axis, RETRO_END, 90, false), null);
  const cutoff = axis.at(-22);
  rows.factors = [shift(cutoff, -200), shift(cutoff, -1), cutoff, RETRO_END].map((releaseDate) => ({
    releaseDate,
  }));
  const input = researchWindow(rows, axis, cutoff, 90, true);
  assert.deepEqual(input.factorRows, [{ releaseDate: shift(cutoff, -1) }]);
  const duplicate = rows.priceRows.find((p) => p.priceDate >= cutoff);
  rows.priceRows.push(duplicate);
  assert.deepEqual(researchWindow(rows, axis, cutoff, 90, true), input);
});

test("daily gaps yield to clean origins in the same batch while saved and cooling windows stay excluded", async () => {
  const calls = [];
  const read = readOnly(references(), calls);
  const windows = historicalWindows(axis, 21);
  const saved = [];
  const query = async (sql, params) => {
    if (sql.includes("from cairn_forecast.runs"))
      return [{ kind: "retro", cutoff: windows[1].cutoff, horizon: 21, pending: false }];
    if (sql.includes("select summary"))
      return [{ issues: ["retro_training_missing_" + windows[2].cutoff + ":21"] }];
    if (sql.startsWith("insert into cairn_forecast.runs")) {
      assert.equal(params[4], "retro");
      const pair = JSON.parse(params[8]);
      assert.deepEqual(
        pair.map((r) => r.alternate),
        [false, true],
      );
      saved.push({ cutoff: params[5], horizon: params[6] });
      return [{}, {}];
    }
    return read(sql, params);
  };
  const result = await runStudy(query, { day: "2026-12-14", id: "test" }, Date.now() + 60000);
  assert.equal(calls.length, 4);
  assert.ok(calls.every((c) => c.params.length <= 30));
  assert.ok(result.issues.includes("retro_outcome_missing_" + windows[0].cutoff + ":21"));
  assert.equal(result.retrospective, 2 * saved.length);
  assert.equal(result.issued, 0);
  assert.deepEqual(
    saved
      .filter((w) => w.horizon === 21)
      .map((w) => w.cutoff)
      .sort(),
    [windows[3].cutoff, windows[4].cutoff].sort(),
  );
  for (const horizon of [21, 63, 126]) assert.ok(saved.filter((w) => w.horizon === horizon).length <= 2);
});
