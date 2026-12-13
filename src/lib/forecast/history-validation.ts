import { assessStates } from "./conditional.ts";
import {
  FORECAST_HORIZONS,
  FORECAST_POLICY,
  scoreForecast,
  summarizeForecastScores,
  type ForecastHorizon,
  type ForecastScore,
  type ForecastWeight,
} from "./engine.ts";
import type { ResearchQuery } from "./series.ts";
import { readStateHistory, STATE_POLICY, stateInputs, type StateInput } from "./state-input.ts";
import {
  BENCHMARK,
  historicalWindows,
  readResearchBatch,
  researchArtifact,
  researchAxis,
  researchPriceSource,
  researchWindow,
  RETRO_END,
} from "./study.ts";

type Matrix = NonNullable<ReturnType<typeof researchWindow>>["matrix"];
export type ValidatedWindow = {
  version: typeof FORECAST_POLICY.version | typeof STATE_POLICY.version;
  horizon: ForecastHorizon;
  cutoff: string;
  training: Matrix;
  outcome: Matrix;
  features?: StateInput;
  weights: readonly ForecastWeight[];
  scores: readonly ForecastScore[];
};

// Standalone retrospective evaluation. No lease, run table, provider, or live
// issuance. All comparisons reuse the scheduled study's fixed origins, matrix
// admission and seeds. Historical inputs are revised, not first-release vintages.
export async function runHistoricalValidation(
  query: ResearchQuery,
  options: { onWindow?: (window: ValidatedWindow) => void | Promise<void> } = {},
) {
  const axis = researchAxis(RETRO_END);
  if (axis.at(-1) !== RETRO_END) throw Error("calendar_unavailable");
  const asOf = new Date().toISOString();
  const prices = await researchPriceSource(query);
  const [rows, observations] = await Promise.all([
    readResearchBatch(query, prices, [{ start: axis[0], end: RETRO_END }], true),
    readStateHistory(query, asOf, "2015-01-01", RETRO_END),
  ]);
  const groups = [];
  for (const policy of [FORECAST_POLICY, STATE_POLICY]) {
    const { version, trainingSteps } = policy;
    const macro = version === STATE_POLICY.version;
    for (const horizon of FORECAST_HORIZONS) {
      const windows = historicalWindows(axis, horizon, trainingSteps);
      const scores: ForecastScore[] = [];
      const blocked = { training: 0, outcome: 0, macro: 0 };
      for (const { cutoff, end } of windows) {
        const input = researchWindow(rows, axis, cutoff, trainingSteps, macro ? "macro" : true);
        if (!input) {
          blocked.training++;
          continue;
        }
        const outcome = researchWindow(rows, axis, end, horizon, false);
        if (!outcome) {
          blocked.outcome++;
          continue;
        }
        const features = macro
          ? stateInputs(observations, input.matrix.requestedServiceDates, asOf)
          : undefined;
        if (features && assessStates(features.states, features.current).reason) {
          blocked.macro++;
          continue;
        }
        const primary = researchArtifact(input, horizon, false, features);
        const alternate = researchArtifact(input, horizon, true, features);
        const pair = [primary, alternate].map((snapshot) =>
          scoreForecast(snapshot, outcome.matrix, horizon),
        );
        scores.push(...pair);
        if (options.onWindow) {
          await options.onWindow({
            version,
            horizon,
            cutoff,
            training: input.matrix,
            outcome: outcome.matrix,
            features,
            weights: primary.weights.map((row) => ({ ...row })),
            scores: structuredClone(pair),
          });
        }
      }
      const primary = scores.filter((s) => s.seedMode === "primary");
      const comparisons = summarizeForecastScores(scores).filter((s) => s.seedMode === "primary");
      const common = primary.filter((s) => s.models.length === (macro ? 3 : 5));
      const matched = macro
        ? summarizeForecastScores(scores, "eligible").find(
            (s) => s.seedMode === "primary" && s.model === "policy_state",
          )
        : null;
      groups.push({
        version,
        horizon,
        attempted: windows.length,
        scored: primary.length,
        first: primary.at(-1)?.cutoff ?? null,
        last: primary[0]?.end ?? null,
        blocked,
        commonCount: common.length,
        comparisons,
        matched: matched ?? null,
        commonMetrics: summarizeForecastScores(common).map(({ model, metrics }) => ({
          model,
          crps: metrics.logCRPS,
          brier: metrics.lossBrier,
        })),
      });
    }
  }
  return {
    benchmark: BENCHMARK,
    retroEnd: RETRO_END,
    vintage: "latest_revision_retrospective",
    asOf,
    prices,
    groups,
  };
}
