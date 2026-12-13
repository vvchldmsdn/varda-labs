import { buildPrivateOwnerRawHistory } from "../shared-domain/simulation-private-owner-raw-history.ts";
import {
  simulationExpectedServiceDates,
  SIMULATION_MARKET_CALENDAR,
} from "../shared-domain/simulation-market-calendar.ts";
import { shiftRiskDate } from "../shared-domain/portfolio-risk-calendar.ts";
import {
  buildForecastSnapshot,
  buildStateSnapshot,
  FORECAST_HORIZONS,
  FORECAST_POLICY,
  scoreForecast,
  type ForecastHorizon,
  type ForecastSnapshot,
} from "./engine.ts";
import { freezePortfolioTrials, scorePortfolioTrials } from "./scenario-validation.ts";
import { assessStates } from "./conditional.ts";
import { held, type Lease, type ResearchQuery } from "./series.ts";
import {
  STATE_POLICY,
  readStateHistory,
  stateInputs,
  type Observation,
  type StateInput,
} from "./state-input.ts";

export const BENCHMARK = "kr_us_50_v1";
export const RETRO_END = "2026-12-12";
const PAIRS_PER_HORIZON = 2;
const CANDIDATES_PER_HORIZON = PAIRS_PER_HORIZON + 3;
const basket = [
  { market: "korea", ticker: "069500", currency: "KRW", instrumentKey: "korea|KRW|069500" },
  { market: "us", ticker: "VOO", currency: "USD", instrumentKey: "us|USD|VOO" },
] as const;
const instruments = basket.map((asset) => ({
  ...asset,
  classification: "listed_instrument" as const,
  weightBps: 5000,
}));
type Raw = Parameters<typeof buildPrivateOwnerRawHistory>[0];
type Factors = Parameters<typeof buildForecastSnapshot>[0]["factorRows"];
type Window = { cutoff: string; horizon: ForecastHorizon; end?: string };
const shift = shiftRiskDate;

export function researchAxis(day: string) {
  return simulationExpectedServiceDates(["korea", "us"], "2016-01-01", day);
}

// No rolling origin may depend on a measured return or the number of missing rows.
export function historicalWindows(
  axis: readonly string[],
  h: ForecastHorizon,
  trainingSteps: number = FORECAST_POLICY.trainingSteps,
) {
  const windows: Required<Window>[] = [];
  for (let i = axis.lastIndexOf(RETRO_END); i >= h + trainingSteps; i -= h)
    windows.push({ cutoff: axis[i - h], end: axis[i], horizon: h });
  return windows;
}

export async function researchPriceSource(query: ResearchQuery) {
  const [source] = await query(
    "select to_regclass('cairn_market.simulation_prices') is not null as installed",
    [],
  );
  return source?.installed ? "cairn_market.simulation_prices" : "asset_price_snapshots";
}

