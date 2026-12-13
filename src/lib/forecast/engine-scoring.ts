import { createMulberry32 } from "../simulation-prng.ts";
import type { ForecastDistribution, ForecastOutcome, ForecastScore, ForecastModel } from "./engine.ts";

// Exact empirical CRPS in log-growth units. Integrating squared CDF errors
// over ordered observations is equivalent to E|X-y| - E|X-X'|/2.
export function logGrowthCRPS(sorted: readonly number[], observed: number) {
  if (!sorted.length || !Number.isFinite(observed)) throw new Error("forecast_invalid_log_growth");
  const n = sorted.length;
  let score = 0;
  for (let i = 0; i < n; i++) {
    const value = sorted[i];
    if (!Number.isFinite(value) || (i > 0 && value < sorted[i - 1]))
      throw new Error("forecast_invalid_log_growth");
    score += value < observed ? (2 * i + 1) * (observed - value) : (2 * (n - i) - 1) * (value - observed);
  }
  return score / (n * n);
}

function brier(probability: number, actual: boolean) {
  if (!Number.isFinite(probability) || probability < 0 || probability > 1)
    throw new Error("forecast_invalid_probability");
  return (probability - Number(actual)) ** 2;
}

function evaluateReturn(
  distribution: Pick<ForecastDistribution, "intervals" | "medianPct" | "lossProbability">,
  observed: number,
) {
  const { medianPct, lossProbability, intervals } = distribution;
  if (!Number.isFinite(medianPct) || !Number.isFinite(observed) || intervals.length !== 3) {
    throw new Error("forecast_invalid_return");
  }
  return {
    medianErrorPctPoints: Math.abs(observed - medianPct),
    medianBiasPctPoints: medianPct - observed,
    lossBrier: brier(lossProbability, observed < 0),
    intervals: intervals.map(({ level, lowerPct, upperPct }, index) => {
      if (
        level !== [50, 80, 90][index] ||
        !Number.isFinite(lowerPct) ||
        !Number.isFinite(upperPct) ||
        lowerPct > medianPct ||
        upperPct < medianPct
      )
        throw new Error("forecast_invalid_interval");
      const widthPctPoints = upperPct - lowerPct;
      const miss = Math.max(0, lowerPct - observed, observed - upperPct);
      return {
        level,
        coverage: Number(miss === 0),
        widthPctPoints,
        intervalScorePctPoints: widthPctPoints + (200 / (100 - level)) * miss,
      };
    }),
  };
}

export function scoreDistribution(row: ForecastDistribution, actual: ForecastOutcome) {
  const bytes = Buffer.from(row.sortedLogGrowthF64LE, "base64");
  if (
    bytes.length !== row.pathCount * 8 ||
    ![row.mddP50Pct, row.mddP90Pct, row.durationP50Steps, row.durationP90Steps].every(Number.isFinite) ||
    (actual.jointDownside === null) !== (row.jointDownsideProbability === null)
  ) {
    throw new Error("forecast_invalid_distribution");
  }
  const logs = Array.from({ length: row.pathCount }, (_, index) => bytes.readDoubleLE(index * 8));
  return {
    model: row.model,
    seed: row.seed,
    lossProbability: row.lossProbability,
    metrics: {
      ...evaluateReturn(row, actual.returnPct),
      logCRPS: logGrowthCRPS(logs, actual.logGrowth),
      mddErrorPctPoints: Math.abs(row.mddP50Pct - actual.mddPct),
      mddP90Exceeded: Number(actual.mddPct > row.mddP90Pct),
      durationErrorSteps: Math.abs(row.durationP50Steps - actual.durationSteps),
      durationP90Exceeded: Number(actual.durationSteps > row.durationP90Steps),
      jointDownsideBrier:
        actual.jointDownside === null ? null : brier(row.jointDownsideProbability!, actual.jointDownside),
    },
    assets: row.assets.map((asset, i) => ({
      instrumentKey: asset.instrumentKey,
      ...evaluateReturn(asset, actual.assets[i]),
    })),
  };
}

type ModelScore = ReturnType<typeof scoreDistribution>;
type Pair = { origin: ForecastScore; base: ModelScore; candidate: ModelScore };

function average<T>(rows: readonly T[], value: (row: T) => number) {
  return rows.reduce((sum, row) => sum + value(row), 0) / rows.length;
}

