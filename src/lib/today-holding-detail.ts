import { normalizeTicker } from "./portfolio-math.ts";
import {
  buildPortfolioAnalysisScopeHref,
  type PortfolioAnalysisScopeKey,
} from "./portfolio-analysis-scope.ts";

export type TodayHoldingDetailQuery = {
  ticker: string | null;
  market: string | null;
  holdingAccount: string | null;
};

export type TodayHoldingDetailHolding = {
  name: string;
  ticker: string | null;
  account: string;
  market: string;
  currency: string;
  quantity: number;
  currentPrice: number;
  valueKrw: number;
  priceSource: string | null;
  priceFetchedAt: string | null;
  priceAsOf: string | null;
  priceQuoteType: string | null;
  priceStatus: string | null;
  dailyChangeKrw: number | null;
  dailyReturnPct: number | null;
  dailySource: string | null;
  previousCloseValueKrw: number | null;
  priceDailyChangeKrw: number | null;
  fxDailyChangeKrw: number | null;
};

export type TodayHoldingDetailContribution = {
  previousValueKrw: number;
  changeKrw: number;
  returnPct: number | null;
  tradeFlowKrw: number;
  priceChangeKrw: number | null;
  fxChangeKrw: number | null;
  previousPrice: number | null;
  currentPrice: number | null;
  previousFxRate: number | null;
  currentFxRate: number | null;
  source: string;
};

export type TodayHoldingDetailExclusion = {
  subject: "holding" | "snapshot" | "aggregate";
  reason: string;
  source: string | null;
  ticker: string | null;
  assetName: string | null;
  account: string | null;
  currency: string | null;
  valueKrw: number | null;
};

export type TodayHoldingDetailResult =
  | {
      status: "empty";
      query: TodayHoldingDetailQuery;
    }
  | {
      status: "not_found";
      query: TodayHoldingDetailQuery;
    }
  | {
      status: "ambiguous";
      query: TodayHoldingDetailQuery;
      candidates: TodayHoldingDetailHolding[];
    }
  | {
      status: "selected";
      query: TodayHoldingDetailQuery;
      holding: TodayHoldingDetailHolding;
      contribution: TodayHoldingDetailContribution | null;
      exclusions: TodayHoldingDetailExclusion[];
    };

type DetailHoldingInput = TodayHoldingDetailHolding & {
  id: string;
};

type DetailContributionInput = TodayHoldingDetailContribution & {
  holdingId: string;
};

type DetailExclusionInput = TodayHoldingDetailExclusion & {
  holdingId: string | null;
  snapshotId: string | null;
};

type DetailDashboardInput = {
  holdings: DetailHoldingInput[];
  todayMovement: {
    contributionRows: DetailContributionInput[];
    exclusions: DetailExclusionInput[];
  };
};

export function normalizeTodayHoldingDetailQuery(params: {
  holdingAccount?: string | string[];
  ticker?: string | string[];
  market?: string | string[];
}): TodayHoldingDetailQuery {
  return {
    ticker: normalizeTicker(firstParam(params.ticker)),
    market: normalizeMarket(firstParam(params.market)),
    holdingAccount: normalizeAccount(firstParam(params.holdingAccount)),
  };
}

export function selectTodayHoldingDetail(
  data: DetailDashboardInput,
  query: TodayHoldingDetailQuery,
): TodayHoldingDetailResult {
  if (!query.ticker) {
    return { status: "empty", query };
  }

  const candidates = selectTodayHoldingCandidates(data.holdings, query);

  if (candidates.length === 0) {
    return { status: "not_found", query };
  }

  if (candidates.length > 1) {
    return {
      status: "ambiguous",
      query,
      candidates: candidates.map(sanitizeHolding),
    };
  }

  const holding = candidates[0];
  const contribution =
    data.todayMovement.contributionRows.find(
      (row) => row.holdingId === holding.id,
    ) ?? null;
  const exclusions = data.todayMovement.exclusions.filter((row) =>
    matchesExclusionForHolding(row, holding),
  );

  return {
    status: "selected",
    query,
    holding: sanitizeHolding(holding),
    contribution: contribution ? sanitizeContribution(contribution) : null,
    exclusions: exclusions.map(sanitizeExclusion),
  };
}

