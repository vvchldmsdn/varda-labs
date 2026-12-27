import "server-only";
import { pinPortfolioMarks, readPortfolioFx, readPortfolioOpeningFx, readPortfolioQuotes } from "./portfolio-valuation-market";
import { loadNativeInvestmentBasis } from "./native-investment-basis";

import { loadNativeLegacyTrades, loadNativeHoldingCosts } from "./native-legacy-trades";
import { brokerRecoveryBaselinePredicate, brokerRecoverySnapshotPredicate } from "@/db/queries/broker-recovery-snapshot-scope";

import {
  and,
  desc,
  eq,
  getTableColumns,
  gte,
  inArray,
  isNull,
  lte,
  or,
  sql,
  type AnyColumn,
  type GetColumnData,
  type SQL,
} from "drizzle-orm";

import { db } from "@/db/client";
import { assetPriceSnapshotInstrumentCondition } from "@/db/queries/asset-price-snapshot-scope";
import { getPortfolioAnalysisScopeTargets } from "@/db/queries/portfolio-analysis-scope-targets";
import { loadActiveTenantAllocationGroups } from "@/db/queries/tenant-group-reads";
import { loadLatestTenantPortfolioSettingsRows } from "@/db/queries/tenant-settings";
import {
  accounts,
  assetPriceSnapshots,
  assets,
  dailyPortfolioSnapshots,
  dailyPositionSnapshots,
  eventLedgerEntries,
} from "@/db/schema";
import type { PortfolioAnalysisScope } from "@/lib/portfolio-analysis-scope";
import { selectDashboardHistoryAssetIds, type PortfolioDashboardDemand } from "@/lib/portfolio-dashboard-demand";
import {
  portfolioDashboardBaselineWindowStart,
  selectLatestPortfolioDashboardBaselineRows,
} from "@/lib/portfolio-dashboard-baseline";
import { projectDashboardMovementEvents } from "@/lib/portfolio-dashboard-movement-events";
import { isKrxGoldManualAssetCandidate } from "@/lib/market-data/manual-asset-price";
import type { TenantContext } from "@/lib/session-resolver-contract";

const RECENT_PORTFOLIO_DATE_COUNT = 190;
const MAX_RECENT_SNAPSHOT_SOURCES_PER_ACCOUNT = 4;
const RECENT_POSITION_DATE_COUNT = 45;
const PORTFOLIO_GROUP_POSITION_DATE_COUNT = 130;
const MAX_RECENT_POSITION_SOURCES_PER_ASSET = 3;

type ValuationSources = Pick<Awaited<ReturnType<typeof loadDashboardContextSources>>,
  "assetRows" | "accountRows" | "settingsRows" | "recentFxRows" | "openingFx"> &
  Pick<Awaited<ReturnType<typeof loadDashboardQuoteRows>>, "liveQuoteRows">;

/** Server-only, handed directly to the sibling currency read for this request.
 * Keep ledger reconciliation, provider admission and report currency independent. */
export type DashboardValuationReader = (args: {
  tenantContext: TenantContext;
  scope: PortfolioAnalysisScope;
  serviceDate: string;
  now: Date;
}) => Promise<ValuationSources> | undefined;

