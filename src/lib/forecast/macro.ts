import {
  isDateKey,
  MACRO_CATALOG,
  MacroIssue,
  observation,
  parseValue,
  shiftDay,
  sortedUnique,
  type MacroCollection,
  type MacroObservation,
  type MacroSeries,
} from "./macro-catalog.ts";
import { bokRates, decisions } from "./macro-decisions.ts";
import { get } from "node:https";

export { MACRO_CATALOG, type MacroCollection, type MacroObservation, type MacroSeries };

type Options = {
  key: string;
  fromDate: string;
  toDate: string;
  asOfDate?: string;
  fetchImpl?: typeof fetch;
  ecosApiKey?: string;
  signal?: AbortSignal;
  recovery?: boolean;
  reserveCall?: () => boolean;
  publicPages?: Map<string, string>;
};

const TARGET_PAIR = "DFEDTARL,DFEDTARU";

// ECOS requires its credential in the path. Do not pass this URL to
// Next's instrumented fetch, and never follow redirects or expose raw errors.
function readDirect(url: string, signal: AbortSignal, service: "fred" | "ecos") {
  return new Promise<string>((resolve, reject) => {
    const uri = new URL(url);
    const hostname = service === "fred" ? "fred.stlouisfed.org" : "ecos.bok.or.kr";
    if (
      uri.origin !== "https://" + hostname ||
      uri.username ||
      uri.password ||
      (service === "fred"
        ? uri.pathname !== "/graph/fredgraph.csv"
        : !uri.pathname.startsWith("/api/StatisticSearch/") || uri.search)
    )
      return reject(new MacroIssue("provider_unavailable"));
    const fail = () => reject(new MacroIssue(signal.aborted ? abortReason(signal) : "provider_unavailable"));
    get(
      { hostname, path: uri.pathname + uri.search, signal, ...(service === "fred" ? { family: 4 } : {}) },
      (response) => {
        response.once("error", fail);
        if (response.statusCode !== 200) {
          response.destroy();
          return reject(new MacroIssue("provider_http_" + response.statusCode));
        }
        const chunks: Buffer[] = [];
        let bytes = 0;
        response.on("data", (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > 2_000_000) {
            response.destroy();
            fail();
            return;
          }
          chunks.push(chunk);
        });
        response.once("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
      },
    ).once("error", fail);
  });
}

function abortReason(signal: AbortSignal) {
  return signal.reason?.name === "TimeoutError" ? "provider_timeout" : "provider_aborted";
}

function parseFred(csv: string, id: string, unit: string, issues: string[]) {
  const [header, ...lines] = csv.trim().split(/\r?\n/);
  if (header !== "observation_date," + id) throw new MacroIssue("provider_schema");
  const pair = id === TARGET_PAIR;
  const rows: MacroObservation[] = [];
  const seen = new Set<string>();
  for (const line of lines) {
    const [date, ...cells] = line.split(",");
    if (!isDateKey(date) || cells.length !== (pair ? 2 : 1)) throw new MacroIssue("provider_schema");
    if (seen.has(date)) throw new MacroIssue("duplicate_date");
    seen.add(date);
    if (cells.some((cell) => cell === "." || cell === "")) {
      if (pair) issues.push("target_pair_missing:" + date);
      continue;
    }
    const value = parseValue(cells[0], unit);
    if (!pair) {
      rows.push(observation(date, value));
      continue;
    }
    const upper = parseValue(cells[1], unit);
    if (value > upper) throw new MacroIssue("target_range_inverted");
    rows.push(observation(date, (value + upper) / 2, { lower: value, upper }));
  }
  return rows;
}

