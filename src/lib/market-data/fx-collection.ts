import "server-only";
import { ensureDailyValuationFx } from "@/db/queries/daily-valuation-fx";
import { claimMarketCollection, enqueueMarketCollection, finishMarketCollection, type ClaimedCollectionJob } from "@/lib/market-data/collection-queue";
import { getCurrentUsdKrwEvidence, refreshSessionFx } from "@/lib/market-data/session-fx-refresh";
import { resolveSnapshotCycle } from "../snapshots/market-calendar";
import { isFreshFxEvidence, TENANT_LIVE_FX_SYNC_POLICY } from "./tenant-live-fx-sync-policy";

// Both scheduled and interactive refreshes claim the same pair. Never let a
// failure from the previous publication block a different service day or feed.
export function fxRetrySeconds(now: Date) {
  const day = resolveSnapshotCycle(now).snapshotDate;
  const publication = Date.parse(day + "T00:00:00Z");
  const boundary = now.getTime() < publication ? publication : Date.parse(day + "T22:00:00Z");
  return Math.min(TENANT_LIVE_FX_SYNC_POLICY.recheckMilliseconds / 1000,
    Math.max(1, Math.ceil((boundary - now.getTime()) / 1000)));
}

export async function collectClaimedFx(job: ClaimedCollectionJob) {
  if (job.kind !== "fx" || job.key !== "kis:fx:USD:KRW") throw new Error("invalid_fx_job");
  const started = new Date();
  const result = await refreshSessionFx({ manual: true }).catch(() => ({ ok: false, cacheHit: false }));
  const delay = result.ok ? ("recheckAfterSeconds" in result ? result.recheckAfterSeconds ?? 0 : 0)
    : Math.max(0, fxRetrySeconds(started) - Math.ceil((Date.now() - started.getTime()) / 1000));
  await finishMarketCollection(job, {
    ok: result.ok, retryAfterSeconds: delay,
    // Older workers used "collected" for undated broker indications. Those
    // completions must never count as a check of the published reference.
    code: result.ok ? result.cacheHit ? "cache_fresh" : "recheckAfterSeconds" in result ? "fx_er_checked" : "collected" : "provider_unavailable",
  });
  return { ok: result.ok, cacheHit: result.cacheHit };
}

export async function claimPendingFx() {
  const job = await claimMarketCollection({ provider: "kis", fxOnly: true });
  return job ? collectClaimedFx(job) : null;
}

export async function collectScheduledReference() {
  const day = resolveSnapshotCycle(new Date()).snapshotDate;
  // Give a missing opening another chance independently of the new publication.
  const openingReady = await ensureDailyValuationFx(day).then(() => true, () => false);
  if (isFreshFxEvidence(await getCurrentUsdKrwEvidence(), new Date()))
    return { ok: openingReady, openingReady, cacheHit: true };
  await enqueueMarketCollection([{ kind: "fx", market: "us", ticker: "USD", currency: "USD" }]);
  const result = await claimPendingFx();
  const published = result?.ok ?? isFreshFxEvidence(await getCurrentUsdKrwEvidence(), new Date());
  return { ok: openingReady && published, openingReady, cacheHit: result?.cacheHit ?? published };
}
