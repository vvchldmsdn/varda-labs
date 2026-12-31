import type { SimulationReturnMatrixResult } from "./shared-domain/simulation-return-matrix-types.ts";
import { isRiskDate } from "./portfolio-risk-calendar.ts";

export type WeightSteps = 63 | 126 | 252;
export type WeightMethod = "current" | "equal" | "rebalance" | "max" | "quiet" | "defense" | "sharpe"
  | "original" | "split" | "voo" | "kodex" | "shares" | "target" | "fundTarget" | "shortfall";
export type BasketCoverage = {
  goldExcludedKrw:number; includedRatio:number; estimated:boolean; exclusions:string[];
  missingHistory?:string[];
};
export type WeightAsset = { key: string; name: string; ticker: string; valueKrw: number; quantity?:number };
export type WeightSeries = { dates: string[]; prices: number[][]; carriedFxDates: string[] };
export type WeightPath = {
  method: WeightMethod;
  weights: number[];
  values: number[];
  returns: number[];
  drawdown: number;
  volatility: number;
  range: number[] | null;
};
export type WeightReport = {
  status: "ready";
  dates: string[];
  assets: { name: string; ticker: string }[];
  capital: number;
  monthly: number | null;
  payments: string[];
  trainedFrom: string | null;
  paths: WeightPath[];
  carriedFxDates: string[];
  fountExcluded: boolean;
  goldExcluded?: boolean;
  coverage?: BasketCoverage;
  targetIssue?: "missing" | "mismatch" | "unavailable";
  targetApproval?: {effectiveDate:string;revision:number;approvedAt:string};
};
export type WeightResult = WeightReport | {status: "missing" | "anchor" | "holdings" | "single" | "period"};

const positive = (n: number) => Number.isFinite(n) && n > 0;
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
function normalize(values: number[]) {
  const total = sum(values);
  if (!positive(total) || values.some(v => v < 0)) throw new RangeError("invalid_weight");
  return values.map(v => v / total);
}

// The market port already admits paired adjusted closes and dated FX. Index
// each asset to 1. Neither the matrix nor its provider metadata leaves the server.
export function weightSeries(matrix: SimulationReturnMatrixResult, keys: string[]): WeightSeries | null {
  return matrix.status === "ready" ? seriesForRows(matrix,keys,matrix.matrix) : null;
}

// The shared simulation DAL scans fixed-size batches. Verify exactly the
// requested suffix without reclassifying the wider matrix or skipping a date.
// The preceding 60 returns are optional and must be complete as a unit.
export function weightExperimentSeries(matrix: SimulationReturnMatrixResult, keys: string[],
  serviceDates: readonly string[], steps: WeightSteps | 90 | 504, train: boolean): WeightSeries | null {
  if (matrix.status === "blocked" || matrix.matrix.length < steps ||
      serviceDates.length !== matrix.matrix.length + 1) return null;
  const read = (count: number) => {
    const rows = matrix.matrix.slice(-count);
    const start = serviceDates.length - count - 1;
    if (rows.some((row,i) => row.previousServiceDate !== serviceDates[start + i] ||
        row.serviceDate !== serviceDates[start + i + 1])) return null;
    return seriesForRows(matrix, keys, rows);
  };
  if (train && matrix.matrix.length >= steps + 60) {
    const trained = read(steps + 60);
    if (trained) return trained;
  }
  return read(steps);
}

