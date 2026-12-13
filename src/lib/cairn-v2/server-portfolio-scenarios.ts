import "server-only";
import { shiftRiskDate } from "../shared-domain/portfolio-risk-calendar.ts";
import { readStateHistory, stateInputs } from "../forecast/state-input.ts";
import type { SimulationReturnMatrixResult } from "../shared-domain/simulation-return-matrix-types.ts";
import { forecastEnabled } from "../forecast/enabled.ts";

// Shared macro data only. The authorized matrix supplies the entire date axis,
// never an owner, account or browser-provided list of economic releases.
export async function readScenarioFactors(matrix: SimulationReturnMatrixResult) {
  if (!forecastEnabled() || matrix.status !== "ready" || matrix.matrix.length !== 252)
    throw Error("macro_unavailable");
  const { sqlClient } = await import("@/db/client");
  const dates = matrix.requestedServiceDates;
  const asOf = new Date().toISOString();
  const rows = await readStateHistory(
    (q, p) => sqlClient.query(q, p, { fetchOptions: { signal: AbortSignal.timeout(6500) } }),
    asOf,
    shiftRiskDate(dates[0], -510),
    dates.at(-1)!,
  );
  return stateInputs(rows, dates, asOf);
}
