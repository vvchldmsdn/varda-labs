import { resolveSnapshotCycle } from "../snapshots/market-calendar.ts";

export const TENANT_LIVE_FX_SYNC_POLICY = Object.freeze({
  version: "tenant_live_fx_sync_v3",
  pair: "USD/KRW",
  provider: "er-api-open",
  freshnessMilliseconds: 5 * 60 * 1000,
  // Open Access publishes daily. Share a successful check across all users.
  recheckMilliseconds: 60 * 60 * 1000,
} as const);

export type TenantLiveFxRefreshReason = "page_view" | "manual";

export type TenantLiveFxEvidence = Readonly<{
  usdKrw: string | number;
  status: string | null;
  fetchedAt: Date | string | null;
  observedAt?: Date | string | null;
  rateKind?: string | null;
  source?: string | null;
}>;

export type TenantLiveFxSyncPlan = Readonly<{
  hasUsdExposure: boolean;
  shouldRefresh: boolean;
  state: "not_required" | "fresh" | "refresh";
}>;

export function planTenantLiveFxSync({
  currencies,
  evidence,
  now = new Date(),
  reason,
  requestedAt = now,
  checkedAt,
}: {
  currencies: readonly string[];
  evidence: TenantLiveFxEvidence | null;
  now?: Date;
  reason: TenantLiveFxRefreshReason;
  requestedAt?: Date;
  checkedAt?: string | null;
}): TenantLiveFxSyncPlan {
  const hasUsdExposure = currencies.some(
    (currency) => currency.trim().toUpperCase() === "USD",
  );

  if (!hasUsdExposure) {
    return Object.freeze({
      hasUsdExposure,
      shouldRefresh: false,
      state: "not_required" as const,
    });
  }

  const shouldRefresh = !isFreshFxEvidence(evidence, now) ||
    (reason === "manual" && needsPublicationCheck(evidence, requestedAt, checkedAt));
  return Object.freeze({
    hasUsdExposure,
    shouldRefresh,
    state: shouldRefresh ? ("refresh" as const) : ("fresh" as const),
  });
}

export function needsPublicationCheck(evidence: TenantLiveFxEvidence | null, requestedAt: Date, checkedAt?: string | null) {
  if (evidence?.source !== "er-api_open_access" || evidence.rateKind !== "daily_reference" || !evidence.fetchedAt)
    return false;
  const lastCheck = Math.max(new Date(evidence.fetchedAt).getTime(), Date.parse(checkedAt ?? "") || 0);
  return requestedAt.getTime() - lastCheck >= TENANT_LIVE_FX_SYNC_POLICY.recheckMilliseconds;
}

export function isFreshFxEvidence(evidence: TenantLiveFxEvidence | null, now: Date) {
  if (!evidence?.source?.trim() || evidence.status?.trim().toLowerCase() !== "ok" ||
      !Number.isFinite(Number(evidence.usdKrw)) || Number(evidence.usdKrw) <= 0 ||
      !evidence.fetchedAt || !evidence.observedAt || !Number.isFinite(now.getTime())) return false;
  const observed = new Date(evidence.observedAt).getTime();
  const fetched = new Date(evidence.fetchedAt).getTime();
  const day = resolveSnapshotCycle(now).snapshotDate;
  if (!(Date.parse(day + "T07:00:00+09:00") <= observed && observed <= fetched && fetched <= now.getTime())) return false;
  if (evidence.rateKind === "spot") return now.getTime() - observed <= TENANT_LIVE_FX_SYNC_POLICY.freshnessMilliseconds;
  if (evidence.rateKind !== "daily_reference") return false;
  if (evidence.source.startsWith("daily_valuation_fx:")) return now.getTime() < Date.parse(day + "T00:00:00Z");
  return evidence.source === "er-api_open_access" && new Date(observed).toISOString().slice(0,10) === day;
}
