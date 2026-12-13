import assert from "node:assert/strict";
import { test } from "node:test";
import { portfolioScenarios } from "../src/lib/cairn-v2/portfolio-scenarios.ts";
import { assessStates, conditionalPlan } from "../src/lib/forecast/conditional.ts";
import { advancePortfolioState, buildPortfolioPaths } from "../src/lib/forecast/portfolio-paths.ts";
import { createMulberry32 } from "../src/lib/shared-domain/simulation-prng.ts";
import { buildStationaryBootstrapDrawPlan } from "../src/lib/shared-domain/simulation-stationary-bootstrap.ts";
import { readyJointMatrix } from "./support/simulation-ready-joint-matrix.mjs";
import { readyOwnerMatrix } from "./support/simulation-owner-ready-matrix.mjs";

test("bounds allocations before processing portfolio inputs",()=>{
  for(const [pathCount,horizon] of [[1001,126],[1000,127],[1000,0]]){
    assert.throws(()=>portfolioScenarios({matrix,weights:[],pathCount,horizon}),/portfolio_budget/);
  }
});

const options = { seed: 0x56415244, horizon: 63, pathCount: 12, expectedBlockLength: 5 };
const matrix = readyJointMatrix({ returnStepCount: 252 });
const levels = matrix.requestedServiceDates.map((_, i) => ({
  usRate: 4 - Math.floor(i / 50) / 4,
  krRate: 3 + Math.floor(i / 100) / 4,
  fx: 1200 + Math.sin(i / 4) * 25 + i / 3,
  inflation: 2 + Math.floor(i / 21) / 10,
  production: -1 + Math.cos(Math.floor(i / 21)),
}));
const features = { axis: matrix.requestedServiceDates, states: levels.slice(0, -1), current: levels.at(-1) };
const policy = { ...options, mode: "policy", matrix, features };
const mean = (values) => values.reduce((sum, x) => sum + x, 0) / values.length;
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-10, `${a} != ${b}`);

test("adjusted paths use shared whole-row draws, half log drift and the final EWMA volatility", () => {
  for (const history of [readyOwnerMatrix(), matrix, readyJointMatrix({ returnStepCount: 504 })]) {
    const input = { ...options, matrix: history, mode: "adjusted" };
    const result = buildPortfolioPaths(input);
    const draws = buildStationaryBootstrapDrawPlan(input).paths.flatMap((path) => path.draws);
    assert.deepEqual(
      result.indices,
      Uint16Array.from(draws, (draw) => draw.sourceRowIndex),
    );
    assert.deepEqual(
      result.blockStarts,
      Uint8Array.from(draws, (draw) => draw.blockStart),
    );
    assert.equal(result.states, null);
    for (let i = 0; i < history.instruments.length; i++) {
      const raw = history.matrix.map((row) => Math.log1p(row.cells[i].value));
      const drift = mean(raw);
      const squares = raw.map((value) => (value - drift) ** 2);
      const filteredVariance = squares.reduce((v, x) => 0.94 * v + 0.06 * x, mean(squares));
      const adjusted = result.growthTable.map((row) => Math.log(row[i]));
      close(mean(adjusted), drift / 2);
      close(mean(adjusted.map((value) => (value - drift / 2) ** 2)), filteredVariance);
    }
  }
});

test("policy restarts use the simulated state, with every source move and reference FX aligned to one return row", () => {
  const result = buildPortfolioPaths(policy);
  assert.deepEqual(buildPortfolioPaths(policy), result);
  assert.notDeepEqual(result.indices, conditionalPlan({ ...options, ...features }).conditioned);
  const random = createMulberry32(options.seed);
  const packet = JSON.parse(JSON.stringify(features));
  let state;
  for (let i = 0; i < result.indices.length; i++) {
    const first = i % options.horizon === 0;
    if (first) state = packet.current;
    const restart = first || random() < 1 / options.expectedBlockLength;
    assert.equal(result.blockStarts[i], Number(restart));
    const index = result.indices[i];
    if (restart) {
      const { weights } = assessStates(features.states, state);
      const u = random();
      assert.equal(
        index,
        weights.cdf.findIndex((value) => value > u),
      );
    } else assert.equal(index, (result.indices[i - 1] + 1) % 252);
    assert.deepEqual(
      result.growthTable[index],
      matrix.matrix[index].cells.map((cell) => 1 + cell.value),
    );
    const before = levels[index],
      after = levels[index + 1];
    const next = result.states[i];
    close(next.fx / state.fx, after.fx / before.fx);
    for (const key of ["usRate", "krRate", "inflation", "production"])
      close(next[key] - state[key], after[key] - before[key]);
    state = advancePortfolioState(state, packet, index);
    assert.deepEqual(state, next);
  }
});

test("only measured transitions are sampled, gaps force new blocks and never become zero changes", () => {
  const states = features.states.map((state, i) => (i < 63 ? null : state));
  const result = buildPortfolioPaths({
    ...policy,
    features: { ...features, states },
    expectedBlockLength: 252,
  });
  assert.equal(result.observed, 189);
  assert.ok(result.indices.every((i) => i >= 63));
  assert.ok(result.indices.includes(251));
  result.indices.forEach((source, i) => {
    if (i && result.indices[i - 1] === 251) assert.equal(result.blockStarts[i], 1);
  });
  const hole = features.states.map((state, i) => (i > 0 && i <= 63 ? null : state));
  assert.throws(
    () => buildPortfolioPaths({ ...policy, features: { ...features, states: hole } }),
    /insufficient_macro_history/,
  );
  assert.throws(
    () => advancePortfolioState(features.current, { ...features, states: hole }, 0),
    /invalid_macro_state/,
  );
});

test("policy requires aligned dates, cutoff, finite levels, adequate effective count and full source coverage", () => {
  for (const [patch, reason] of [
    [{ axis: features.axis.toReversed() }, /invalid_policy_binding/],
    [{ current: null }, /current_macro_state_missing/],
    [{ states: features.states.with(1, { ...levels[1], fx: 0 }) }, /invalid_macro_state/],
    [{ states: features.states.with(4, { ...levels[4], production: null }) }, /invalid_macro_state/],
    [{ states: Array(252).fill(levels[0]).with(1, features.current) }, /insufficient_macro_effective_count/],
  ])
    assert.throws(() => buildPortfolioPaths({ ...policy, features: { ...features, ...patch } }), reason);
  assert.throws(
    () => buildPortfolioPaths({ ...policy, matrix: readyOwnerMatrix() }),
    /invalid_policy_binding/,
  );
  for (const patch of [
    { seed: -1 },
    { pathCount: 10000, horizon: 126 },
    { mode: "other" },
    { expectedBlockLength: 0 },
  ])
    assert.throws(() => buildPortfolioPaths({ ...policy, ...patch }), /invalid_portfolio_plan/);
  for (const patch of [{ value: null }, { value: -1 }, { value: NaN }, { previous: { status: "missing" } }]) {
    const broken = structuredClone(matrix);
    Object.assign(broken.matrix[5].cells[1], patch);
    for (const mode of ["adjusted", "policy"])
      assert.throws(
        () => buildPortfolioPaths({ ...policy, mode, matrix: broken }),
        /forecast_matrix_unavailable/,
      );
  }
});
