import { buildPortfolioPaths } from "../forecast/portfolio-paths.ts";
import { summarizeSimulationNavPaths } from "../simulation-nav-path-summary.ts";
import type { StateInput } from "../forecast/state-input.ts";
import type { SimulationReturnMatrixResult } from "../shared-domain/simulation-return-matrix-types.ts";

export const portfolioVersions = {
  adjusted: "cairn_adjusted_blocks_v1",
  policy: "cairn_joint_policy_blocks_v1",
} as const;
export type PortfolioMode = keyof typeof portfolioVersions;
export type ScenarioComparison = {
  mode: PortfolioMode;
  version: (typeof portfolioVersions)[PortfolioMode];
  observed: number | null;
  effectiveCount: number | null;
  reference: { median: number; loss: number; drawdown: number };
  dates: readonly string[];
};

// Keep the admitted instrument order and exact, non-rebalanced basis point
// weights. Each matrix cell already carries the original KRW conversion.
export function portfolioLines(input: {
  mode: PortfolioMode;
  matrix: SimulationReturnMatrixResult;
  features?: StateInput;
  horizon: number;
  pathCount: number;
  expectedBlockLength: number;
  seed: number;
  weights: readonly { instrumentKey: string; weightBps: number }[];
  samplePathCount: number;
  retainAssets: boolean;
}) {
  const { matrix, horizon, pathCount, weights } = input;
  const byKey = new Map(weights.map((row) => [row.instrumentKey, row.weightBps]));
  const bps = matrix.instruments.map((asset) => byKey.get(asset.instrumentKey) ?? NaN);
  const n = bps.length;
  if (
    !Number.isInteger(pathCount) ||
    pathCount < 1 ||
    pathCount > 1000 ||
    !Number.isInteger(horizon) ||
    horizon < 1 ||
    horizon > 126 ||
    n * (horizon + 1) * pathCount > 2_000_000
  )
    throw Error("portfolio_budget_exceeded");
  if (
    !n ||
    n !== weights.length ||
    n !== byKey.size ||
    n > 64 ||
    bps.some((value) => !Number.isInteger(value) || value <= 0) ||
    bps.reduce((s, v) => s + v, 0) !== 10000
  )
    throw Error("invalid_portfolio_weights");
  const draw = buildPortfolioPaths({ ...input, retainStates: false });
  const assetGrowth = input.retainAssets ? new Float64Array(n * (horizon + 1) * pathCount) : undefined;
  const paths = Array.from({ length: pathCount }, (_, path) => {
    const offset = path * (horizon + 1) * n;
    const growth = new Float64Array(n).fill(1);
    const line = [1];
    assetGrowth?.set(growth, offset);
    for (let step = 0; step < horizon; step++) {
      const change = draw.growthTable[draw.indices[path * horizon + step]];
      let nav = 0,
        correction = 0;
      for (let i = 0; i < n; i++) {
        growth[i] *= change[i];
        const term = growth[i] * (bps[i] / 10000);
        const next = nav + term;
        correction += nav >= term ? nav - next + term : term - next + nav;
        nav = next;
      }
      line.push(nav + correction);
      assetGrowth?.set(growth, offset + (step + 1) * n);
    }
    return line;
  });
  return { paths, assetGrowth, draw };
}

export function portfolioScenarios(input: Parameters<typeof portfolioLines>[0]) {
  const { paths, assetGrowth, draw } = portfolioLines(input);
  const { horizon } = input;
  const summary = summarizeSimulationNavPaths({
    paths,
    horizon,
    samplePathCount: input.samplePathCount,
    includeDisplayPaths: true,
  });
  if (summary.status !== "ready" || !summary.displayPaths) throw Error("portfolio_summary_missing");
  return { summary, assetGrowth, draw, paths };
}
