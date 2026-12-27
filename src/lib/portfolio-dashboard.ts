import "server-only";
import { buildCurrentHoldingMovement, type CurrentHoldingMovement } from "./current-holding-movement";
import { reconcileManualCarryWithClose } from "./portfolio-dashboard-manual-carry";
import { investmentHoldingReturn, type InvestmentReturn } from "./cairn-v2/investment-return";
import { selectCurrentValuationFx } from "@/lib/market-data/current-valuation-fx";

import { getReadOnlyTenantPortfolioDashboardSources, type DashboardValuationReader } from "@/db/queries/portfolio-dashboard";
import {
  accounts,
  assets,
  eventLedgerEntries,
} from "@/db/schema";
import type { PortfolioAnalysisScope } from "@/lib/portfolio-analysis-scope";
import { isDashboardInvestmentAsset, markDashboardInvestmentAssets, type PortfolioDashboardDemand } from "@/lib/portfolio-dashboard-demand";
import {
  assetMetricKey,
  buildReturnMetricsSummary,
  getAssetReturnMetrics,
  getSelectedRealizedRows,
  portfolioEventAccount,
  type AssetReturnMetrics,
  type RealizedReturnRow,
  type ReturnMetricsSummary,
} from "@/lib/portfolio-return-metrics";
import { buildPortfolioDashboardSnapshotTrend } from "@/lib/portfolio-dashboard-snapshots";
import {
  buildPortfolioDashboardHoldingHistory,
  buildPortfolioDashboardPositionTrend,
  type PortfolioDashboardHoldingHistory,
} from "@/lib/portfolio-dashboard-history";
import {
  buildDashboardFxTrend,
  type DashboardFxTrendPoint,
} from "@/lib/fx-trend";
import {
  convertToKrw,
  diffDays,
  normalizeTicker,
  resolveKrwFxRate,
  percentOrNull,
  sumBy,
  sumComplete,
  toNumber,
  uniqueStrings,
} from "@/lib/portfolio-math";
import {
  buildDailyPositionMovement,
  buildPreviousCloseMovement,
  isPortfolioMovementEligibleHolding,
  type PortfolioMovementContribution,
  type PortfolioMovementCycle,
  type PortfolioMovementCoverage,
  type PortfolioMovementExclusion,
  type PortfolioMovementSource,
} from "@/lib/portfolio-movement";
import type { TenantContext } from "@/lib/session-resolver-contract";
import { buildHoldingPriceReturn, type HoldingPriceReturn } from "@/lib/holding-price-return";
import { currentKstDate } from "@/lib/current-kst-date";
import { buildCycleForSnapshotDate, resolveSnapshotCycle } from "@/lib/snapshots/market-calendar";

const NON_INVESTMENT_ASSET_TYPES = new Set([
  "savings",
  "fixed_deposit",
  "housing_subscription",
]);
const DEFAULT_TRIM_DRIFT_THRESHOLD = 12;

type AssetRow = typeof assets.$inferSelect;
type AssetGroupRow = Readonly<{ id: string; name: string }>;
type EventLedgerRow = typeof eventLedgerEntries.$inferSelect;

type MovementSource = PortfolioMovementSource;
type FxFreshnessState = "missing" | "fresh" | "stale";

export type DashboardHolding = {
  id: string;
  legacyBase44Id: string | null;
  accountId?: string | null;
  name: string;
  ticker: string | null;
  assetType: string | null;
  movementEligible: boolean;
  account: string;
  market: string;
  currency: string;
  quantity: number;
  currentPrice: number;
  priceSource: string | null;
  priceFetchedAt: string | null;
  priceAsOf: string | null;
  priceQuoteType: string | null;
  priceStatus: string | null;
  valueKrw: number;
  costBasisKrw: number | null;
  realizedCostBasisKrw: number | null;
  unrealizedPnlKrw: number | null;
  realizedPnlKrw: number | null;
  totalPnlKrw: number | null;
  holdingReturnPct: number | null;
  totalReturnPct: number | null;
  currentWeight: number;
  targetWeight: number;
  effectiveTargetWeight: number;
  driftPct: number;
  needsTrim: boolean;
  dailyChangeKrw: number | null;
  dailyReturnPct: number | null;
  dailyPriceReturn?: HoldingPriceReturn;
  dailySource: MovementSource;
  previousCloseValueKrw: number | null;
  priceDailyChangeKrw: number | null;
  fxDailyChangeKrw: number | null;
  groupName: string | null;
};

export type AccountSummary = {
  code: string;
  label: string;
  totalValueKrw: number;
  costBasisKrw: number | null;
  unrealizedPnlKrw: number | null;
  realizedPnlKrw: number | null;
  totalPnlKrw: number | null;
  holdingReturnPct: number | null;
  totalReturnPct: number | null;
  holdingCount: number;
};

