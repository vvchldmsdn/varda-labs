import assert from "node:assert/strict";
import { test } from "node:test";
import { readyOwnerMatrix, ownerWeights } from "./support/simulation-owner-ready-matrix.mjs";
import { buildForecastSnapshot, scoreForecast, summarizeForecastScores } from "../src/lib/forecast/engine.ts";
import { logGrowthCRPS } from "../src/lib/forecast/engine-scoring.ts";
import { prepareSimulationResearchPaths, executeSimulationResearchPathsFromPrepared } from "../src/lib/simulation-research-execution-core.ts";
import { buildSimulationOwnerEconomicResearch } from "../src/lib/simulation-owner-economic-research.ts";
import { calculateWeightedObservedHistoricalOutcome } from "../src/lib/simulation-historical-outcome-engine.ts";

const matrix = readyOwnerMatrix();
const weights = ownerWeights([6000, 3000, 1000]);
const day = offset => new Date(Date.UTC(2026, 0, 1 + offset)).toISOString().slice(0, 10);
const factorRows = matrix.requestedServiceDates.flatMap((date, i) => [
  ["usdkrw", 1300 + i * 0.7 + Math.sin(i / 5) * 4],
  ["us_10y_yield", 4 + Math.sin(i / 7) * 0.08],
  ["us_10y2y_curve", 0.2 + Math.cos(i / 9) * 0.04],
].map(([factorKey, value]) => ({ factorKey, value, factorDate: date, periodEndDate: date,
  releaseDate: date, volatility20dPct: 1 })));
const input = { matrix, weights, factorRows, account: "all", horizons: [21] };
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-10, `${actual} != ${expected}`);

function realized(n = 21, width = 3) {
  const made = readyOwnerMatrix({ instrumentCount: width });
  made.requestedServiceDates = Array.from({ length: n + 1 }, (_, i) => day(90 + i));
  made.matrix = Array.from({ length: n }, (_, i) => ({
    previousServiceDate: day(90 + i), serviceDate: day(91 + i),
    cells: made.matrix[0].cells.map((cell, j) => ({
      ...cell, value: i === 0 ? [0.1, 0, 0][j] : i === 1 ? [-0.2, -0.1, 0][j] : 0,
      previous: { ...cell.previous, sourcePriceDate: day(90 + i) },
      current: { ...cell.current, sourcePriceDate: day(91 + i) },
    })),
  }));
  Object.assign(made.summary, { requestedServiceDateCount: n + 1, matrixRowCount: n, totalCellCount: n * width, readyCellCount: n * width });
  return made;
}

test("forecast terminal log CRPS agrees with independent pairwise expectation and rejects missing draws", () => {
  const draws = [-0.4, -0.1, -0.1, 0, 0.03, 0.11];
  for (const y of [-1, -0.1, 0, 0.04, 2]) {
    const expected = draws.reduce((sum, x) => sum + Math.abs(x - y), 0) / draws.length -
      draws.flatMap(x => draws.map(z => Math.abs(x - z))).reduce((sum, x) => sum + x, 0) / (2 * draws.length ** 2);
    close(logGrowthCRPS(draws, y), expected);
  }
  assert.throws(() => logGrowthCRPS([1, 0], 0));
  assert.throws(() => logGrowthCRPS([], 0));
  assert.throws(() => logGrowthCRPS([null], 0));
});

