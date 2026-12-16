import { isCollectionPriceSource } from "@/lib/quote-time-basis";
import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/db/client";
import { getTenantLivePriceTargets } from "@/db/queries/tenant-live-price-targets";
import { livePriceQuotes } from "@/db/schema";
import { resolveCurrentTenantContext } from "@/lib/auth/current-tenant-context";
import { getKisProviderPolicy } from "@/lib/market-data/providers/kis";
import { selectKisUsdKrwQuoteTarget } from "@/lib/market-data/providers/kis-fx";
import { getCurrentUsdKrwEvidence } from "@/lib/market-data/session-fx-refresh";
import { isFreshFxEvidence, planTenantLiveFxSync } from "@/lib/market-data/tenant-live-fx-sync-policy";
import { planTenantLivePriceSync, TENANT_LIVE_PRICE_SYNC_POLICY, type TenantLivePriceTarget } from "@/lib/market-data/tenant-live-price-sync-policy";
import { enqueueMarketCollection, readCollectionProgress } from "@/lib/market-data/collection-queue";
import { scheduleMarketCollection } from "@/lib/market-data/collection-worker";
import { livePriceReadVersion } from "@/lib/market-data/live-price-read-version";
import { manualNativeQuotes } from "@/lib/market-data/manual-native-quotes";
import { latestCloseCollectionJob, normalizeCollectionJobs, type CollectionInput } from "@/lib/market-data/collection-policy";
import { refreshItem, refreshProgress, refreshProgressState } from "@/lib/market-data/quote-refresh-progress";
import { closeCalendarReferenceDateForAsset, resolveSnapshotCycle } from "@/lib/snapshots/market-calendar";
import { parseRefreshOperation, refreshTargetKey, type QuoteRefreshOperation } from "@/lib/market-data/quote-refresh-operation";
import { quoteRefreshOwnerBinding } from "@/lib/market-data/quote-refresh-owner-binding";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;
type RefreshReason = "page_view" | "manual" | "poll";

