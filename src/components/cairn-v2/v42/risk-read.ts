import { useEffect, useMemo, useState } from "react";
import { HISTORY_BINDING_HEADER } from "@/lib/cairn-v2/home-history-read";
import type { DomainRead, ReadState } from "@/lib/cairn-v2/read-contract";
import type { PortfolioRiskReadModel } from "@/lib/portfolio-risk-read-model";
import { riskController } from "@/lib/mobile-v42";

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
  const transport = riskController<RiskRead>(async (days, signal) => {
    pending = null;
    const query = new URLSearchParams({ scope, serviceDate, window: String(days) });
    if (readEpoch) query.set("_betaRead", readEpoch);
    const response = await fetcher("/beta/api/analysis?" + query, {
      signal, cache: "no-store", credentials: "same-origin",
      headers: { [HISTORY_BINDING_HEADER]: displayBinding },
    });
    if (!response.ok) throw new Error(String(response.status));
    if (response.headers.get(HISTORY_BINDING_HEADER) !== displayBinding) throw new Error("409");
    const value = await response.json() as RiskRead;
    if (value.scope !== scope || value.readEpoch !== readEpoch || value.serviceDate !== serviceDate ||
        value.risk?.selection.window !== days || value.risk.provenance.requestedReturnObservations !== days ||
        value.risk.provenance.serviceCycleDate !== serviceDate) throw new Error("409");
    return value;
  }, result => {
    // Only a fresh domain read can authorize another query after a mismatch.
    if (sessionProblem(result)) blocked = true;
    publish(result);
  });
  return {
    cancel() {
      pending = null;
      transport.cancel();
    },
    request(days: number, immediate: boolean) {
      if (blocked) return false;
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