// A union of bounded date ranges, not a join: overlapping windows must never
// multiply price, FX or factor observations. Only fixed column names enter SQL.
export async function readResearchBatch(
  query: ResearchQuery,
  prices: string,
  ranges: readonly { start: string; end: string }[],
  includeFactors: boolean,
) {
  if (!ranges.length || ranges.length > CANDIDATES_PER_HORIZON * FORECAST_HORIZONS.length)
    throw Error("invalid_research_ranges");
  const range = ranges.flatMap(({ start, end }) => [shift(start, -10), shift(end, -1)]);
  const within = (column: "date" | "release_date") =>
    "(" +
    ranges.map((_, i) => `${column} between $${i * 2 + 1}::date and $${i * 2 + 2}::date`).join(" or ") +
    ")";
  // Only these public instruments. No personal positions, portfolio or cash data.
  if (prices !== "cairn_market.simulation_prices" && prices !== "asset_price_snapshots")
    throw Error("invalid_price_relation");
  const [priceRows, fxRows, factors] = await Promise.all([
    query(
      `select market,ticker,currency,date::text "priceDate",close_price::text "closePrice",
      adjusted_close_price::text "adjustedClosePrice",adjusted_close_basis "adjustedCloseBasis",
      adjusted_close_provider "adjustedCloseProvider",adjusted_close_source "adjustedCloseSource",
      adjusted_close_fetched_at::text "adjustedCloseFetchedAt",source,provider_symbol "providerSymbol",
      provider_exchange "providerExchange",fetched_at::text "fetchedAt"
      from ${prices} where not is_sample and (market,currency,ticker) in (('korea','KRW','069500'),('us','USD','VOO'))
      and ${within("date")} order by date,market`,
      range,
    ),
    query(
      `select date::text "rateDate",usdkrw::text "usdKrw",lower(trim(status)) status
      from fx_rates where not is_sample and lower(trim(status))='ok' and ${within("date")} order by date`,
      range,
    ),
    includeFactors === true
      ? query(
          `select factor_key "factorKey",date::text "factorDate",release_date::text "releaseDate",
      period_end_date::text "periodEndDate",value::text,volatility_20d_pct::text "volatility20dPct",source,
      source_series_id "sourceSeriesId",observed_at "observedAt"
      from global_market_factors where not is_sample and not is_preliminary and observed_at<=now()
      and factor_key in ('usdkrw','us_10y_yield','us_10y2y_curve')
      and ${within("release_date")} order by factor_key,release_date,date`,
          range,
        )
      : [],
  ]);
  return {
    priceRows: priceRows as unknown as Raw["priceRows"],
    fxRows: fxRows as unknown as Raw["fxRows"],
    factors: factors as Factors,
  };
}

export async function loadResearchWindow(
  query: ResearchQuery,
  prices: string,
  axis: readonly string[],
  cutoff: string,
  steps: number,
  includeFactors: boolean | "macro",
) {
  const start = axis[axis.indexOf(cutoff) - steps];
  if (!start) return null;
  const rows = await readResearchBatch(query, prices, [{ start, end: cutoff }], includeFactors === true);
  return researchWindow(rows, axis, cutoff, steps, includeFactors);
}

export function researchWindow(
  rows: Awaited<ReturnType<typeof readResearchBatch>>,
  axis: readonly string[],
  cutoff: string,
  steps: number,
  includeFactors: boolean | "macro",
) {
  const start = axis[axis.indexOf(cutoff) - steps];
  if (!start) return null;
  const from = shift(start, -10);
  // Recreate the exact date predicates of a single-window query before
  // admission. Later observations and neighboring gaps cannot affect it.
  const inRange = (date: string) => date >= from && date < cutoff;
  const source: Raw = {
    instruments,
    requireAdjusted: true,
    requireExactFx: false,
    returnStepCount: steps,
    requestedEndServiceDate: cutoff,
    sourceDateFrom: from,
    priceRows: rows.priceRows.filter((row) => inRange(row.priceDate)),
    fxRows: rows.fxRows.filter((row) => inRange(row.rateDate)),
  };
  if (!source.priceRows.length || !source.fxRows.length) return null;
  const { matrix, status } = buildPrivateOwnerRawHistory(source);
  if (
    status !== "ready" ||
    matrix?.status !== "ready" ||
    matrix.requestedServiceDates[0] !== start ||
    matrix.requestedServiceDates.at(-1) !== cutoff
  )
    return null;
  // Training follows the production 90-step carry policy. A final scored
  // outcome, however, must have each USD observation on its own FX date.
  if (
    !includeFactors &&
    matrix.matrix.some((row) =>
      row.cells.some(
        (cell, i) =>
          matrix.instruments[i].currency === "USD" &&
          (cell.previous.fxCarryDays !== 0 || cell.current.fxCarryDays !== 0),
      ),
    )
  )
    return null;
  const factorRows = includeFactors === true ? rows.factors.filter((row) => inRange(row.releaseDate)) : [];
  return { matrix, factorRows };
}

export function researchArtifact(
  input: NonNullable<Awaited<ReturnType<typeof loadResearchWindow>>>,
  horizon: ForecastHorizon,
  alternateSeed: boolean,
  features?: StateInput,
) {
  if (features)
    return buildStateSnapshot({
      account: "all",
      weights: instruments,
      matrix: input.matrix,
      features,
      horizon,
      alternateSeed,
    });
  return buildForecastSnapshot({
    account: "all",
    weights: instruments,
    matrix: input.matrix,
    factorRows: input.factorRows,
    horizons: [horizon],
    alternateSeed,
  });
}

