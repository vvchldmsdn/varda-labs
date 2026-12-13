import { createHash } from "node:crypto";
import { SIMULATION_OWNER_RESEARCH_EXECUTION_POLICY as bootstrap } from "../simulation-owner-research-execution.ts";
import {
  buildSimulationOwnerEconomicResearch,
  SIMULATION_OWNER_ECONOMIC_RESEARCH_POLICY as economic,
  type SimulationOwnerEconomicResearchInput,
} from "../simulation-owner-economic-research.ts";
import { buildStationaryBootstrapDrawPlan } from "../shared-domain/simulation-stationary-bootstrap.ts";
import { validateAndHashReadyReturnMatrix } from "../shared-domain/simulation-stationary-bootstrap-serialization.ts";
import { calculateWeightedObservedHistoricalOutcome } from "../simulation-historical-outcome-engine.ts";
import { isRiskDate } from "../portfolio-risk-calendar.ts";
import type { SimulationReturnMatrixResult } from "../simulation-return-matrix-types.ts";
import { scoreDistribution, summarizeForecastScores } from "./engine-scoring.ts";
import { conditionalPlan } from "./conditional.ts";
import { STATE_POLICY, type StateInput } from "./state-input.ts";

export { summarizeForecastScores };
export const FORECAST_HORIZONS = Object.freeze([21, 63, 126] as const);
export type ForecastHorizon = (typeof FORECAST_HORIZONS)[number];
export type ForecastWeight = SimulationOwnerEconomicResearchInput["weights"][number];
export type ForecastModel =
  "bootstrap" | "economic" | "mean_shrink" | "filtered" | "combined" | "eligible" | "policy_state";
export const FORECAST_POLICY = Object.freeze({
  version: "forecast_v1",
  trainingSteps: 90,
  bootstrapVersion: bootstrap.modelVersion,
  economicVersion: economic.modelPolicyVersion,
  pathCount: bootstrap.pathCount,
  expectedBlockLength: bootstrap.expectedBlockLength,
  meanRetention: 0.5,
  ewmaDecay: 0.94,
  jointDownside: "at_least_two_terminal_krw_returns_at_or_below_minus_5_pct",
  drawdownDuration: "longest_consecutive_steps_strictly_below_running_high",
  alternateSeedMask: 0x9e3779b9,
  returnBasis: "gross_buy_and_hold_krw_no_rebalancing",
  factorVintage: "not_established",
} as const);

type ForecastInput = Pick<SimulationOwnerEconomicResearchInput, "account" | "weights" | "factorRows"> & {
  matrix: SimulationReturnMatrixResult;
  horizons?: readonly ForecastHorizon[];
  alternateSeed?: boolean;
};

function portfolioHash(policy: string, weights: readonly ForecastWeight[]) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        policy,
        weights.map((row) => [row.instrumentKey, row.market, row.currency, row.ticker, row.weightBps]),
      ]),
    )
    .digest("hex");
}

function admit(matrix: SimulationReturnMatrixResult, weights: readonly ForecastWeight[], steps: number) {
  const { canonical } = validateAndHashReadyReturnMatrix(matrix);
  if (
    !canonical ||
    canonical.sourceRowCount !== steps ||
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
  ) {
    throw new Error("forecast_matrix_unavailable");
  }
  if (
    weights.length !== matrix.instruments.length ||
    weights.length > 64 ||
    weights.reduce((sum, row) => sum + row.weightBps, 0) !== 10_000 ||
    weights.some((row, index) => {
      const expected = matrix.instruments[index];
      return (
        !Number.isInteger(row.weightBps) ||
        row.weightBps <= 0 ||
        row.instrumentKey !== expected.instrumentKey ||
        row.market !== expected.market ||
        row.currency !== expected.currency ||
        row.ticker !== expected.ticker
      );
    })
  )
    throw new Error("forecast_weight_identity_mismatch");
  return canonical.inputMatrixHash;
}

