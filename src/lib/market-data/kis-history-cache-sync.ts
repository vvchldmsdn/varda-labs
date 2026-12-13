import "server-only";
import { isProviderCollectionDeferred } from "@/lib/market-data/collection-policy";

import { eq } from "drizzle-orm";

import { db, sqlClient } from "@/db/client";
import { writeKisPairedHistory, type KisHistoryClaim } from "./kis-paired-history-write";
import { kisHistoryIdentity } from "./kis-history-revision-policy";
import { marketDataSyncRuns } from "@/db/schema";
import { applyAssetPriceSnapshotRows } from "@/lib/market-data/asset-price-snapshot-repository";
import {
  formatKisHistoryNoRowsError,
  summarizeKisHistoryProviderResult,
  type KisHistoryProviderDiagnostics,
} from "@/lib/market-data/kis-history-diagnostics";
import { safeErrorMessage } from "@/lib/redaction";
import type {
  HistoricalPriceFailure,
  HistoricalPriceResult,
  MarketDataProvider,
  PriceLookupTarget,
} from "@/lib/market-data/providers/types";

export const KIS_HISTORY_CACHE_SYNC_POLICY = Object.freeze({
  version: "kis_raw_history_cache_sync_v1",
  jobType: "asset_price_history_sync",
  mode: "history",
  provider: "kis",
  priceBasis: "raw_price_return",
  targetTable: "asset_price_snapshots",
  identity: "market_currency_ticker_date",
  partialEvidence: "write_valid_rows_and_report_failed_windows",
  adjustedCloseMutation: "forbidden",
  userOwnership: "shared_reference_no_owner_column",
} as const);

export const KIS_PAIRED_HISTORY_CACHE_SYNC_POLICY = Object.freeze({...KIS_HISTORY_CACHE_SYNC_POLICY,version:"kis_paired_history_cache_sync_v2",priceBasis:"raw_and_provider_adjusted",adjustedCloseMutation:"paired_provenance_claim_fenced_confirmed_revision"} as const);

export type KisHistoryCacheSyncResult = {
  pendingFinalizationCount: number;
  retryableRevisionCount: number;
  runId: string;
  status: "completed";
  provider: "kis";
  dryRun: false;
  startDate: string;
  endDate: string;
  targetCount: number;
  requestCount: number;
  fetchedRowCount: number;
  providerFailureCount: number;
  insertedCount: number;
  updatedCount: number;
  skippedCount: number;
  failedCount: number;
  conflictCount: number;
  warnings: string[];
  failures: HistoricalPriceFailure[];
  policy: typeof KIS_HISTORY_CACHE_SYNC_POLICY | typeof KIS_PAIRED_HISTORY_CACHE_SYNC_POLICY;
};

export class KisHistoryCacheSyncError extends Error {
  constructor(
    message: string,
    readonly runId: string,
  ) {
    super(message);
    this.name = "KisHistoryCacheSyncError";
  }
}

