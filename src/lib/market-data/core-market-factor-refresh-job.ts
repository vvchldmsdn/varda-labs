import "server-only";

import { and, asc, eq, inArray, max, lte } from "drizzle-orm";

import { db } from "@/db/client";
import { globalMarketFactors } from "@/db/schema";
import { buildCoreMarketFactorRows } from "@/lib/market-data/core-market-factor-metrics";
import {
  CORE_MARKET_FACTOR_DEFINITIONS,
  CORE_MARKET_FACTOR_REFRESH_POLICY,
} from "@/lib/market-data/core-market-factor-policy";
import { fetchCoreMarketFactorSources } from "@/lib/market-data/core-market-factor-source";

export async function coreFactorPlan(endDate: string) {
  const latestRows = await db
    .select({
      factorKey: globalMarketFactors.factorKey,
      latestDate: max(globalMarketFactors.factorDate),
    })
    .from(globalMarketFactors)
    .where(
      and(eq(globalMarketFactors.isSample, false), eq(globalMarketFactors.isPreliminary, false),
      lte(globalMarketFactors.factorDate, endDate), inArray(
        globalMarketFactors.factorKey,
        CORE_MARKET_FACTOR_DEFINITIONS.map((row) => row.factorKey),
      )),
    )
    .groupBy(globalMarketFactors.factorKey)
    .orderBy(asc(globalMarketFactors.factorKey));
  const latestByKey = new Map(
    latestRows.map((row) => [row.factorKey, row.latestDate]),
  );
  const writeFromByKey = new Map(
    CORE_MARKET_FACTOR_DEFINITIONS.map((definition) => {
      const latest = latestByKey.get(definition.factorKey);
      return [
        definition.factorKey,
        latest
          ? shiftDate(latest, 1)
          : shiftDate(
              endDate,
              -CORE_MARKET_FACTOR_REFRESH_POLICY.emptySeriesBackfillCalendarDays,
            ),
      ] as const;
    }),
  );
  const earliestWriteFrom = [...writeFromByKey.values()].sort()[0];
  const fetchFromDate = shiftDate(
    earliestWriteFrom,
    -CORE_MARKET_FACTOR_REFRESH_POLICY.sourceLookbackCalendarDays,
  );
  return { endDate, fetchFromDate, writeFromByKey, latestByKey };
}

export async function runCoreMarketFactorRefreshJob({
  dryRun = true, now = new Date(), fetchImpl, keys, plan,
}: {
  dryRun?: boolean;
  now?: Date;
  fetchImpl?: typeof fetch;
  keys?: readonly string[];
  plan?: Awaited<ReturnType<typeof coreFactorPlan>>;
} = {}) {
  const { endDate, fetchFromDate, writeFromByKey, latestByKey } =
    plan ?? await coreFactorPlan(now.toISOString().slice(0, 10));
  const source = await fetchCoreMarketFactorSources({
    fromDate: fetchFromDate, toDate: endDate, fetchImpl, keys,
  });
  const series = [];
  for (const definition of CORE_MARKET_FACTOR_DEFINITIONS) {
    const key = definition.factorKey;
    if (keys && !keys.includes(key)) continue;
    const writeFromDate = writeFromByKey.get(key)!;
    const observations = source.series.get(key) ?? [];
    const latestObservation = observations.at(-1)?.date ?? null;
    let reason = source.failures.get(key) ?? null;
    const candidates = buildCoreMarketFactorRows({ definition, observations, observedAt: now, writeFromDate });
    let insertedCount = 0;
    if (!reason && latestObservation && latestObservation >= writeFromDate && candidates[0]?.factorDate !==
      observations.find(o => o.date >= writeFromDate)?.date) reason = "insufficient_history";
    if (!dryRun && !reason) {
      try {
        for (const chunk of chunks(candidates, 200)) {
          const inserted = await db.insert(globalMarketFactors).values(chunk)
            .onConflictDoNothing({ target: [globalMarketFactors.factorKey, globalMarketFactors.factorDate] })
            .returning({ id: globalMarketFactors.id });
          insertedCount += inserted.length;
        }
      } catch {
        reason = "storage";
      }
    }
    const latestCandidateDate = candidates.at(-1)?.factorDate ?? null;
    const latest = latestCandidateDate ?? latestByKey.get(key);
    if (!reason && (!latest || latest < shiftDate(endDate, -7))) reason = "stale";
    series.push({ factorKey: key, writeFromDate, latestObservation, reason, insertedCount,
      candidateCount: candidates.length, latestCandidateDate });
  }
  const insertedCount = series.reduce((sum, row) => sum + row.insertedCount, 0);
  return Object.freeze({
    ok: series.every(row => !row.reason),
    dryRun, writesEnabled: !dryRun, policy: CORE_MARKET_FACTOR_REFRESH_POLICY,
    providerCallCount: source.providerCallCount, fetchFromDate, endDate,
    candidateCount: series.reduce((sum, row) => sum + row.candidateCount, 0),
    insertedCount,
    skippedCount: dryRun ? 0 : series.reduce((sum, row) =>
      sum + (row.reason ? 0 : row.candidateCount - row.insertedCount), 0),
    latestCandidateDate: series.flatMap(row => row.latestCandidateDate ?? []).sort().at(-1) ?? null,
    series,
  });
}

function chunks<T>(rows: readonly T[], size: number) {
  const result: T[][] = [];
  for (let index = 0; index < rows.length; index += size) {
    result.push(rows.slice(index, index + size));
  }
  return result;
}

function shiftDate(value: string, days: number) {
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
