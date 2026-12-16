import "server-only";
import { loadDailyValuationFx } from "./daily-valuation-fx";
import { openingValuationFx, serviceFxBoundary } from "@/lib/market-data/current-valuation-fx";
import { resolveSnapshotCycle } from "@/lib/snapshots/market-calendar";

/**
 * Until a dated publication arrives, mark USD holdings at the same fixing as
 * the saved opening. Leave historical rows, their timestamps and trends alone.
 * A conflict at a newer observation must still surface as an unavailable rate.
 */
export async function loadPortfolioOpeningFx(
  rows: readonly { observedAt: Date | null; fetchedAt: Date | null; rateKind: string | null; source: string | null }[],
  asOf: Date,
) {
  const cutoff = serviceFxBoundary(asOf);
  if (rows.some(row => row.observedAt && row.fetchedAt && row.source?.trim() &&
      (row.rateKind === "spot" || row.rateKind === "daily_reference") &&
      row.observedAt >= cutoff && row.observedAt <= row.fetchedAt && row.fetchedAt <= asOf)) return null;
  const fixing = await loadDailyValuationFx(resolveSnapshotCycle(asOf).snapshotDate);
  return openingValuationFx(fixing, asOf);
}
