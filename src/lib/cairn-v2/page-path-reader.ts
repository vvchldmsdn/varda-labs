import type { InspectSimulationPath, SimulationPathDetail, SimulationPathHandle } from "../simulation-path-detail";
import { readSelectedSimulationPath } from "../simulation-point-inspection.ts";

// One instance per mounted result. Server actions are sequential, so drop
// superseded selections before dispatch rather than building a queue of taps.
export function pagePathReader(
  inspect: InspectSimulationPath, receipt: string,
  chart: { horizon: number; pathCount: number; values: readonly number[] },
) {
  async function request(path: number) {
    if (!Number.isInteger(path) || path < 0 || path >= chart.pathCount) throw new Error("invalid_path");
    const stride = chart.horizon + 1;
    const line = chart.values.slice(path * stride, (path + 1) * stride);
    const reply = await inspect(path, line);
    if ("error" in reply) throw new Error(reply.error);
    const { detail } = reply;
    if (detail.executionId !== receipt || detail.pathIndex !== path || detail.model !== "bootstrap" ||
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
  let busy = false;
  let waiting: { resume: () => void; stop: () => void } | undefined;
  let timedOut = false;
  return async (path: number, signal: AbortSignal) => {
    signal.throwIfAborted();
    if (expiresAt && Date.now() >= expiresAt) throw new Error("execution_expired");
    if (timedOut) throw new Error("selection_timeout");
    if (last?.pathIndex === path && Date.now() < reuseUntil) return last;
    await new Promise(resolve => setTimeout(resolve, 120));
    signal.throwIfAborted();
    if (busy) {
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
        waiting = {resume, stop};
        signal.addEventListener("abort", stop, {once:true});
      });
    }
    signal.throwIfAborted();
    if (expiresAt && Date.now() >= expiresAt) throw new Error("execution_expired");
    if (last?.pathIndex === path && Date.now() < reuseUntil) return last;
    last = undefined;
    busy = true;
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
      signal.throwIfAborted();
      last = detail;
      reuseUntil = Date.now() + 30_000;
      return detail;
    } finally {
      clearTimeout(timer);
      busy = false;
      if (timedOut) waiting?.stop();
      else waiting?.resume();
    }
  };
}

export type PagePathReader = ReturnType<typeof pagePathReader>;
