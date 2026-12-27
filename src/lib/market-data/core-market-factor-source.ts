import {
  CORE_MARKET_FACTOR_DEFINITIONS,
  type CoreMarketFactorObservation,
} from "./core-market-factor-policy.ts";
import {
  buildFrankfurterHistoryUrl,
  parseFrankfurterV2UsdKrwHistory,
} from "./frankfurter-history.ts";

const DATE_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const FRED_GRAPH_CSV_ENDPOINT =
  "https://fred.stlouisfed.org/graph/fredgraph.csv";

export type CoreMarketFactorSourceResult = Readonly<{
  providerCallCount: number;
  failures: ReadonlyMap<string, string>;
  series: ReadonlyMap<string, readonly CoreMarketFactorObservation[]>;
}>;

export function buildFredSeriesCsvUrl(
  seriesId: "DGS10" | "T10Y2Y",
  fromDate: string,
  toDate: string,
) {
  assertDateRange(fromDate, toDate);
  const url = new URL(FRED_GRAPH_CSV_ENDPOINT);
  url.searchParams.set("id", seriesId);
  url.searchParams.set("cosd", fromDate);
  url.searchParams.set("coed", toDate);
  return url.toString();
}

export function parseFredSeriesCsv(
  csv: string,
  seriesId: "DGS10" | "T10Y2Y",
) {
  const lines = csv.split(/\r?\n/);
  if (lines[0]?.trim() !== `observation_date,${seriesId}`) {
    throw new Error(`Unexpected FRED ${seriesId} CSV header`);
  }

  const rows: CoreMarketFactorObservation[] = [];
  const seen = new Set<string>();
  for (const [offset, line] of lines.slice(1).entries()) {
    if (!line.trim()) continue;
    const [date, rawValue, ...extra] = line.split(",");
    if (extra.length > 0 || !isDateKey(date)) {
      throw new Error(`Invalid FRED ${seriesId} row ${offset + 2}`);
    }
    if (rawValue === "." || rawValue === "") continue;
    const value = Number(rawValue);
    if (!/^[+-]?\d+(?:\.\d+)?$/.test(rawValue) || !Number.isFinite(value) || seen.has(date)) {
      throw new Error(`Invalid FRED ${seriesId} value ${offset + 2}`);
    }
    seen.add(date);
    rows.push(Object.freeze({ date, value }));
  }
  return Object.freeze(
    rows.sort((left, right) => left.date.localeCompare(right.date)),
  );
}

export function coreSourceUrls(fromDate: string, toDate: string) {
  assertDateRange(fromDate, toDate);
  return CORE_MARKET_FACTOR_DEFINITIONS.map(({ factorKey, sourceSeriesId }) => ({
    factorKey, sourceSeriesId,
    url: sourceSeriesId === "FRANKFURTER_USD_KRW"
      ? buildFrankfurterHistoryUrl(fromDate, toDate)
      : buildFredSeriesCsvUrl(sourceSeriesId, fromDate, toDate),
  }));
}

export async function readFactorBody(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) throw Error("empty_body");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0, body = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return body + decoder.decode();
      bytes += value.byteLength;
      if (bytes > 150000) throw Error("too_large");
      body += decoder.decode(value, { stream: true });
    }
  } finally { await reader.cancel().catch(() => undefined); }
}

export async function fetchCoreMarketFactorSources({
  fetchImpl = fetch, fromDate, toDate, keys,
}: {
  fetchImpl?: typeof fetch;
  fromDate: string;
  toDate: string;
  keys?: readonly string[];
}): Promise<CoreMarketFactorSourceResult> {
  const sources = coreSourceUrls(fromDate, toDate).filter(s => !keys || keys.includes(s.factorKey));
  const failures = new Map<string, string>();
  const series = new Map<string, readonly CoreMarketFactorObservation[]>();
  await Promise.all(sources.map(async ({ factorKey, sourceSeriesId, url }) => {
    const signal = AbortSignal.timeout(20_000);
    let stage = "network";
    try {
      const response = await fetchImpl(url, { cache: "no-store", redirect: "error", signal });
      if (!response.ok) {
        failures.set(factorKey, "http_" + response.status);
        return;
      }
      const body = await readFactorBody(response);
      stage = "invalid_payload";
      const rows = sourceSeriesId === "FRANKFURTER_USD_KRW"
        ? parseFrankfurterV2UsdKrwHistory(JSON.parse(body)).map(row => ({ date: row.rateDate, value: Number(row.usdKrw) }))
        : parseFredSeriesCsv(body, sourceSeriesId);
      if (!rows.length || rows.some(row => row.date < fromDate || row.date > toDate)) {
        failures.set(factorKey, rows.length ? "out_of_range" : "empty");
        return;
      }
      series.set(factorKey, rows);
    } catch (error) {
      failures.set(factorKey, signal.aborted || (error instanceof Error && error.name === "TimeoutError") ? "timeout" : stage);
    }
  }));
  return { providerCallCount: sources.length, series, failures };
}

function assertDateRange(fromDate: string, toDate: string) {
  if (!isDateKey(fromDate) || !isDateKey(toDate) || fromDate > toDate) {
    throw new Error("Core factor dates must be an ordered YYYY-MM-DD range");
  }
}

function isDateKey(value: string) {
  if (!DATE_KEY_PATTERN.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return (
    Number.isFinite(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}