export type NonInvestmentAsset = {
  id: string;
  name: string;
  ticker: string | null;
  assetType: string;
  account: string;
  valueKrw: number;
};

export type RecentPortfolioPoint = {
  date: string;
  totalMarketValue: number;
  totalPnl: number | null;
  totalReturnPct: number | null;
};

export type EventActivityMappingStatus = "mapped" | "legacy_only" | "unmatched";

export type DashboardEventActivity = {
  id: string;
  eventDate: string;
  eventType: string;
  account: string | null;
  accountLabel: string;
  ticker: string | null;
  assetName: string;
  source: string | null;
  ruleVersion: string | null;
  mappingStatus: EventActivityMappingStatus;
  amountKrw: number | null;
  quantityDelta: number | null;
  realizedPnlKrw: number | null;
  realizedCostBasisKrw: number | null;
  missingCost: boolean;
};

export type DashboardData = {
  investmentReturn?: InvestmentReturn;
  estimatedPerformance?: boolean;
  currentHoldingMovement?: CurrentHoldingMovement;
  manualCarryClose?: ReturnType<typeof reconcileManualCarryWithClose>;
  selectedScope: PortfolioAnalysisScope;
  analysisScopes: readonly PortfolioAnalysisScope[];
  generatedAt: string;
  usdKrwRate: number;
  fxTrend: readonly DashboardFxTrendPoint[];
  movementBaselineDate: string | null;
  baselineExecutionFxFetchedAt?: string | null;
  baselineExecutionCapturedAt?: string | null;
  marketPriceReferenceDate: string | null;
  totalValueKrw: number;
  costBasisKrw: number | null;
  realizedCostBasisKrw: number | null;
  unrealizedPnlKrw: number | null;
  realizedPnlKrw: number | null;
  totalPnlKrw: number | null;
  holdingReturnPct: number | null;
  totalReturnPct: number | null;
  todayChangeKrw: number | null;
  todayReturnPct: number | null;
  todayFxChangeKrw: number | null;
  tradeFlowKrw: number;
  trimDriftThreshold: number;
  useTrendFilter: boolean;
  accountSummaries: AccountSummary[];
  holdings: DashboardHolding[];
  nonInvestmentAssets: NonInvestmentAsset[];
  nonInvestmentTotalKrw: number;
  recentSnapshots: RecentPortfolioPoint[];
  holdingHistory: PortfolioDashboardHoldingHistory;
  eventActivity: DashboardEventActivity[];
  topMovers: DashboardHolding[];
  todayMovement: DashboardTodayMovement;
  dataHealth: {
    importedAssetCount: number;
    investmentAssetCount: number;
    nonInvestmentAssetCount: number;
    assetCount: number;
    eventLedgerCount: number;
    selectedEventLedgerCount: number;
    selectedRealizedSellEventCount: number;
    selectedUnmatchedSellEventCount: number;
    latestSnapshotPositions: number;
    unmatchedSnapshotRows: number;
    unmatchedSnapshotRowsAllTime: number | null;
    movementReady: boolean;
    movementSource: MovementSource;
    movementReason: string | null;
    movementCurrentCoveragePct: number | null;
    movementSnapshotCoveragePct: number | null;
    movementCountCoveragePct: number | null;
    previousCloseCoveragePct: number | null;
    movementEligibleAssetCount: number;
    movementExcludedAssetCount: number;
    headlineBasis: "current_assets_plus_event_ledger";
    trendBasis: "daily_portfolio_snapshots";
    latestPortfolioSnapshotDate: string | null;
    portfolioSnapshotValueDeltaKrw: number | null;
    portfolioSnapshotPnlDeltaKrw: number | null;
    portfolioSnapshotReturnPctDelta: number | null;
    unsupportedCurrencyCount: number;
    unsupportedCurrencies: string[];
    latestFxRateDate: string | null;
    latestFxRateKind?: "spot" | "daily_reference" | null;
    latestFxSource: string | null;
    latestFxFetchedAt: string | null;
    latestFxAgeDays: number | null;
    fxFreshnessState: FxFreshnessState;
  };
};

type DashboardMovementCycle = PortfolioMovementCycle;

export type DashboardTodayMovement = {
  ready: boolean;
  source: MovementSource;
  reason: string | null;
  previousTotalKrw: number;
  changeKrw: number | null;
  returnPct: number | null;
  tradeFlowKrw: number;
  priceChangeKrw: number | null;
  fxChangeKrw: number | null;
  scopePreviousTotalKrw: number | null;
  scopeCurrentTotalKrw: number | null;
  movementExcludedCurrentValueKrw: number;
  contributionRows: PortfolioMovementContribution[];
  exclusions: PortfolioMovementExclusion[];
  coverage: PortfolioMovementCoverage;
};