function mean(values: readonly number[]) {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function variance(values: readonly number[]) {
  const center = mean(values);
  return mean(values.map((value) => (value - center) ** 2));
}

// Both classifiers use only the training basket. The comparison window ends
// before the latest 21 steps, so a future crash cannot label its own forecast.
function classify(matrix: SimulationReturnMatrixResult, weights: readonly ForecastWeight[]) {
  const recent = matrix.matrix.slice(-21);
  const observed = calculateWeightedObservedHistoricalOutcome(
    recent,
    weights.map((row) => row.weightBps),
  );
  if (!observed) throw new Error("forecast_regime_unavailable");
  const daily = matrix.matrix.map((row) =>
    row.cells.reduce((sum, cell, i) => sum + cell.value! * (weights[i].weightBps / 10_000), 0),
  );
  const trend = observed.terminalLoss ? "down" : "nonnegative";
  const volatility =
    variance(daily.slice(-21)) > variance(daily.slice(0, -21)) ? "higher_vol" : "lower_or_equal_vol";
  return `${trend}_${volatility}` as const;
}

// Filter each column with lagged EWMA scale. Recenter and normalize the
// innovations before applying the cutoff scale, preserving the fitted log
// drift in the volatility-only arm. Draw indices stay joint across assets.
function candidateGrowth(matrix: SimulationReturnMatrixResult) {
  const { ewmaDecay, meanRetention } = FORECAST_POLICY;
  const columns = matrix.instruments.map((_, asset) => {
    const logs = matrix.matrix.map((row) => Math.log1p(row.cells[asset].value!));
    const drift = mean(logs);
    let scale2 = variance(logs);
    const shocks = logs.map((value) => {
      const residual = value - drift;
      const z = scale2 > 0 ? residual / Math.sqrt(scale2) : 0;
      scale2 = ewmaDecay * scale2 + (1 - ewmaDecay) * residual ** 2;
      return z;
    });
    const center = mean(shocks);
    const shockVariance = variance(shocks);
    const scale = shockVariance > 0 ? Math.sqrt(scale2 / shockVariance) : 0;
    return { drift, innovations: shocks.map((z) => (z - center) * scale) };
  });
  return {
    bootstrap: matrix.matrix.map((row) => row.cells.map((cell) => 1 + cell.value!)),
    mean_shrink: matrix.matrix.map((row) =>
      row.cells.map((cell, i) => (1 + cell.value!) * Math.exp((meanRetention - 1) * columns[i].drift)),
    ),
    filtered: matrix.matrix.map((_, t) => columns.map((c) => Math.exp(c.drift + c.innovations[t]))),
    combined: matrix.matrix.map((_, t) =>
      columns.map((c) => Math.exp(meanRetention * c.drift + c.innovations[t])),
    ),
  };
}

function quantile(sorted: readonly number[], p: number) {
  const position = (sorted.length - 1) * p;
  const lo = Math.floor(position);
  return sorted[lo] + (sorted[Math.ceil(position)] - sorted[lo]) * (position - lo);
}

function distribution(values: number[]) {
  values.sort((a, b) => a - b);
  return Object.freeze({
    medianPct: quantile(values, 0.5),
    lossProbability: values.filter((value) => value < 0).length / values.length,
    intervals: Object.freeze(
      ([50, 80, 90] as const).map((level) =>
        Object.freeze({
          level,
          lowerPct: quantile(values, (100 - level) / 200),
          upperPct: quantile(values, (100 + level) / 200),
        }),
      ),
    ),
  });
}

// Match the existing buy-and-hold path semantics, including unit initial NAV.
// Only the current growth vector and terminal statistics survive each iteration.
function measurePath(
  weights: readonly ForecastWeight[],
  horizon: number,
  advance: (growth: Float64Array, step: number) => void,
  economicPath = false,
) {
  const growth = new Float64Array(weights.length).fill(1);
  let peak = 1,
    mdd = 0,
    underwater = 0,
    duration = 0,
    nav = 1;
  for (let step = 0; step < horizon; step++) {
    advance(growth, step);
    let sum = 0,
      correction = 0;
    for (let i = 0; i < growth.length; i++) {
      if (!(growth[i] > 0) || !Number.isFinite(growth[i])) throw new Error("forecast_invalid_growth");
      const term = (weights[i].weightBps / 10_000) * growth[i];
      const next = sum + term;
      correction += sum >= term ? sum - next + term : term - next + sum;
      sum = next;
    }
    nav = economicPath ? sum : sum + correction;
    if (!(nav > 0) || !Number.isFinite(nav * 100)) throw new Error("forecast_invalid_nav");
    peak = Math.max(peak, nav);
    mdd = Math.max(mdd, 1 - nav / peak);
    underwater = nav < peak ? underwater + 1 : 0;
    duration = Math.max(duration, underwater);
  }
  const assets = Array.from(growth, (value) => (value - 1) * 100);
  if (!assets.every(Number.isFinite)) throw new Error("forecast_invalid_growth");
  return {
    returnPct: (nav - 1) * 100,
    logGrowth: Math.log(nav),
    loss: nav < 1,
    mddPct: mdd * 100,
    durationSteps: duration,
    jointDownside: assets.length < 2 ? null : assets.filter((value) => value <= -5).length >= 2,
    assets,
  };
}

function summarizePaths(
  model: ForecastModel,
  horizon: ForecastHorizon,
  seed: number,
  weights: readonly ForecastWeight[],
  advance: (growth: Float64Array, step: number, path: number) => void,
) {
  const paths = Array.from({ length: FORECAST_POLICY.pathCount }, (_, path) =>
    measurePath(weights, horizon, (growth, step) => advance(growth, step, path), model === "economic"),
  );
  const logs = paths.map((row) => row.logGrowth).sort((a, b) => a - b);
  // Keep all order statistics for exact empirical CRPS, without retaining
  // entire paths or rounding terminal observations to display precision.
  const bytes = Buffer.alloc(logs.length * 8);
  logs.forEach((value, i) => bytes.writeDoubleLE(value, 8 * i));
  const drawdowns = paths.map((row) => row.mddPct).sort((a, b) => a - b);
  const durations = paths.map((row) => row.durationSteps).sort((a, b) => a - b);
  return Object.freeze({
    model,
    horizon,
    seed,
    pathCount: logs.length,
    sortedLogGrowthF64LE: bytes.toString("base64"),
    ...distribution(paths.map((row) => row.returnPct)),
    mddP50Pct: quantile(drawdowns, 0.5),
    mddP90Pct: quantile(drawdowns, 0.9),
    durationP50Steps: quantile(durations, 0.5),
    durationP90Steps: quantile(durations, 0.9),
    jointDownsideProbability:
      weights.length < 2 ? null : paths.filter((row) => row.jointDownside).length / paths.length,
    assets: Object.freeze(
      weights.map(({ instrumentKey }, index) =>
        Object.freeze({
          instrumentKey,
          ...distribution(paths.map((row) => row.assets[index])),
        }),
      ),
    ),
  });
}

export type ForecastDistribution = ReturnType<typeof summarizePaths>;
export type ForecastOutcome = ReturnType<typeof measurePath>;
export type ForecastSnapshot =
  ReturnType<typeof buildForecastSnapshot> | ReturnType<typeof buildStateSnapshot>;
export type ForecastScore = ReturnType<typeof scoreForecast>;

export function buildForecastSnapshot(input: ForecastInput) {
  const { account, matrix } = input;
  const weights = Object.freeze(
    input.weights
      .map(({ instrumentKey, market, currency, ticker, weightBps }) =>
        Object.freeze({ instrumentKey, market, currency, ticker, weightBps }),
      )
      .sort((a, b) => a.instrumentKey.localeCompare(b.instrumentKey)),
  );
  const inputMatrixHash = admit(matrix, weights, FORECAST_POLICY.trainingSteps);
  const cutoff = matrix.requestedServiceDates.at(-1)!;
  const horizons = Object.freeze([...(input.horizons ?? FORECAST_HORIZONS)].sort((a, b) => a - b));
  if (
    !horizons.length ||
    new Set(horizons).size !== horizons.length ||
    horizons.some((h) => !FORECAST_HORIZONS.includes(h))
  )
    throw new Error("forecast_invalid_horizon");
  // An invalid date must reach the economic model's evidence gate. Only
  // definitively late publications are excluded before computing the binding.
  const factorRows = input.factorRows
    .filter((row) => !isRiskDate(row.releaseDate) || row.releaseDate < cutoff)
    .sort((a, b) => a.factorKey.localeCompare(b.factorKey) || a.releaseDate.localeCompare(b.releaseDate));
  const factorHash = createHash("sha256")
    .update(
      JSON.stringify(
        factorRows.map((row) => [
          row.factorKey,
          row.releaseDate,
          row.factorDate,
          row.periodEndDate,
          row.value,
          row.source,
          row.sourceSeriesId,
          row.sourceVersion,
          row.observedAt,
        ]),
      ),
    )
    .digest("hex");
  const seedMode = input.alternateSeed ? ("alternate" as const) : ("primary" as const);
  const seedFor = (seed: number) =>
    input.alternateSeed ? (seed ^ FORECAST_POLICY.alternateSeedMask) >>> 0 : seed;
  const candidates = candidateGrowth(matrix);
  const models: ForecastDistribution[] = [];
  const bindings = horizons.map((horizon) => {
    // Run each horizon separately. The path-to-PRNG mapping depends on horizon.
    const plan = buildStationaryBootstrapDrawPlan({
      matrix,
      horizon,
      seed: seedFor(bootstrap.seed),
      expectedBlockLength: bootstrap.expectedBlockLength,
      pathCount: bootstrap.pathCount,
    });
    if (plan.status !== "ready" || plan.inputMatrixHash !== inputMatrixHash || !plan.drawPlanHash) {
      throw new Error("forecast_draw_plan_unavailable");
    }
    for (const model of ["bootstrap", "mean_shrink", "filtered", "combined"] as const) {
      const rows = candidates[model];
      models.push(
        summarizePaths(model, horizon, seedFor(bootstrap.seed), weights, (growth, step, path) => {
          const row = rows[plan.paths[path].draws[step].sourceRowIndex];
          for (let asset = 0; asset < growth.length; asset++) growth[asset] *= row[asset];
        }),
      );
    }
    const result = buildSimulationOwnerEconomicResearch({
      account,
      matrix,
      weights,
      factorRows,
      horizon,
      stateAsOfServiceDate: cutoff,
      researchSeed: seedFor(economic.seed),
      ownerExecutionReady: true,
      includeDisplayPaths: false,
    });
    if (result.status === "ready") {
      const { prepared } = result;
      if (
        prepared.pathCount !== bootstrap.pathCount ||
        prepared.seed !== seedFor(economic.seed) ||
        prepared.assetKeys.some((key, i) => key !== weights[i]?.instrumentKey)
      ) {
        throw new Error("forecast_economic_binding_mismatch");
      }
      models.push(
        summarizePaths("economic", horizon, prepared.seed, weights, (growth, step, path) => {
          const offset = (path * (horizon + 1) + step + 1) * weights.length;
          for (let i = 0; i < growth.length; i++) growth[i] = prepared.assetGrowth[offset + i];
        }),
      );
    }
    return Object.freeze({
      horizon,
      drawPlanHash: plan.drawPlanHash,
      economicReason: result.reason,
      alignedObservationCount: result.source.alignedObservationCount,
    });
  });
  return Object.freeze({
    version: FORECAST_POLICY.version,
    account,
    cutoff,
    start: matrix.requestedServiceDates[0],
    inputMatrixHash,
    factorHash,
    matrixPolicy: matrix.policy.version,
    seedMode,
    portfolioHash: portfolioHash(matrix.policy.version, weights),
    regime: classify(matrix, weights),
    weights,
    horizons,
    economicReason: bindings.find((row) => row.economicReason !== null)?.economicReason ?? null,
    bindings: Object.freeze(bindings),
    models: Object.freeze(models),
  });
}

export function buildStateSnapshot(
  input: Omit<ForecastInput, "factorRows" | "horizons"> & {
    horizon: ForecastHorizon;
    features: StateInput;
  },
) {
  const { account, matrix, weights, features, horizon, alternateSeed } = input;
  const inputMatrixHash = admit(matrix, weights, STATE_POLICY.trainingSteps);
  if (
    !FORECAST_HORIZONS.includes(horizon) ||
    features.states.length !== matrix.matrix.length ||
    features.axis.some((d, i) => matrix.requestedServiceDates[i] !== d) ||
    features.axis.length !== matrix.requestedServiceDates.length
  )
    throw Error("invalid_policy_binding");
  const seed = alternateSeed ? (bootstrap.seed ^ FORECAST_POLICY.alternateSeedMask) >>> 0 : bootstrap.seed;
  const plan = conditionalPlan({
    ...features,
    horizon,
    seed,
    pathCount: bootstrap.pathCount,
    expectedBlockLength: bootstrap.expectedBlockLength,
  });
  if (!plan.conditioned || !plan.matched) throw Error(plan.reason ?? "policy_state_missing");
  const models: ForecastDistribution[] = [];
  const draws = [
    ["bootstrap", plan.control],
    ["eligible", plan.matched],
    ["policy_state", plan.conditioned],
  ] as const;
  const digest = createHash("sha256");
  for (const [model, indices] of draws) {
    digest.update(model).update(indices);
    models.push(
      summarizePaths(model, horizon, seed, weights, (growth, step, path) => {
        const row = matrix.matrix[indices[path * horizon + step]];
        for (let i = 0; i < growth.length; i++) growth[i] *= 1 + row.cells[i].value!;
      }),
    );
  }
  const seedMode = alternateSeed ? ("alternate" as const) : ("primary" as const);
  return {
    version: STATE_POLICY.version,
    account,
    cutoff: matrix.requestedServiceDates.at(-1)!,
    start: matrix.requestedServiceDates[0],
    inputMatrixHash,
    factorHash: createHash("sha256")
      .update(JSON.stringify([STATE_POLICY, features]))
      .digest("hex"),
    matrixPolicy: matrix.policy.version,
    seedMode,
    portfolioHash: portfolioHash(matrix.policy.version, weights),
    regime: classify(matrix, weights),
    weights,
    horizons: [horizon],
    economicReason: null,
    bindings: [
      {
        horizon,
        drawPlanHash: digest.digest("hex"),
        economicReason: null,
        alignedObservationCount: plan.observed,
      },
    ],
    current: features.current,
    currentDates: features.currentDates,
    effectiveCount: plan.effectiveCount,
    models,
  };
}

export function scoreForecast(
  snapshot: ForecastSnapshot,
  outcome: SimulationReturnMatrixResult,
  horizon: ForecastHorizon,
) {
  if (
    (snapshot.version !== FORECAST_POLICY.version && snapshot.version !== STATE_POLICY.version) ||
    !FORECAST_HORIZONS.includes(horizon) ||
    !snapshot.horizons.includes(horizon) ||
    snapshot.cutoff !== outcome.requestedServiceDates[0] ||
    snapshot.matrixPolicy !== outcome.policy.version
  )
    throw new Error("forecast_outcome_window_mismatch");
  const outcomeMatrixHash = admit(outcome, snapshot.weights, horizon);
  const binding = snapshot.bindings.find((row) => row.horizon === horizon);
  if (!binding || snapshot.portfolioHash !== portfolioHash(snapshot.matrixPolicy, snapshot.weights)) {
    throw new Error("forecast_input_binding_mismatch");
  }
  const actual = measurePath(snapshot.weights, horizon, (growth, step) => {
    const row = outcome.matrix[step];
    for (let asset = 0; asset < growth.length; asset++) growth[asset] *= 1 + row.cells[asset].value!;
  });
  const models = snapshot.models.filter((row) => row.horizon === horizon);
  const expected = new Set<ForecastModel>(
    snapshot.version === STATE_POLICY.version
      ? ["bootstrap", "eligible", "policy_state"]
      : ["bootstrap", "filtered", "mean_shrink", "combined"],
  );
  if (snapshot.version === FORECAST_POLICY.version && binding.economicReason === null)
    expected.add("economic");
  if (
    models.length !== expected.size ||
    models.some((row) => !expected.has(row.model)) ||
    new Set(models.map((row) => row.model)).size !== models.length ||
    models.some(
      (row) =>
        row.pathCount !== FORECAST_POLICY.pathCount ||
        row.assets.length !== snapshot.weights.length ||
        row.assets.some((asset, i) => asset.instrumentKey !== snapshot.weights[i].instrumentKey),
    )
  ) {
    throw new Error("forecast_distribution_mismatch");
  }
  return {
    version: snapshot.version,
    cutoff: snapshot.cutoff,
    end: outcome.requestedServiceDates.at(-1)!,
    horizon,
    account: snapshot.account,
    seedMode: snapshot.seedMode,
    regime: snapshot.regime,
    inputMatrixHash: snapshot.inputMatrixHash,
    factorHash: snapshot.factorHash,
    outcomeMatrixHash,
    portfolioHash: snapshot.portfolioHash,
    actual,
    models: models.map((row) => scoreDistribution(row, actual)),
  };
}
