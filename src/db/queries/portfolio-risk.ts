import "server-only";

import {
  and,
  asc,
  eq,
  gte,
  inArray,
  isNull,
  lte,
  or,
  sql,
  type SQL,
} from "drizzle-orm";

import { db } from "@/db/client";
import { getPortfolioAnalysisScopeTargets } from "@/db/queries/portfolio-analysis-scope-targets";
import { accounts, assetPriceSnapshots, assets, fxRates } from "@/db/schema";
import {
  loadPreselectedPortfolioRiskReadModel,
  loadPortfolioRiskReadModel,
  type PreselectedPortfolioRiskReadOptions,
  type PortfolioRiskReadOptions,
} from "@/lib/portfolio-risk-read-loader";
import type { PortfolioRiskReadRepository } from "@/lib/portfolio-risk-read-model-types";
import {
  admitAdjustedHistoricalPriceRows,
  admitSharedKisRawHistoricalPriceRows,
  selectPreferredPrivateHistoricalPriceRows,
} from "@/lib/market-data/asset-price-consumer-admission";
import type { PortfolioAnalysisScope } from "@/lib/portfolio-analysis-scope";
import type { TenantContext } from "@/lib/session-resolver-contract";
import { resolveSnapshotCycle } from "@/lib/snapshots/market-calendar";
import { shiftRiskDate } from "@/lib/portfolio-risk-calendar";

const TRACKED_ACCOUNTS = ["brokerage", "isa", "irp"];

export const loadPortfolioRiskPriceCandidates = async ({
  tickers,
  sourceDateFrom,
  sourceDateTo,
}: Parameters<PortfolioRiskReadRepository["loadPrices"]>[0]) => {
  if (tickers.length === 0) return [];
  return db
    .select({
      ticker: sql<string>`upper(trim(${assetPriceSnapshots.ticker}))`,
      market: sql<string>`lower(trim(${assetPriceSnapshots.market}))`,
      currency: sql<string>`upper(trim(${assetPriceSnapshots.currency}))`,
      priceDate: assetPriceSnapshots.priceDate,
      closePrice: assetPriceSnapshots.closePrice,
      adjustedClosePrice: assetPriceSnapshots.adjustedClosePrice,
      adjustedCloseBasis: assetPriceSnapshots.adjustedCloseBasis,
      adjustedCloseProvider: assetPriceSnapshots.adjustedCloseProvider,
      adjustedCloseSource: assetPriceSnapshots.adjustedCloseSource,
      adjustedCloseFetchedAt: assetPriceSnapshots.adjustedCloseFetchedAt,
      providerSymbol: assetPriceSnapshots.providerSymbol,
      providerExchange: assetPriceSnapshots.providerExchange,
      fetchedAt: assetPriceSnapshots.fetchedAt,
      source: assetPriceSnapshots.source,
      isSample: assetPriceSnapshots.isSample,
    })
    .from(assetPriceSnapshots)
    .where(
      and(
        inArray(
          sql<string>`upper(trim(${assetPriceSnapshots.ticker}))`,
          tickers,
        ),
        gte(assetPriceSnapshots.priceDate, sourceDateFrom),
        lte(assetPriceSnapshots.priceDate, sourceDateTo),
        eq(assetPriceSnapshots.isSample, false),
      ),
    )
    .orderBy(
      asc(assetPriceSnapshots.priceDate),
      asc(assetPriceSnapshots.ticker),
    );
};

const loadSharedPortfolioRiskPrices: PortfolioRiskReadRepository["loadPrices"] =
  async (input) => selectRiskPrices(await loadPortfolioRiskPriceCandidates(input)).rows;