export async function POST(request: Request) {
  const input = await readRefreshReason(request);
  if (!input) return response({ state: "invalid_request" }, 400);
  const { reason, startedAt } = input;
  const resolution = await resolveCurrentTenantContext();
  if (!resolution.ok) return response({ state: "session_unavailable" }, resolution.failure.httpStatus);
  try {
    // Re-resolve ownership on every continuation before reading any quote or
    // waking the queue. This marker only prevents cross-session continuation.
    const ownerBinding = quoteRefreshOwnerBinding(resolution.tenantContext);
    if (input.operation && input.operation.ownerBinding !== ownerBinding) return response({ state: "operation_scope_changed" }, 409);
    const owned = await getTenantLivePriceTargets(resolution.tenantContext);
    const byKey = new Map(owned.map(target => [refreshTargetKey(target), target]));
    if (input.operation?.targets.some(target => !byKey.has(refreshTargetKey(target)))) return response({ state: "operation_scope_changed" }, 409);
    const targets = input.operation ? input.operation.targets.map(target => byKey.get(refreshTargetKey(target))!) : owned;
    if (targets.length > TENANT_LIVE_PRICE_SYNC_POLICY.maximumTargetCount) {
      if (reason === "poll") { scheduleMarketCollection(); return response({ state: "queued", targetLimitExceeded: true, retryAfterSeconds: 10 }, 202); }
      return response({ state: "target_limit_exceeded", targetCount: targets.length, maximumTargetCount: TENANT_LIVE_PRICE_SYNC_POLICY.maximumTargetCount }, 409);
    }
    const readAt = new Date().toISOString();
    const [quotes, fxEvidence, native] = await Promise.all([getCurrentKisQuoteEvidence(targets), getCurrentUsdKrwEvidence(), manualNativeQuotes(targets, reason === "manual", startedAt).catch(() => ({available:false,pending:false,failed:true,version:"unavailable",items:[]}))]);
    const plan = planTenantLivePriceSync({ targets, quotes });
    // Continue the click's freshness decision during polling without admitting
    // more jobs if the publication becomes due halfway through a slow refresh.
    const planFx = (checkedAt?: string | null) => planTenantLiveFxSync({
      currencies: targets.map(t => t.currency), evidence: fxEvidence, checkedAt, requestedAt: new Date(startedAt),
      reason: reason === "manual" || input.operation ? "manual" : "page_view",
    });
    const fxPlan = planFx();
    const fxTarget = input.operation ? targets.find(target => target.market.toLowerCase() === "us" && target.ticker.toUpperCase() === input.operation!.fxTicker) : selectKisUsdKrwQuoteTarget({ targets, quotes });
    const operation = input.operation ?? (reason === "manual" ? {
      ownerBinding, startedAt, targets: [...byKey.values()].map(target => ({ ticker: target.ticker.toUpperCase(), market: target.market.toLowerCase(), currency: target.currency.toUpperCase() })),
      fxTicker: fxTarget?.ticker.toUpperCase() ?? null,
    } : undefined);
    const configured = getKisProviderPolicy().configured;
    const finish = async (body: Record<string, unknown>, status = 200, headers: Record<string, string> = {}) => {
      const required = configured ? normalizeCollectionJobs(plan.targets.map(target => ({ ...target, kind: "live" as const }))) : [];
      if (fxPlan.hasUsdExposure && fxTarget) required.push(...normalizeCollectionJobs([{ kind: "fx", ticker: fxTarget.ticker, market: "us", currency: "USD" }]));
      const keysAt = (at: string) => required.filter(job => job.kind === "live").map(job => latestCloseCollectionJob(job,
        closeCalendarReferenceDateForAsset(job, resolveSnapshotCycle(new Date(at)).snapshotDate)).key);
      const currentCloseKeys = keysAt(readAt);
      const previousCloseKeys = keysAt(startedAt).filter(key => !currentCloseKeys.includes(key));
      const closeKeys = [...currentCloseKeys, ...previousCloseKeys];
      // At most one 07:00 boundary fits a validated manual operation. Keep the
      // earlier captured jobs visible without widening either bounded read.
      const queued = (await Promise.all([
        readCollectionProgress([...required.map(job => job.key), ...currentCloseKeys]),
        previousCloseKeys.length ? readCollectionProgress(previousCloseKeys) : [],
      ])).flat();
      const closes = queued.filter(job => closeKeys.includes(job.key));
      const comparison = { pending: closes.filter(job => job.status === "pending" || job.status === "running").length,
        failed: closes.filter(job => job.status === "failed").length };
      // Include durable close completion in read invalidation so today's change
      // can catch up after quotes are already usable. Missing prices remain null.
      const comparisonVersion = closes.filter(job => job.status === "done").map(job => `${job.key}:${job.completedAt}`).sort().join("|");
      const cutoff = Date.parse(startedAt) - TENANT_LIVE_PRICE_SYNC_POLICY.freshnessMilliseconds;
      const items = required.map(job => {
        const quote = quotes.filter(row => row.ticker.toUpperCase() === job.ticker && row.market.toLowerCase() === job.market && row.currency.toUpperCase() === job.currency)
          .sort((a, b) => new Date(b.fetchedAt).getTime() - new Date(a.fetchedAt).getTime())[0];
        const evidence = job.kind === "fx" ? fxEvidence : quote;
        const price = job.kind === "fx" ? fxEvidence?.usdKrw : quote?.price;
        const progressRow = queued.find(row => row.key === job.key);
        const receipt = evidence?.fetchedAt ? new Date(evidence.fetchedAt).toISOString() : null;
        const checkedAt = job.kind === "fx" && fxEvidence?.source === "er-api_open_access" &&
          progressRow?.status === "done" && progressRow.code === "fx_er_checked" && progressRow.completedAt &&
          receipt && progressRow.completedAt > receipt && progressRow.completedAt < readAt ? progressRow.completedAt : receipt;
        const valid = (job.kind !== "fx" || planFx(checkedAt).state === "fresh") && evidence?.status === "ok" && Number.isFinite(Number(price)) && Number(price) > 0;
        const item = refreshItem({ id: job.key, label: job.kind === "fx" ? "USD/KRW" : job.ticker,
          provider: job.kind !== "fx" ? "KIS" : fxEvidence?.source?.startsWith("daily_valuation_fx:") ? "ECB" :
            fxEvidence?.rateKind === "spot" ? "USD/KRW" : "ExchangeRate-API", startedAt, readAt,
          valid, fresh: valid && (job.kind === "fx" || Date.parse(checkedAt ?? "") >= cutoff && Date.parse(checkedAt ?? "") <= Date.now() + 60_000),
          checkedAt, priceAsOf: job.kind === "fx" ? null : isCollectionPriceSource(quote?.source) ? null : quote?.priceAsOf?.toISOString() ?? null,
          priceCollectedAt: job.kind !== "fx" && isCollectionPriceSource(quote?.source) ? quote?.fetchedAt?.toISOString() ?? null : null,
          job: job.kind === "fx" && valid ? undefined : progressRow });
        // The durable FX retry can wait an hour. Don't keep a foreground
        // operation polling every two seconds through that cooldown.
        return job.kind === "fx" && item.state === "delayed" && Date.parse(item.retryAt ?? "") - Date.now() > 60_000
          ? { ...item, state: "failed" as const } : item;
      });
      items.push(...(native.items ?? []));
      if (native.failed && !native.items?.length) items.push(refreshItem({ id: "native:unavailable", label: "해외 시세·환율", provider: "Twelve Data", startedAt, valid: false, fresh: false, supported: false }));
      // A disabled lane must not turn an owned but unsupported instrument into
      // an empty/successful operation.
      if (!configured) for (const target of targets) if (!items.some(item => item.label === target.ticker)) items.push(refreshItem({
        id: `unsupported:${target.market}:${target.ticker}`, label: target.ticker, provider: "", valid: false, fresh: false, startedAt, supported: false }));
      const progress = refreshProgress(items);
      const state = refreshProgressState(progress);
      // A short progress interval is safe: polls only read owned work and resume
      // the existing queue. They do not admit new quotes or bypass provider limits.
      const retryAfterSeconds = 2;
      return response({ ...body, retryAfterSeconds, state, startedAt, progress, comparison, ...(operation ? { operation } : {}),
        readVersion: livePriceReadVersion(targets, quotes, fxEvidence, `${native.version}:${comparisonVersion}`), targetCount: targets.length }, state === "queued" ? 202 : status >= 400 ? status : 200,
        { ...headers, ...(state === "queued" ? { "Retry-After": String(retryAfterSeconds) } : {}) });
    };
    const jobs: CollectionInput[] = configured ? plan.staleTargets.map(target => ({ ...target, kind: "live" })) : [];
    if (fxPlan.shouldRefresh && fxTarget && reason === "manual") {
      const fxJob = { kind: "fx" as const, ticker: fxTarget.ticker, market: "us", currency: "USD" };
      const [last] = isFreshFxEvidence(fxEvidence, new Date())
        ? await readCollectionProgress([normalizeCollectionJobs([fxJob])[0].key]) : [];
      // A repeated click for an unchanged daily quote needs no queue write.
      // The queue's available_at still fences racing admissions.
      if (planFx(last?.status === "done" && last.code === "fx_er_checked" && last.completedAt && last.completedAt < readAt
          ? last.completedAt : null).shouldRefresh) jobs.push(fxJob);
    }
    if (jobs.length === 0) {
      // Polling can wake another pending lane without admitting arbitrary instruments.
      scheduleMarketCollection();
      return finish({ freshTargetCount: plan.freshTargetCount, retryAfterSeconds: 10 });
    }
    if (reason !== "manual") {
      scheduleMarketCollection();
      return finish({ retryAfterSeconds: 10, freshTargetCount: plan.freshTargetCount });
    }
    // Keep the instrument cap separate from the one shared FX request.
    const admissions = await Promise.allSettled([
      jobs.filter(job => job.kind !== "fx"), jobs.filter(job => job.kind === "fx"),
    ].filter(lane => lane.length).map(lane => enqueueMarketCollection(lane)));
    const accepted = admissions.flatMap(result => result.status === "fulfilled" ? [result.value] : []);
    if (accepted.length !== admissions.length) {
      scheduleMarketCollection();
      return finish({ retryAfterSeconds: 10 });
    }
    const result = accepted[0];
    scheduleMarketCollection();
    return finish({ queuedTargetCount: jobs.length, freshTargetCount: plan.freshTargetCount,
      retryAfterSeconds: result.retryAfterSeconds }, 202, { "Retry-After": String(result.retryAfterSeconds) });
  } catch { return response({ state: "service_unavailable" }, 503); }
}

