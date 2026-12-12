import { SIMULATION_RESEARCH_UNIVERSE_SPECIAL_IDENTITIES } from "../shared-domain/simulation-research-universe-preflight-policy.ts";
import type { SimulationRead } from "./simulation-contract";

const gold = SIMULATION_RESEARCH_UNIVERSE_SPECIAL_IDENTITIES.krxGold;
const goldKey = `${gold.market}|${gold.currency}|${gold.ticker}`;

/** A forward assumption for the current KRW valuation. Never backfill historical prices
 * or change the paths, weights or inspection handle of the admitted execution. */
export function simulationFixedValuation(read: SimulationRead) {
  if (!read.model?.verifiedManualGold || !read.resultIdentity) return null;
  const { candidate, execution } = read.model;
  const row = candidate.instruments.find(item => item.instrumentKey === goldKey);
  if (!row || row.classification !== gold.classification || row.currency !== gold.currency ||
      row.market !== gold.market || row.ticker !== gold.ticker || candidate.blockers.length ||
      candidate.summary.valuationGapCount || candidate.summary.identityGapCount ||
      !Number.isFinite(row.currentValueKrw) || row.currentValueKrw <= 0 || row.weightBps === null) return null;

  const diagnostic = execution.instruments.find(item => item.instrumentKey === goldKey);
  if (diagnostic?.executionRole !== "omitted_manual_history" ||
      diagnostic.currentValueKrw !== row.currentValueKrw ||
      execution.executionWeights.some(item => item.instrumentKey === goldKey)) return null;

  const { modeledCurrentValueKrw: variableKrw, candidateCurrentValueKrw, modeledInstrumentCount } = execution.coverage;
  const fixedKrw = row.currentValueKrw;
  const base = {
    instrument: row, fixedKrw,
    fountExcluded: candidate.summary.fountExcludedHoldingCount + candidate.summary.fountExcludedValuationGapCount,
  };
  // Without listed holdings the engine cannot pick a latest common observation.
  if (execution.status !== "ready") {
    if (read.state !== "unavailable" || candidate.instruments.length !== 1 ||
        candidateCurrentValueKrw !== fixedKrw || variableKrw !== 0 ||
        (execution.reason !== "modeled_subset_empty" && execution.reason !== "end_service_date_unavailable")) return null;
    return { ...base, kind: "fixed-only" as const };
  }

  if ((read.state !== "partial" && read.state !== "ready") ||
      !(row.admissionStatus === "manual_history_required" ||
        (row.weightBps === 0 && row.historicalStatus === "zero_weight_not_evaluated")) ||
      !execution.terminal || execution.assumptions?.normalizedStartIndex !== 100 ||
      !Number.isFinite(variableKrw) || variableKrw <= 0 || !Number.isFinite(candidateCurrentValueKrw)) return null;

  const startKrw = variableKrw + fixedKrw;
  if (!Number.isFinite(startKrw) || startKrw > candidateCurrentValueKrw * (1 + 1e-12)) return null;
  const { p10Index, p50Index, p90Index } = execution.terminal;
  if (![p10Index, p50Index, p90Index].every(Number.isFinite) ||
      !(p10Index >= 0 && p10Index <= p50Index && p50Index <= p90Index)) return null;
  // Adding the same constant to every path preserves the order of terminal quantiles.
  const outcomes = [p10Index, p50Index, p90Index].map(index => ({
    endKrw: fixedKrw + variableKrw * (index / 100),
    returnPct: (index - 100) * (variableKrw / startKrw),
  }));
  if (outcomes.some(({ endKrw, returnPct }) => !Number.isFinite(endKrw) || !Number.isFinite(returnPct))) return null;
  return {
    ...base, kind: "mixed" as const, startKrw, outcomes,
    excludedCount: candidate.instruments.length - modeledInstrumentCount - 1,
    coveragePct: Math.min(100, startKrw / candidateCurrentValueKrw * 100),
  };
}

export type SimulationFixedValuation = ReturnType<typeof simulationFixedValuation>;
