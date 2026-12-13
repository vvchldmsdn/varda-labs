import { SIMULATION_PATH_BINDING_HEADER, type SimulationPathDetail, type SimulationPathHandle } from "./simulation-path-detail.ts";

export async function readSelectedSimulationPath(handle: SimulationPathHandle, pathIndex: number, signal: AbortSignal, request = fetch) {
  const response = await request("/api/simulation/path-detail", {
    method: "POST", credentials: "same-origin", cache: "no-store", signal,
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ handle, pathIndex }),
  });
  if (!response.ok) {
    const problem = await response.json().catch(() => ({}));
    throw new Error(typeof problem?.error === "string" ? problem.error : "detail_unavailable");
  }
  const detail = await response.json() as SimulationPathDetail;
  if (response.headers.get(SIMULATION_PATH_BINDING_HEADER) !== handle.binding ||
      detail.executionId !== handle.executionId || detail.currency !== handle.currency ||
      detail.model !== handle.model || detail.pathIndex !== pathIndex) throw new Error("execution_mismatch");
  return detail;
}

function sinceStart(values: number[], step: number) {
  return values[0] > 0 && Number.isFinite(values[step]) ? (values[step] / values[0] - 1) * 100 : null;
}

/** A projection of one retained draw. Asset values are contributions to the index, never unit prices. */
export function inspectSimulationStep(detail: SimulationPathDetail, step: number, modeledCurrentValueKrw?: number) {
  if (!Number.isInteger(step) || step < 0 || step > detail.horizon) return null;
  const nav = detail.portfolio[step];
  const krw = (index: number) => {
    if (detail.currency !== "KRW" || modeledCurrentValueKrw == null || !Number.isFinite(modeledCurrentValueKrw) ||
        modeledCurrentValueKrw <= 0 || !Number.isFinite(detail.portfolio[0]) ||
        Math.abs(detail.portfolio[0] - 100) > 1e-10 || index < 0) return null;
    const amount = modeledCurrentValueKrw * (index / 100);
    return Number.isFinite(amount) ? amount : null;
  };
  return {
    portfolioIndex: nav, valueKrw: krw(nav), returnPct: sinceStart(detail.portfolio, step),
    draw: detail.model === "bootstrap" ? detail.draws.find(draw => draw.step === step) : undefined,
    factors: detail.model === "economic" ? detail.factors.map(factor => ({ ...factor, value: factor.values[step] })) : [],
    assets: detail.assets.map(asset => ({
      key: asset.key, label: asset.label, contribution: asset.values[step], startContribution: asset.values[0],
      valueKrw: krw(asset.values[step]), startValueKrw: krw(asset.values[0]),
      weightPct: nav > 0 ? asset.values[step] / nav * 100 : null,
      returnPct: sinceStart(asset.values, step), stepReturnPct: asset.returns[step] == null ? null : asset.returns[step] * 100,
    })),
  };
}