// Insert both historical seeds atomically. No second pass may fill a missing
// comparison with a newer price vintage. A live row must precede Monday KST.
async function publish(
  query: ResearchQuery,
  lease: Lease,
  window: Window,
  prices: string,
  training: NonNullable<Awaited<ReturnType<typeof loadResearchWindow>>>,
  after?: NonNullable<Awaited<ReturnType<typeof loadResearchWindow>>>,
  features?: StateInput,
) {
  const kind = after ? "retro" : "live";
  const rows = (after ? [false, true] : [false]).map((alternate) => {
    const snapshot = researchArtifact(training, window.horizon, alternate, features);
    const score = after ? scoreForecast(snapshot, after.matrix, window.horizon) : null;
    return { alternate, snapshot, score };
  });
  const manifest = {
    ...(!after &&
      features && { portfolioTrials: freezePortfolioTrials(rows[0].snapshot, training.matrix, features) }),
    policy: features
      ? {
          ...STATE_POLICY,
          pathCount: FORECAST_POLICY.pathCount,
          expectedBlockLength: FORECAST_POLICY.expectedBlockLength,
        }
      : FORECAST_POLICY,
    calendar: SIMULATION_MARKET_CALENDAR.version,
    prices,
    fx: "fx_rates",
    outcomeFx: "exact",
    factors: features ? "cairn_forecast.observations" : "global_market_factors",
    features,
    vintage: after ? "latest_revision_retrospective" : "stored_at_issue",
    trainingDates: training.matrix.requestedServiceDates,
    trainingReturns: training.matrix.matrix.map((r) => r.cells.map((c) => c.value)),
    factorRows: training.factorRows,
  };
  const saved = await query(
    `insert into cairn_forecast.runs
    (version,benchmark,kind,cutoff,horizon,alternate,manifest,snapshot,score,scored_at,outcome_end,outcome_hash)
    select $3,$4,$5,$6::date,$7::smallint,r.alternate,$8::jsonb,r.snapshot,r.score,
      case when r.score is not null then clock_timestamp() end,(r.score->>'end')::date,r.score->>'outcomeMatrixHash'
    from jsonb_to_recordset($9::jsonb) r(alternate boolean,snapshot jsonb,score jsonb)
    where ${held} and ($5='retro' or ((clock_timestamp() at time zone 'Asia/Seoul')::date=$1::date
      and extract(isodow from $1::date) in (6,7) and $6::date between $1::date-3 and $1::date))
    on conflict do nothing returning 1`,
    [
      lease.day,
      lease.id,
      rows[0].snapshot.version,
      BENCHMARK,
      kind,
      window.cutoff,
      window.horizon,
      JSON.stringify(manifest),
      JSON.stringify(rows),
    ],
  );
  return { count: saved.length, economicReason: rows[0].snapshot.economicReason };
}

export async function runStateStudy(query: ResearchQuery, lease: Lease, deadline: number, issueOnly = false) {
  const asOf = new Date().toISOString();
  const rows = await readStateHistory(query, asOf, "2015-01-01", lease.day);
  return runStudy(query, lease, deadline, rows, asOf, issueOnly);
}