export function todayHoldingDetailHref(
  selectedScopeKey: PortfolioAnalysisScopeKey,
  holding: Pick<TodayHoldingDetailHolding, "account" | "ticker" | "market">,
) {
  return buildPortfolioAnalysisScopeHref("/today", selectedScopeKey, {
    holdingAccount: normalizeAccount(holding.account),
    market: normalizeMarket(holding.market),
    ticker: normalizeTicker(holding.ticker),
  });
}

export function selectTodayHoldingCandidates<
  THolding extends Pick<TodayHoldingDetailHolding, "account" | "ticker" | "market">,
>(holdings: readonly THolding[], query: TodayHoldingDetailQuery): THolding[] {
  if (!query.ticker) return [];
  return holdings.filter((holding) => matchesHoldingSelector(holding, query));
}

function matchesHoldingSelector(
  holding: Pick<TodayHoldingDetailHolding, "account" | "ticker" | "market">,
  query: TodayHoldingDetailQuery,
) {
  if (query.holdingAccount && holding.account !== query.holdingAccount) {
    return false;
  }
  if (normalizeTicker(holding.ticker) !== query.ticker) return false;
  if (query.market && normalizeMarket(holding.market) !== query.market) {
    return false;
  }
  return true;
}

function matchesExclusionForHolding(
  exclusion: DetailExclusionInput,
  holding: DetailHoldingInput,
) {
  if (exclusion.subject === "aggregate") return true;
  if (exclusion.holdingId && exclusion.holdingId === holding.id) return true;
  if (exclusion.account && exclusion.account !== holding.account) return false;
  const exclusionTicker = normalizeTicker(exclusion.ticker);
  const holdingTicker = normalizeTicker(holding.ticker);
  if (exclusionTicker && holdingTicker && exclusionTicker === holdingTicker) {
    return true;
  }
  return Boolean(exclusion.assetName && exclusion.assetName === holding.name);
}

function sanitizeHolding(holding: DetailHoldingInput): TodayHoldingDetailHolding {
  return {
    name: holding.name,
    ticker: holding.ticker,
    account: holding.account,
    market: holding.market,
    currency: holding.currency,
    quantity: holding.quantity,
    currentPrice: holding.currentPrice,
    valueKrw: holding.valueKrw,
    priceSource: holding.priceSource,
    priceFetchedAt: holding.priceFetchedAt,
    priceAsOf: holding.priceAsOf,
    priceQuoteType: holding.priceQuoteType,
    priceStatus: holding.priceStatus,
    dailyChangeKrw: holding.dailyChangeKrw,
    dailyReturnPct: holding.dailyReturnPct,
    dailySource: holding.dailySource,
    previousCloseValueKrw: holding.previousCloseValueKrw,
    priceDailyChangeKrw: holding.priceDailyChangeKrw,
    fxDailyChangeKrw: holding.fxDailyChangeKrw,
  };
}

function sanitizeContribution(
  row: DetailContributionInput,
): TodayHoldingDetailContribution {
  return {
    previousValueKrw: row.previousValueKrw,
    changeKrw: row.changeKrw,
    returnPct: row.returnPct,
    tradeFlowKrw: row.tradeFlowKrw,
    priceChangeKrw: row.priceChangeKrw,
    fxChangeKrw: row.fxChangeKrw,
    previousPrice: row.previousPrice,
    currentPrice: row.currentPrice,
    previousFxRate: row.previousFxRate,
    currentFxRate: row.currentFxRate,
    source: row.source,
  };
}

function sanitizeExclusion(row: DetailExclusionInput): TodayHoldingDetailExclusion {
  return {
    subject: row.subject,
    reason: row.reason,
    source: row.source,
    ticker: row.ticker,
    assetName: row.assetName,
    account: row.account,
    currency: row.currency,
    valueKrw: row.valueKrw,
  };
}

function firstParam(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

function normalizeMarket(value: string | null | undefined) {
  const normalized = value?.trim().toLowerCase();
  return normalized || null;
}

function normalizeAccount(value: string | null | undefined) {
  const normalized = value?.trim();
  return normalized || null;
}