async function getCurrentKisQuoteEvidence(
  targets: readonly TenantLivePriceTarget[],
) {
  const tickers = [...new Set(targets.map((target) => target.ticker))];

  return db
    .select({
      ticker: livePriceQuotes.ticker,
      market: livePriceQuotes.market,
      currency: livePriceQuotes.currency,
      provider: livePriceQuotes.provider,
      source: livePriceQuotes.source,
      status: livePriceQuotes.status,
      price: livePriceQuotes.price,
      fetchedAt: livePriceQuotes.fetchedAt,
      priceAsOf: livePriceQuotes.priceAsOf,
    })
    .from(livePriceQuotes)
    .where(
      and(
        eq(livePriceQuotes.provider, TENANT_LIVE_PRICE_SYNC_POLICY.provider),
        inArray(livePriceQuotes.ticker, tickers),
      ),
    );
}

async function readRefreshReason(request: Request): Promise<{ reason: RefreshReason; startedAt: string; operation?: QuoteRefreshOperation } | null> {
  const url = new URL(request.url);
  if (url.search !== "") return null;
  if (request.headers.get("origin") !== url.origin) return null;

  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite !== null && fetchSite !== "same-origin") return null;
  if (
    request.headers.get("content-type")?.split(";", 1)[0]?.trim() !==
    "application/json"
  ) {
    return null;
  }

  const contentLength = request.headers.get("content-length");
  if (
    contentLength !== null &&
    (!/^(?:0|[1-9][0-9]*)$/.test(contentLength) || Number(contentLength) > 8192)
  ) {
    return null;
  }

  let body: unknown;
  try {
    const raw = await request.text();
    if (new TextEncoder().encode(raw).length > 8192) return null;
    body = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!isRecord(body) || Object.keys(body).some(key => !["reason", "startedAt", "operation"].includes(key))) return null;
  if (body.reason !== "page_view" && body.reason !== "manual" && body.reason !== "poll") return null;
  if (body.startedAt !== undefined && (body.reason !== "poll" || typeof body.startedAt !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(body.startedAt) || !Number.isFinite(Date.parse(body.startedAt)) ||
    Date.parse(body.startedAt) > Date.now() + 60_000 || Date.now() - Date.parse(body.startedAt) > 31 * 60_000)) return null;
  const operation = body.operation === undefined ? undefined : parseRefreshOperation(body.operation);
  if (body.operation !== undefined && (!operation || body.reason !== "poll" || body.startedAt !== undefined && body.startedAt !== operation.startedAt)) return null;
  if (!operation && contentLength !== null && Number(contentLength) > 128) return null;
  return { reason: body.reason, startedAt: operation?.startedAt ?? (typeof body.startedAt === "string" ? body.startedAt : new Date().toISOString()), ...(operation ? { operation } : {}) };
}

function response(
  body: Record<string, unknown>,
  status = 200,
  extraHeaders: Record<string, string> = {},
) {
  return NextResponse.json(body, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...extraHeaders,
    },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