export async function getPortfolioDashboard(
  {
    analysisScopes,
    demand = { surface: "home" },
    includeInvestmentReturn = false,
    asOf,
    onValuationSources,
    scope,
    tenantContext,
  }: {
    analysisScopes: readonly PortfolioAnalysisScope[];
    demand?: PortfolioDashboardDemand;
    includeInvestmentReturn?: boolean;
    asOf?: Date;
    onValuationSources?: (read: DashboardValuationReader) => void;
    scope: PortfolioAnalysisScope;
    tenantContext: TenantContext;
  },
): Promise<DashboardData> {
  const now = asOf ?? new Date();
  const movementCycle = buildDashboardMovementCycle(now);
  const {
    accountRows,
    assetGroupRows,
    assetRows,
    settingsRows,
    recentFxRows, openingFx,
    latestPositionRows,
    baselineReferenceDate,
    baselineIsCurrent,
    recentPositionRows,
    historyAssetIds,
    recentPortfolioRows,
    movementClosingRows,
    eventRows,
    movementEventRows,
    nativeHoldingCosts,
    estimatedPerformance,
    investmentReturnBasis,
    unmatchedSnapshotCountRows,
    liveQuoteRows,
    recentPriceRows,
  } = await getReadOnlyTenantPortfolioDashboardSources({
    demand,
    includeInvestmentReturn,
    pinPrices: asOf !== undefined,
    onValuationSources,
    scope,
    tenantContext,
    serviceDate: movementCycle.snapshotDate,
    now,
  });

  const movementBaselineDate = baselineReferenceDate;
  const activeMovementBaselineDate = baselineIsCurrent ? movementBaselineDate : null;
  const baselineIsDelayed = movementBaselineDate !== null && !baselineIsCurrent;

  const investmentAssetRows = assetRows.filter(isDashboardInvestmentAsset);
  const valuationAssetRows = markDashboardInvestmentAssets(investmentAssetRows, liveQuoteRows);
  const selectedInvestmentAssetRows = valuationAssetRows;
  const setting = settingsRows[0] ?? null;
  const valuationFx = openingFx ?? selectCurrentValuationFx(recentFxRows, now);
  const usdKrwRate = valuationFx ? Number(valuationFx.rate) : 0;
  const rateDate = valuationFx ? valuationFx.referenceDate ?? currentKstDate(new Date(valuationFx.observedAt)) : null;
  const latestFxAgeDays = rateDate
    ? diffDays(currentKstDate(now), rateDate)
    : null;
  const fxFreshnessState = resolveFxFreshnessState(latestFxAgeDays, usdKrwRate);
  const trimDriftThreshold =
    toNumber(setting?.trimDriftThreshold) ?? DEFAULT_TRIM_DRIFT_THRESHOLD;
  const useTrendFilter = setting?.useTrendFilter ?? false;
  const accountLabels = buildAccountLabels(accountRows);
  const assetGroupNames = buildAssetGroupNames(assetGroupRows);
  const unsupportedCurrencyAssets = valuationAssetRows.filter(
    (asset) => !resolveKrwFxRate(asset.currency, usdKrwRate).ok,
  );
  const returnSummary = buildReturnMetricsSummary(
    eventRows,
    investmentAssetRows,
    usdKrwRate,
    { nativeHoldingCosts },
  );

  const allHoldingsWithoutWeights = valuationAssetRows.map((asset) =>
    buildHolding({
      asset,
      accountTotalValueKrw: 0,
      groupName: asset.groupId ? assetGroupNames.get(asset.groupId) : null,
      usdKrwRate,
      trimDriftThreshold,
      returnMetrics: getAssetReturnMetrics(returnSummary, asset, usdKrwRate),
    }),
  );
  const selectedTotalValueKrw = sumBy(
    allHoldingsWithoutWeights,
    (holding) => holding.valueKrw,
  );

  const holdingsBase = selectedInvestmentAssetRows.map((asset) =>
    buildHolding({
      asset,
      accountTotalValueKrw: selectedTotalValueKrw,
      groupName: asset.groupId ? assetGroupNames.get(asset.groupId) : null,
      usdKrwRate,
      trimDriftThreshold,
      returnMetrics: getAssetReturnMetrics(returnSummary, asset, usdKrwRate),
    }),
  );
  const selectedAssetKeys = new Set(
    selectedInvestmentAssetRows.map((asset) => assetMetricKey(asset)),
  );
  const realizedRows = getSelectedRealizedRows(
    returnSummary,
    "all",
    selectedAssetKeys,
  );
  const dailyPositionMovement = buildDailyPositionMovement({
    holdings: holdingsBase,
    positionRows: latestPositionRows,
    eventRows: movementEventRows,
    selectedAccount: "all",
    baselineDate: activeMovementBaselineDate,
    usdKrwRate,
    movementCycle,
  });
  const previousCloseFallback = buildPreviousCloseMovement({
    holdings: holdingsBase,
    priceRows: recentPriceRows,
    referenceDate: activeMovementBaselineDate,
    usdKrwRate,
    movementCycle,
  });
  const currentHoldingMovement = buildCurrentHoldingMovement({
    holdings: holdingsBase, positionRows: baselineIsDelayed ? [] : latestPositionRows,
    eventRows: movementEventRows,
    priceRows: baselineIsDelayed ? [] : recentPriceRows,
    baselineDate: activeMovementBaselineDate, usdKrwRate, movementCycle,
  });
  // A current-quantity close comparison cannot replace a snapshot valuation
  // across trades, nor resolve an ambiguous trade-to-position identity.
  const canUsePreviousCloseFallback = movementEventRows.length === 0;
  // Never relabel a delayed snapshot's multi-day move as today's change. The
  // historical baseline date remains visible, and live valuation stays intact.
  const comparison = baselineIsDelayed
    ? {
        ...dailyPositionMovement,
        reason: "stale_baseline_snapshot",
        exclusions: dailyPositionMovement.exclusions.map((exclusion) => ({
          ...exclusion,
          reason: "stale_baseline_snapshot" as const,
        })),
      }
    : dailyPositionMovement.ready
    ? dailyPositionMovement
    : canUsePreviousCloseFallback && previousCloseFallback.ready
      ? previousCloseFallback
      : dailyPositionMovement;
  // Both services consume the same verified legs, including assets no longer held.
  // Preserve comparison diagnostics but never substitute a valuation delta for a missing leg.
  const day = currentHoldingMovement;
  const manualCarryClose = (scope.kind === "account" || scope.kind === "all") && baselineIsCurrent ? reconcileManualCarryWithClose({
    holdings: holdingsBase.filter(h => h.quantity !== 0 || h.valueKrw !== 0),
    positions: latestPositionRows, movement: day, closingRows: movementClosingRows ?? recentPortfolioRows,
    accounts: accountRows.map(row => row.code), assets: investmentAssetRows, now,
    cutoffDate: movementCycle.snapshotDate, cycleStart: movementCycle.liveWindowStartAt, hasCycleEvents: movementEventRows.length > 0,
    tradedAssetIds: movementEventRows.map(row => row.assetId),
  }) : null;
  const movement = baselineIsDelayed ? comparison : {
    ...comparison, ready: day.changeKrw !== null, changeKrw: day.changeKrw,
    reason: day.changeKrw === null ? comparison.reason ?? "incomplete_trade_attribution" : null,
    source: day.rows[0]?.source ?? comparison.source,
    previousTotalKrw: manualCarryClose?.previousValueKrw ?? day.previousValueKrw ?? comparison.previousTotalKrw,
    tradeFlowKrw: day.quantityChangeKrw ?? 0, priceChangeKrw: day.priceChangeKrw, fxChangeKrw: day.fxChangeKrw,
    contributionRows: day.rows, contributions: new Map(day.rows.map(row => [row.holdingId, row])),
    exclusions: manualCarryClose ? [] : day.exclusions,
  };
  const holdings = holdingsBase
    .map((holding) =>
      attachDailyContribution(
        { ...holding, dailyPriceReturn: buildHoldingPriceReturn({ holding, priceRows: recentPriceRows, movementCycle, now }) },
        movement.contributions.get(holding.id),
      ),
    )
    .sort((a, b) => b.valueKrw - a.valueKrw);
  const movementEligibleAssetCount = holdings.filter(
    (holding) => holding.movementEligible,
  ).length;

  const totalValueKrw = sumBy(holdings, (holding) => holding.valueKrw);
  const movementExcludedCurrentValueKrw = sumBy(
    holdings.filter((holding) => !holding.movementEligible),
    (holding) => holding.valueKrw,
  );
  // Compare the exact movement-eligible set, never add today's manual value
  // to fabricate yesterday's whole-portfolio value.
  const scopePreviousTotalKrw = movement.ready ? movement.previousTotalKrw : null;
  const scopeTodayReturnPct = movement.exclusions.length ? null : percentOrNull(
    movement.changeKrw,
    scopePreviousTotalKrw,
  );
  const costBasisKrw = sumComplete(holdings, (holding) => holding.costBasisKrw);
  const realizedCostBasisKrw = sumComplete([
    ...holdings.map((holding) => holding.realizedCostBasisKrw),
    ...realizedRows.filter((row) => !row.assetKey).map((row) => row.realizedCostBasisKrw),
  ], value => value);
  const unrealizedPnlKrw = sumComplete(holdings, (holding) => holding.unrealizedPnlKrw);
  const realizedPnlKrw = sumComplete([
    ...holdings.map((holding) => holding.realizedPnlKrw),
    ...realizedRows.filter((row) => !row.assetKey).map((row) => row.realizedPnlKrw),
  ], value => value);
  const totalPnlKrw = sumComplete([unrealizedPnlKrw, realizedPnlKrw], value => value);
  const holdingReturnPct = percentOrNull(unrealizedPnlKrw, costBasisKrw);
  const totalReturnPct = percentOrNull(
    totalPnlKrw,
    sumComplete([costBasisKrw, realizedCostBasisKrw], value => value),
  );
  const holdingHistory = buildPortfolioDashboardHoldingHistory({
    currentDate: currentKstDate(now),
    holdings: demand.surface === "home"
      ? holdings
      : holdings.filter((holding) => historyAssetIds.includes(holding.id)),
    rows: recentPositionRows,
  });
  const recentSnapshots =
    demand.surface !== "home" ? [] : scope.kind === "portfolio_group"
      ? buildPortfolioDashboardPositionTrend({
          holdings,
          rows: recentPositionRows,
        })
      : buildPortfolioDashboardSnapshotTrend(recentPortfolioRows);
  const latestPortfolioSnapshot = recentSnapshots.at(-1) ?? null;
  const latestPortfolioSnapshotValue =
    latestPortfolioSnapshot?.totalMarketValue ?? null;
  const latestPortfolioSnapshotPnl = latestPortfolioSnapshot?.totalPnl ?? null;
  const latestPortfolioSnapshotReturnPct =
    latestPortfolioSnapshot?.totalReturnPct ?? null;
  const latestAccountPositions = latestPositionRows;
  const marketPriceReferenceDate =
    latestDate(
      latestAccountPositions
        .map((position) => position.referenceDate ?? position.priceDate)
        .filter((date): date is string => Boolean(date)),
    ) ?? movementBaselineDate;
  const unmatchedSnapshotRows = latestAccountPositions.filter(
    (position) => position.assetId === null,
  ).length;
  const nonInvestmentAssets = buildNonInvestmentAssets(
    assetRows,
    usdKrwRate,
  );

  return {
    selectedScope: scope,
    ...(estimatedPerformance && { estimatedPerformance: true }),
    ...(includeInvestmentReturn ? { investmentReturn: investmentHoldingReturn(holdings, investmentReturnBasis) } : {}),
    currentHoldingMovement,
    manualCarryClose,
    analysisScopes,
    generatedAt: (asOf ?? new Date()).toISOString(),
    usdKrwRate,
    fxTrend: demand.surface === "home" ? buildDashboardFxTrend(recentFxRows) : [],
    movementBaselineDate,
    baselineExecutionCapturedAt: latestPositionRows
      .filter(row => row.description?.split(/;\s*/).includes("valuation_policy=execution_collection_v1"))
      .map(row => row.capturedAt?.toISOString()).filter((at): at is string => !!at).sort().at(-1) ?? null,
    baselineExecutionFxFetchedAt: latestPositionRows
      .filter(row => row.description?.includes("fx_valuation_policy=execution_collection_v1") && row.currency === "USD")
      .map(row => row.description?.match(/(?:^|;\s*)fx_fetched_at=([^;]+)/)?.[1])
      .filter((at): at is string => !!at && Number.isFinite(Date.parse(at))).sort().at(-1) ?? null,

    marketPriceReferenceDate,
    totalValueKrw,
    costBasisKrw,
    realizedCostBasisKrw,
    unrealizedPnlKrw,
    realizedPnlKrw,
    totalPnlKrw,
    holdingReturnPct,
    totalReturnPct,
    todayChangeKrw: movement.changeKrw,
    todayReturnPct: scopeTodayReturnPct,
    todayFxChangeKrw: movement.fxChangeKrw,
    tradeFlowKrw: movement.tradeFlowKrw,
    trimDriftThreshold,
    useTrendFilter,
    accountSummaries: buildAccountSummaries(
      accountRows.map((account) => account.code),
      holdings,
      accountLabels,
      realizedRows,
    ),
    holdings,
    nonInvestmentAssets,
    nonInvestmentTotalKrw: sumBy(
      nonInvestmentAssets,
      (asset) => asset.valueKrw,
    ),
    recentSnapshots,
    holdingHistory,
    eventActivity: demand.surface === "home" ? buildEventActivity({
      eventRows,
      assetRows: investmentAssetRows,
      accountLabels,
      returnSummary,
    }) : [],
    topMovers: [...holdings]
      .filter((holding) => holding.dailyChangeKrw !== null)
      .sort(
        (a, b) => Math.abs(b.dailyChangeKrw ?? 0) - Math.abs(a.dailyChangeKrw ?? 0),
      )
      .slice(0, 5),
    todayMovement: {
      ready: movement.ready,
      source: movement.source,
      reason: movement.reason,
      previousTotalKrw: movement.previousTotalKrw,
      changeKrw: movement.changeKrw,
      returnPct: scopeTodayReturnPct,
      tradeFlowKrw: movement.tradeFlowKrw,
      priceChangeKrw: movement.priceChangeKrw,
      fxChangeKrw: movement.fxChangeKrw,
      scopePreviousTotalKrw,
      scopeCurrentTotalKrw: movement.ready && movement.changeKrw !== null ? movement.previousTotalKrw + movement.changeKrw + movement.tradeFlowKrw : null,
      movementExcludedCurrentValueKrw,
      contributionRows: movement.contributionRows,
      exclusions: movement.exclusions,
      coverage: movement.coverage,
    },
    dataHealth: {
      importedAssetCount: assetRows.length,
      investmentAssetCount: investmentAssetRows.length,
      nonInvestmentAssetCount: nonInvestmentAssets.length,
      assetCount: holdings.length,
      eventLedgerCount: eventRows.length,
      selectedEventLedgerCount: eventRows.length,
      selectedRealizedSellEventCount: realizedRows.length,
      selectedUnmatchedSellEventCount: realizedRows.filter((row) => !row.assetKey)
        .length,
      latestSnapshotPositions: latestAccountPositions.length,
      unmatchedSnapshotRows,
      unmatchedSnapshotRowsAllTime: unmatchedSnapshotCountRows.length
        ? Number(unmatchedSnapshotCountRows[0].count) : null,
      movementReady: movement.ready,
      movementSource: movement.source,
      movementReason: movement.reason,
      movementCurrentCoveragePct: movement.coverage.currentCoveragePct,
      movementSnapshotCoveragePct: movement.coverage.snapshotCoveragePct,
      movementCountCoveragePct: movement.coverage.countCoveragePct,
      previousCloseCoveragePct: previousCloseFallback.coverage.previousCloseCoveragePct,
      movementEligibleAssetCount,
      movementExcludedAssetCount: holdings.length - movementEligibleAssetCount,
      headlineBasis: "current_assets_plus_event_ledger",
      trendBasis: "daily_portfolio_snapshots",
      latestPortfolioSnapshotDate: latestPortfolioSnapshot?.date ?? null,
      portfolioSnapshotValueDeltaKrw: deltaOrNull(
        totalValueKrw,
        latestPortfolioSnapshotValue,
      ),
      portfolioSnapshotPnlDeltaKrw: deltaOrNull(
        totalPnlKrw,
        latestPortfolioSnapshotPnl,
      ),
      portfolioSnapshotReturnPctDelta: deltaOrNull(
        totalReturnPct,
        latestPortfolioSnapshotReturnPct,
      ),
      unsupportedCurrencyCount: unsupportedCurrencyAssets.length,
      unsupportedCurrencies: uniqueStrings(
        unsupportedCurrencyAssets.map((asset) => asset.currency),
      ).sort(),
      latestFxRateDate: rateDate,
      latestFxRateKind: valuationFx?.kind ?? null,
      latestFxSource: valuationFx?.source ?? null,
      latestFxFetchedAt: valuationFx?.fetchedAt ?? null,
      latestFxAgeDays,
      fxFreshnessState,
    },
  };
}

