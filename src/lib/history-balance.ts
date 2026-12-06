import { commonHistoryValuationDate, historySnapshotDisplayDate } from "./history-snapshot-date.ts";

export const HISTORY_ACCOUNTS = ["all", "brokerage", "isa", "irp"] as const;
export const HISTORY_LANES = ["all", "portfolio", "balance", "events"] as const;

const REQUIRED_PORTFOLIO_AGGREGATE_ACCOUNTS = [
  "brokerage",
  "isa",
  "irp",
] as const;

export type HistoryAccount = (typeof HISTORY_ACCOUNTS)[number];
export type HistoryLane = (typeof HISTORY_LANES)[number];

export type BalanceHistoryValueRow = {
  balanceDate: string;
  cash: string | null;
  brokerage: string | null;
  isa: string | null;
  irp: string | null;
};

export type PortfolioHistoryRawRow = {
  snapshotDate: string;
  valuationDate?: string | null;
  account: string;
  source: string;
  rowKind?: "stored" | "derived" | "partial";
  derivedFromAccounts?: readonly string[];
  valuationCoverage?: "complete" | "partial";
  valuationAccounts?: readonly string[];
  cashValue: string | null;
  investedAmount: string | null;
  totalCost: string | null;
  totalMarketValue: string | null;
  totalPnl: string | null;
  totalReturnPct: string | null;
  avgCorrelation?: string | null;
  enb?: string | null;
  portfolioVolatility?: string | null;
  regimeLabel?: string | null;
  regimeScore?: string | null;
};

export type PortfolioHistoryDisplayRow = {
  snapshotDate: string;
  valuationDate?: string | null;
  account: string;
  source: string;
  rowKind: "stored" | "derived" | "partial";
  derivedFromAccounts: string[];
  valuationCoverage?: "complete" | "partial";
  valuationAccounts?: string[];
  cashValue: number | null;
  investedAmount: number | null;
  totalCost: number | null;
  totalMarketValue: number | null;
  totalPnl: number | null;
  totalReturnPct: number | null;
  avgCorrelation?: number | null;
  enb?: number | null;
  portfolioVolatility?: number | null;
  regimeLabel?: string | null;
  regimeScore?: number | null;
};

export function normalizeHistoryAccount(
  value: string | string[] | null | undefined,
): HistoryAccount {
  const input = firstParam(value)?.toLowerCase() ?? null;
  if (isHistoryAccount(input)) return input;
  return "all";
}

export function normalizeHistoryLane(
  value: string | string[] | null | undefined,
): HistoryLane {
  const input = firstParam(value)?.toLowerCase() ?? null;
  if (isHistoryLane(input)) return input;
  return "all";
}

export function historyBalanceValueForAccount(
  row: BalanceHistoryValueRow,
  account: HistoryAccount,
) {
  if (account === "brokerage") return numberOrNull(row.brokerage);
  if (account === "isa") return numberOrNull(row.isa);
  if (account === "irp") return numberOrNull(row.irp);

  const values = [row.cash, row.brokerage, row.isa, row.irp]
    .map(numberOrNull)
    .filter((value): value is number => value !== null);

  if (values.length === 0) return null;
  return values.reduce((sum, value) => sum + value, 0);
}

export function buildPortfolioHistoryDisplayRows({
  expectedAccounts = REQUIRED_PORTFOLIO_AGGREGATE_ACCOUNTS,
  rows,
  account,
}: {
  rows: PortfolioHistoryRawRow[];
  account: string;
  expectedAccounts?: readonly string[];
}): PortfolioHistoryDisplayRow[] {
  if (account !== "all") {
    return rows
      .filter((row) => row.account === account)
      .map((row) => storedPortfolioRow(row, account))
      .sort(comparePortfolioDisplayRows);
  }

  const rowsByDateSource = new Map<string, PortfolioHistoryRawRow[]>();

  for (const row of rows) {
    const key = `${row.snapshotDate}|${row.source}`;
    const group = rowsByDateSource.get(key);
    if (group) {
      group.push(row);
    } else {
      rowsByDateSource.set(key, [row]);
    }
  }

  return [...rowsByDateSource.values()]
    .map((groupRows) => {
      const storedAll = groupRows.find((row) => row.account === "all");
      if (storedAll) return storedPortfolioRow(storedAll, "all");
      return derivedAllPortfolioRow(groupRows, expectedAccounts);
    })
    .filter((row): row is PortfolioHistoryDisplayRow => row !== null)
    .sort(comparePortfolioDisplayRows);
}