function seriesForRows(matrix: SimulationReturnMatrixResult, keys: string[], rows: SimulationReturnMatrixResult["matrix"]): WeightSeries | null {
  if (matrix.policy.priceField !== "adjusted_close_price_only" ||
      matrix.blockers.length || matrix.exclusions.length || !matrix.matrix.length ||
      !keys.length || new Set(keys).size !== keys.length || matrix.instruments.length !== keys.length) return null;
  const order = keys.map(key => matrix.instruments.findIndex(row => row.instrumentKey === key));
  if (order.includes(-1)) return null;
  const dates = [rows[0].previousServiceDate], prices = [keys.map(() => 1)];
  const carried = new Set<string>();
  for (const row of rows) {
    if (row.previousServiceDate !== dates.at(-1) || row.serviceDate <= row.previousServiceDate ||
        !isRiskDate(row.serviceDate) || !isRiskDate(row.previousServiceDate) || row.cells.length !== keys.length) return null;
    const next: number[] = [];
    for (const [i, column] of order.entries()) {
      const cell = row.cells[column];
      if (cell.instrumentKey !== keys[i] || cell.previous.status !== "ready" || cell.current.status !== "ready" ||
          cell.value == null || !positive(1 + cell.value)) return null;
      if (cell.previous.fxCarryDays) carried.add(row.previousServiceDate);
      if (cell.current.fxCarryDays) carried.add(row.serviceDate);
      next.push(prices[prices.length - 1][i] * (1 + cell.value));
    }
    if (!next.every(positive)) return null;
    dates.push(row.serviceDate);
    prices.push(next);
  }
  return {dates, prices, carriedFxDates: [...carried]};
}

function random(seed: number) {
  return () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) + .5) / 4294967296;
}

// Deposits and rebalances occur after the period's valuation. Daily returns
// use the preceding post-flow balance, so deposits never count as gains.
function replay(prices: number[][], weights: number[], capital: number, deposits?: {
  steps: Set<number>; amount: number; split: number[] | null; shortfall:boolean;
}, rebalance?: Set<number>) {
  const shares = weights.map((w,i) => capital * w / prices[0][i]);
  let last = capital, peak = 1, index = 1, drawdown = 0;
  const values = [capital], returns = [0], daily: number[] = [];
  for (let t = 1; t < prices.length; t++) {
    const row = prices[t];
    const before = sum(shares.map((q,i) => q * row[i]));
    const ratio = before / last;
    if (!positive(ratio)) throw new RangeError("invalid_valuation");
    daily.push(ratio - 1);
    index *= ratio;
    peak = Math.max(index, peak);
    drawdown = Math.min(drawdown, index / peak - 1);
    last = before;
    if (deposits?.steps.has(t)) {
      last += deposits.amount;
      const split = deposits.shortfall && deposits.split
        ? normalize(deposits.split.map((w,i) => Math.max(0, last * w - shares[i] * row[i])))
        : deposits.split;
      shares.forEach((q,i) => {
        shares[i] = split ? q + deposits.amount * split[i] / row[i] : q * (last / before);
      });
    }
    if (rebalance?.has(t)) weights.forEach((w,i) => { shares[i] = last * w / row[i]; });
    if (!positive(index) || !positive(last)) throw new RangeError("invalid_valuation");
    values.push(last);
    returns.push(index - 1);
  }
  const mean = sum(daily) / daily.length;
  const sigma = Math.sqrt(sum(daily.map(v => (v - mean) ** 2)) / (daily.length - 1));
  return {values, returns, drawdown, volatility: sigma * Math.sqrt(252),
    sharpe: sigma > 1e-10 ? mean / sigma * Math.sqrt(252) : null};
}

// Port of the v54 bounded search. Only the 61 observations ending at the
// starting close enter selection, never the subsequent evaluation window.
function candidates(training: number[][], equal: number[]) {
  if (training.length !== 61) throw new RangeError("training_length");
  const rnd = random(945), unit = 1 / equal.length, cap = Math.max(.4, unit + .05);
  const best = new Map<WeightMethod, {score: number; weights: number[]}>();
  function consider(weights: number[]) {
    const run = replay(training, normalize(weights), 100);
    for (const [method, score] of [["max", run.returns[60]], ["quiet", -run.volatility],
      ["defense", run.drawdown], ["sharpe", run.sharpe]] as const) {
      if (score !== null && score > (best.get(method)?.score ?? -Infinity)) best.set(method, {score, weights});
    }
  }
  consider(equal);
  for (let j = 0; j < 220; j++) {
    const weights = normalize(equal.map(() => -Math.log(rnd())));
    const scale = Math.min(.92, (cap - unit) / Math.max(1e-9, Math.max(...weights) - unit));
    consider(weights.map(w => unit + (w - unit) * scale));
  }
  return best;
}