function resolveFxFreshnessState(
  latestFxAgeDays: number | null,
  usdKrwRate: number,
): FxFreshnessState {
  if (usdKrwRate <= 0 || latestFxAgeDays === null) return "missing";
  return latestFxAgeDays <= 1 ? "fresh" : "stale";
}

function buildDashboardMovementCycle(now: Date): DashboardMovementCycle {
  const { snapshotDate } = resolveSnapshotCycle(now);
  const snapshotCycle = buildCycleForSnapshotDate(snapshotDate, now);
  const liveWindowStartAt = snapshotCycle.cycleEndAt;

  return {
    snapshotDate,
    liveWindowStartAt,
    liveWindowEndAt: new Date(liveWindowStartAt.getTime() + 24 * 60 * 60 * 1000),
  };
}

function buildHolding({
  asset,
  accountTotalValueKrw,
  groupName,
  usdKrwRate,
  trimDriftThreshold,
  returnMetrics,
}: {
  asset: AssetRow;
  accountTotalValueKrw: number;
  groupName: string | null | undefined;
  usdKrwRate: number;
  trimDriftThreshold: number;
  returnMetrics: AssetReturnMetrics;
}): DashboardHolding {
  const quantity = toNumber(asset.quantity) ?? 0;
  const currentPrice = toNumber(asset.currentPrice) ?? 0;
  const targetWeight = toNumber(asset.targetWeight) ?? 0;
  const fractionalKrwValue = toNumber(asset.fractionalKrwValue) ?? 0;
  const localValue = quantity * currentPrice;
  const valueKrw =
    (convertToKrw(localValue, asset.currency, usdKrwRate) ?? 0) +
    fractionalKrwValue;
  const costBasisKrw = returnMetrics.costBasisKrw;
  const unrealizedPnlKrw = costBasisKrw === null || asset.currentPrice === null ? null : valueKrw - costBasisKrw;
  const realizedPnlKrw = returnMetrics.realizedPnlKrw;
  const realizedCostBasisKrw = returnMetrics.realizedCostBasisKrw;
  const totalPnlKrw = sumComplete([unrealizedPnlKrw, realizedPnlKrw], value => value);
  const currentWeight =
    accountTotalValueKrw > 0 ? (valueKrw / accountTotalValueKrw) * 100 : 0;
  // Strategic targets remain authoritative outside the additional-contribution preview.
  const effectiveTargetWeight = targetWeight;
  const driftPct =
    effectiveTargetWeight > 0
      ? (currentWeight / effectiveTargetWeight - 1) * 100
      : 0;

  return {
    id: asset.id,
    legacyBase44Id: asset.legacyBase44Id,
    accountId: asset.accountId,
    name: asset.name,
    ticker: asset.ticker,
    assetType: asset.assetType,
    movementEligible: isPortfolioMovementEligibleHolding(asset),
    account: asset.account,
    market: asset.market,
    currency: asset.currency,
    quantity,
    currentPrice,
    priceSource: asset.priceSource,
    priceFetchedAt: timestampIso(asset.priceFetchedAt),
    priceAsOf: timestampIso(asset.priceAsOf),
    priceQuoteType: asset.priceQuoteType,
    priceStatus: asset.priceStatus,
    valueKrw,
    costBasisKrw,
    realizedCostBasisKrw,
    unrealizedPnlKrw,
    realizedPnlKrw,
    totalPnlKrw,
    holdingReturnPct: percentOrNull(unrealizedPnlKrw, costBasisKrw),
    totalReturnPct: percentOrNull(
      totalPnlKrw,
      sumComplete([costBasisKrw, realizedCostBasisKrw], value => value),
    ),
    currentWeight,
    targetWeight,
    effectiveTargetWeight,
    driftPct,
    needsTrim: driftPct > trimDriftThreshold,
    dailyChangeKrw: null,
    dailyReturnPct: null,
    dailySource: null,
    previousCloseValueKrw: null,
    priceDailyChangeKrw: null,
    fxDailyChangeKrw: null,
    groupName: groupName ?? null,
  };
}