export async function getReadOnlyTenantPortfolioDashboardSources({
  demand = { surface: "home" },
  sourceMode = "full",
  includeInvestmentReturn = false,
  onValuationSources,
  scope,
  serviceDate,
  tenantContext,
  now = new Date(),
  pinPrices = false,
}: {
  demand?: PortfolioDashboardDemand;
  /** Currency valuation consumes its own ledger/history; do not fetch unrelated dashboard evidence. */
  sourceMode?: "full" | "valuation";
  includeInvestmentReturn?: boolean;
  onValuationSources?: (read: DashboardValuationReader) => void;
  scope: PortfolioAnalysisScope;
  serviceDate: string;
  tenantContext: TenantContext;
  now?: Date;
  pinPrices?: boolean;
}) {
  const priceCutoff = pinPrices || onValuationSources || sourceMode === "valuation" ? now : undefined;
  const targets = await getPortfolioAnalysisScopeTargets({
    scope,
    serviceDate,
    tenantContext,
  });
  const assetScopePredicate = targets.includesAllOwnedAccounts
    ? undefined
    : combineScopePredicates([
        inArrayWhenPresent(accounts.id, targets.wholeAccountIds),
        inArrayWhenPresent(assets.id, targets.directAssetIds),
      ]);

  const assetRowsPromise = Promise.resolve(
    assetScopePredicate === null
      ? []
      : db
          .select(getTableColumns(assets))
          .from(assets)
          .innerJoin(accounts, eq(assets.accountId, accounts.id))
          .where(
            and(
              ...activeOwnedAccountPredicates(tenantContext),
              eq(assets.canonicalOwnerUserId, tenantContext.ownerUserId),
              eq(assets.account, accounts.code),
              isNull(assets.archivedAt),
              assetScopePredicate,
            ),
          ),
  ).then(rows => pinPortfolioMarks(rows, priceCutoff));
  // Attach both dependent branches immediately, including their rejection handlers.
  // Slow history/settings reads must not postpone asset-dependent market reads.
  const [sources, quotes] = await Promise.all([
    loadDashboardContextSources({ assetRowsPromise, demand, sourceMode, includeInvestmentReturn, scope, serviceDate, targets, tenantContext, now }),
    assetRowsPromise.then(rows => loadDashboardQuoteRows(rows, sourceMode === "full", priceCutoff, demand.surface === "structure")),
  ]);
  // Today only reads recent FX, whereas the currency reader also needs dated
  // evidence. A smaller set must never stand in for the full valuation input.
  if (onValuationSources && demand.surface !== "today") {
    const { accountRows, assetRows, recentFxRows, settingsRows, openingFx } = sources;
    const { liveQuoteRows } = quotes;
    const asOf = now.getTime();
    const openingRead = sourceMode === "valuation" || assetRows.some(row => row.currency === "USD");
    onValuationSources(args => {
      if (args.tenantContext !== tenantContext || args.scope !== scope ||
          args.serviceDate !== serviceDate || args.now.getTime() !== asOf) return undefined;
      // A KRW-only dashboard skips the opening fixing. The USD report still
      // needs that check, even when a previous lookup legitimately found null.
      return (async () => ({
        accountRows, assetRows, recentFxRows, settingsRows, liveQuoteRows,
        openingFx: openingRead ? openingFx : await readPortfolioOpeningFx(recentFxRows, now),
      }))();
    });
  }
  return { ...sources, ...quotes };
}