function selectRiskPrices(rows: Awaited<ReturnType<typeof loadPortfolioRiskPriceCandidates>>, shortestFrom?: string) {
    const adjusted = admitAdjustedHistoricalPriceRows(rows);
    const raw = admitSharedKisRawHistoricalPriceRows(rows);
    const preferred = selectPreferredPrivateHistoricalPriceRows({
      adjustedRows: adjusted.rows,
      privateRawRows: raw.rows,
    });

    // A narrower range can remove a provider conflict, lose the second adjusted
    // close, or restore adjusted coverage over raw dates. Never share such a series.
    let stable = !adjusted.issues.includes("conflicting_provider_binding") &&
      !raw.issues.includes("conflicting_provider_binding");
    if (shortestFrom && adjusted.rows.length) {
      const key = (row: typeof rows[number]) => JSON.stringify([row.market, row.currency, row.ticker]);
      const recent = new Map<string, number>();
      for (const row of adjusted.rows) {
        if (row.priceDate >= shortestFrom) recent.set(key(row), (recent.get(key(row)) ?? 0) + 1);
      }
      const selected = new Set(preferred.rows.filter(item => item.priceBasis === "provider_adjusted_close")
        .map(item => key(item.row)));
      stable &&= adjusted.rows.every(row => selected.has(key(row)) && (recent.get(key(row)) ?? 0) >= 2);
    }
    return { stable, rows: preferred.rows.map(({ row, priceBasis }) => ({
      ticker: row.ticker,
      market: row.market,
      currency: row.currency,
      priceDate: row.priceDate,
      closePrice: row.closePrice,
      adjustedClosePrice:
        priceBasis === "provider_adjusted_close"
          ? row.adjustedClosePrice
          : null,
      source:
        priceBasis === "provider_adjusted_close"
          ? row.adjustedCloseSource
          : row.source,
      isSample: row.isSample,
    })) };
}

const loadWindowPrices: NonNullable<PortfolioRiskReadRepository["loadWindowPrices"]> = async (input, selectedFrom) => {
  const candidates = await loadPortfolioRiskPriceCandidates(input);
  const full = selectRiskPrices(candidates, shiftRiskDate(input.sourceDateTo, -(21 * 2 + 45)));
  return full.stable ? full : {
    stable: false, rows: selectRiskPrices(candidates.filter(row => row.priceDate >= selectedFrom)).rows,
  };
};

export const loadPortfolioRiskFxRates: PortfolioRiskReadRepository["loadFxRates"] =
  async ({ sourceDateFrom, sourceDateTo }) => {
    return db
      .select({
        rateDate: fxRates.rateDate,
        usdKrw: fxRates.usdKrw,
        source: fxRates.source,
        status: fxRates.status,
        isSample: fxRates.isSample,
      })
      .from(fxRates)
      .where(
        and(
          gte(fxRates.rateDate, sourceDateFrom),
          lte(fxRates.rateDate, sourceDateTo),
        ),
      )
      .orderBy(asc(fxRates.rateDate));
  };

export function createTenantPortfolioRiskRepository(
  tenantContext: TenantContext,
  loadPrices: PortfolioRiskReadRepository["loadPrices"] =
    loadSharedPortfolioRiskPrices,
): PortfolioRiskReadRepository {
  return {
    async loadAssets(account) {
      const predicates = [
        eq(accounts.canonicalOwnerUserId, tenantContext.ownerUserId),
        eq(accounts.isActive, true),
        inArray(accounts.code, TRACKED_ACCOUNTS),
        eq(assets.account, accounts.code),
        isNull(assets.archivedAt),
      ];
      if (account !== "all") predicates.push(eq(accounts.code, account));

      return db
        .select({
          account: sql<string>`lower(trim(${assets.account}))`,
          ticker: sql<string | null>`upper(trim(${assets.ticker}))`,
          name: assets.name,
          market: sql<string>`lower(trim(${assets.market}))`,
          currency: sql<string>`upper(trim(${assets.currency}))`,
          assetType: sql<string | null>`lower(trim(${assets.assetType}))`,
          quantity: assets.quantity,
        })
        .from(assets)
        .innerJoin(accounts, eq(assets.accountId, accounts.id))
        .where(and(...predicates))
        .orderBy(asc(accounts.sortOrder), asc(accounts.code), asc(assets.ticker));
    },
    loadPrices,
    loadFxRates: loadPortfolioRiskFxRates,
  };
}