function pairedRanges(prices: number[][], paths: WeightPath[]) {
  const rnd = random(213);
  const trials = paths.map(() => [] as number[]);
  for (let j = 0; j < 320; j++) {
    const growth = prices[0].map(() => 1);
    for (let t = 0; t < 63; t += 5) {
      const start = Math.floor(rnd() * (prices.length - 5)), end = start + Math.min(5, 63 - t);
      growth.forEach((_, i) => { growth[i] *= prices[end][i] / prices[start][i]; });
    }
    paths.forEach((path, i) => trials[i].push(sum(path.weights.map((w, k) => w * growth[k])) - 1));
  }
  paths.forEach((path, i) => {
    const sorted = trials[i].sort((a,b) => a - b);
    if (sorted.every(Number.isFinite)) path.range = [.1, .5, .9].map(q => sorted[Math.round(q * 319)]);
  });
}

export function compareWeights(input: {
  assets: WeightAsset[]; series: WeightSeries; steps: WeightSteps; monthly: number | null; fountExcluded: boolean;
  targetBps?: number[]; shareValues?:number[];
}): WeightResult {
  const {assets, series, steps, monthly, fountExcluded} = input;
  if (assets.length < 2) return {status: "single"};
  if (assets.length > 64 || !assets.every(a => positive(a.valueKrw)) ||
      new Set(assets.map(a => a.key)).size !== assets.length) return {status:"holdings"};
  const start = series.prices.length - 1 - steps;
  if (![63,126,252].includes(steps) || start < 0 || series.prices.length !== series.dates.length ||
      series.prices.some(row => row.length !== assets.length || !row.every(positive)) ||
      series.dates.some((date,i) => !isRiskDate(date) || i > 0 && date <= series.dates[i-1])) return {status:"missing"};
  const dates = series.dates.slice(start), prices = series.prices.slice(start);
  const firstOfMonth = new Set(dates.flatMap((date,i) =>
    i && date.slice(0,7) !== dates[i-1].slice(0,7) ? [i] : []));
  const amounts = assets.map(a => a.valueKrw), capital = sum(amounts);
  const current = normalize(amounts), equal = assets.map(() => 1 / assets.length);
  const target = input.targetBps?.length === assets.length && input.targetBps.every(v=>Number.isSafeInteger(v) && v>=0)
    && sum(input.targetBps)===10000 ? normalize(input.targetBps) : null;
  const paths: WeightPath[] = [];
  const add = (method: WeightMethod, initial: number[], split: number[] | null = null) => {
    const weights = normalize(initial);
    const {values, returns, drawdown, volatility} = replay(prices, weights, capital,
      monthly === null ? undefined : {steps:firstOfMonth, amount:monthly, split, shortfall:method==="shortfall"},
      method === "rebalance" ? firstOfMonth : undefined);
    paths.push({method, weights, values, returns, drawdown, volatility, range:null});
  };
  let trainedFrom: string | null = null;
  if (monthly === null) {
    add("current", current);
    add("equal", equal);
    add("rebalance", equal);
    if(input.shareValues?.length===assets.length && input.shareValues.every(positive)) add("shares",input.shareValues);
    if(target) add("target",target);
    if (start >= 60) {
      trainedFrom = series.dates[start - 60];
      for (const [method, {weights}] of candidates(series.prices.slice(start - 60, start + 1), equal)) add(method, weights);
    }
    pairedRanges(prices, paths.filter(p => p.method !== "rebalance"));
  } else {
    if (!Number.isSafeInteger(monthly) || monthly <= 0 || !Number.isSafeInteger(Math.ceil(capital + monthly * firstOfMonth.size)))
      throw new RangeError("invalid_payment");
    add("original", current);
    add("split", current, equal);
    if(target) {
      add("fundTarget",current,target);
      add("shortfall",current,target);
    }
    for (const [method, key] of [["voo", "us|USD|VOO"], ["kodex", "korea|KRW|069500"]] as const) {
      if (assets.some(a => a.key === key)) add(method, current, assets.map(a => Number(a.key === key)));
    }
  }
  return {status:"ready", dates, assets:assets.map(({name,ticker}) => ({name,ticker})), capital, monthly,
    payments:monthly ? [...firstOfMonth].map(i => dates[i]) : [], paths, trainedFrom,
    carriedFxDates: series.carriedFxDates.filter(d => d >= (trainedFrom ?? dates[0])), fountExcluded};
}
