import assert from "node:assert/strict";
import { test } from "node:test";
import { conditionalPlan } from "../src/lib/forecast/conditional.ts";
import { buildStationaryBootstrapDrawPlan } from "../src/lib/shared-domain/simulation-stationary-bootstrap.ts";
import { createMulberry32 } from "../src/lib/shared-domain/simulation-prng.ts";
import { readyJointMatrix } from "./support/simulation-ready-joint-matrix.mjs";

const base = Object.freeze({ usRate: 4, krRate: 3, fx: 1200, inflation: 2, production: -1 });
const other = Object.freeze({ usRate: 5, krRate: 2, fx: 1500, inflation: 3, production: 1 });
const options = { seed: 0x56415244, pathCount: 64, horizon: 63, expectedBlockLength: 5 };
const input = { ...options, current: base, states: Array(252).fill(base) };

test("constant macro states reproduce every shared stationary bootstrap draw, restart and circular continuation", () => {
  const reference = buildStationaryBootstrapDrawPlan({ ...options, matrix: readyJointMatrix({ returnStepCount: 252 }) });
  assert.equal(reference.status, "ready");
  const plan = conditionalPlan(input);
  const indices = reference.paths.flatMap(path => path.draws.map(draw => draw.sourceRowIndex));
  assert.ok(reference.paths.some(path => path.draws.some(draw => !draw.blockStart && draw.sourceRowIndex === 0)));
  assert.deepEqual(plan.control, Uint16Array.from(indices));
  assert.deepEqual(plan.matched, plan.control);
  assert.deepEqual(plan.conditioned, plan.control);
  assert.equal(plan.effectiveCount, 252);
  assert.equal(plan.reason, null);
  assert.deepEqual(conditionalPlan({ ...input, current: other }), plan);
  assert.notDeepEqual(conditionalPlan({ ...input, seed: 0 }).control, plan.control);
});

test("all five macro dimensions move the start distribution toward the cutoff, with half uniform mass", () => {
  const setup = { ...input, expectedBlockLength: 1 };
  const control = conditionalPlan(setup).control;
  // Two equal groups are two population standard deviations apart.
  const nearMass = 0.25 + 0.5 / (1 + Math.exp(-2));
  const expectedCount = 126 / (nearMass ** 2 + (1 - nearMass) ** 2);
  for (const key of Object.keys(base)) {
    const high = { ...base, [key]: other[key] };
    const states = [...Array(126).fill(base), ...Array(126).fill(high)];
    const a = conditionalPlan({ ...setup, states });
    const b = conditionalPlan({ ...setup, states, current: high });
    assert.deepEqual(a.control, control);
    assert.deepEqual(a.matched, control);
    assert.deepEqual(b.control, control);
    assert.ok(Math.abs(a.effectiveCount - expectedCount) < 1e-8, key);
    assert.ok(Math.abs(a.conditioned.filter(i => i < 126).length / control.length - nearMass) < 0.025, key);
    assert.ok(Math.abs(b.conditioned.filter(i => i >= 126).length / control.length - nearMass) < 0.025, key);
  }
  const fxStates = [...Array(126).fill(base), ...Array(126).fill({ ...base, fx: 4800 })];
  const midpoint = conditionalPlan({ ...setup, states: fxStates, current: { ...base, fx: 2400 } });
  assert.deepEqual(midpoint.conditioned, control);
});

test("paired starts use the same quantile and retain the original market time axis across missing states", () => {
  const states = input.states.map((_, i) => i % 4 === 0 ? null : i < 84 ? base : other);
  const starts = states.flatMap((state, i) => state ? [i] : []);
  const plan = conditionalPlan({ ...input, states });
  assert.deepEqual(plan, conditionalPlan({ ...input, states }));
  assert.equal(plan.observed, 189);
  assert.equal(plan.reason, null);
  const random = createMulberry32(options.seed);
  // One third of eligible starts match the cutoff, the rest differ by 3/sqrt(2) SD.
  const nearMass = 1 / 6 + 0.5 / (1 + 2 * Math.exp(-2.25));
  let missingContinuation = 0;
  for (let i = 0; i < plan.control.length; i++) {
    if (i % options.horizon === 0 || random() < 1 / options.expectedBlockLength) {
      const u = random();
      assert.equal(plan.control[i], Math.floor(u * 252));
      assert.equal(plan.matched[i], starts[Math.floor(u * 189)]);
      const k = u < nearMass ? 63 * u / nearMass : 63 + 126 * (u - nearMass) / (1 - nearMass);
      assert.equal(plan.conditioned[i], starts[Math.floor(k)]);
    } else {
      for (const arm of [plan.control, plan.matched, plan.conditioned]) {
        assert.equal(arm[i], (arm[i - 1] + 1) % 252);
      }
      if (!states[plan.conditioned[i]]) missingContinuation++;
    }
  }
  assert.ok(missingContinuation > 0);
  const equal = conditionalPlan({ ...input, states: states.map(state => state && base) });
  assert.deepEqual(equal.conditioned, plan.matched);
  assert.equal(equal.effectiveCount, 189);
});

test("missing, malformed or concentrated state evidence blocks the candidate without changing the 252-row control", () => {
  const control = conditionalPlan(input).control;
  const invalid = [
    [{ current: null }, "current_macro_state_missing", 252],
    [{ current: { ...base, fx: 0 } }, "invalid_macro_state", 252],
    [{ current: { ...base, krRate: NaN } }, "invalid_macro_state", 252],
    [{ states: input.states.with(104, { ...other, production: Infinity }) }, "invalid_macro_state", 251],
    [{ states: input.states.map((state, i) => i < 64 ? null : state) }, "insufficient_macro_history", 188],
    [{ states: Array(252).fill(null) }, "insufficient_macro_history", 0],
    [{ states: Array(252).fill(other).with(0, base) }, "insufficient_macro_effective_count", 252],
  ];
  for (const [overrides, reason, observed] of invalid) {
    const plan = conditionalPlan({ ...input, ...overrides });
    assert.deepEqual(plan.control, control);
    assert.equal(plan.reason, reason);
    assert.equal(plan.observed, observed);
    assert.equal(plan.matched, null);
    assert.equal(plan.conditioned, null);
    if (reason === "insufficient_macro_effective_count") {
      const p = 0.5 / 252 + 0.5 / (1 + 251 * Math.exp(-4.5));
      assert.ok(Math.abs(plan.effectiveCount - 1 / (p ** 2 + (1 - p) ** 2 / 251)) < 1e-8);
    } else assert.equal(plan.effectiveCount, null);
  }
});

test("conditional draw plans enforce the training window and shared seed, block and size limits", () => {
  for (const overrides of [
    { states: input.states.slice(1) }, { states: [...input.states, base] },
    { seed: -1 }, { seed: 2 ** 32 }, { seed: 1.5 }, { horizon: NaN }, { horizon: 0 },
    { expectedBlockLength: 253 }, { expectedBlockLength: 0 }, { expectedBlockLength: 1.5 },
    { pathCount: 0 }, { pathCount: 0.5 }, { pathCount: 1001, horizon: 1000 },
  ]) assert.throws(() => conditionalPlan({ ...input, ...overrides }), /invalid_conditional_plan/);
});