function attachDailyContribution(
  holding: DashboardHolding,
  contribution: PortfolioMovementContribution | undefined,
) {
  if (!contribution) return holding;

  return {
    ...holding,
    dailyChangeKrw: contribution.changeKrw,
    dailyReturnPct: contribution.returnPct,
    dailySource: contribution.source,
    previousCloseValueKrw: contribution.previousValueKrw,
    priceDailyChangeKrw: contribution.priceChangeKrw,
    fxDailyChangeKrw: contribution.fxChangeKrw,
  };
}

function buildAccountLabels(accountRows: (typeof accounts.$inferSelect)[]) {
  const labels = new Map<string, string>();
  for (const account of accountRows) {
    labels.set(account.code, account.name);
  }
  labels.set(
    "brokerage",
    labels.get("brokerage") === "Brokerage"
      ? "증권"
      : (labels.get("brokerage") ?? "증권"),
  );
  labels.set("isa", labels.get("isa") ?? "ISA");
  labels.set("irp", labels.get("irp") ?? "IRP");
  return labels;
}

function buildAssetGroupNames(groupRows: readonly AssetGroupRow[]) {
  const names = new Map<string, string>();
  for (const group of groupRows) {
    names.set(group.id, group.name);
  }
  return names;
}

function buildAccountSummaries(
  accountCodes: readonly string[],
  holdings: DashboardHolding[],
  accountLabels: Map<string, string>,
  realizedRows: RealizedReturnRow[],
): AccountSummary[] {
  return accountCodes.map((code) => {
    const accountHoldings = holdings.filter((holding) => holding.account === code);
    const totalValueKrw = sumBy(accountHoldings, (holding) => holding.valueKrw);
    const costBasisKrw = sumComplete(accountHoldings, (holding) => holding.costBasisKrw);
    const accountRealizedRows = getSelectedRealizedRows(
      { realizedRows },
      code,
      new Set(accountHoldings.map(holding => holding.legacyBase44Id ?? holding.id)),
    );
    const realizedCostBasisKrw = sumComplete(
      accountRealizedRows,
      (row) => row.realizedCostBasisKrw,
    );
    const unrealizedPnlKrw = sumComplete(
      accountHoldings,
      (holding) => holding.unrealizedPnlKrw,
    );
    const realizedPnlKrw = sumComplete(
      accountRealizedRows,
      (row) => row.realizedPnlKrw,
    );
    const totalPnlKrw = sumComplete([unrealizedPnlKrw, realizedPnlKrw], value => value);
    return {
      code,
      label: accountLabels.get(code) ?? code,
      totalValueKrw,
      costBasisKrw,
      unrealizedPnlKrw,
      realizedPnlKrw,
      totalPnlKrw,
      holdingReturnPct: percentOrNull(unrealizedPnlKrw, costBasisKrw),
      totalReturnPct: percentOrNull(
        totalPnlKrw,
        sumComplete([costBasisKrw, realizedCostBasisKrw], value => value),
      ),
      holdingCount: accountHoldings.length,
    };
  });
}