export async function runKisHistoryCacheSync(options: {
  targets: PriceLookupTarget[];
  startDate: string;
  endDate: string;
  provider: MarketDataProvider;
  prefetchedResult?: HistoricalPriceResult;
  pairedClaim?: KisHistoryClaim;
}): Promise<KisHistoryCacheSyncResult> {
  if (
    options.provider.name !== KIS_HISTORY_CACHE_SYNC_POLICY.provider ||
    !options.provider.fetchHistoricalClosePrices
  ) {
    throw new Error("KIS historical cache sync requires the KIS provider");
  }

  const policy = options.pairedClaim ? KIS_PAIRED_HISTORY_CACHE_SYNC_POLICY : KIS_HISTORY_CACHE_SYNC_POLICY;
  const startedAt = new Date();
  const [run] = await db
    .insert(marketDataSyncRuns)
    .values({
      jobType: KIS_HISTORY_CACHE_SYNC_POLICY.jobType,
      mode: KIS_HISTORY_CACHE_SYNC_POLICY.mode,
      status: "running",
      startedAt,
      source: KIS_HISTORY_CACHE_SYNC_POLICY.provider,
      requestedCount: options.targets.length,
      successCount: 0,
      failedCount: 0,
      skippedCount: 0,
      metadataJson: {
        policy: policy.version,
        startDate: options.startDate,
        endDate: options.endDate,
        targets: options.targets.map((target) => ({
          market: target.market,
          currency: target.currency,
          ticker: target.ticker,
        })),
        phase: "started",
      },
    })
    .returning({ id: marketDataSyncRuns.id });

  let providerDiagnostics: KisHistoryProviderDiagnostics | null = null;

  try {
    let providerResult =
      options.prefetchedResult ??
      (await options.provider.fetchHistoricalClosePrices(options.targets, {
        dryRun: false,
        includeAdjusted: Boolean(options.pairedClaim),
        requestedAt: startedAt,
        startDate: options.startDate,
        endDate: options.endDate,
      }));
    if (providerResult.provider !== KIS_HISTORY_CACHE_SYNC_POLICY.provider) {
      throw new Error("KIS history returned an unsupported provider");
    }
    providerDiagnostics =
      summarizeKisHistoryProviderResult(providerResult);

    if (providerResult.priceBasis !== (options.pairedClaim ? "raw_and_provider_adjusted" : KIS_HISTORY_CACHE_SYNC_POLICY.priceBasis)) {
      throw new Error("KIS history returned an unsupported price basis");
    }
    if (providerResult.rows.length === 0) {
      if(providerResult.pendingFinalizationCount)throw Object.assign(new Error("provider_daily_bar_unfinalized"),{
        code:"provider_history_pending",retryAfterSeconds:900,
      });
      throw new Error(
        formatKisHistoryNoRowsError(providerDiagnostics),
      );
    }

    const companions = options.pairedClaim && (await sqlClient.query(
      "select to_regclass('cairn_market.kis_history_pairs') is not null as installed"
    ))[0]?.installed === true;
    let writeSummary = options.pairedClaim
      ? await writeKisPairedHistory((text,params)=>sqlClient.query(text,params),options.pairedClaim,providerResult.rows,[],companions)
      : await applyAssetPriceSnapshotRows({
      rows: [...providerResult.rows],
      targets: options.targets,
      dryRun: false,
      writePolicy: "kis",
      allowWrite: true,
    });
    // Re-query only eligible provider discrepancies, never manual/foreign values
    // or differences beyond the existing operational review limit.
    if (options.pairedClaim && writeSummary.results.some(row => row.reason === "raw_revision_requires_matching_requery")) {
      const firstObservation = providerResult.rows;
      const confirmation = await options.provider.fetchHistoricalClosePrices(options.targets, {
        dryRun: false, includeAdjusted: true, requestedAt: new Date(),
        startDate: options.startDate, endDate: options.endDate,
      });
      const expected = new Set(firstObservation.map(kisHistoryIdentity));
      if (confirmation.provider === "kis" && confirmation.priceBasis === "raw_and_provider_adjusted" &&
        confirmation.failures.length === 0 && confirmation.rows.length === expected.size &&
        confirmation.rows.every(row => expected.has(kisHistoryIdentity(row)))) {
        writeSummary = await writeKisPairedHistory((text, params) => sqlClient.query(text, params),
          options.pairedClaim, confirmation.rows, firstObservation, companions);
        providerResult = { ...confirmation, requestCount: providerResult.requestCount + confirmation.requestCount,
          warnings: [...providerResult.warnings, ...confirmation.warnings] };
      }
    }
    const failedCount =
      providerResult.failures.length + writeSummary.failedCount + writeSummary.conflictCount;
    const finishedAt = new Date();

    await db
      .update(marketDataSyncRuns)
      .set({
        status: "completed",
        finishedAt,
        requestedCount: providerResult.rows.length,
        successCount:
          writeSummary.insertedCount +
          writeSummary.updatedCount +
          writeSummary.skippedCount,
        failedCount,
        skippedCount: writeSummary.skippedCount,
        metadataJson: {
          policy: policy.version,
          startDate: options.startDate,
          endDate: options.endDate,
          targetCount: options.targets.length,
          requestCount: providerResult.requestCount,
          fetchedRowCount: providerResult.rows.length,
          providerFailureCount: providerResult.failures.length,
          pendingFinalizationCount: providerResult.pendingFinalizationCount ?? 0,
          priceBasis: providerResult.priceBasis,
          insertedCount: writeSummary.insertedCount,
          updatedCount: writeSummary.updatedCount,
          skippedCount: writeSummary.skippedCount,
          failedCount,
          conflictCount: writeSummary.conflictCount,
          failureCodes: providerDiagnostics.failureCodes,
          writeReasons: countWriteReasons(writeSummary.results),
          writeResults: writeSummary.results,
          phase: "completed",
        },
      })
      .where(eq(marketDataSyncRuns.id, run.id));

    return {
      pendingFinalizationCount:providerResult.pendingFinalizationCount??0,
      retryableRevisionCount:writeSummary.results.filter(row=>row.reason==="raw_revision_requires_matching_requery").length,
      runId: run.id,
      status: "completed",
      provider: "kis",
      dryRun: false,
      startDate: options.startDate,
      endDate: options.endDate,
      targetCount: options.targets.length,
      requestCount: providerResult.requestCount,
      fetchedRowCount: providerResult.rows.length,
      providerFailureCount: providerResult.failures.length,
      insertedCount: writeSummary.insertedCount,
      updatedCount: writeSummary.updatedCount,
      skippedCount: writeSummary.skippedCount,
      failedCount,
      conflictCount: writeSummary.conflictCount,
      warnings: [...providerResult.warnings],
      failures: [...providerResult.failures],
      policy,
    };
  } catch (error) {
    const message = safeErrorMessage(
      error,
      "Unknown KIS history cache sync error",
    );
    await db
      .update(marketDataSyncRuns)
      .set({
        status: "failed",
        finishedAt: new Date(),
        failedCount: Math.max(
          1,
          providerDiagnostics?.providerFailureCount ?? 0,
        ),
        error: message,
        metadataJson: {
          policy: policy.version,
          startDate: options.startDate,
          endDate: options.endDate,
          targetCount: options.targets.length,
          ...(providerDiagnostics ?? {}),
          phase: "failed",
        },
      })
      .where(eq(marketDataSyncRuns.id, run.id));
    if (isProviderCollectionDeferred(error)) throw error;
    const failure = new KisHistoryCacheSyncError(message, run.id);
    if (options.pairedClaim?.key.endsWith(":research_v1") && providerDiagnostics?.fetchedRowCount === 0 &&
        providerDiagnostics.providerFailureCount > 0 && providerDiagnostics.failureCodes.empty_window === providerDiagnostics.providerFailureCount) {
      throw Object.assign(failure, { code: "research_empty_window" });
    }
    throw failure;
  }
}

function countWriteReasons(
  results: readonly {
    reason?: string;
  }[],
) {
  const counts = new Map<string, number>();
  for (const result of results) {
    if (!result.reason) continue;
    counts.set(result.reason, (counts.get(result.reason) ?? 0) + 1);
  }
  return Object.fromEntries(counts);
}