function storedPortfolioRow(
  row: PortfolioHistoryRawRow,
  account: string,
): PortfolioHistoryDisplayRow {
  return {
    snapshotDate: row.snapshotDate,
    valuationDate: historySnapshotDisplayDate(row),
    account,
    source: row.source,
    rowKind: row.rowKind ?? "stored",
    derivedFromAccounts: [...(row.derivedFromAccounts ?? [])],
    ...(row.valuationCoverage && { valuationCoverage: row.valuationCoverage }),
    ...(row.valuationAccounts && { valuationAccounts: [...row.valuationAccounts] }),
    cashValue: numberOrNull(row.cashValue),
    investedAmount: numberOrNull(row.investedAmount),
    totalCost: numberOrNull(row.totalCost),
    totalMarketValue: numberOrNull(row.totalMarketValue),
    totalPnl: numberOrNull(row.totalPnl),
    totalReturnPct: numberOrNull(row.totalReturnPct),
    ...storedRiskEvidence(row),
  };
}

function storedRiskEvidence(
  row: PortfolioHistoryRawRow,
): Pick<
  PortfolioHistoryDisplayRow,
  | "avgCorrelation"
  | "enb"
  | "portfolioVolatility"
  | "regimeLabel"
  | "regimeScore"
> | Record<string, never> {
  const avgCorrelation = numberOrNull(row.avgCorrelation ?? null);
  const enb = numberOrNull(row.enb ?? null);
  const portfolioVolatility = numberOrNull(row.portfolioVolatility ?? null);
  const regimeLabel = row.regimeLabel?.trim() || null;
  const regimeScore = numberOrNull(row.regimeScore ?? null);

  if (
    avgCorrelation === null &&
    enb === null &&
    portfolioVolatility === null &&
    regimeLabel === null &&
    regimeScore === null
  ) {
    return {};
  }

  return {
    avgCorrelation,
    enb,
    portfolioVolatility,
    regimeLabel,
    regimeScore,
  };
}

function derivedAllPortfolioRow(
  rows: PortfolioHistoryRawRow[],
  expectedAccounts: readonly string[],
): PortfolioHistoryDisplayRow | null {
  const rowsByAccount = new Map<string, PortfolioHistoryRawRow>();

  for (const row of rows) {
    if (expectedAccounts.includes(row.account)) {
      rowsByAccount.set(row.account, row);
    }
  }

  const availableAccounts = expectedAccounts.filter(
    (account) => rowsByAccount.has(account),
  );
  const availableRows = availableAccounts.map(
    (account) => rowsByAccount.get(account)!,
  );
  if (availableRows.length === 0) return null;

  const representative = availableRows[0];
  const totalMarketValue = sumNullable(
    availableRows,
    (row) => row.totalMarketValue,
  );
  const totalCost = sumComplete(availableRows, (row) => numberOrNull(row.totalCost));
  const totalPnl = sumComplete(availableRows, (row) => numberOrNull(row.totalPnl));
  const valuationAccounts = availableRows.filter(row => numberOrNull(row.totalMarketValue) !== null).map(row => row.account);

  return {
    snapshotDate: representative.snapshotDate,
    valuationDate: commonHistoryValuationDate(availableRows),
    account: "all",
    source: representative.source,
    rowKind:
      availableRows.length === expectedAccounts.length && totalCost !== null && totalPnl !== null
        ? "derived"
        : "partial",
    derivedFromAccounts: [...availableAccounts],
    valuationCoverage: valuationAccounts.length === expectedAccounts.length ? "complete" : "partial",
    valuationAccounts,
    cashValue: sumNullable(availableRows, (row) => row.cashValue),
    investedAmount: sumNullable(availableRows, (row) => row.investedAmount),
    totalCost,
    totalMarketValue,
    totalPnl,
    totalReturnPct:
      totalCost !== null && totalCost !== 0 && totalPnl !== null
        ? (totalPnl / totalCost) * 100
        : null,
  };
}

function sumNullable<T>(rows: T[], selector: (row: T) => string | null) {
  const values = rows
    .map((row) => numberOrNull(selector(row)))
    .filter((value): value is number => value !== null);

  if (values.length === 0) return null;
  return values.reduce((sum, value) => sum + value, 0);
}

function comparePortfolioDisplayRows(
  left: PortfolioHistoryDisplayRow,
  right: PortfolioHistoryDisplayRow,
) {
  const dateCompare = right.snapshotDate.localeCompare(left.snapshotDate);
  if (dateCompare !== 0) return dateCompare;
  const sourceCompare = left.source.localeCompare(right.source);
  if (sourceCompare !== 0) return sourceCompare;
  return left.rowKind.localeCompare(right.rowKind);
}

function numberOrNull(value: string | number | null) {
  if (value === null || value === "") return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

function firstParam(value: string | string[] | null | undefined) {
  if (Array.isArray(value)) return value[0]?.trim() || null;
  return value?.trim() || null;
}

function isHistoryAccount(value: string | null): value is HistoryAccount {
  return HISTORY_ACCOUNTS.includes(value as HistoryAccount);
}

function isHistoryLane(value: string | null): value is HistoryLane {
  return HISTORY_LANES.includes(value as HistoryLane);
}
import { sumComplete } from "./portfolio-math.ts";