test("forecast uses actual per-horizon bootstrap and economic paths, excluding releases at or after cutoff", () => {
  const snapshot = buildForecastSnapshot(input);
  assert.equal(snapshot.economicReason, null);
  assert.equal(snapshot.models.length, 5);
  const mutated = factorRows.map(row => row.releaseDate >= day(90) ? { ...row, value: -9e9 } : row);
  mutated.push({ ...factorRows[0], releaseDate: day(91), value: NaN });
  assert.deepEqual(buildForecastSnapshot({ ...input, factorRows: mutated.reverse(), weights: [...weights].reverse() }), snapshot);
  const prepared = prepareSimulationResearchPaths({ matrix, horizon: 21, pathCount: 1000, seed: 0x56415244, expectedBlockLength: 5 });
  const bootstrap = executeSimulationResearchPathsFromPrepared({ prepared, weights, scenarioId: "example", scenarioVersion: "1", samplePathCount: 12 });
  const economic = buildSimulationOwnerEconomicResearch({ ...input, horizon: 21, ownerExecutionReady: true });
  for (const [model, reference] of [["bootstrap", bootstrap], ["economic", economic]]) {
    assert.equal(reference.status, "ready");
    const row = snapshot.models.find(item => item.model === model);
    close(row.medianPct, reference.terminal.p50ReturnPct);
    close(row.intervals[1].lowerPct, reference.terminal.p10Index - 100);
    close(row.intervals[1].upperPct, reference.terminal.p90Index - 100);
    close(row.lossProbability * 100, reference.terminal.lossProbabilityPct);
    close(row.mddP50Pct, reference.terminal.maxDrawdownP50Pct);
    close(row.mddP90Pct, reference.terminal.maxDrawdownP90Pct);
  }
  const alternate = buildForecastSnapshot({ ...input, alternateSeed: true });
  for (const [i, row] of alternate.models.entries()) {
    assert.notEqual(row.seed, snapshot.models[i].seed);
    assert.notEqual(row.sortedLogGrowthF64LE, snapshot.models[i].sortedLogGrowthF64LE);
  }
  assert.equal(alternate.inputMatrixHash, snapshot.inputMatrixHash);
  assert.equal(alternate.factorHash, snapshot.factorHash);
});

test("deferred forecast scores preserve frozen weights, gross buy-and-hold outcomes, interval scores and joint loss", () => {
  const snapshot = buildForecastSnapshot({ ...input, factorRows: [], horizons: [126, 21, 63] });
  assert.equal(snapshot.economicReason, "current_factor_state_missing");
  assert.deepEqual(snapshot.horizons, [21, 63, 126]);
  assert.equal(snapshot.models.length, 12);
  assert.ok(JSON.stringify(snapshot).length < 180_000);
  const copy = JSON.parse(JSON.stringify(snapshot));
  for (const horizon of [21, 63, 126]) {
    const outcome = realized(horizon);
    const score = scoreForecast(copy, outcome, horizon);
    assert.deepEqual(score, scoreForecast(snapshot, outcome, horizon));
    const observed = calculateWeightedObservedHistoricalOutcome(outcome.matrix, [6000, 3000, 1000]);
    close(score.actual.returnPct, -10.2);
    close(score.actual.returnPct, observed.terminalReturnPct);
    close(score.actual.mddPct, observed.maxDrawdownPct);
    close(score.actual.mddPct, (1 - 0.898 / 1.06) * 100);
    assert.equal(score.actual.durationSteps, horizon - 1);
    assert.equal(score.actual.jointDownside, true);
    assert.equal(score.actual.loss, true);
    for (const scored of score.models) {
      const row = snapshot.models.find(m => m.model === scored.model && m.horizon === horizon);
      close(scored.metrics.jointDownsideBrier, (1 - row.jointDownsideProbability) ** 2);
      close(scored.metrics.lossBrier, (1 - row.lossProbability) ** 2);
      close(scored.metrics.durationErrorSteps, Math.abs(row.durationP50Steps - (horizon - 1)));
      close(scored.assets[2].lossBrier, row.assets[2].lossProbability ** 2);
      for (const [i, band] of scored.metrics.intervals.entries()) {
        const { lowerPct, upperPct } = row.intervals[i];
        const missed = Math.max(0, lowerPct + 10.2, -10.2 - upperPct);
        close(band.widthPctPoints, upperPct - lowerPct);
        close(band.intervalScorePctPoints, upperPct - lowerPct + [4, 10, 20][i] * missed);
        assert.equal(band.coverage, Number(!missed));
      }
    }
  }
});

