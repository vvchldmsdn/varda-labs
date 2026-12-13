import { portfolioLines, portfolioVersions, type PortfolioMode } from "../cairn-v2/portfolio-scenarios.ts";
import { SIMULATION_OWNER_RESEARCH_EXECUTION_POLICY as defaults } from "../shared-domain/simulation-owner-research-execution.ts";
import { createHash } from "node:crypto";
import { STATE_POLICY } from "./state-input.ts";
import { admit, portfolioHash, FORECAST_POLICY } from "./engine.ts";
import { logGrowthCRPS } from "./engine-scoring.ts";
import type { ForecastScore, ForecastSnapshot } from "./engine.ts";
import type { ValidatedWindow } from "./history-validation.ts";

export function comparePortfolioWindow(window: ValidatedWindow, mode: PortfolioMode) {
  const { horizon, cutoff, training: matrix, weights, scores, features } = window;
  const macro = window.version === STATE_POLICY.version;
  const steps = macro ? STATE_POLICY.trainingSteps : FORECAST_POLICY.trainingSteps;
  if (
    (!macro && window.version !== FORECAST_POLICY.version) ||
    scores.length !== 2 ||
    scores[0].seedMode !== "primary" ||
    scores[1].seedMode !== "alternate" ||
    window.outcome.requestedServiceDates[0] !== cutoff ||
    (mode === "policy" && !macro)
  )
    throw Error("comparison_window_mismatch");
  const inputHash = admit(matrix, weights, steps);
  const outcomeHash = admit(window.outcome, weights, horizon);
  const weightsHash = portfolioHash(matrix.policy.version, weights);
  const stateHash = macro
    ? createHash("sha256")
        .update(JSON.stringify([STATE_POLICY, features]))
        .digest("hex")
    : null;
  if (
    scores.some(
      (s) =>
        s.version !== window.version ||
        s.inputMatrixHash !== inputHash ||
        s.portfolioHash !== weightsHash ||
        s.outcomeMatrixHash !== outcomeHash ||
        (macro && s.factorHash !== stateHash),
    )
  )
    throw Error("comparison_evidence_mismatch");
  if (macro && !exactFx(matrix)) throw Error("comparison_exact_fx_required");
  return scores.map((score) => {
    const baseline = score.models.find((m) => m.model === "bootstrap");
    if (
      !baseline ||
      score.cutoff !== cutoff ||
      score.horizon !== horizon ||
      matrix.requestedServiceDates.at(-1) !== cutoff
    )
      throw Error("comparison_window_mismatch");
    const seed =
      score.seedMode === "primary"
        ? defaults.seed
        : (defaults.seed ^ FORECAST_POLICY.alternateSeedMask) >>> 0;
    return evaluate(issue(mode, matrix, weights, horizon, features, seed), score);
  });
}

type Matrix = ValidatedWindow["training"];
const exactFx = (matrix: Matrix) =>
  !matrix.matrix.some((row) =>
    row.cells.some(
      (c, i) =>
        matrix.instruments[i].currency === "USD" &&
        (c.previous.fxCarryDays !== 0 || c.current.fxCarryDays !== 0),
    ),
  );

function issue(
  mode: PortfolioMode,
  matrix: Matrix,
  weights: ValidatedWindow["weights"],
  horizon: number,
  features: ValidatedWindow["features"],
  seed: number,
) {
  const { paths } = portfolioLines({
    mode,
    matrix,
    features,
    horizon,
    weights,
    seed,
    expectedBlockLength: defaults.expectedBlockLength,
    pathCount: defaults.pathCount,
    samplePathCount: defaults.samplePathCount,
    retainAssets: false,
  });
  const logs = paths.map((line) => Math.log(line[horizon])).sort((a, b) => a - b);
  return { mode, version: portfolioVersions[mode], logs, seed, steps: matrix.matrix.length };
}

function evaluate(trial: ReturnType<typeof issue>, score: ForecastScore) {
  const { logs, version, steps } = trial;
  const baseline = score.models.find((m) => m.model === "bootstrap");
  if (!baseline || trial.seed !== baseline.seed || logs.length !== defaults.pathCount)
    throw Error("invalid_trial");
  const loss = logs.filter((x) => x < 0).length / logs.length;
  return {
    cutoff: score.cutoff,
    horizon: score.horizon,
    seedMode: score.seedMode,
    steps,
    version,
    crps: logGrowthCRPS(logs, score.actual.logGrowth),
    brier: (loss - Number(score.actual.returnPct < 0)) ** 2,
    baselineCrps: baseline.metrics.logCRPS,
    baselineBrier: baseline.metrics.lossBrier,
  };
}

// Optional, versioned evidence alongside a new weekend issue. The original
// study keeps its own model set and scoring contract. Never synthesize a
// challenger at maturity for a window issued before this version.
export function freezePortfolioTrials(
  snapshot: ForecastSnapshot,
  matrix: Matrix,
  features: NonNullable<ValidatedWindow["features"]>,
) {
  const modes = ["adjusted", "policy"] as const;
  const { inputMatrixHash, factorHash, portfolioHash, cutoff } = snapshot;
  const horizon = snapshot.horizons[0];
  if (!exactFx(matrix)) return { status: "exact_fx_required" as const };
  const trials = modes.map((mode) => {
    try {
      return issue(mode, matrix, snapshot.weights, horizon, features, defaults.seed);
    } catch {
      return { mode, version: portfolioVersions[mode], reason: "not_admitted" as const };
    }
  });
  return { status: "frozen" as const, inputMatrixHash, factorHash, portfolioHash, cutoff, horizon, trials };
}

export function scorePortfolioTrials(value: unknown, score: ForecastScore) {
  const packet = value as ReturnType<typeof freezePortfolioTrials>;
  if (
    !packet ||
    packet.status !== "frozen" ||
    score.version !== STATE_POLICY.version ||
    score.seedMode !== "primary" ||
    packet.inputMatrixHash !== score.inputMatrixHash ||
    packet.portfolioHash !== score.portfolioHash ||
    packet.factorHash !== score.factorHash ||
    packet.cutoff !== score.cutoff ||
    packet.horizon !== score.horizon ||
    !Array.isArray(packet.trials) ||
    packet.trials.length !== 2
  )
    return [];
  return packet.trials.flatMap((trial, i) => {
    const mode = i === 0 ? "adjusted" : "policy";
    if (
      !trial ||
      trial.mode !== mode ||
      trial.version !== portfolioVersions[mode] ||
      !("logs" in trial) ||
      trial.seed !== defaults.seed ||
      trial.steps !== 252 ||
      !Array.isArray(trial.logs)
    )
      return [];
    try {
      return [evaluate(trial, score)];
    } catch {
      return [];
    }
  });
}
