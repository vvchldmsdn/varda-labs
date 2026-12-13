import { createMulberry32 } from "../shared-domain/simulation-prng.ts";
import { SIMULATION_MARKET_PERIOD_POLICY } from "../shared-domain/simulation-research-horizon.ts";
import type { SimulationReturnMatrixResult } from "../shared-domain/simulation-return-matrix-types.ts";
import {
  isUint32,
  STATIONARY_BOOTSTRAP_POLICY,
} from "../shared-domain/simulation-stationary-bootstrap-policy.ts";
import { validateAndHashReadyReturnMatrix } from "../shared-domain/simulation-stationary-bootstrap-serialization.ts";
import { assessStates, prepareConditionalRestarts, type MacroState } from "./conditional.ts";
import { candidateGrowth } from "./portfolio-growth.ts";
import { STATE_POLICY } from "./state-input.ts";

type StateHistory = Readonly<{
  states: readonly (MacroState | null)[];
  current: MacroState | null;
}>;

type PortfolioPathInput = Readonly<{
  mode: "adjusted" | "policy";
  matrix: SimulationReturnMatrixResult;
  horizon: number;
  pathCount: number;
  seed: number;
  expectedBlockLength: number;
  retainStates?: boolean;
  features?: StateHistory & { axis: readonly string[] };
}>;

function validState(state: MacroState | null): state is MacroState {
  return (
    !!state &&
    state.fx > 0 &&
    Number.isFinite(state.fx) &&
    Number.isFinite(state.usRate) &&
    Number.isFinite(state.krRate) &&
    Number.isFinite(state.inflation) &&
    Number.isFinite(state.production)
  );
}

/** Replay exactly one joint step. Rates and annual changes are in percentage
 * points. The log change in reference FX affects only the simulated state.
 * The investment return already includes the portfolio's actual KRW conversion.
 */
export function advancePortfolioState(current: MacroState, source: StateHistory, index: number): MacroState {
  const before = source.states[index];
  const after = index === source.states.length - 1 ? source.current : source.states[index + 1];
  if (!validState(before) || !validState(after) || !validState(current)) throw Error("invalid_macro_state");
  const next = {
    usRate: current.usRate + (after.usRate - before.usRate),
    krRate: current.krRate + (after.krRate - before.krRate),
    fx: current.fx * Math.exp(Math.log(after.fx) - Math.log(before.fx)),
    inflation: current.inflation + (after.inflation - before.inflation),
    production: current.production + (after.production - before.production),
  };
  if (!validState(next)) throw Error("invalid_macro_state");
  return next;
}

function preparePolicy(matrix: SimulationReturnMatrixResult, features: PortfolioPathInput["features"]) {
  if (
    !features ||
    matrix.matrix.length !== STATE_POLICY.trainingSteps ||
    features.axis.length !== matrix.requestedServiceDates.length ||
    features.axis.some((date, i) => date !== matrix.requestedServiceDates[i])
  )
    throw Error("invalid_policy_binding");
  const { states, current } = features;
  const { reason } = assessStates(states, current);
  if (reason || !current) throw Error(reason ?? "current_macro_state_missing");

  // A block needs a measured change, not just a known initial level. Keep
  // original indices and restart at gaps instead of jumping over missing dates.
  const eligible = states.map((state, i) => (i + 1 < states.length && !states[i + 1] ? null : state));
  const { assessment, draw } = prepareConditionalRestarts(eligible, current);
  if (assessment.reason) throw Error(assessment.reason);
  return { current, features, eligible, assessment, draw };
}

/** Each path has horizon draws, with no initial row. growthTable[indices[i]]
 * holds the joint single-step growth multipliers. states[i] is post-step.
 * Only the source table and the selected indices are needed to replay prices.
 */
export function buildPortfolioPaths(input: PortfolioPathInput) {
  const { mode, matrix, horizon, pathCount, seed, expectedBlockLength } = input;
  const { canonical } = validateAndHashReadyReturnMatrix(matrix);
  if (
    !canonical ||
    !SIMULATION_MARKET_PERIOD_POLICY.allowedSteps.some((n) => n === canonical.sourceRowCount) ||
    matrix.policy.returnKind !== "krw_investor_simple_return" ||
    matrix.policy.fxPolicy !== "date_specific_usdkrw" ||
    matrix.matrix.some((row) =>
      row.cells.some(
        (cell) =>
          cell.value === null ||
          cell.value <= -1 ||
          cell.previous.status !== "ready" ||
          cell.current.status !== "ready",
      ),
    )
  )
    throw Error("forecast_matrix_unavailable");
  if (
    (mode !== "adjusted" && mode !== "policy") ||
    !isUint32(seed) ||
    !Number.isSafeInteger(expectedBlockLength) ||
    expectedBlockLength < 1 ||
    expectedBlockLength > canonical.sourceRowCount ||
    !Number.isSafeInteger(horizon) ||
    horizon < 1 ||
    !Number.isSafeInteger(pathCount) ||
    pathCount < 1 ||
    horizon * pathCount > STATIONARY_BOOTSTRAP_POLICY.maxPlannedDraws
  )
    throw new RangeError("invalid_portfolio_plan");

  const policy = mode === "policy" ? preparePolicy(matrix, input.features) : null;
  const growthTable = policy
    ? matrix.matrix.map((row) => row.cells.map((cell) => 1 + cell.value!))
    : candidateGrowth(matrix).combined;
  if (growthTable.some((row) => row.some((growth) => !(growth > 0) || !Number.isFinite(growth))))
    throw Error("forecast_invalid_growth");

  const indices = new Uint16Array(pathCount * horizon);
  const blockStarts = new Uint8Array(indices.length);
  const states = policy && input.retainStates !== false ? new Array<MacroState>(indices.length) : null;
  let previous = policy?.current;
  const random = createMulberry32(seed);
  const restart = 1 / expectedBlockLength;
  for (let i = 0; i < indices.length; i++) {
    const first = i % horizon === 0;
    const next = first ? 0 : (indices[i - 1] + 1) % growthTable.length;
    const state = first ? policy?.current : previous;
    if (first || random() < restart || (policy && !policy.eligible[next])) {
      blockStarts[i] = 1;
      const u = random();
      indices[i] = policy ? policy.draw(state!, u) : Math.floor(u * growthTable.length);
    } else {
      indices[i] = next;
    }
    if (policy) {
      previous = advancePortfolioState(state!, policy.features, indices[i]);
      if (states) states[i] = previous;
    }
  }
  return {
    growthTable,
    indices,
    blockStarts,
    states,
    observed: policy?.assessment.observed ?? null,
    effectiveCount: policy?.assessment.effectiveCount ?? null,
  };
}