function buildNonInvestmentAssets(
  assetRows: AssetRow[],
  usdKrwRate: number,
): NonInvestmentAsset[] {
  return assetRows
    .filter((asset) => NON_INVESTMENT_ASSET_TYPES.has(asset.assetType ?? ""))
    .map((asset) => ({
      id: asset.id,
      name: asset.name,
      ticker: asset.ticker,
      assetType: asset.assetType ?? "cash_like",
      account: asset.account,
      valueKrw:
        (convertToKrw(toNumber(asset.currentPrice) ?? 0, asset.currency, usdKrwRate) ??
          0) +
        (toNumber(asset.fractionalKrwValue) ?? 0),
    }))
    .sort((a, b) => b.valueKrw - a.valueKrw);
}

function latestDate(values: string[]) {
  return values.sort((left, right) => right.localeCompare(left))[0] ?? null;
}

function buildEventActivity({
  eventRows,
  assetRows,
  accountLabels,
  returnSummary,
}: {
  eventRows: EventLedgerRow[];
  assetRows: AssetRow[];
  accountLabels: Map<string, string>;
  returnSummary: ReturnMetricsSummary;
}): DashboardEventActivity[] {
  const realizedByEventId = new Map(
    returnSummary.realizedRows
      .filter((row) => row.eventId)
      .map((row) => [row.eventId as string, row]),
  );

  return eventRows
    .sort(compareEventsDescending)
    .slice(0, 8)
    .map((event) => {
      const resolvedAsset = resolveEventActivityAsset(event, assetRows);
      const account = portfolioEventAccount(event) ?? resolvedAsset?.account ?? null;
      const realized = event.id ? realizedByEventId.get(event.id) : null;

      return {
        id: event.id,
        eventDate: event.eventDate,
        eventType: event.eventType,
        account,
        accountLabel: account ? accountLabels.get(account) ?? account : "계정 미상",
        ticker: event.ticker ?? resolvedAsset?.ticker ?? null,
        assetName: event.assetName || resolvedAsset?.name || "이름 없음",
        source: event.source,
        ruleVersion: event.ruleVersion,
        mappingStatus: eventActivityMappingStatus(event, resolvedAsset),
        amountKrw: toNumber(event.amountKrw),
        quantityDelta: toNumber(event.quantityDelta),
        realizedPnlKrw: realized?.realizedPnlKrw ?? null,
        realizedCostBasisKrw: realized?.realizedCostBasisKrw ?? null,
        missingCost: realized?.missingCost ?? false,
      };
    });
}

