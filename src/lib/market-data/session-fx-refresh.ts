import "server-only";
import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { fxRates } from "@/db/schema";
import { loadPortfolioOpeningFx } from "@/db/queries/portfolio-opening-fx";
import { ensureDailyValuationFx } from "@/db/queries/daily-valuation-fx";
import { Decimal } from "@/lib/money";
import { resolveSnapshotCycle } from "../snapshots/market-calendar";
import { fetchUsdKrwFxCandidate } from "@/lib/market-data/fx-refresh";
import { runUsdKrwFxCandidateJob } from "@/lib/market-data/fx-refresh-job";
import { isFreshFxEvidence, needsPublicationCheck, TENANT_LIVE_FX_SYNC_POLICY } from "./tenant-live-fx-sync-policy";

export async function getCurrentUsdKrwEvidence() {
  const [row] = await db.select({
    conflict: sql<boolean>`exists (select 1 from fx_rates peer where not peer.is_sample
      and peer.observed_at = fx_rates.observed_at and peer.usdkrw > 0 and peer.usdkrw <> fx_rates.usdkrw
      and lower(trim(peer.status))='ok' and peer.rate_kind in ('spot','daily_reference')
      and peer.observed_at <= peer.fetched_at and peer.fetched_at <= now() and trim(peer.source) <> '')`,
    usdKrw: fxRates.usdKrw, status: fxRates.status, source: fxRates.source,
    observedAt: fxRates.observedAt, fetchedAt: fxRates.fetchedAt, rateKind: fxRates.rateKind,
  }).from(fxRates).where(and(
    eq(fxRates.isSample, false), eq(sql<string>`lower(trim(${fxRates.status}))`, "ok"),
    sql`${fxRates.usdKrw} > 0 and ${fxRates.observedAt} <= ${fxRates.fetchedAt}
        and ${fxRates.fetchedAt} <= now() and ${fxRates.rateKind} in ('spot','daily_reference')
        and trim(${fxRates.source}) <> ''`,
  )).orderBy(desc(fxRates.observedAt), desc(fxRates.fetchedAt), desc(fxRates.createdAt)).limit(1);
  const now = new Date();
  if (now.getTime() < Date.parse(resolveSnapshotCycle(now).snapshotDate + "T00:00:00Z")) {
    const opening = await loadPortfolioOpeningFx(row ? [row] : [], now);
    if (opening) return { usdKrw: opening.rate, status: "ok", source: opening.source,
      observedAt: new Date(opening.observedAt), fetchedAt: new Date(opening.fetchedAt), rateKind: opening.kind };
  }
  return row?.conflict ? { ...row, status: "conflict" } : row ?? null;
}

/** Shared by the publication cron and the existing durable manual refresh job.
 * A provider receipt without a publication time cannot advance today's rate. */
export async function refreshSessionFx({ manual = false } = {}) {
  const current = await getCurrentUsdKrwEvidence();
  const now = new Date();
  const day = resolveSnapshotCycle(now).snapshotDate;
  if (current?.status === "conflict" && current.observedAt && current.observedAt >= new Date(day + "T07:00:00+09:00"))
    return { ok: false, cacheHit: false };
  const fresh = isFreshFxEvidence(current, now);
  if (fresh && !(manual && needsPublicationCheck(current, now))) return { ok: true, cacheHit: true };
  if (now.getTime() < Date.parse(day + "T00:00:00Z")) {
    // A button press can precede the scheduled invocation. Only the shared,
    // insert-once service fixing is eligible until the new publication.
    if (!manual) return { ok: false, cacheHit: false };
    await ensureDailyValuationFx(day);
    const opening = await getCurrentUsdKrwEvidence();
    return { ok: isFreshFxEvidence(opening, new Date()), cacheHit: false };
  }
  const candidate = await fetchUsdKrwFxCandidate({ provider: "er-api-open" });
  const received = new Date();
  if (candidate.rateDate !== day || candidate.provider !== "er-api-open" || candidate.pair !== "USD/KRW" ||
      !candidate.providerTimestamp || resolveSnapshotCycle(received).snapshotDate !== day ||
      !isFreshFxEvidence({ ...candidate, observedAt: candidate.providerTimestamp, rateKind: "daily_reference" }, received)) {
    return { ok: false, cacheHit: false };
  }
  // Keep the first receipt for historical as-of reads. The shared queue records
  // the recheck separately and prevents concurrent clicks from bypassing it.
  const recheckAfterSeconds = Math.min(TENANT_LIVE_FX_SYNC_POLICY.recheckMilliseconds / 1000,
    Math.max(0, Math.floor((Date.parse(day + "T07:00:00+09:00") + 86_400_000 - received.getTime()) / 1000)));
  if (fresh && current?.observedAt && Date.parse(candidate.providerTimestamp) <= current.observedAt.getTime()) {
    const ok = Date.parse(candidate.providerTimestamp) === current.observedAt.getTime()
      && Decimal.from(current.usdKrw).compare(candidate.usdKrw) === 0;
    return { ok, cacheHit: false, recheckAfterSeconds };
  }
  const result = await runUsdKrwFxCandidateJob({ candidate, dryRun: false, acceptExistingVardaRow: true, refreshUnchangedReceipt: true });
  const ok = result.status === "written" || (result.status === "skipped" && result.plannedWrite.reason === "same_varda_row_value");
  return { ok, cacheHit: false, recheckAfterSeconds };
}