async function loadDashboardContextSources({
  assetRowsPromise,
  demand,
  sourceMode,
  includeInvestmentReturn,
  scope,
  serviceDate,
  targets,
  tenantContext,
  now,
}: {
  assetRowsPromise: Promise<(typeof assets.$inferSelect)[]>;
  demand: PortfolioDashboardDemand;
  sourceMode: "full" | "valuation";
  includeInvestmentReturn: boolean;
  scope: PortfolioAnalysisScope;
  serviceDate: string;
  targets: Awaited<ReturnType<typeof getPortfolioAnalysisScopeTargets>>;
  tenantContext: TenantContext;
  now: Date;
}) {
  const [allAccountRows, assetGroupRows, assetRows, settingsRows, recentFxRows] =
    await Promise.all([
      db
        .select()
        .from(accounts)
        .where(and(...activeOwnedAccountPredicates(tenantContext)))
        .orderBy(accounts.sortOrder, accounts.code),
      sourceMode === "valuation" ? [] : loadActiveTenantAllocationGroups(tenantContext, demand.surface === "structure"),
      assetRowsPromise,
      loadLatestTenantPortfolioSettingsRows(tenantContext),
      readPortfolioFx(now, demand.surface !== "today"),
    ]);

  const activeAccountIds = new Set(allAccountRows.map((account) => account.id));
  const wholeAccountIds = targets.includesAllOwnedAccounts
    ? allAccountRows.map((account) => account.id)
    : targets.wholeAccountIds.filter((accountId) =>
        activeAccountIds.has(accountId),
      );
  const directAssetIds = new Set(targets.directAssetIds);
  const directLegacyScopes = assetRows.flatMap(asset =>
    directAssetIds.has(asset.id) && asset.accountId && asset.legacyBase44Id
      ? [and(eq(eventLedgerEntries.accountId, asset.accountId), isNull(eventLedgerEntries.assetId),
          eq(eventLedgerEntries.legacyAssetId, asset.legacyBase44Id))!] : []);
  const visibleAccountIds = new Set([
    ...wholeAccountIds,
    ...assetRows
      .map((asset) => asset.accountId)
      .filter((accountId): accountId is string => Boolean(accountId)),
  ]);
  const accountRows = allAccountRows.filter((account) =>
    visibleAccountIds.has(account.id),
  );

  const positionScopePredicate = combineScopePredicates([
    inArrayWhenPresent(dailyPositionSnapshots.accountId, wholeAccountIds),
    inArrayWhenPresent(dailyPositionSnapshots.assetId, targets.directAssetIds),
  ]);
  const historyAssetIds = selectDashboardHistoryAssetIds(assetRows, demand);
  const historyPositionPredicate = demand.surface === "home"
    ? positionScopePredicate
    : positionScopePredicate && historyAssetIds.length > 0
      ? and(positionScopePredicate, inArray(dailyPositionSnapshots.assetId, historyAssetIds))!
      : null;
  const eventScopePredicate = combineScopePredicates([
    inArrayWhenPresent(eventLedgerEntries.accountId, wholeAccountIds),
    inArrayWhenPresent(eventLedgerEntries.assetId, targets.directAssetIds),
    ...directLegacyScopes,
  ]);
  const selectedAccountRowLimit =
    RECENT_PORTFOLIO_DATE_COUNT *
    Math.max(wholeAccountIds.length, 1) *
    MAX_RECENT_SNAPSHOT_SOURCES_PER_ACCOUNT;
  const selectedPositionDateCount =
    demand.surface === "home" && scope.kind === "portfolio_group"
      ? PORTFOLIO_GROUP_POSITION_DATE_COUNT
      : RECENT_POSITION_DATE_COUNT;
  const selectedPositionRowLimit =
    selectedPositionDateCount *
    Math.max(demand.surface === "home" ? assetRows.length : historyAssetIds.length, 1) *
    MAX_RECENT_POSITION_SOURCES_PER_ASSET;
  const baselineWindowStart =
    portfolioDashboardBaselineWindowStart(serviceDate);
  const nativeAccounts = sourceMode === "full" ? accountRows.filter(row => row.nativeState != null) : [];
  const nativeAccountIds = nativeAccounts.map(row => row.id);

  const [
    baselinePositionCandidateRows,
    recentPositionRows,
    recentPortfolioRows,
    eventRows,
    unmatchedSnapshotCountRows,
    openingFx,
    investmentBasis,
  ] = await Promise.all([
    sourceMode === "valuation" || positionScopePredicate === null
      ? Promise.resolve([])
      : db
          .select(getTableColumns(dailyPositionSnapshots))
          .from(dailyPositionSnapshots)
          .innerJoin(accounts, eq(dailyPositionSnapshots.accountId, accounts.id))
          .where(
            and(
              ...activeOwnedAccountPredicates(tenantContext),
              positionScopePredicate,
              eq(dailyPositionSnapshots.account, accounts.code),
              eq(dailyPositionSnapshots.isSample, false),
              // Each position retains its own recovery validity; account authorization above is unchanged.
              eq(dailyPositionSnapshots.canonicalOwnerUserId, tenantContext.ownerUserId),
              brokerRecoveryBaselinePredicate(serviceDate, undefined, "movement"),
              gte(dailyPositionSnapshots.snapshotDate, baselineWindowStart),
              lte(dailyPositionSnapshots.snapshotDate, serviceDate),
            ),
          )
          .orderBy(
            desc(dailyPositionSnapshots.snapshotDate),
            sql`${dailyPositionSnapshots.capturedAt} desc nulls last`,
            desc(dailyPositionSnapshots.createdAt),
          ),
    sourceMode === "valuation" || historyPositionPredicate === null
      ? Promise.resolve([])
      : db
          .select({
            snapshotDate: dailyPositionSnapshots.snapshotDate,
            cycleEndAt: dailyPositionSnapshots.cycleEndAt,
            assetId: dailyPositionSnapshots.assetId,
            ticker: dailyPositionSnapshots.ticker,
            assetName: dailyPositionSnapshots.assetName,
            account: dailyPositionSnapshots.account,
            unitValueChangePct: dailyPositionSnapshots.unitValueChangePct,
            marketValueChangePct: dailyPositionSnapshots.marketValueChangePct,
            marketValueChangeKrw: dailyPositionSnapshots.marketValueChangeKrw,
            priceChangeKrw: dailyPositionSnapshots.priceChangeKrw,
            fxChangeKrw: dailyPositionSnapshots.fxChangeKrw,
            marketValueKrw: dailyPositionSnapshots.marketValueKrw,
            costKrw: dailyPositionSnapshots.costKrw,
            pnlKrw: dailyPositionSnapshots.pnlKrw,
            source: dailyPositionSnapshots.source,
            capturedAt: dailyPositionSnapshots.capturedAt,
            createdAt: dailyPositionSnapshots.createdAt,
          })
          .from(dailyPositionSnapshots)
          .innerJoin(accounts, eq(dailyPositionSnapshots.accountId, accounts.id))
          .where(
            and(
              ...activeOwnedAccountPredicates(tenantContext),
              historyPositionPredicate,
              eq(dailyPositionSnapshots.account, accounts.code),
              eq(dailyPositionSnapshots.isSample, false),
              brokerRecoverySnapshotPredicate("daily_position_snapshots", [...visibleAccountIds]),
              lte(dailyPositionSnapshots.snapshotDate, serviceDate),
            ),
          )
          .orderBy(
            desc(dailyPositionSnapshots.snapshotDate),
            sql`${dailyPositionSnapshots.capturedAt} desc nulls last`,
            desc(dailyPositionSnapshots.createdAt),
          )
          .limit(selectedPositionRowLimit),
    sourceMode === "valuation" || wholeAccountIds.length === 0 ||
      (demand.surface !== "home" && !((scope.kind === "account" || scope.kind === "all") &&
        assetRows.some(row => row.priceQuoteType === "manual_valuation" ||
          isKrxGoldManualAssetCandidate({ ...row, accountCode: row.account }))))
      ? Promise.resolve([])
      : db
          .select({
            historyValid: sql<boolean>`case when ${dailyPortfolioSnapshots.snapshotDate} = ${serviceDate}::date
              then (${brokerRecoverySnapshotPredicate("daily_portfolio_snapshots", [...visibleAccountIds])}) else true end`,
            snapshotDate: dailyPortfolioSnapshots.snapshotDate,
            source: dailyPortfolioSnapshots.source,
            account: dailyPortfolioSnapshots.account,
            totalMarketValue: dailyPortfolioSnapshots.totalMarketValue,
            totalCost: dailyPortfolioSnapshots.totalCost,
            totalPnl: dailyPortfolioSnapshots.totalPnl,
            totalReturnPct: dailyPortfolioSnapshots.totalReturnPct,
          })
          .from(dailyPortfolioSnapshots)
          .innerJoin(accounts, eq(dailyPortfolioSnapshots.accountId, accounts.id))
          .where(
            and(
              ...activeOwnedAccountPredicates(tenantContext),
              inArray(accounts.id, wholeAccountIds),
              eq(dailyPortfolioSnapshots.account, accounts.code),
              eq(dailyPortfolioSnapshots.isSample, false),
              demand.surface !== "home" ? and(eq(dailyPortfolioSnapshots.snapshotDate, serviceDate),
                eq(dailyPortfolioSnapshots.canonicalOwnerUserId, tenantContext.ownerUserId)) : undefined,
              // The manual carry check requires every account total and position.
              // A movement-only opening must never enter the historical series.
              or(brokerRecoverySnapshotPredicate("daily_portfolio_snapshots", [...visibleAccountIds]),
                and(eq(dailyPortfolioSnapshots.snapshotDate, serviceDate),
                  brokerRecoverySnapshotPredicate("daily_portfolio_snapshots", undefined, serviceDate))),
            ),
          )
          .orderBy(
            desc(dailyPortfolioSnapshots.snapshotDate),
            sql`${dailyPortfolioSnapshots.capturedAt} desc nulls last`,
            desc(dailyPortfolioSnapshots.createdAt),
          )
          .limit(selectedAccountRowLimit),
    sourceMode === "valuation" || eventScopePredicate === null
      ? Promise.resolve([])
      : db
          .select(getTableColumns(eventLedgerEntries))
          .from(eventLedgerEntries)
          .innerJoin(accounts, eq(eventLedgerEntries.accountId, accounts.id))
          .where(
            and(
              ...activeOwnedAccountPredicates(tenantContext),
              eventScopePredicate,
              eq(eventLedgerEntries.canonicalOwnerUserId, tenantContext.ownerUserId),
              eq(eventLedgerEntries.account, accounts.code),
              eq(eventLedgerEntries.isSample, false),
              // Native events are projected below from the effective ledger.
              // Do not transfer their full state JSON only to discard it in JS.
              or(isNull(eventLedgerEntries.nativeData), sql`${eventLedgerEntries.nativeData} = 'null'::jsonb`),
              or(lte(eventLedgerEntries.eventDate, serviceDate), and(
                eq(eventLedgerEntries.source, "broker_recovery_v1"),
                sql`${eventLedgerEntries.eventDate} = ${serviceDate}::date + 1 and ${eventLedgerEntries.brokerRecoveryData}->>'executedAt' is not null`,
              )),
            ),
          ),
    sourceMode === "valuation" || demand.surface === "structure"
      ? Promise.resolve([])
      : positionScopePredicate === null ? Promise.resolve([{ count: 0 }])
      : db
          .select({
            count: sql<number>`count(*) filter (where ${dailyPositionSnapshots.assetId} is null)::int`,
          })
          .from(dailyPositionSnapshots)
          .innerJoin(accounts, eq(dailyPositionSnapshots.accountId, accounts.id))
          .where(
            and(
              ...activeOwnedAccountPredicates(tenantContext),
              positionScopePredicate,
              eq(dailyPositionSnapshots.account, accounts.code),
              eq(dailyPositionSnapshots.isSample, false),
              brokerRecoverySnapshotPredicate("daily_position_snapshots", [...visibleAccountIds]),
            ),
          ),
    sourceMode === "valuation" || assetRows.some(row => row.currency === "USD")
      ? readPortfolioOpeningFx(recentFxRows, now) : null,
    nativeAccounts.length
      ? loadNativeInvestmentBasis(tenantContext, undefined, false,
          nativeAccountIds.length === 1 ? nativeAccountIds[0] : undefined, true)
          .catch(() => []) // Keep the valuation; missing evidence fails the sequence check below.
      : [],
  ]);

  const baselineSelection = selectLatestPortfolioDashboardBaselineRows(
    baselinePositionCandidateRows,
    serviceDate,
  );

  const [nativeHoldingCosts, nativeTrades] = await Promise.all([
    nativeAccounts.length ? loadNativeHoldingCosts(tenantContext, { investmentBasis, accountIds: nativeAccountIds }) : [],
    nativeAccounts.length ? loadNativeLegacyTrades(tenantContext, { investment: true, investmentBasis, accountIds: nativeAccountIds }) : [],
  ]);
  const scopedTrades = [...eventRows.filter(row => row.nativeData == null),
    ...nativeTrades.filter(row => row.accountId && (wholeAccountIds.includes(row.accountId) ||
      (row.assetId && directAssetIds.has(row.assetId))))];
  const movementSplits = investmentBasis.flatMap(basis => {
    const account = accountRows.find(row => row.id === basis.accountId);
    if (!account) return [];
    return basis.splits.filter(split => wholeAccountIds.includes(account.id) || directAssetIds.has(split.assetId))
      .map(split => ({ ...split, account: account.code, accountId: account.id }));
  });
  const unverifiedAccounts = nativeAccounts.filter(account =>
    !investmentBasis.some(basis => basis.accountId === account.id &&
      basis.sourceSequence === (account.nativeState as {sequence?: number}).sequence),
  ).map(account => account.code);
  // Only expose the cost of visible holdings. A direct-asset group can select
  // one holding from an account whose verified ledger contains many more.
  let investmentReturnBasis: {positions: typeof investmentBasis[number]["positions"]} | null = null;
  if (includeInvestmentReturn && sourceMode === "full" && !unverifiedAccounts.length) {
    const visibleNativeHoldings = new Map(assetRows
      .filter(asset => asset.accountId && nativeAccountIds.includes(asset.accountId))
      .map(asset => [asset.id, asset.accountId]));
    investmentReturnBasis = { positions: investmentBasis.flatMap(basis => basis.positions
      .filter(position => visibleNativeHoldings.get(position.assetId) === basis.accountId)
      .map(({ assetId, currency, quantity, costKrw, costEstimated }) => ({ assetId, currency, quantity, costKrw, ...(costEstimated && {costEstimated}) }))) };
  }
  const visibleSales = new Set(scopedTrades.filter(t => t.eventType === "sell" && t.eventDate <= serviceDate).map(t => t.id));
  const visibleAssets = new Set(assetRows.map(a => a.id));
  const estimatedPerformance = investmentBasis.some(basis =>
    basis.positions?.some(p => visibleAssets.has(p.assetId) && p.costEstimated && Number(p.quantity) > 0) ||
    basis.trades?.some(t => visibleSales.has(t.id) && (t.costEstimated || t.executionSource === "daily_reference")));
  return {
    accountRows,
    assetGroupRows,
    assetRows,
    settingsRows,
    latestFxRows: recentFxRows.slice(0, 1),
    openingFx,
    recentFxRows,
    latestPositionRows: baselineSelection.rows,
    baselineReferenceDate: baselineSelection.baselineReferenceDate,
    baselineIsCurrent: baselineSelection.isCurrent,
    recentPositionRows,
    historyAssetIds,
    recentPortfolioRows: recentPortfolioRows.filter(row => row.historyValid),
    movementClosingRows: recentPortfolioRows,
    nativeHoldingCosts,
    estimatedPerformance,
    investmentReturnBasis,
    eventRows: scopedTrades.filter(row => row.eventDate <= serviceDate),
    movementEventRows: projectDashboardMovementEvents({ rows: scopedTrades, splits: movementSplits, unverifiedAccounts, assets: assetRows,
      positions: baselineSelection.isCurrent ? baselineSelection.rows : [], serviceDate, now }),
    unmatchedSnapshotCountRows,
  };
}