function ecosRequest(series: MacroSeries, key: string | undefined, from: string, to: string) {
  if (!key) throw new MacroIssue("missing_ecos_key");
  if (!/^[A-Za-z0-9]+$/.test(key)) throw new MacroIssue("invalid_ecos_key");
  const [table, ...codes] = series.sourceSeriesId.split("/");
  const cycle = series.frequency === "monthly" ? "M" : "D";
  const time = (date: string) => date.replaceAll("-", "").slice(0, cycle === "M" ? 6 : 8);
  // One exact dimension tuple, one page. Reject truncation even if HTTP succeeded.
  return [
    "https://ecos.bok.or.kr/api/StatisticSearch",
    key,
    "json/kr/1/1000",
    table,
    cycle,
    time(from),
    time(to),
    ...codes,
  ].join("/");
}

function parseEcos(text: string, series: MacroSeries) {
  const payload = JSON.parse(text);
  if (payload?.RESULT?.CODE === "INFO-200") return [];
  if (payload?.RESULT) throw new MacroIssue("ecos_provider_error");
  const rows = payload?.StatisticSearch?.row;
  if (!Array.isArray(rows)) throw new MacroIssue("provider_schema");
  if (payload.StatisticSearch.list_total_count !== rows.length) throw new MacroIssue("provider_truncated");
  const [table, first, second] = series.sourceSeriesId.split("/");
  const monthly = series.frequency === "monthly";
  return rows.map((row) => {
    if (
      row?.STAT_CODE !== table ||
      row.ITEM_CODE1 !== first ||
      row.ITEM_CODE2 !== (second ?? null) ||
      row.ITEM_CODE3 != null ||
      row.ITEM_CODE4 != null ||
      row.UNIT_NAME !== (monthly ? "2020=100" : "연%") ||
      typeof row.TIME !== "string" ||
      !(monthly ? /^\d{6}$/ : /^\d{8}$/).test(row.TIME)
    ) {
      throw new MacroIssue("provider_schema");
    }
    const date = [row.TIME.slice(0, 4), row.TIME.slice(4, 6), monthly ? "01" : row.TIME.slice(6)].join("-");
    return observation(date, parseValue(row.DATA_VALUE, series.unit));
  });
}

function coverage(series: MacroSeries, rows: MacroObservation[], from: string, to: string, issues: string[]) {
  if (!rows.length) {
    if (series.frequency !== "event") issues.push("empty");
    return;
  }
  if (series.frequency === "event") return;
  const latest = rows[rows.length - 1].date;
  if (shiftDay(latest, series.maxLagDays) < to) issues.push("stale");
  if (series.frequency === "monthly") {
    const months = new Set(rows.map((row) => row.date));
    const cursor = new Date(from.slice(0, 7) + "-01");
    while (cursor.toISOString().slice(0, 10) < latest) {
      const date = cursor.toISOString().slice(0, 10);
      if (date >= from && !months.has(date)) {
        // BLS did not publish these October 2025 survey estimates. Keep the
        // gap visible without continually scheduling a historical repair.
        const unpublished =
          date === "2025-10-01" && ["us_cpi", "us_core_cpi", "us_unemployment"].includes(series.key);
        issues.push((unpublished ? "source_unpublished:" : "missing_month:") + date);
      }
      cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    }
  } else {
    // Only the target range and the effective BOK rate include weekends.
    // For markets, flag long holes for investigation, never synthesize closes.
    const calendar = series.sourceSeriesId.startsWith("DFEDTAR") || series.key === "kr_base_rate";
    let previous = shiftDay(from, -1);
    for (const { date } of rows) {
      if (date > shiftDay(previous, calendar ? 1 : 10)) issues.push("daily_gap:" + shiftDay(previous, 1));
      previous = date;
    }
  }
}

/** Read one bounded window. Provider failures never contain the request URL
 * (ECOS keys are embedded in its path). Receipt time belongs to the writer. */
