import type { buildSimulationOwnerEconomicResearch } from "./simulation-owner-economic-research.ts";
import type { SimulationOwnerResearchExecutionResult } from "./simulation-owner-research-execution.ts";
import type { PreparedSimulationResearchPaths } from "./simulation-research-execution-core.ts";
import { PATH_DETAIL_LIMITS, type PathSnapshot } from "./simulation-path-detail-store.ts";
import type { SimulationRunEvidence } from "./simulation-path-detail.ts";

/** Adapters only copy states produced by this very render's engine execution. */
export function economicPathInputs(result: ReturnType<typeof buildSimulationOwnerEconomicResearch>, baseline: SimulationOwnerResearchExecutionResult) {
  if (result.status !== "ready" || !result.displayPaths || !result.prepared) return null;
  const p = result.prepared;
  const weights = new Map(result.executionWeights.map(row => [row.instrumentKey, row]));
  if (p.assetKeys.some(key => !weights.has(key))) return null;
  const names = new Map(baseline.instruments.map(row => [row.instrumentKey, row.name]));
  const factors = p.factorKeys.map(key => {
    const evidence = result.currentFactors.find(row => row.factorKey === key);
    return { key, label: evidence?.label ?? key, unit: key === "usdkrw" ? "KRW / USD" : key === "us_10y_yield" ? "%" : "pp", transform: key === "usdkrw" ? "log_level" : "level", observationDate: evidence?.factorDate ?? "", source: evidence?.source ?? "" };
  });
  return {
    model: "economic" as const, modelVersion: p.modelVersion, currency: "KRW" as const, seed: p.seed, horizon: p.horizon, pathCount: p.pathCount,
    coveragePct: baseline.coverage.modeledCurrentValuePct,
    assets: p.assetKeys.map(key => ({ key, label: names.get(key) ?? weights.get(key)!.ticker, weightBps: weights.get(key)!.weightBps })),
    factors,
  };
}

export function economicPathSnapshot(result: ReturnType<typeof buildSimulationOwnerEconomicResearch>, baseline: SimulationOwnerResearchExecutionResult): PathSnapshot | null {
  const input = economicPathInputs(result, baseline);
  if (!input || result.status !== "ready" || !result.displayPaths) return null;
  return {
    ...input,
    provenance: JSON.stringify({ source: result.source, provenance: result.provenance, account: result.account }),
    growth: result.prepared.assetGrowth, chart: Float64Array.from(result.displayPaths.values), states: result.prepared.factorStates,
    drawRows: new Int32Array(), blockStarts: new Uint8Array(), history: [],
  };
}

export function bootstrapPathInputs(execution: SimulationOwnerResearchExecutionResult, prepared: PreparedSimulationResearchPaths | undefined, runEvidence?: SimulationRunEvidence) {
  if (execution.status !== "ready" || !execution.displayPaths || prepared?.status !== "ready") return null;
  const { pathCount, horizon } = prepared.assumptions;
  if (runEvidence && (runEvidence.marketSteps !== prepared.matrix.matrix.length || runEvidence.horizon !== horizon ||
    execution.source?.returnStepCount !== runEvidence.marketSteps || execution.assumptions?.horizon !== horizon ||
    execution.source.inputMatrixHash !== prepared.grossGrowth.inputMatrixHash ||
    execution.source.firstServiceDate !== prepared.matrix.requestedServiceDates[0] ||
    execution.source.lastServiceDate !== prepared.matrix.requestedServiceDates.at(-1) ||
    execution.assumptions.seed !== prepared.assumptions.seed)) return null;
  const keys = prepared.grossGrowth.instrumentKeys;
  if (keys.length > PATH_DETAIL_LIMITS.assets || horizon > PATH_DETAIL_LIMITS.horizon || pathCount > PATH_DETAIL_LIMITS.paths) return null;
  const weights = new Map(execution.executionWeights.map(row => [row.instrumentKey, row]));
  if (keys.some(key => !weights.has(key))) return null;
  const names = new Map(execution.instruments.map(row => [row.instrumentKey, row.name]));
  const history = prepared.matrix.matrix.map(row => ({ from: row.previousServiceDate, to: row.serviceDate, returns: keys.map(key => row.cells.find(cell => cell.instrumentKey === key)?.value ?? NaN) }));
  if (history.some(row => row.returns.some(value => !Number.isFinite(value) || value <= -1))) return null;
  return {
    ...(runEvidence && {runEvidence}),
    model: "bootstrap" as const, modelVersion: execution.policy?.modelVersion ?? "stationary_bootstrap_buy_and_hold_v1", currency: "KRW" as const,
    seed: prepared.assumptions.seed, horizon, pathCount, coveragePct: execution.coverage.modeledCurrentValuePct,
    assets: keys.map(key => ({ key, label: names.get(key) ?? weights.get(key)!.ticker, weightBps: weights.get(key)!.weightBps })),
    history,
  };
}

export function bootstrapPathSnapshot(execution: SimulationOwnerResearchExecutionResult, prepared: PreparedSimulationResearchPaths | undefined, runEvidence?: SimulationRunEvidence): PathSnapshot | null {
  const input = bootstrapPathInputs(execution, prepared, runEvidence);
  if (!input || !execution.displayPaths || prepared?.status !== "ready") return null;
  const { pathCount, horizon } = input;
  const keys = prepared.grossGrowth.instrumentKeys;
  const growth = new Float64Array(pathCount * (horizon + 1) * keys.length);
  const drawRows = new Int32Array(pathCount * (horizon + 1)).fill(-1);
  const blockStarts = new Uint8Array(drawRows.length);
  for (const path of prepared.grossGrowth.paths) for (const point of path.points) {
    const row = path.pathIndex * (horizon + 1) + point.stepIndex;
    // Reject a different instrument ordering rather than pairing by array position.
    if (point.grossGrowthFactors.some((cell, column) => cell.instrumentKey !== keys[column])) return null;
    point.grossGrowthFactors.forEach((cell, column) => { growth[row * keys.length + column] = cell.value; });
    drawRows[row] = point.sourceRowIndex ?? -1;
  }
  for (const path of prepared.drawPlan.paths) for (const draw of path.draws) blockStarts[path.pathIndex * (horizon + 1) + draw.stepIndex + 1] = Number(draw.blockStart);
  return {
    ...input,
    provenance: JSON.stringify({ input: prepared.grossGrowth.inputMatrixHash, draw: prepared.grossGrowth.drawPlanHash, account: execution.account, source: execution.source, assumptions: prepared.assumptions }),
    growth, chart: Float64Array.from(execution.displayPaths.values), factors: [], states: new Float64Array(), drawRows, blockStarts,
  };
}
