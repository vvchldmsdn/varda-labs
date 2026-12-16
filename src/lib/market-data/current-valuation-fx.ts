import { fxFactor, type FxEvidence } from "../currency-valuation.ts";
import { Decimal } from "../money.ts";
import { resolveSnapshotCycle } from "../snapshots/market-calendar.ts";
import { ECB_VALUATION_POLICY, ECB_VALUATION_SOURCE, ecbReferenceDate } from "./ecb-valuation-fx.ts";

export const RECENT_FX_OBSERVATION_LIMIT = 260;
export const CURRENT_VALUATION_FX_MAX_AGE_MS = 3 * 86_400_000;

type ProviderRow = {
  usdKrw: string;
  observedAt: Date | null;
  fetchedAt: Date | null;
  source: string | null;
  rateKind: string | null;
  isSample: boolean;
  status: string | null;
};

type CurrentFx = FxEvidence & { kind: "spot" | "daily_reference"; referenceDate?: string };
type Opening = {
  serviceDate: string; referenceDate: string; rate: string; fetchedAt: Date;
  source: string; policy: string; evidenceKind: string;
};

export function serviceFxBoundary(asOf: Date) {
  const { snapshotDate } = resolveSnapshotCycle(asOf);
  return new Date(snapshotDate + "T07:00:00+09:00");
}

/** The fixing is effective at the service boundary. Never persist that effective
 * time as a provider observation or use this carry for settlement or history. */
export function openingValuationFx(row: Opening | null, asOf: Date): CurrentFx | null {
  if (!row || !Number.isFinite(asOf.getTime())) return null;
  const cutoff = serviceFxBoundary(asOf);
  if (row.serviceDate !== resolveSnapshotCycle(asOf).snapshotDate ||
      row.referenceDate !== ecbReferenceDate(row.serviceDate) ||
      row.source !== ECB_VALUATION_SOURCE || row.policy !== ECB_VALUATION_POLICY ||
      row.evidenceKind !== "closing_reference" || !(row.fetchedAt >= cutoff && row.fetchedAt <= asOf) ||
      !(Number(row.rate) > 0) || !Number.isFinite(Number(row.rate))) return null;
  return { base: "USD", quote: "KRW", kind: "daily_reference", rate: row.rate,
    source: "daily_valuation_fx:" + row.source, referenceDate: row.referenceDate,
    observedAt: cutoff.toISOString(), fetchedAt: row.fetchedAt.toISOString() };
}

/** Current holdings and live performance share a dated valuation quote. A
 * collection timestamp records when the app learned a rate, not its market time. */
export function selectCurrentValuationFx(rows: readonly ProviderRow[], asOf: Date) {
  if (!Number.isFinite(asOf.getTime())) return null;
  const candidates = rows.flatMap((row): CurrentFx[] => {
    const { observedAt, fetchedAt, rateKind } = row;
    if (row.isSample || row.status?.trim().toLowerCase() !== "ok" || !row.source?.trim() ||
        (rateKind !== "spot" && rateKind !== "daily_reference") ||
        !observedAt || !Number.isFinite(observedAt.getTime()) || !fetchedAt || !Number.isFinite(fetchedAt.getTime()) ||
        observedAt > fetchedAt || fetchedAt > asOf) return [];
    try {
      if (Decimal.from(row.usdKrw).compare(0) <= 0) return [];
    } catch { return []; }
    return [{ base: "USD", quote: "KRW", kind: rateKind,
      observedAt: observedAt.toISOString(), fetchedAt: fetchedAt.toISOString(), source: row.source, rate: row.usdKrw }];
  });
  const factor = fxFactor("USD", "KRW", asOf.toISOString(), candidates, CURRENT_VALUATION_FX_MAX_AGE_MS);
  if (!factor.ok) return null;
  // fxFactor validates the freshest observation, including conflicts between
  // providers quoting different values at that instant.
  return candidates.sort((a, b) => b.observedAt.localeCompare(a.observedAt) ||
    b.fetchedAt.localeCompare(a.fetchedAt) || a.source.localeCompare(b.source))[0];
}