export async function runStudy(
  query: ResearchQuery,
  lease: Lease,
  deadline: number,
  observations?: readonly Observation[],
  asOf?: string,
  issueOnly = false,
) {
  const policy = observations ? STATE_POLICY : FORECAST_POLICY;
  const binding = [policy.version, BENCHMARK];
  const result = {
    issued: 0,
    liveBlocked: 0,
    liveIssueCount: 0,
    scored: 0,
    retrospective: 0,
    blocked: 0,
    skippedEconomic: 0,
    waiting: 0,
    issues: [] as string[],
  };
  function issue(reason: string) {
    if (result.issues.length < 32 && !result.issues.includes(reason)) result.issues.push(reason);
  }
  const axis = researchAxis(lease.day);
  if (!axis.length) throw Error("calendar_unavailable");
  const prices = await researchPriceSource(query);
  const existing = await query(
    `select kind,cutoff::text,horizon,scored_at is null as pending
    from cairn_forecast.runs where version=$1 and benchmark=$2 and not alternate order by cutoff`,
    binding,
  );
  const key = (k: string, c: string, h: number) => k + "/" + c + "/" + h;
  const done = new Set(existing.map((r) => key(String(r.kind), String(r.cutoff), Number(r.horizon))));
  const budget = () => Date.now() + 6500 < deadline;
  const memo = new Map<string, StateInput>();
  const prepare = (cutoff: string) => {
    if (!observations) return undefined;
    if (!memo.has(cutoff)) {
      const end = axis.indexOf(cutoff);
      if (end < STATE_POLICY.trainingSteps) return null;
      memo.set(
        cutoff,
        stateInputs(observations, axis.slice(end - STATE_POLICY.trainingSteps, end + 1), asOf),
      );
    }
    const features = memo.get(cutoff)!;
    const { reason } = assessStates(features.states, features.current);
    if (reason) {
      if (!features.current) for (const key of features.missing) issue("macro_missing_" + key);
      else issue(reason);
      return null;
    }
    return features;
  };
  const dayOfWeek = new Date(lease.day).getUTCDay();
  const last = axis.at(-1)!;
  function trackEconomic(reason: string | null) {
    if (reason) {
      result.skippedEconomic++;
      issue("economic_" + reason);
    }
  }
  if (dayOfWeek === 6 || dayOfWeek === 0) {
    const missing = FORECAST_HORIZONS.filter((h) => !done.has(key("live", last, h)));
    if (missing.length) {
      const features = prepare(last);
      const input =
        features === null
          ? null
          : await loadResearchWindow(
              query,
              prices,
              axis,
              last,
              policy.trainingSteps,
              observations ? "macro" : true,
            );
      for (const horizon of missing) {
        if (!budget()) {
          issue("deadline");
          break;
        }
        if (!input) {
          result.blocked++;
          if (features !== null) issue("live_input_missing_" + last);
          continue;
        }
        const saved = await publish(
          query,
          lease,
          { cutoff: last, horizon },
          prices,
          input,
          undefined,
          features ?? undefined,
        );
        if (!saved.count) issue("issue_window_closed");
        result.issued += saved.count;
        trackEconomic(saved.economicReason);
      }
    }
  }
  result.liveBlocked = result.blocked;
  result.liveIssueCount = result.issues.length;
  if (issueOnly) return result;
  // Inspect due work in a rotating batch. A permanent hole must not starve newer outcomes.
  const due = existing
    .filter((row) => row.pending && row.kind === "live")
    .filter((row) => {
      const i = axis.indexOf(String(row.cutoff));
      if (i < 0 || !axis[i + Number(row.horizon)]) {
        result.waiting++;
        return false;
      }
      return true;
    });
  const ordinal = Math.trunc(Date.parse(lease.day) / 86400000);
  for (let j = 0; j < Math.min(6, due.length); j++) {
    if (!budget()) {
      issue("deadline");
      break;
    }
    const row = due[(j + ordinal * 6) % due.length],
      h = Number(row.horizon) as ForecastHorizon;
    const cutoff = String(row.cutoff),
      end = axis[axis.indexOf(cutoff) + h];
    const outcome = await loadResearchWindow(query, prices, axis, end, h, false);
    if (!budget()) {
      issue("deadline");
      break;
    }
    if (!outcome) {
      issue("outcome_missing_" + end);
      result.blocked++;
      continue;
    }
    const [record] = await query(
      `select snapshot,manifest->'portfolioTrials' trials from cairn_forecast.runs where version=$1 and benchmark=$2 and
      kind='live' and cutoff=$3::date and horizon=$4 and not alternate and score is null`,
      [...binding, cutoff, h],
    );
    if (!record) continue;
    const snapshot = record.snapshot as ForecastSnapshot;
    if (snapshot.version !== policy.version || snapshot.cutoff !== cutoff || snapshot.seedMode !== "primary")
      throw Error("forecast_snapshot_mismatch");
    const baseScore = scoreForecast(snapshot, outcome.matrix, h);
    const score = record.trials
      ? { ...baseScore, portfolioTrials: scorePortfolioTrials(record.trials, baseScore) }
      : baseScore;
    const saved = await query(
      `update cairn_forecast.runs set score=$7::jsonb,scored_at=clock_timestamp(),
      outcome_end=$8::date,outcome_hash=$9 where ${held} and version=$3 and benchmark=$4 and kind='live'
      and cutoff=$5::date and horizon=$6 and not alternate and score is null returning 1`,
      [lease.day, lease.id, ...binding, cutoff, h, JSON.stringify(score), score.end, score.outcomeMatrixHash],
    );
    result.scored += saved.length;
  }
  if (due.length > 6) issue("outcomes_deferred");
  const recent = await query(
    `select summary->$2::text->'issues' issues from cairn_forecast.jobs
    where day<$1::date and day>=$1::date-6 order by day desc limit 6`,
    [lease.day, observations ? "macro" : "study"],
  );
  const cooling = new Set(recent.flatMap((r) => (Array.isArray(r.issues) ? r.issues : [])));
  const batches = FORECAST_HORIZONS.map((horizon) => {
    const all = historicalWindows(axis, horizon, policy.trainingSteps);
    const pending = all.filter(
      (w) =>
        !done.has(key("retro", w.cutoff, horizon)) &&
        !cooling.has("retro_training_missing_" + w.cutoff + ":" + horizon) &&
        !cooling.has("retro_outcome_missing_" + w.cutoff + ":" + horizon) &&
        !cooling.has("macro_window_" + w.cutoff + ":" + horizon),
    );
    if (pending.length <= 1) return pending;
    // Rotate on the fixed calendar, never on a shrinking queue. Try up to
    // three substitutes for gaps while keeping the two-pair publication cap.
    const offset = ordinal % all.length;
    const rotating = pending.find((w) => w !== pending[0] && w.cutoff <= all[offset].cutoff) ?? pending[1];
    return [pending[0], rotating, ...pending.slice(1).filter((w) => w !== rotating)].slice(
      0,
      CANDIDATES_PER_HORIZON,
    );
  });
  const ranges = batches.flat().map(({ cutoff, end }) => ({
    start: axis[axis.indexOf(cutoff) - policy.trainingSteps],
    end,
  }));
  let batch: Awaited<ReturnType<typeof readResearchBatch>> | undefined;
  for (const windows of batches) {
    let pairs = 0;
    for (const [index, w] of windows.entries()) {
      if (pairs >= PAIRS_PER_HORIZON) break;
      // A source missing from the whole batch cannot support a substitute.
      // Keep the two regular diagnostics without cooling unexamined origins.
      if (
        index >= PAIRS_PER_HORIZON &&
        (observations?.length === 0 || (batch && (!batch.priceRows.length || !batch.fxRows.length)))
      )
        break;
      const { horizon } = w;
      if (!budget()) {
        issue("deadline");
        break;
      }
      const features = prepare(w.cutoff);
      if (features === null) {
        result.blocked++;
        issue("macro_window_" + w.cutoff + ":" + horizon);
        continue;
      }
      batch ??= await readResearchBatch(query, prices, ranges, !observations);
      if (!budget()) {
        issue("deadline");
        break;
      }
      const input = researchWindow(
        batch,
        axis,
        w.cutoff,
        policy.trainingSteps,
        observations ? "macro" : true,
      );
      const outcome = input && researchWindow(batch, axis, w.end, horizon, false);
      if (!budget()) {
        issue("deadline");
        break;
      }
      if (!input || !outcome) {
        result.blocked++;
        issue("retro_" + (!input ? "training" : "outcome") + "_missing_" + w.cutoff + ":" + horizon);
        continue;
      }
      const saved = await publish(query, lease, w, prices, input, outcome, features);
      pairs++;
      result.retrospective += saved.count;
      trackEconomic(saved.economicReason);
    }
  }
  return result;
}