export async function collectMacroSeries({
  key,
  fromDate,
  toDate,
  asOfDate = new Date().toISOString().slice(0, 10),
  fetchImpl,
  ecosApiKey,
  signal,
  publicPages,
  recovery,
  reserveCall,
}: Options): Promise<MacroCollection> {
  const series = MACRO_CATALOG.find((s) => s.key === key);
  const result: MacroCollection = { observations: [], issues: [], providerCallCount: 0 };
  const { issues } = result;
  if (
    !series ||
    ![fromDate, toDate, asOfDate].every(isDateKey) ||
    fromDate > toDate ||
    toDate >= shiftDay(fromDate, series.maxSpanDays)
  ) {
    issues.push(series ? "invalid_window" : "unknown_series");
    return result;
  }
  const from = fromDate < series.fromDate ? series.fromDate : fromDate;
  const to = series.frequency !== "event" && toDate > asOfDate ? asOfDate : toDate;
  if (from > to) {
    issues.push("outside_coverage");
    return result;
  }
  const read = async (url: string) => {
    const fredCsv = url.startsWith("https://fred.stlouisfed.org/graph/fredgraph.csv?");
    const timeout = AbortSignal.timeout(recovery && fredCsv ? 20000 : 12000);
    const abort = signal ? AbortSignal.any([signal, timeout]) : timeout;
    if (abort.aborted) throw new MacroIssue(abortReason(abort));
    const shared = series.source !== "ECOS" && publicPages;
    if (shared && shared.has(url)) return shared.get(url)!;
    if (reserveCall && !reserveCall()) throw new MacroIssue("provider_deferred");
    result.providerCallCount++;
    try {
      if (series.source === "ECOS" && !fetchImpl) return await readDirect(url, abort, "ecos");
      // Try a separate IPv4 HTTPS connection on the delayed pass. Same host,
      // series, date bounds and CSV validator as the scheduled fetch.
      if (recovery && fredCsv && !fetchImpl) return await readDirect(url, abort, "fred");
      const response = await (fetchImpl ?? fetch)(url, {
        cache: "no-store",
        redirect: "error",
        signal: abort,
      });
      if (!response.ok) throw new MacroIssue("provider_http_" + response.status);
      const text = await response.text();
      if (shared && shared.size < 20 && text.length < 800000) shared.set(url, text);
      return text;
    } catch (error) {
      if (error instanceof MacroIssue) throw error;
      throw new MacroIssue(abort.aborted ? abortReason(abort) : "provider_unavailable");
    }
  };
  const fred = async (id: string, start: string, end: string) => {
    // FRED needs one start AND end per component, otherwise the second
    // component may expand to its entire history.
    const range = (d: string) => (id === TARGET_PAIR ? d + "," + d : d);
    const csv = await read(
      `https://fred.stlouisfed.org/graph/fredgraph.csv?id=${id}&cosd=${range(start)}&coed=${range(end)}`,
    );
    return parseFred(csv, id, series.unit, issues);
  };

  try {
    let rows: MacroObservation[];
    if (series.frequency === "event") {
      rows = await decisions({
        read,
        isFed: series.source === "Fed+FRED",
        from,
        to,
        asOf: asOfDate,
        issues,
        fedRates: (start, end) => fred(TARGET_PAIR, start, end),
      });
    } else if (series.source === "ECOS") {
      rows = parseEcos(await read(ecosRequest(series, ecosApiKey, from, to)), series);
    } else if (series.source === "BOK") {
      rows = await bokRates(read, from, to);
    } else {
      rows = await fred(series.sourceSeriesId, from, to);
    }
    if (
      rows.some(
        (row) =>
          (series.frequency === "monthly" && !row.date.endsWith("-01")) ||
          (series.key === "us_unemployment" && (row.value == null || row.value < 0)),
      )
    ) {
      throw new MacroIssue("invalid_observation");
    }
    result.observations = sortedUnique(rows.filter(({ date }) => from <= date && date <= to));
    coverage(series, result.observations, from, to, issues);
  } catch (error) {
    issues.push(error instanceof MacroIssue ? error.message : "provider_schema");
  }
  return result;
}
