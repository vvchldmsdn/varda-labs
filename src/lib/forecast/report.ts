import {
  FORECAST_HORIZONS,
  FORECAST_POLICY,
  summarizeForecastScores,
  type ForecastScore,
  type ForecastModel,
} from "./engine.ts";
import { MACRO_CATALOG, shiftDay } from "./macro-catalog.ts";
import type { ResearchQuery } from "./series.ts";
import { BENCHMARK, RETRO_END } from "./study.ts";
import { portfolioVersions } from "../cairn-v2/portfolio-scenarios.ts";
import { STATE_POLICY } from "./state-input.ts";

const SAMPLE = 32;
const kinds = ["live", "retro"] as const;
const models: ForecastModel[] = ["bootstrap", "mean_shrink", "filtered", "combined", "economic"];
const binding = [FORECAST_POLICY.version, BENCHMARK];
const macroBinding = [STATE_POLICY.version, BENCHMARK];
const policyModels: ForecastModel[] = ["bootstrap", "eligible", "policy_state"];

// Only current revisions count. Upcoming dates without a published decision
// are displayed separately and never advance the observed-through date.
const coverageSql = `
select k.key, st.issues, st.repair_from::text repair,
  to_char(st.checked_at at time zone 'Asia/Seoul','YYYY-MM-DD HH24:MI') checked,
  (now() at time zone 'Asia/Seoul')::date::text today, stats.*
from unnest($1::text[]) k(key)
left join cairn_forecast.series_state st on st.series=k.key
cross join lateral (
  select min(period) filter(where value is not null)::text as first,
    max(period) filter(where value is not null)::text as last,
    min(value) as min, max(value) as max, count(value)::int as count,
    min(period) filter(where value is null and period>(now() at time zone 'Asia/Seoul')::date)::text as scheduled
  from (
    select distinct on (period) period,value from cairn_forecast.observations
    where series=k.key and period>='2000-01-01' and period<=(now() at time zone 'Asia/Seoul')::date+366
    order by period,received_at desc,id desc
  ) current_periods
) stats`;

const jobsSql = `
select day::text, status, to_char(started_at at time zone 'Asia/Seoul','HH24:MI') started,
  summary#>>'{series,checked}' checked, summary#>>'{series,failed}' failed,
  summary#>>'{series,calls}' calls, summary#>>'{series,added}' added,
  summary#>>'{series,backfills}' backfills, summary#>>'{series,deferred}' deferred,
  summary#>>'{study,issued}' issued, summary#>>'{study,scored}' scored,
  summary#>>'{study,retrospective}' retrospective, summary#>>'{study,blocked}' blocked,
  summary#>>'{study,skippedEconomic}' skipped, summary#>>'{study,waiting}' waiting,
  summary#>'{study,issues}' issues,summary#>'{macro,issues}' macro_issues,
  summary#>>'{macro,issued}' macro_issued,summary#>>'{macro,scored}' macro_scored,
  summary#>>'{macro,retrospective}' macro_retro,
  summary#>>'{macro,waiting}' macro_waiting, summary#>>'{macro,blocked}' macro_blocked
from cairn_forecast.jobs order by day desc limit 7`;

const countsSql = `
select kind,horizon,max(cutoff)::text latest,
  count(*) filter(where scored_at is null)::int pending,
  count(*) filter(where scored_at is not null and outcome_end <= (now() at time zone 'Asia/Seoul')::date)::int scored
from cairn_forecast.runs where version=$1 and benchmark=$2 and not alternate
group by kind,horizon`;