export function createTenantPortfolioRiskScopeRepository({
  loadPrices = loadSharedPortfolioRiskPrices,
  scope,
  serviceDate,
  tenantContext,
}: {
  loadPrices?: PortfolioRiskReadRepository["loadPrices"];
  scope: PortfolioAnalysisScope;
  serviceDate: string;
  tenantContext: TenantContext;
}): PortfolioRiskReadRepository {
  return {
    async loadAssets() {
      const targets = await getPortfolioAnalysisScopeTargets({
        scope,
        serviceDate,
        tenantContext,
      });
      const scopePredicate = targets.includesAllOwnedAccounts
        ? undefined
        : combineScopePredicates([
            inArrayWhenPresent(accounts.id, targets.wholeAccountIds),
            inArrayWhenPresent(assets.id, targets.directAssetIds),
          ]);
      if (scopePredicate === null) return [];

      return db
        .select({
          account: sql<string>`lower(trim(${assets.account}))`,
          ticker: sql<string | null>`upper(trim(${assets.ticker}))`,
          name: assets.name,
          market: sql<string>`lower(trim(${assets.market}))`,
          currency: sql<string>`upper(trim(${assets.currency}))`,
          assetType: sql<string | null>`lower(trim(${assets.assetType}))`,
          quantity: assets.quantity,
        })
        .from(assets)
        .innerJoin(accounts, eq(assets.accountId, accounts.id))
        .where(
          and(
            eq(accounts.canonicalOwnerUserId, tenantContext.ownerUserId),
            eq(accounts.isActive, true),
            eq(assets.canonicalOwnerUserId, tenantContext.ownerUserId),
            eq(assets.account, accounts.code),
            isNull(assets.archivedAt),
            scopePredicate,
          ),
        )
        .orderBy(asc(accounts.sortOrder), asc(accounts.code), asc(assets.ticker));
    },
    loadPrices,
    loadFxRates: loadPortfolioRiskFxRates,
  };
}

export async function getReadOnlyTenantPortfolioRisk({
  tenantContext,
  ...options
}: PortfolioRiskReadOptions & { tenantContext: TenantContext }) {
  return loadPortfolioRiskReadModel(
    createTenantPortfolioRiskRepository(tenantContext),
    options,
  );
}

export async function getReadOnlyTenantPortfolioRiskForScope({
  now,
  scope,
  tenantContext,
  window,
  onSeries,
}: PreselectedPortfolioRiskReadOptions & {
  scope: PortfolioAnalysisScope;
  tenantContext: TenantContext;
}) {
  const readNow = now ?? new Date();
  const serviceDate = resolveSnapshotCycle(readNow).snapshotDate;
  return loadPreselectedPortfolioRiskReadModel(
    { ...createTenantPortfolioRiskScopeRepository({
      scope,
      serviceDate,
      tenantContext,
    }), loadWindowPrices },
    { now: readNow, window, onSeries },
  );
}

function inArrayWhenPresent(
  column: typeof accounts.id,
  values: readonly string[],
): SQL | null;
function inArrayWhenPresent(
  column: typeof assets.id,
  values: readonly string[],
): SQL | null;
function inArrayWhenPresent(
  column: typeof accounts.id | typeof assets.id,
  values: readonly string[],
) {
  return values.length > 0 ? inArray(column, values) : null;
}

function combineScopePredicates(predicates: readonly (SQL | null)[]) {
  const available = predicates.filter(
    (predicate): predicate is SQL => predicate !== null,
  );
  if (available.length === 0) return null;
  if (available.length === 1) return available[0];
  return or(...available) ?? null;
}