test("forecast rejects missing, duplicate, stale or mismatched evidence instead of replacing returns", () => {
  assert.throws(() => buildForecastSnapshot({ ...input, weights: [weights[0], weights[0], weights[2]] }), /identity/);
  assert.throws(() => buildForecastSnapshot({ ...input, horizons: [21, 21] }), /horizon/);
  const snapshot = buildForecastSnapshot({ ...input, factorRows: [] });
  assert.throws(() => scoreForecast(snapshot, realized(63), 21), /matrix/);
  const wrongScope = realized();
  wrongScope.instruments = wrongScope.instruments.map(row => ({ ...row, currency: "USD" }));
  assert.throws(() => scoreForecast(snapshot, wrongScope, 21), /identity/);
  const missing = realized();
  missing.matrix[7].cells[1].value = null;
  assert.throws(() => scoreForecast(snapshot, missing, 21), /matrix/);
  const mismatch = realized();
  mismatch.requestedServiceDates[0] = day(89);
  assert.throws(() => scoreForecast(snapshot, mismatch, 21), /window/);
  const damaged = structuredClone(snapshot);
  damaged.models[0].sortedLogGrowthF64LE = "";
  assert.throws(() => scoreForecast(damaged, realized(), 21), /distribution/);
  const reweighted = structuredClone(snapshot);
  reweighted.weights[0].weightBps -= 1;
  reweighted.weights[1].weightBps += 1;
  assert.throws(() => scoreForecast(reweighted, realized(), 21), /binding/);
  assert.throws(() => scoreForecast({ ...snapshot, models: snapshot.models.slice(0, 2) }, realized(), 21), /distribution/);
});

test("forecast common draws isolate drift and filtered volatility and single-asset joint downside stays absent", () => {
  const constant = readyOwnerMatrix({ instrumentCount: 1 });
  for (const row of constant.matrix) row.cells[0].value = 0.001;
  const snapshot = buildForecastSnapshot({ ...input, matrix: constant, weights: ownerWeights([10000]), factorRows: [] });
  const score = scoreForecast(snapshot, realized(21, 1), 21);
  for (const row of snapshot.models) {
    const days = ["mean_shrink", "combined"].includes(row.model) ? 10.5 : 21;
    close(row.medianPct, (1.001 ** days - 1) * 100);
    assert.equal(row.jointDownsideProbability, null);
  }
  assert.equal(score.actual.jointDownside, null);
  assert.ok(score.models.every(row => row.metrics.jointDownsideBrier === null));
});

test("forecast comparison pairs only common origins, counts disjoint windows and separates seeds, periods and loss bins", () => {
  const single = scoreForecast(buildForecastSnapshot(input), realized(), 21);
  const rows = Array.from({ length: 10 }, (_, i) => ({
    ...single, cutoff: day(90 + i * 11), end: day(111 + i * 11),
    models: single.models.filter(row => row.model !== "economic" || i < 3),
  }));
  const alternate = { ...rows[0], seedMode: "alternate" };
  const summary = summarizeForecastScores([alternate, ...rows.toReversed()]);
  const main = summary.find(row => row.model === "combined" && row.seedMode === "primary");
  const economic = summary.find(row => row.model === "economic" && row.seedMode === "primary");
  assert.equal(main.count, 10);
  assert.equal(main.seedSensitivity.count, 1);
  assert.deepEqual(main.seedSensitivity.primaryDelta, main.seedSensitivity.alternateDelta);
  assert.equal(main.nonOverlappingCount, 5);
  assert.equal(main.blocks.length, 2);
  assert.equal(main.blocks.replicates, 1000);
  for (const bound of main.blocks.logCRPSDelta95) close(bound, main.delta.logCRPS);
  assert.equal(main.lossBins.reduce((sum, row) => sum + row.count, 0), 10);
  assert.equal(main.periods.length, 2);
  assert.equal(economic.count, 3);
  assert.equal(economic.unavailableCount, 7);
  assert.equal(economic.nonOverlappingCount, 2);
  assert.equal(economic.blocks.logCRPSDelta95, null);
  assert.equal(summary.find(row => row.seedMode === "alternate").count, 1);
  assert.deepEqual(summarizeForecastScores([]), []);
  assert.throws(() => summarizeForecastScores([rows[0], rows[0]]), /unpaired/);
  assert.throws(() => summarizeForecastScores([rows[0], { ...alternate, inputMatrixHash: "other" }]), /unpaired/);
});