// The only snapshot fields read are scalar bootstrap predictions. Do not
// transfer the encoded paths, portfolio holdings or model input manifests.
const pendingSql = `
with latest as (
  select distinct on (horizon) horizon, cutoff, snapshot,
    (max(cutoff) filter(where manifest#>>'{portfolioTrials,trials,0,version}'=$4
      and manifest#>'{portfolioTrials,trials,0}' ? 'logs') over(partition by horizon))::text adj,
    (max(cutoff) filter(where manifest#>>'{portfolioTrials,trials,1,version}'=$5
      and manifest#>'{portfolioTrials,trials,1}' ? 'logs') over(partition by horizon))::text joint
  from cairn_forecast.runs
  where version=$1 and benchmark=$2 and kind='live' and not alternate and scored_at is null
  order by horizon,cutoff desc
)
select horizon, cutoff::text, adj, joint, m->>'medianPct' median, m->>'lossProbability' loss,
  snapshot->>'effectiveCount' effective, snapshot#>>'{bindings,0,alignedObservationCount}' observed,
  snapshot->'current' current_state, snapshot->'currentDates' dates,
  band->>'lowerPct' low, band->>'upperPct' high
from latest cross join lateral jsonb_array_elements(snapshot->'models') m
cross join lateral jsonb_array_elements(m->'intervals') band
where m->>'model'=$3::text and m->>'horizon'=horizon::text and band->>'level'='80'
limit 3`;

// Limit origins per horizon and kind before retrieving score JSON. A live
// issue has only a primary seed. A retrospective comparison needs both.
const scoresSql = `
select k.kind, h.horizon, p.cutoff::text, p.score, a.score as other
from (values('live'),('retro')) k(kind) cross join (values(21),(63),(126)) h(horizon)
cross join lateral (
  select cutoff,score from cairn_forecast.runs
  where version=$1 and benchmark=$2 and kind=k.kind and horizon=h.horizon
    and not alternate and scored_at is not null
    and outcome_end <= (now() at time zone 'Asia/Seoul')::date
  order by cutoff desc limit $3
) p
left join cairn_forecast.runs a on k.kind='retro' and a.version=$1 and a.benchmark=$2
  and a.kind=k.kind and a.horizon=h.horizon and a.cutoff=p.cutoff
  and a.alternate and a.scored_at is not null`;

function number(value: unknown): number | null {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function date(value: unknown) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
}

function issues(input: unknown) {
  if (!Array.isArray(input)) return [];
  return input
    .slice(0, 16)
    .map((issue) => (typeof issue === "string" && /^[a-z0-9_:-]{1,90}$/.test(issue) ? issue : "unknown"));
}

type Row = Record<string, unknown>;

function isBound(
  input: unknown,
  row: Row,
  mode: ForecastScore["seedMode"],
  macro: boolean,
): input is ForecastScore {
  const score = input as ForecastScore | null;
  if (
    !score ||
    score.seedMode !== mode ||
    score.cutoff !== row.cutoff ||
    score.horizon !== row.horizon ||
    !date(score.end) ||
    score.end <= score.cutoff ||
    !Array.isArray(score.models) ||
    !score.models.some((m) => m.model === "bootstrap")
  )
    return false;
  if (
    macro
      ? score.version !== STATE_POLICY.version || score.models.length !== policyModels.length
      : score.version != null && score.version !== FORECAST_POLICY.version
  )
    return false;
  return (
    score.models.every((m) => (macro ? policyModels : models).includes(m.model)) &&
    new Set(score.models.map((m) => m.model)).size === score.models.length
  );
}

