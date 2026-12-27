import type { PreparedSimulationResearchPaths } from "../simulation-research-execution-core.ts";
import type { ReadySimulationOwnerEconomicResearch } from "../simulation-owner-economic-research.ts";
import type { SimulationReturnMatrixFxInput, SimulationReturnMatrixResult } from "../simulation-return-matrix-types.ts";
import type { SimulationPathDetail } from "../simulation-path-detail.ts";

// A page-local Flight payload. Path count never multiplies the transfer size.
// Entries per asset and step: P10, P50, P90 in percent, then exact loss count.
export type SimulationAssetComparison = {
  executionId: string;
  model: SimulationPathDetail["model"];
  horizon: number;
  pathCount: number;
  seed: number;
  assets: { key: string; currency: string }[];
  values: Float64Array;
  fx?: HistoricalFx;
};

type HistoricalFx = { dates: readonly string[]; ratios: Float64Array; carried: Uint8Array };

// A USD matrix cell is formed from local price × the admitted dated USD/KRW
// rate. Use the source dates on the actual matrix, including an allowed carry.
// Never send absolute prices, rates or the source rows to the page.
export function historicalFxRatios(
  matrix: SimulationReturnMatrixResult | null, rows: readonly SimulationReturnMatrixFxInput[],
): HistoricalFx | undefined {
  if (matrix?.status !== "ready" || matrix.policy.fxPolicy !== "date_specific_usdkrw" ||
      matrix.matrix.length > 504 || matrix.requestedServiceDates.length !== matrix.matrix.length + 1) return;
  const usd = matrix.instruments.flatMap((row, index) => row.currency === "USD" ? [index] : []);
  if (!usd.length) return;
  const rates = new Map<string, number>();
  for (const row of rows) {
    if (rates.has(row.rateDate)) return;
    const rate = Number(row.usdKrw);
    if (row.status !== "ok" || !Number.isFinite(rate) || rate <= 0) return;
    rates.set(row.rateDate, rate);
  }
  const ratios = new Float64Array(matrix.matrix.length);
  const carried = new Uint8Array(ratios.length);
  for (const [i, row] of matrix.matrix.entries()) {
    const first = row.cells[usd[0]];
    const from = first?.previous.sourceFxDate;
    const to = first?.current.sourceFxDate;
    if (!from || !to || row.previousServiceDate !== matrix.requestedServiceDates[i] ||
        row.serviceDate !== matrix.requestedServiceDates[i + 1] ||
        usd.some(j => {
          const cell = row.cells[j];
          return cell?.instrumentKey !== matrix.instruments[j].instrumentKey ||
            cell.previous.status !== "ready" || cell.current.status !== "ready" ||
            cell.previous.sourceFxDate !== from || cell.current.sourceFxDate !== to;
        })) return;
    const previous = rates.get(from), current = rates.get(to);
    if (!previous || !current || !Number.isFinite(current / previous) || current / previous <= 0) return;
    ratios[i] = current / previous;
    carried[i] = Number(!!(first.previous.fxCarryDays || first.current.fxCarryDays));
  }
  return { dates: matrix.requestedServiceDates, ratios, carried };
}

export async function summarizeAssetGrowth(
  metadata: Omit<SimulationAssetComparison, "values">,
  growthAt: (path: number, step: number, asset: number) => number,
): Promise<SimulationAssetComparison | undefined> {
  const { pathCount, horizon, assets } = metadata;
  if (!metadata.executionId || !Number.isInteger(pathCount) || pathCount < 2 || pathCount > 1000 ||
      !Number.isInteger(horizon) || horizon < 1 || horizon > 126 ||
      !assets.length || assets.length > 64 || new Set(assets.map(row => row.key)).size !== assets.length) return;
  const values = new Float64Array((horizon + 1) * assets.length * 4);
  // Engines store values path-first. Gather adjacent cells together instead
  // of walking through all 1,000 paths separately for every instrument.
  // Limit the transposed work area to 64 columns (at most 512,000 bytes).
  const batchSize = Math.min(horizon + 1, Math.floor(64 / assets.length));
  const columns = Array.from({ length: batchSize * assets.length }, () => new Float64Array(pathCount));
  const percentile = (scratch: Float64Array, p: number) => {
    const pos = (pathCount - 1) * p;
    const low = Math.floor(pos);
    return (scratch[low] + (scratch[Math.ceil(pos)] - scratch[low]) * (pos - low) - 1) * 100;
  };
  for (let start = 0; start <= horizon; start += batchSize) {
    // Server-side only. Let the chart and other requests flush between batches.
    await new Promise<void>(resolve => setImmediate(resolve));
    const end = Math.min(start + batchSize, horizon + 1);
    for (let path = 0; path < pathCount; path++) {
      let column = 0;
      for (let step = start; step < end; step++) {
        for (let asset = 0; asset < assets.length; asset++) {
          const growth = growthAt(path, step, asset);
          if (!(growth > 0) || !Number.isFinite(growth * 100) || (step === 0 && growth !== 1)) return;
          columns[column++][path] = growth;
        }
      }
    }
    for (let column = 0; column < (end - start) * assets.length; column++) {
      const scratch = columns[column];
      const offset = (start * assets.length + column) * 4;
      if (start === 0 && column < assets.length) continue; // Already validated as 1 throughout.
      let losses = 0;
      for (let i = 0; i < pathCount; i++) if (scratch[i] < 1) losses++;
      scratch.sort();
      values[offset] = percentile(scratch, 0.1);
      values[offset + 1] = percentile(scratch, 0.5);
      values[offset + 2] = percentile(scratch, 0.9);
      values[offset + 3] = losses;
    }
  }
  return { ...metadata, values };
}

