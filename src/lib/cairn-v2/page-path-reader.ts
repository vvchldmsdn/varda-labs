import type { InspectSimulationPath, SimulationPathDetail, SimulationPathHandle } from "../simulation-path-detail";
import { readSelectedSimulationPath } from "../simulation-point-inspection.ts";

// One instance per mounted result. Server actions are sequential, so drop
// superseded selections before dispatch rather than building a queue of taps.
export function pagePathReader(
  inspect: InspectSimulationPath, receipt: string,
  chart: { horizon: number; pathCount: number; values: readonly number[] },
  model: SimulationPathDetail["model"] = "bootstrap",
) {
  async function request(path: number) {
    if (!Number.isInteger(path) || path < 0 || path >= chart.pathCount) throw new Error("invalid_path");
    const stride = chart.horizon + 1;
    const line = chart.values.slice(path * stride, (path + 1) * stride);
    const reply = await inspect(path, line);
    if ("error" in reply) throw new Error(reply.error);
    const { detail } = reply;
    if (detail.executionId !== receipt || detail.pathIndex !== path || detail.model !== model ||
        detail.currency !== "KRW" || detail.horizon !== chart.horizon || detail.portfolio.length !== stride ||
        detail.portfolio.some((v, i) => Number(v.toPrecision(7)) !== line[i])) throw new Error("execution_mismatch");
    return detail;
  }
  return singlePathReader(request);
}

export function storedPathReader(handle: SimulationPathHandle) {
  return singlePathReader((path, signal) => readSelectedSimulationPath(handle, path, signal), handle.expiresAt);
}

function singlePathReader(load: (path: number, signal: AbortSignal) => Promise<SimulationPathDetail>, expiresAt?: number) {
  let last: SimulationPathDetail | undefined;
  let reuseUntil = 0;
  let busyPath: number | undefined;
  let waiting: { path: number; resume: () => void; stop: () => void } | undefined;
  let timedOut = false;
  return async (path: number, signal: AbortSignal) => {
    signal.throwIfAborted();
    if (expiresAt && Date.now() >= expiresAt) throw new Error("execution_expired");
    if (timedOut) throw new Error("selection_timeout");
    if (last?.pathIndex === path && Date.now() < reuseUntil) return last;
    if (busyPath !== path) await new Promise(resolve => setTimeout(resolve, 120));
    signal.throwIfAborted();
    if (busyPath !== undefined) {
      await new Promise<void>((resolve, reject) => {
        waiting?.stop();
        const stop = () => {
          signal.removeEventListener("abort", stop);
          waiting = undefined;
          reject(new Error(timedOut ? "selection_timeout" : "detail_unavailable"));
        };
        const resume = () => {
          signal.removeEventListener("abort", stop);
          waiting = undefined;
          resolve();
        };
        waiting = {path, resume, stop};
        signal.addEventListener("abort", stop, {once:true});
      });
    }
    signal.throwIfAborted();
    if (expiresAt && Date.now() >= expiresAt) throw new Error("execution_expired");
    if (last?.pathIndex === path && Date.now() < reuseUntil) return last;
    last = undefined;
    busyPath = path;
    const timeout = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const detail = await Promise.race([
        load(path, AbortSignal.any([signal, timeout.signal])),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            // A dispatched server action cannot be cancelled. Don't queue retries behind it.
            timedOut = !expiresAt;
            timeout.abort();
            reject(new Error(timedOut ? "selection_timeout" : "detail_unavailable"));
          }, 15000);
        }),
      ]);
      // Expanding the chart remounts the inspector. A server action already
      // dispatched for that line can serve the replacement inspector only.
      if (!signal.aborted || (expiresAt === undefined && waiting?.path === path)) {
        last = detail;
        reuseUntil = Date.now() + 30_000;
      }
      signal.throwIfAborted();
      return detail;
    } finally {
      clearTimeout(timer);
      busyPath = undefined;
      if (timedOut) waiting?.stop();
      else waiting?.resume();
    }
  };
}

export type PagePathReader = ReturnType<typeof pagePathReader>;