function compare(rows: Row[], macro = false) {
  const scores: ForecastScore[] = [];
  let excluded = 0;
  for (const row of rows) {
    const { score, other } = row;
    if (!isBound(score, row, "primary", macro)) {
      excluded++;
      continue;
    }
    if (row.kind === "retro") {
      if (
        !isBound(other, row, "alternate", macro) ||
        score.end !== other.end ||
        score.account !== other.account ||
        score.models.length !== other.models.length ||
        score.models.some((model) => !other.models.some((match) => match.model === model.model)) ||
        score.inputMatrixHash !== other.inputMatrixHash ||
        score.factorHash !== other.factorHash ||
        score.outcomeMatrixHash !== other.outcomeMatrixHash ||
        score.portfolioHash !== other.portfolioHash
      ) {
        excluded++;
        continue;
      }
      scores.push(other);
    }
    scores.push(score);
  }
  const comparisons = summarizeForecastScores(scores)
    .filter((item) => item.seedMode === "primary")
    .map(
      ({
        model,
        count,
        metrics,
        bootstrap,
        delta,
        blocks,
        lossBins,
        nonOverlappingCount,
        nonOverlapping,
        seedSensitivity,
        unavailableCount,
      }) => ({
        model,
        count,
        metrics,
        bootstrap,
        delta,
        blocks,
        lossBins,
        nonOverlappingCount,
        disjointDelta: nonOverlapping.delta,
        seedSensitivity,
        unavailableCount,
      }),
    );
  const common = scores.filter(
    (s) => s.seedMode === "primary" && s.models.length === (macro ? policyModels : models).length,
  );
  const commonMetrics = common.length
    ? summarizeForecastScores(common).map((s) => ({
        model: s.model,
        crps: s.metrics.logCRPS,
        brier: s.metrics.lossBrier,
      }))
    : [];
  const paired = macro
    ? summarizeForecastScores(scores, "eligible").find(
        (s) => s.model === "policy_state" && s.seedMode === "primary",
      )
    : null;
  const matched = paired
    ? {
        delta: paired.delta,
        blocks: paired.blocks,
        seed: paired.seedSensitivity,
        nonOverlapping: paired.nonOverlappingCount,
      }
    : null;
  return { excluded, comparisons, commonCount: common.length, commonMetrics, matched };
}

/** Server callers supply a verified admin-only database port. No provider,
 * account, session, URL parameter or database handle is captured here. */