async function loadDashboardQuoteRows(assetRows: readonly (typeof assets.$inferSelect)[], includeCloseHistory: boolean, cutoff: Date | undefined, withStructure: boolean) {
  const selectedPriceInstruments = assetRows.map(
    ({ market, currency, ticker }) => ({ market, currency, ticker }),
  );
  const [liveQuoteRows, recentPriceRows] = await Promise.all([
    readPortfolioQuotes(assetRows, cutoff, withStructure ? "structure" : "dashboard"),
    includeCloseHistory && selectedPriceInstruments.length > 0
      ? db
          .select()
          .from(assetPriceSnapshots)
          .where(and(
            assetPriceSnapshotInstrumentCondition(selectedPriceInstruments),
            cutoff && or(isNull(assetPriceSnapshots.fetchedAt), lte(assetPriceSnapshots.fetchedAt, cutoff)),
          ))
          .orderBy(desc(assetPriceSnapshots.priceDate))
          .limit(Math.max(200, selectedPriceInstruments.length * 20))
      : Promise.resolve([]),
  ]);

  return {
    liveQuoteRows,
    recentPriceRows,
  };
}

function activeOwnedAccountPredicates(tenantContext: TenantContext) {
  return [
    eq(accounts.canonicalOwnerUserId, tenantContext.ownerUserId),
    eq(accounts.isActive, true),
  ];
}

function inArrayWhenPresent<TColumn extends AnyColumn>(
  column: TColumn,
  values: ReadonlyArray<GetColumnData<TColumn, "raw">>,
): SQL | null {
  if (values.length === 0) return null;
  return inArray(column, values);
}

function combineScopePredicates(predicates: readonly (SQL | null)[]) {
  const present = predicates.filter((predicate): predicate is SQL => predicate !== null);
  if (present.length === 0) return null;
  if (present.length === 1) return present[0];
  return or(...present) ?? null;
}