export async function bootstrapAssetComparison(
  prepared: PreparedSimulationResearchPaths | undefined, executionId: string, fx?: HistoricalFx,
) {
  if (prepared?.status !== "ready") return;
  const { pathCount, horizon, seed } = prepared.assumptions;
  const { instrumentKeys, paths } = prepared.grossGrowth;
  const assets = prepared.matrix.instruments.map(row => ({ key: row.instrumentKey, currency: row.currency }));
  if (paths.length !== pathCount || instrumentKeys.length !== assets.length ||
      assets.some((row, index) => row.key !== instrumentKeys[index])) return;
  const aligned = fx && fx.dates.length === prepared.matrix.requestedServiceDates.length &&
    fx.dates.every((date, i) => date === prepared.matrix.requestedServiceDates[i]);
  return summarizeAssetGrowth({ model: "bootstrap", executionId, pathCount, horizon, seed, assets, fx: aligned ? fx : undefined },
    (path, step, asset) => {
      const cell = paths[path]?.points[step]?.grossGrowthFactors[asset];
      return cell?.instrumentKey === assets[asset].key ? cell.value : NaN;
    });
}

export async function economicAssetComparison(result: ReadySimulationOwnerEconomicResearch, executionId: string) {
  const { assetGrowth, assetKeys, pathCount, horizon, seed } = result.prepared;
  const assets = result.executionWeights.map(row => ({ key: row.instrumentKey, currency: row.currency }));
  if (assetGrowth.length !== pathCount * (horizon + 1) * assetKeys.length || assets.length !== assetKeys.length ||
      assets.some((row, index) => row.key !== assetKeys[index])) return;
  return summarizeAssetGrowth({ model: "economic", executionId, pathCount, horizon, seed, assets },
    (path, step, asset) => assetGrowth[(path * (horizon + 1) + step) * assets.length + asset]);
}

function selectedFx(detail: SimulationPathDetail, step: number, fx?: HistoricalFx) {
  if (detail.model === "economic") {
    const values = detail.factors.find(row => row.key === "usdkrw" && row.unit === "KRW / USD")?.values;
    if (!values || !(values[0] > 0) || !(values[step] > 0)) return;
    return { growth: values[step] / values[0], carried: false };
  }
  if (!fx) return;
  const index = new Map(fx.dates.map((date, i) => [date, i]));
  let growth = 1, carried = false;
  for (let i = 0; i < step; i++) {
    const draw = detail.draws[i];
    const row = index.get(draw?.from);
    if (row === undefined || draw?.step !== i + 1 || fx.dates[row + 1] !== draw.to) return;
    growth *= fx.ratios[row];
    if (fx.carried[row]) carried = true;
  }
  return { growth, carried };
}

export function compareSimulationAssets(
  data: SimulationAssetComparison | undefined, detail: SimulationPathDetail, step: number,
) {
  if (!data || detail.currency !== "KRW" || detail.executionId !== data.executionId ||
      detail.model !== data.model || detail.seed !== data.seed || detail.horizon !== data.horizon ||
      !Number.isInteger(step) || step < 0 || step > data.horizon ||
      detail.pathIndex < 0 || detail.pathIndex >= data.pathCount ||
      detail.assets.length !== data.assets.length || detail.assets.some((row, i) => row.key !== data.assets[i].key) ||
      data.values.length !== (data.horizon + 1) * data.assets.length * 4) return;
  const fx = selectedFx(detail, step, data.fx);
  return data.assets.map((asset, i) => {
    const offset = (step * data.assets.length + i) * 4;
    const [p10, median, p90, losses] = data.values.subarray(offset, offset + 4);
    const values = detail.assets[i].values;
    const growth = values[0] > 0 ? values[step] / values[0] : null;
    const usd = asset.currency === "USD";
    const ratio = usd && fx && fx.growth > 0 && Number.isFinite(fx.growth * 100) ? fx.growth : null;
    // In economic paths the model fits KRW returns directly. A simulated FX
    // covariate alone does not establish a separately generated local price.
    const local = detail.model === "bootstrap" && ratio && growth !== null ? (growth / ratio - 1) * 100 : null;
    return {
      p10, median, p90, losses, pathCount: data.pathCount, usd,
      usdReturnPct: Number.isFinite(local) ? local : null,
      fxReturnPct: ratio === null ? null : (ratio - 1) * 100,
      carried: usd && !!fx?.carried,
    };
  });
}