function returnSummary(rows: readonly ReturnType<typeof evaluateReturn>[]) {
  return {
    lossBrier: average(rows, (x) => x.lossBrier),
    medianErrorPctPoints: average(rows, (x) => x.medianErrorPctPoints),
    medianBiasPctPoints: average(rows, (x) => x.medianBiasPctPoints),
    intervals: rows[0].intervals.map(({ level }, i) => ({
      level,
      coverage: average(rows, (x) => x.intervals[i].coverage),
      widthPctPoints: average(rows, (x) => x.intervals[i].widthPctPoints),
      intervalScorePctPoints: average(rows, (x) => x.intervals[i].intervalScorePctPoints),
    })),
  };
}

function aggregate(rows: readonly ModelScore["metrics"][]) {
  return {
    ...returnSummary(rows),
    logCRPS: average(rows, (x) => x.logCRPS),
    mddErrorPctPoints: average(rows, (x) => x.mddErrorPctPoints),
    mddP90Exceeded: average(rows, (x) => x.mddP90Exceeded),
    durationErrorSteps: average(rows, (x) => x.durationErrorSteps),
    durationP90Exceeded: average(rows, (x) => x.durationP90Exceeded),
    jointDownsideBrier: rows.some((x) => x.jointDownsideBrier === null)
      ? null
      : average(rows, (x) => x.jointDownsideBrier!),
  };
}

function difference(a: ReturnType<typeof aggregate>, b: ReturnType<typeof aggregate>) {
  return {
    logCRPS: a.logCRPS - b.logCRPS,
    lossBrier: a.lossBrier - b.lossBrier,
    medianErrorPctPoints: a.medianErrorPctPoints - b.medianErrorPctPoints,
    mddErrorPctPoints: a.mddErrorPctPoints - b.mddErrorPctPoints,
    durationErrorSteps: a.durationErrorSteps - b.durationErrorSteps,
    jointDownsideBrier:
      a.jointDownsideBrier === null || b.jointDownsideBrier === null
        ? null
        : a.jointDownsideBrier - b.jointDownsideBrier,
    intervals: a.intervals.map((row, i) => ({
      level: row.level,
      coverage: row.coverage - b.intervals[i].coverage,
      widthPctPoints: row.widthPctPoints - b.intervals[i].widthPctPoints,
      intervalScorePctPoints: row.intervalScorePctPoints - b.intervals[i].intervalScorePctPoints,
    })),
  };
}

function compare(pairs: readonly Pair[]) {
  const metrics = aggregate(pairs.map((row) => row.candidate.metrics));
  const bootstrap = aggregate(pairs.map((row) => row.base.metrics));
  return { count: pairs.length, metrics, bootstrap, delta: difference(metrics, bootstrap) };
}

function lossBins(pairs: readonly Pair[]) {
  return Array.from({ length: 5 }, (_, index) => {
    const selected = pairs.filter(
      (row) => Math.min(4, Math.floor(row.candidate.lossProbability * 5)) === index,
    );
    return {
      from: index / 5,
      to: (index + 1) / 5,
      count: selected.length,
      predicted: selected.length ? average(selected, (row) => row.candidate.lossProbability) : null,
      observed: selected.length ? average(selected, (row) => Number(row.origin.actual.loss)) : null,
    };
  });
}

// Outcome windows are (cutoff, end]. Sharing the start/end valuation is valid.
function nonOverlapping(pairs: readonly Pair[]) {
  const selected: Pair[] = [];
  for (const pair of [...pairs].sort((a, b) => a.origin.end.localeCompare(b.origin.end))) {
    if (pair.origin.cutoff >= (selected.at(-1)?.origin.end ?? "")) selected.push(pair);
  }
  return selected;
}

// Resample paired score differences in contiguous origin blocks, using the
// longest observed span of overlapping outcomes. No IID confidence claim.
function pairedBlocks(pairs: readonly Pair[], disjointCount: number) {
  let length = 1;
  for (let i = 0; i < pairs.length; i++) {
    while (i + length < pairs.length && pairs[i + length].origin.cutoff < pairs[i].origin.end) length++;
  }
  const replicates = disjointCount >= 4 && pairs.length >= 2 * length ? 1000 : 0;
  const random = createMulberry32(0x424c4f43);
  const crps: number[] = [],
    brierScores: number[] = [];
  for (let repeat = 0; repeat < replicates; repeat++) {
    let totalCRPS = 0,
      totalBrier = 0,
      drawn = 0;
    while (drawn < pairs.length) {
      const start = Math.floor(random() * pairs.length);
      for (let i = 0; i < length && drawn < pairs.length; i++, drawn++) {
        const { candidate, base } = pairs[(start + i) % pairs.length];
        totalCRPS += candidate.metrics.logCRPS - base.metrics.logCRPS;
        totalBrier += candidate.metrics.lossBrier - base.metrics.lossBrier;
      }
    }
    crps.push(totalCRPS / pairs.length);
    brierScores.push(totalBrier / pairs.length);
  }
  function interval(draws: number[]) {
    draws.sort((a, b) => a - b);
    return draws.length
      ? [draws[Math.floor(0.025 * draws.length)], draws[Math.ceil(0.975 * draws.length) - 1]]
      : null;
  }
  return { length, replicates, logCRPSDelta95: interval(crps), lossBrierDelta95: interval(brierScores) };
}

