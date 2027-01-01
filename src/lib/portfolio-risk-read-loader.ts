import { isBetaRiskCount } from "./beta-risk-window.ts";
import { riskSeries, riskAtWindow, type RiskSeries } from "./cairn-v2/risk-series.ts";
import { normalizeCurrencyCode, normalizeTicker, uniqueStrings } from "./portfolio-math.ts";
import { shiftRiskDate } from "./portfolio-risk-calendar.ts";
import {
  composePortfolioRiskReadModel,
  preparePortfolioRiskRead,
  PORTFOLIO_RISK_READ_POLICY,
} from "./portfolio-risk-read-model.ts";
import type {
  PortfolioRiskAccount,
  PortfolioRiskReadRepository,
  PortfolioRiskWindow,
} from "./portfolio-risk-read-model-types.ts";
import { resolveSnapshotCycle } from "./snapshots/market-calendar.ts";

const TRACKED_ACCOUNTS = ["brokerage", "isa", "irp"] as const;
const SUPPORTED_WINDOWS = [30, 90, 252] as const;

export type PortfolioRiskReadOptions = {
  account?: string | string[] | null;
  window?: string | string[] | number | null;
  now?: Date;
};

export type PreselectedPortfolioRiskReadOptions = Omit<
  PortfolioRiskReadOptions,
  "account"
> & { onSeries?: (series: RiskSeries) => void };

export async function loadPortfolioRiskReadModel(
  repository: PortfolioRiskReadRepository,
  options: PortfolioRiskReadOptions = {},
) {
  const selection = {
    account: normalizePortfolioRiskAccount(options.account),
    window: normalizePortfolioRiskWindow(options.window),
  };
  return loadPortfolioRiskReadModelWithSelection({
    assetSelection: "legacy_account_filter",
    repository,
    selection,
    now: options.now,
  });
}

export async function loadPreselectedPortfolioRiskReadModel(
  repository: PortfolioRiskReadRepository,
  options: PreselectedPortfolioRiskReadOptions = {},
) {
  return loadPortfolioRiskReadModelWithSelection({
    assetSelection: "preselected",
    onSeries: options.onSeries,
    repository,
    selection: {
      account: "all",
      window: isBetaRiskCount(options.window) ? options.window : normalizePortfolioRiskWindow(options.window),
    },
    now: options.now,
  });
}

async function loadPortfolioRiskReadModelWithSelection({
  assetSelection,
  repository,
  selection,
  now,
  onSeries,
}: {
  assetSelection: "legacy_account_filter" | "preselected";
  repository: PortfolioRiskReadRepository;
  selection: {
    account: PortfolioRiskAccount;
    window: PortfolioRiskWindow;
  };
  now?: Date;
  onSeries?: (series: RiskSeries) => void;
}) {
  const serviceCycleDate = resolveSnapshotCycle(now ?? new Date()).snapshotDate;
  const sourceDateTo = shiftRiskDate(serviceCycleDate, -1);
  const priceSourceDateFrom = shiftRiskDate(
    sourceDateTo,
    -(selection.window * 2 + 45),
  );
  const fxSourceDateFrom = shiftRiskDate(
    priceSourceDateFrom,
    -PORTFOLIO_RISK_READ_POLICY.maxFxCarryDays,
  );
  const assetRows = await repository.loadAssets(selection.account);
  const tickers = uniqueStrings([
    ...assetRows
      .map((row) => normalizeTicker(row.ticker))
      .filter((ticker): ticker is string => Boolean(ticker)),
  ]);
  const requiresFx =
    assetRows.some(
      (row) => normalizeCurrencyCode(row.currency) === "USD",
    );

  const historyFrom = onSeries ? shiftRiskDate(sourceDateTo, -(252 * 2 + 45)) : priceSourceDateFrom;
  const fxHistoryFrom = shiftRiskDate(historyFrom, -PORTFOLIO_RISK_READ_POLICY.maxFxCarryDays);
  const priceRowsPromise =
    tickers.length > 0
      ? onSeries && repository.loadWindowPrices
        ? repository.loadWindowPrices({ tickers, sourceDateFrom: historyFrom, sourceDateTo }, priceSourceDateFrom)
        : repository.loadPrices({ tickers, sourceDateFrom: historyFrom, sourceDateTo }).then(rows => ({ rows, stable: true }))
      : Promise.resolve({ rows: [], stable: true });
  const fxRowsPromise = requiresFx
    ? repository.loadFxRates({
        sourceDateFrom: fxHistoryFrom,
        sourceDateTo,
      })
    : Promise.resolve([]);
  const [{rows: priceRows, stable}, fxRows] = await Promise.all([
    priceRowsPromise,
    fxRowsPromise,
  ]);

  if (onSeries && stable) {
    const series = riskSeries(preparePortfolioRiskRead({
      assetSelection, selection: { ...selection, window: 252 },
      queryRange: { serviceCycleDate, sourceDateTo, priceSourceDateFrom: historyFrom, fxSourceDateFrom: fxHistoryFrom },
      assetRows, priceRows, fxRows,
    }));
    if (series) {
      const model = riskAtWindow(series, selection.window);
      if (model) {
        onSeries(series);
        return model;
      }
    }
  }
  return composePortfolioRiskReadModel({
    assetSelection,
    selection,
    queryRange: {
      serviceCycleDate,
      priceSourceDateFrom,
      fxSourceDateFrom,
      sourceDateTo,
    },
    assetRows,
    priceRows: onSeries ? priceRows.filter(row => row.priceDate >= priceSourceDateFrom) : priceRows,
    fxRows: onSeries ? fxRows.filter(row => row.rateDate >= fxSourceDateFrom) : fxRows,
  });
}

export function normalizePortfolioRiskAccount(
  value: string | string[] | null | undefined,
): PortfolioRiskAccount {
  const raw = Array.isArray(value) ? value[0] : value;
  const normalized = raw?.trim().toLowerCase();
  return normalized === "all" ||
    TRACKED_ACCOUNTS.includes(normalized as (typeof TRACKED_ACCOUNTS)[number])
    ? (normalized as PortfolioRiskAccount)
    : "brokerage";
}

export function normalizePortfolioRiskWindow(
  value: string | string[] | number | null | undefined,
): (typeof SUPPORTED_WINDOWS)[number] {
  const raw = Array.isArray(value) ? value[0] : value;
  const parsed = typeof raw === "number" ? raw : Number(raw);
  return SUPPORTED_WINDOWS.find((window) => window === parsed) ?? 90;
}