function resolveEventActivityAsset(event: EventLedgerRow, assetRows: AssetRow[]) {
  if (event.assetId) {
    const byId = assetRows.find((asset) => asset.id === event.assetId);
    if (byId) return byId;
  }

  if (event.legacyAssetId) {
    const byLegacyId = assetRows.find(
      (asset) => asset.legacyBase44Id === event.legacyAssetId,
    );
    if (byLegacyId) return byLegacyId;
  }

  const eventAccount = portfolioEventAccount(event);
  const candidates = eventAccount
    ? assetRows.filter((asset) => asset.account === eventAccount)
    : assetRows;
  const eventTicker = normalizeTicker(event.ticker);

  if (eventTicker) {
    const byTicker = candidates.find(
      (asset) => normalizeTicker(asset.ticker) === eventTicker,
    );
    if (byTicker) return byTicker;
  }

  const byName = candidates.find((asset) => asset.name === event.assetName);
  if (byName) return byName;

  return null;
}

function eventActivityMappingStatus(
  event: EventLedgerRow,
  resolvedAsset: AssetRow | null,
): EventActivityMappingStatus {
  if (resolvedAsset) return "mapped";
  if (event.legacyAssetId || event.ticker || event.assetName) return "legacy_only";
  return "unmatched";
}

function compareEventsDescending(a: EventLedgerRow, b: EventLedgerRow) {
  const dateCompare = b.eventDate.localeCompare(a.eventDate);
  if (dateCompare !== 0) return dateCompare;
  return eventTimestampMs(b) - eventTimestampMs(a);
}

function eventTimestampMs(event: EventLedgerRow) {
  const timestamp = event.recordedAt ?? event.createdAt;
  return new Date(timestamp).getTime();
}

function deltaOrNull(left: number | null, right: number | null) {
  if (left === null || right === null) return null;
  return left - right;
}

function timestampIso(value: Date | string | null | undefined) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}
