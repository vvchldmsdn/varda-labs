import { useEffect, useMemo, useState } from "react";
import { HISTORY_BINDING_HEADER } from "@/lib/cairn-v2/home-history-read";
import type { DomainRead, ReadState } from "@/lib/cairn-v2/read-contract";
import type { PortfolioRiskReadModel } from "@/lib/portfolio-risk-read-model";
import { riskController } from "@/lib/mobile-v42";
import { riskAtWindow, type RiskSeries } from "@/lib/cairn-v2/risk-series";
import { adaptRisk } from "@/lib/cairn-v2/analysis-contract";
import { resolveSnapshotCycle } from "@/lib/snapshots/market-calendar";

type RiskRead = {
  risk: PortfolioRiskReadModel;
  state: Extract<ReadState, "ready" | "partial" | "empty" | "unavailable">;
  scope: string;
  serviceDate: string;
  readEpoch?: string;
};
type Result = Parameters<Parameters<typeof riskController<RiskRead>>[1]>[0];

type RiskRequest = Pick<RiskRead, "scope" | "serviceDate" | "readEpoch"> & { displayBinding: string };
export type RiskSessionProblem = "denied" | "stale";

function sessionProblem(result: Result | null): RiskSessionProblem | null {
  if (result?.status !== "error" || !(result.error instanceof Error)) return null;
  const code = result.error.message;
  return code === "409" ? "stale" : code === "401" || code === "403" ? "denied" : null;
}

export function createRiskReadController(
  { scope, serviceDate, displayBinding, readEpoch }: RiskRequest,
  publish: (result: Result) => void,
  fetcher: typeof fetch = fetch,
) {
  let pending: number | null = null;
  let blocked = false;
  let series: RiskSeries | undefined;
  let receivedCycle: string | undefined;
  let allowSeries = true;
  let fetchingSeries = false;
  let requested = 0;
  const transport = riskController<RiskRead & { series?: RiskSeries }>(async (days, signal) => {
    pending = null;
    fetchingSeries = allowSeries;
    const startedCycle = resolveSnapshotCycle().snapshotDate;
    const query = new URLSearchParams({ scope, serviceDate, window: String(days) });
    if (readEpoch) query.set("_betaRead", readEpoch);
    const response = await fetcher("/beta/api/analysis?" + query, {
      signal, cache: "no-store", credentials: "same-origin",
      headers: { [HISTORY_BINDING_HEADER]: displayBinding, ...(allowSeries ? { "X-Cairn-Risk-Series": "1" } : {}) },
    });
    if (!response.ok) throw new Error(String(response.status));
    if (response.headers.get(HISTORY_BINDING_HEADER) !== displayBinding) throw new Error("409");
    const value = await response.json() as RiskRead & { series?: RiskSeries };
    if (startedCycle !== resolveSnapshotCycle().snapshotDate || value.scope !== scope || value.readEpoch !== readEpoch || value.serviceDate !== serviceDate ||
        value.risk?.selection.window !== days || value.risk.provenance.requestedReturnObservations !== days ||
        value.risk.provenance.serviceCycleDate !== serviceDate ||
        (value.series && value.series.queryRange.serviceCycleDate !== serviceDate)) throw new Error("409");
    return value;
  }, result => {
    if (result.status !== "loading") fetchingSeries = false;
    // Only a fresh domain read can authorize another query after a mismatch.
    if (result.status === "ready") {
      series = result.data.series;
      receivedCycle = resolveSnapshotCycle().snapshotDate;
      allowSeries = false;
      if (result.days !== requested) {
        const risk = series && riskAtWindow(series, requested);
        if (risk) publish({days: requested, status: "ready", data: {scope, serviceDate, readEpoch, risk, state: adaptRisk(risk).state}});
        else transport.request(requested, true);
        return;
      }
    }
    if (sessionProblem(result)) {
      blocked = true;
      series = undefined;
    }
    publish(result.status === "error" ? {...result, days: requested} : result);
  });
  return {
    cancel() {
      pending = null;
      series = undefined;
      fetchingSeries = false;
      allowSeries = true;
      transport.cancel();
    },
    request(days: number, immediate: boolean) {
      if (blocked) return false;
      requested = days;
      // Keep one wide read in flight. Only the latest choice will be painted.
      if (fetchingSeries) return true;
      // Crossing the local cycle boundary requires another server date/binding check.
      if (series && receivedCycle !== resolveSnapshotCycle().snapshotDate) series = undefined;
      if (series) {
        const risk = riskAtWindow(series, days);
        transport.cancel();
        pending = null;
        if (risk) {
          publish({ days, status: "ready", data: { scope, serviceDate, readEpoch, risk, state: adaptRisk(risk).state } });
          return true;
        }
        series = undefined;
      }
      pending = immediate ? null : days;
      transport.request(days, immediate);
      return true;
    },
    commit() {
      // A pause while dragging may already have dispatched this count.
      if (!blocked && pending !== null) transport.request(pending, true);
      pending = null;
    },
  };
}

export function useRiskRead(read: DomainRead | undefined, initial: number | null, onBlocked: (problem: RiskSessionProblem) => void) {
  const [result, publish] = useState<Result | null>(null);
  const [period, setPeriod] = useState(initial);
  const scope = read?.context.scope;
  const { serviceDate, displayBinding, readEpoch } = read ?? {};
  const controller = useMemo(() => {
    if (!scope || !displayBinding || !serviceDate) return null;
    return createRiskReadController({ scope, serviceDate, displayBinding, readEpoch }, result => {
      const problem = sessionProblem(result);
      if (problem) onBlocked(problem);
      publish(result);
    });
  }, [scope, serviceDate, displayBinding, readEpoch, onBlocked]);
  useEffect(() => {
    if (initial !== null) controller?.request(initial, true);
    return () => controller?.cancel();
  }, [controller, initial]);

  function select(days: number, immediate = false) {
    if (controller?.request(days, immediate)) setPeriod(days);
  }
  const problem = sessionProblem(result);
  const current = controller && (problem || result?.days === period) ? result : null;
  return {
    period, select, commit: () => controller?.commit(), enabled: !!controller,
    data: current?.status === "ready" ? current.data : null,
    failed: current?.status === "error",
    stale: problem === "stale", denied: problem === "denied",
  };
}
