import { createMulberry32 } from "../shared-domain/simulation-prng.ts";
import {
  isUint32,
  STATIONARY_BOOTSTRAP_POLICY,
} from "../shared-domain/simulation-stationary-bootstrap-policy.ts";

export type MacroState = Readonly<{
  usRate: number;
  krRate: number;
  fx: number;
  inflation: number;
  production: number;
}>;

const TRAINING_ROWS = 252;
const MIN_OBSERVED = 189;
const MIN_EFFECTIVE = 63;
const UNIFORM_SHARE = 0.5;

function vector(state: MacroState | null) {
  if (!state || !(state.fx > 0) || !Number.isFinite(state.fx)) return null;
  const values = [state.usRate, state.krRate, Math.log(state.fx), state.inflation, state.production];
  return values.every(Number.isFinite) ? values : null;
}

// Fit scales only once, on complete pre-return observations. The issued
// forecast keeps a fixed target. Personal simulations can query this same
// kernel at the evolving state without refitting the historical columns.
function fitRestartWeights(rows: number[][]) {
  const columns: { k: number; scale: number; scaled: number[]; sd: number }[] = [];
  for (let k = 0; k < rows[0].length; k++) {
    const column = rows.map((row) => row[k]);
    if (column.every((x) => x === column[0])) continue;
    // Rescale before calculating variance to avoid squaring very large levels.
    const scale = Math.max(...column.map(Math.abs));
    const scaled = column.map((x) => x / scale);
    const mean = scaled.reduce((sum, x) => sum + x, 0) / rows.length;
    const sd = Math.sqrt(scaled.reduce((sum, x) => sum + (x - mean) ** 2, 0) / rows.length);
    if (sd === 0) continue;
    columns.push({ k, scale, scaled, sd });
  }
  const distance = new Float64Array(rows.length);
  return (current: readonly number[], cdf = new Float64Array(rows.length)) => {
    distance.fill(0);
    for (const { k, scale, scaled, sd } of columns) {
      const value = current[k] / scale;
      for (let i = 0; i < rows.length; i++) {
        distance[i] += Math.min(3, Math.abs(value - scaled[i]) / sd) ** 2;
      }
    }
    if (distance.every((d) => d === distance[0])) return { cdf: null, effectiveCount: rows.length };

    let total = 0;
    for (let i = 0; i < rows.length; i++) {
      cdf[i] = Math.exp((-0.5 * distance[i]) / columns.length);
      total += cdf[i];
    }
    let cumulative = 0;
    let squares = 0;
    for (let i = 0; i < rows.length; i++) {
      const probability = UNIFORM_SHARE / rows.length + ((1 - UNIFORM_SHARE) * cdf[i]) / total;
      squares += probability ** 2;
      cumulative += probability;
      cdf[i] = cumulative;
    }
    cdf[cdf.length - 1] = 1;
    return { cdf, effectiveCount: Math.min(rows.length, 1 / squares) };
  };
}

function quantileIndex(cdf: Float64Array, u: number) {
  let lo = 0,
    hi = cdf.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (u < cdf[mid]) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/** states[i] is the information available before the entire market return row i. */
export function conditionalPlan(input: {
  states: readonly (MacroState | null)[];
  current: MacroState | null;
  horizon: number;
  seed: number;
  pathCount: number;
  expectedBlockLength: number;
}) {
  const { states, current, horizon, seed, pathCount, expectedBlockLength } = input;
  if (
    !Array.isArray(states) ||
    states.length !== TRAINING_ROWS ||
    !isUint32(seed) ||
    !Number.isSafeInteger(expectedBlockLength) ||
    expectedBlockLength < 1 ||
    expectedBlockLength > TRAINING_ROWS ||
    !Number.isSafeInteger(horizon) ||
    horizon < 1 ||
    !Number.isSafeInteger(pathCount) ||
    pathCount < 1 ||
    horizon * pathCount > STATIONARY_BOOTSTRAP_POLICY.maxPlannedDraws
  ) {
    throw new RangeError("invalid_conditional_plan");
  }
  return samplePlan(assessStates(states, current), { horizon, seed, pathCount, expectedBlockLength });
}

export function assessStates(states: readonly (MacroState | null)[], current: MacroState | null) {
  return prepareConditionalRestarts(states, current).assessment;
}

export function prepareConditionalRestarts(states: readonly (MacroState | null)[], current: MacroState | null) {
  if (!Array.isArray(states) || states.length !== TRAINING_ROWS)
    throw new RangeError("invalid_conditional_plan");
  const rows: number[][] = [];
  const starts: number[] = [];
  const target = vector(current);
  let invalid = current !== null && !target;
  for (let i = 0; i < TRAINING_ROWS; i++) {
    if (states[i] === null) continue;
    const row = vector(states[i]);
    if (!row) invalid = true;
    else {
      rows.push(row);
      starts.push(i);
    }
  }
  const observed = rows.length;
  const fit = !invalid && target && observed >= MIN_OBSERVED ? fitRestartWeights(rows) : null;
  const weights = fit && target ? fit(target) : null;
  const effectiveCount = weights?.effectiveCount ?? null;
  const reason = invalid
    ? "invalid_macro_state"
    : !target
      ? "current_macro_state_missing"
      : !weights
        ? "insufficient_macro_history"
        : weights.effectiveCount < MIN_EFFECTIVE
          ? "insufficient_macro_effective_count"
          : null;

  const assessment = { starts, weights, observed, effectiveCount, reason };
  const scratch = new Float64Array(observed);
  function draw(state: MacroState, u: number) {
    if (!fit || reason) throw new Error(reason ?? "invalid_macro_state");
    const target = vector(state);
    if (!target) throw new Error("invalid_macro_state");
    const next = fit(target, scratch);
    if (next.effectiveCount < MIN_EFFECTIVE) throw new Error("insufficient_macro_effective_count");
    return starts[next.cdf ? quantileIndex(next.cdf, u) : Math.floor(u * observed)];
  }
  return { assessment, draw };
}

function samplePlan(
  { starts, weights, observed, effectiveCount, reason }: ReturnType<typeof assessStates>,
  {
    horizon,
    seed,
    pathCount,
    expectedBlockLength,
  }: Omit<Parameters<typeof conditionalPlan>[0], "states" | "current">,
) {
  // Match the shared stationary bootstrap's exact path order and PRNG consumption.
  // Eligibility only affects block starts. Continuations retain the original
  // time sequence, including real returns with an unknown pre-return state.
  const random = createMulberry32(seed);
  const control = new Uint16Array(pathCount * horizon);
  const matched = reason ? null : new Uint16Array(control.length);
  const conditioned = reason ? null : new Uint16Array(control.length);
  const restart = 1 / expectedBlockLength;
  for (let i = 0; i < control.length; i++) {
    if (i % horizon === 0 || random() < restart) {
      const u = random();
      control[i] = Math.floor(u * TRAINING_ROWS);
      if (matched && conditioned) {
        matched[i] = starts[Math.floor(u * observed)];
        conditioned[i] = weights?.cdf ? starts[quantileIndex(weights.cdf, u)] : matched[i];
      }
    } else {
      control[i] = (control[i - 1] + 1) % TRAINING_ROWS;
      if (matched && conditioned) {
        matched[i] = (matched[i - 1] + 1) % TRAINING_ROWS;
        conditioned[i] = (conditioned[i - 1] + 1) % TRAINING_ROWS;
      }
    }
  }
  return { control, matched, conditioned, effectiveCount, observed, reason };
}