export async function loadReport(query: ResearchQuery) {
  const [coverage, jobs, counts, pending, scored, macroCounts, macroPending, macroScored] = await Promise.all(
    [
      query(coverageSql, [MACRO_CATALOG.map((item) => item.key)]),
      query(jobsSql, []),
      query(countsSql, binding),
      query(pendingSql, [...binding, "bootstrap", null, null]),
      query(scoresSql, [...binding, SAMPLE]),
      query(countsSql, macroBinding),
      query(pendingSql, [
        ...macroBinding,
        "policy_state",
        portfolioVersions.adjusted,
        portfolioVersions.policy,
      ]),
      query(scoresSql, [...macroBinding, SAMPLE]),
    ],
  );
  return {
    sample: SAMPLE,
    version: FORECAST_POLICY.version,
    trainingSteps: FORECAST_POLICY.trainingSteps,
    pathCount: FORECAST_POLICY.pathCount,
    retroEnd: RETRO_END,
    series: MACRO_CATALOG.map(({ key, name, source, frequency, unit, maxLagDays }) => {
      const row = coverage.find((item) => item.key === key);
      const last = date(row?.last);
      const today = date(row?.today);
      return {
        key,
        name,
        source,
        frequency,
        unit,
        first: date(row?.first),
        last,
        min: number(row?.min),
        max: number(row?.max),
        count: number(row?.count) ?? 0,
        scheduled: date(row?.scheduled),
        checked: typeof row?.checked === "string" ? row.checked : null,
        issues: issues(row?.issues),
        repair: date(row?.repair),
        stale: Boolean(last && today && frequency !== "event" && shiftDay(last, maxLagDays) < today),
      };
    }),
    jobs: jobs.map((job) => ({
      day: date(job.day),
      status: String(job.status),
      started: String(job.started),
      issued: number(job.issued),
      scored: number(job.scored),
      retrospective: number(job.retrospective),
      blocked: number(job.blocked),
      skippedEconomic: number(job.skipped),
      waiting: number(job.waiting),
      checked: number(job.checked),
      failed: number(job.failed),
      calls: number(job.calls),
      added: number(job.added),
      backfills: number(job.backfills),
      deferred: number(job.deferred),
      issues: issues(job.issues),
      macroIssues: issues(job.macro_issues),
      macroIssued: number(job.macro_issued),
      macroScored: number(job.macro_scored),
      macroRetro: number(job.macro_retro),
      macroWaiting: number(job.macro_waiting),
      macroBlocked: number(job.macro_blocked),
    })),
    portfolioTrials: FORECAST_HORIZONS.flatMap((horizon) => {
      const pending = macroPending.find((r) => r.horizon === horizon);
      return (["adjusted", "policy"] as const).map((mode) => {
        const version = portfolioVersions[mode];
        const scores = macroScored.flatMap((row) => {
          if (row.kind !== "live" || row.horizon !== horizon || !isBound(row.score, row, "primary", true))
            return [];
          const trials = (row.score as ForecastScore & { portfolioTrials?: Row[] }).portfolioTrials;
          if (!Array.isArray(trials)) return [];
          const t = trials.find((x) => x?.version === version);
          const base = row.score.models.find((m) => m.model === "bootstrap")?.metrics;
          if (
            !base ||
            !t ||
            t.cutoff !== row.cutoff ||
            t.horizon !== horizon ||
            t.steps !== 252 ||
            t.seedMode !== "primary" ||
            t.baselineCrps !== base.logCRPS ||
            t.baselineBrier !== base.lossBrier ||
            typeof t.crps !== "number" ||
            !Number.isFinite(t.crps) ||
            t.crps < 0 ||
            typeof t.brier !== "number" ||
            !Number.isFinite(t.brier) ||
            t.brier < 0 ||
            t.brier > 1
          )
            return [];
          return [{ crps: t.crps - base.logCRPS, brier: t.brier - base.lossBrier }];
        });
        const mean = (key: "crps" | "brier") =>
          scores.length ? scores.reduce((a, t) => a + t[key], 0) / scores.length : null;
        return {
          mode,
          horizon,
          version,
          pending: date(pending?.[mode === "adjusted" ? "adj" : "joint"]),
          count: scores.length,
          crps: mean("crps"),
          brier: mean("brier"),
        };
      });
    }),
    macroVersion: STATE_POLICY.version,
    macroGroups: kinds.flatMap((kind) =>
      FORECAST_HORIZONS.map((horizon) => {
        const same = (r: Row) => r.kind === kind && r.horizon === horizon;
        const count = macroCounts.find(same);
        const p = kind === "live" ? macroPending.find((r) => r.horizon === horizon) : null;
        const state = p?.current_state as Row | undefined;
        const factors = STATE_POLICY.factors.map((key, i) => ({
          label: MACRO_CATALOG.find((s) => s.key === key)!.name,
          date: Array.isArray(p?.dates) ? date(p.dates[i]) : null,
          value: number(state?.[["usRate", "krRate", "fx", "inflation", "production"][i]]),
        }));
        return {
          kind,
          horizon,
          latest: date(count?.latest),
          pending: number(count?.pending) ?? 0,
          scored: number(count?.scored) ?? 0,
          prediction: p
            ? {
                cutoff: date(p.cutoff),
                median: number(p.median),
                loss: number(p.loss),
                low: number(p.low),
                high: number(p.high),
                observed: number(p.observed),
                effective: number(p.effective),
                factors,
              }
            : null,
          ...compare(macroScored.filter(same), true),
        };
      }),
    ),
    groups: kinds.flatMap((kind) =>
      FORECAST_HORIZONS.map((horizon) => {
        const inGroup = (row: Row) => row.kind === kind && row.horizon === horizon;
        const count = counts.find(inGroup);
        const latest = kind === "live" && pending.find((item) => item.horizon === horizon);
        return {
          kind,
          horizon,
          latest: date(count?.latest),
          pending: number(count?.pending) ?? 0,
          scored: number(count?.scored) ?? 0,
          prediction: latest
            ? {
                cutoff: date(latest.cutoff),
                median: number(latest.median),
                loss: number(latest.loss),
                low: number(latest.low),
                high: number(latest.high),
              }
            : null,
          ...compare(scored.filter(inGroup)),
        };
      }),
    ),
  };
}

export type ForecastReport = Awaited<ReturnType<typeof loadReport>>;