function pairedScores(scores: readonly ForecastScore[], model: ForecastModel, baseline: ForecastModel) {
  const pairs: Pair[] = [];
  for (const origin of scores) {
    const base = origin.models.find((row) => row.model === baseline);
    const candidate = origin.models.find((row) => row.model === model);
    if (base && candidate) pairs.push({ origin, base, candidate });
  }
  return pairs;
}

function summarizeModel(
  scores: readonly ForecastScore[],
  model: ForecastModel,
  alternate: readonly ForecastScore[],
  baseline: ForecastModel,
) {
  const pairs = pairedScores(scores, model, baseline);
  const { horizon, seedMode } = pairs[0].origin;
  const alternateByDate = new Map(
    pairedScores(alternate, model, baseline).map((row) => [row.origin.cutoff, row]),
  );
  const common = pairs.filter((row) => alternateByDate.has(row.origin.cutoff));
  const independent = nonOverlapping(pairs);
  const middle = Math.floor(pairs.length / 2);
  const periods = middle ? [pairs.slice(0, middle), pairs.slice(middle)] : [pairs];
  return {
    horizon,
    model,
    seedMode,
    ...compare(pairs),
    unavailableCount: scores.length - pairs.length,
    nonOverlappingCount: independent.length,
    nonOverlapping: compare(independent),
    seedSensitivity: common.length
      ? {
          count: common.length,
          primaryDelta: compare(common).delta,
          alternateDelta: compare(common.map((row) => alternateByDate.get(row.origin.cutoff)!)).delta,
        }
      : null,
    blocks: pairedBlocks(pairs, independent.length),
    lossBins: lossBins(pairs),
    regimes: [...new Set(pairs.map((row) => row.origin.regime))].map((regime) => ({
      regime,
      ...compare(pairs.filter((row) => row.origin.regime === regime)),
    })),
    periods: periods.map((period) => ({
      firstCutoff: period[0].origin.cutoff,
      lastCutoff: period.at(-1)!.origin.cutoff,
      ...compare(period),
    })),
    assets: pairs[0].candidate.assets.map(({ instrumentKey }, index) => ({
      instrumentKey,
      ...returnSummary(pairs.map((row) => row.candidate.assets[index])),
    })),
  };
}

export function summarizeForecastScores(
  scores: readonly ForecastScore[],
  baseline: "bootstrap" | "eligible" = "bootstrap",
) {
  const groups = new Map<string, ForecastScore[]>();
  const origins = new Set<string>();
  const seeds = new Map<string, string>();
  for (const score of scores) {
    const group = `${score.horizon}/${score.seedMode}`;
    const point = `${score.horizon}/${score.cutoff}`;
    const binding = `${score.inputMatrixHash}/${score.factorHash}/${score.outcomeMatrixHash}`;
    if (
      origins.has(`${point}/${score.seedMode}`) ||
      (seeds.has(point) && seeds.get(point) !== binding) ||
      score.version !== scores[0].version ||
      score.account !== scores[0].account ||
      score.portfolioHash !== scores[0].portfolioHash ||
      !score.models.some((row) => row.model === baseline)
    )
      throw new Error("forecast_unpaired_origins");
    origins.add(`${point}/${score.seedMode}`);
    seeds.set(point, binding);
    const rows = groups.get(group) ?? [];
    rows.push(score);
    groups.set(group, rows);
  }
  return Array.from(groups.values()).flatMap((rows) => {
    rows.sort((a, b) => a.cutoff.localeCompare(b.cutoff));
    const models = new Set(rows.flatMap((row) => row.models.map((m) => m.model)));
    const alternate = rows[0].seedMode === "primary" ? groups.get(`${rows[0].horizon}/alternate`) : undefined;
    return Array.from(models, (model) => summarizeModel(rows, model, alternate ?? [], baseline));
  });
}
