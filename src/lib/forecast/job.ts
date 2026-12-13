import { randomUUID } from "node:crypto";
import { MACRO_CATALOG } from "./macro.ts";
import {
  hash,
  seriesWindow,
  missingCurrentSeries,
  refreshSeries,
  type Lease,
  type ResearchQuery,
} from "./series.ts";
import { BENCHMARK, runStudy, runStateStudy } from "./study.ts";

import { STATE_POLICY } from "./state-input.ts";

type Report = {
  study: Awaited<ReturnType<typeof runStudy>> | null;
  macro: Awaited<ReturnType<typeof runStateStudy>> | null;
  series: Awaited<ReturnType<typeof refreshSeries>> | null;
};
type Previous = Report & { originalStartedAt: string };
type Claim = Lease & { previous?: Previous };

export async function claimDay(query: ResearchQuery, recovery = false): Promise<Claim | null> {
  const id = randomUUID();
  // One clock and one lease for the entire job. A terminated previous wake is reclaimable.
  const [row] = await query(
    `insert into cairn_forecast.jobs as j(day,lease,status)
    values ((clock_timestamp() at time zone 'Asia/Seoul')::date,$1::uuid,'running')
    on conflict(day) do update set lease=excluded.lease,status='running',started_at=clock_timestamp(),
      finished_at=null,summary=case when j.status='partial' then
        j.summary || jsonb_build_object('originalStartedAt',j.started_at,'originalFinishedAt',j.finished_at)
        else j.summary end
    where (j.status='running' and j.started_at<clock_timestamp()-interval '5 minutes')
       or (j.status='failed' and j.started_at<clock_timestamp()-interval '10 minutes')
       or ($2::boolean and j.status='partial' and not (j.summary ? 'recovery')
         and j.finished_at < clock_timestamp()-interval '10 minutes'
         and (jsonb_array_length(j.summary#>'{series,retryKeys}')>0
           or j.summary->'series'='null'::jsonb
           or (j.summary#>'{series,retryKeys}' is null and (j.summary#>>'{series,deferred}')::int>0)
           or (extract(isodow from j.day) in (6,7) and
              (j.summary->'macro'='null'::jsonb or (j.summary#>'{macro,issues}') ? 'deadline'))))
    returning day::text,summary`,
    [id, recovery],
  );
  if (!row) return null;
  const summary = row.summary;
  const lease = { day: String(row.day), id };
  if (!summary || typeof summary !== "object" || !("originalStartedAt" in summary)) return lease;
  if (
    typeof summary.originalStartedAt !== "string" ||
    !("study" in summary) ||
    !("series" in summary) ||
    !("macro" in summary)
  )
    throw Error("invalid_previous_forecast");
  return { ...lease, previous: summary as Previous };
}

export type SourcePlan = {
  day: string;
  ticket: string;
  targets: Array<{ key: string; fromDate: string; toDate: string }>;
};

// No lease while a remote runner waits on providers. The day, active lease
// and pending keys are checked again just before the bounded save.
export async function pendingUS(query: ResearchQuery, inspect = false): Promise<SourcePlan | null> {
  const [row] = await query(
    `select day::text,lease::text,summary#>'{series,retryKeys}' keys
    from cairn_forecast.jobs where day=(clock_timestamp() at time zone 'Asia/Seoul')::date
    and status='partial' and ($1::boolean or (not (summary ? 'source')
    and finished_at<clock_timestamp()-interval '5 minutes'))`,
    [inspect],
  );
  if (!row || !Array.isArray(row.keys)) return null;
  const day = String(row.day);
  const requested = new Set(row.keys);
  const inputs = new Set<string>(STATE_POLICY.factors);
  const targets = MACRO_CATALOG.filter((s) => s.source.includes("FRED") && requested.has(s.key)).sort(
    (a, b) => Number(inputs.has(b.key)) - Number(inputs.has(a.key)),
  );
  if (!targets.length) return null;
  const state = await query(
    `select series,cursor_before::text from cairn_forecast.series_state
    where series=any($1::text[])`,
    [targets.map((t) => t.key)],
  );
  const windows = targets.map((s) => {
    const prior = state.find((r) => r.series === s.key)?.cursor_before;
    return { key: s.key, ...seriesWindow(s, day, typeof prior === "string" ? prior : null, null, false) };
  });
  return { day, ticket: hash([day, row.lease, windows]), targets: windows };
}

export type SourcePass = { plan: SourcePlan; keys: string[] };
async function claimSource(query: ResearchQuery, source: SourcePass): Promise<Claim | null> {
  const plan = await pendingUS(query);
  if (
    !plan ||
    source.plan.ticket !== plan.ticket ||
    source.plan.day !== plan.day ||
    !source.keys.length ||
    !source.keys.every((key) => plan.targets.some((t) => t.key === key))
  )
    return null;
  const id = randomUUID();
  const [row] = await query(
    `update cairn_forecast.jobs as j set lease=$2::uuid,status='running',
    started_at=clock_timestamp(),finished_at=null,
    summary=jsonb_build_object('originalStartedAt',started_at,'originalFinishedAt',finished_at)||summary
    where day=$1::date and day=(clock_timestamp() at time zone 'Asia/Seoul')::date
      and status='partial' and not (summary ? 'source') and finished_at<clock_timestamp()-interval '5 minutes'
      and (summary#>'{series,retryKeys}') @> $3::jsonb returning summary`,
    [plan.day, id, JSON.stringify(source.keys)],
  );
  return row ? { day: plan.day, id, previous: row.summary as Previous } : null;
}

function combine(previous: Previous, retry: Report, source?: SourcePass) {
  const old = previous.series,
    next = retry.series;
  const remaining = old?.retryKeys?.filter((k) => source && !source.keys.includes(k)) ?? [];
  const stale = Object.entries(old?.transient ?? {}).filter(([key]) => remaining.includes(key));
  const series =
    old && next
      ? {
          ...next,
          retryKeys: [...remaining, ...next.retryKeys],
          transient: { ...Object.fromEntries(stale), ...next.transient },
          transport: source ? "github_fred" : next.transport,
          deferred: next.deferred + remaining.length - stale.length,
          checked: old.checked + next.checked,
          calls: old.calls + next.calls,
          added: old.added + next.added,
          backfills: old.backfills,
          failed:
            Math.max(0, old.failed + stale.length - Object.keys(old.transient ?? {}).length) + next.failed,
        }
      : (next ?? old);
  const before = previous.macro,
    after = retry.macro;
  const macro =
    before && after
      ? {
          ...before,
          issued: before.issued + after.issued,
          blocked: Math.max(0, before.blocked - (before.liveBlocked ?? 0)) + after.blocked,
          liveBlocked: after.blocked,
          liveIssueCount: after.liveIssueCount,
          issues: [...new Set([...after.issues, ...before.issues.slice(before.liveIssueCount ?? 0)])],
        }
      : (after ?? before);
  if (source)
    return {
      ...previous,
      series,
      macro,
      source: { ...retry, keys: source.keys, priorSeries: old, priorMacro: before },
    };
  return { ...previous, series, macro, initial: { series: old, macro: before }, recovery: retry };
}

export async function runForecastJob(
  query: ResearchQuery,
  ecosKey?: string,
  {
    read,
    study = runStudy,
    stateStudy = runStateStudy,
    recovery = false,
    source,
  }: {
    read?: Parameters<typeof refreshSeries>[4];
    study?: typeof runStudy;
    stateStudy?: typeof runStateStudy;
    recovery?: boolean;
    source?: SourcePass;
  } = {},
) {
  const started = Date.now();
  const lease = source ? await claimSource(query, source) : await claimDay(query, recovery);
  if (!lease) return { status: "already_claimed" as const };
  // Do not let one upstream outage suppress the other independent workstream.
  const previous = lease.previous;
  const keys = source
    ? source.keys
    : previous
      ? (previous.series?.retryKeys ?? (await missingCurrentSeries(query, lease.day)))
      : undefined;
  const [base, collection] = await Promise.all([
    previous ? Promise.resolve(previous.study) : study(query, lease, started + 52000).catch(() => null),
    refreshSeries(query, lease, started + 102000, ecosKey, read, keys, recovery).catch(() => null),
  ]);
  const weekend = [0, 6].includes(new Date(lease.day).getUTCDay());
  const needStudy = !previous || (weekend && (previous.macro?.issued ?? 0) < 3);
  const attempt: Report = {
    study: base,
    series: collection,
    macro:
      needStudy && Date.now() < started + 138000
        ? await stateStudy(query, lease, started + 144000, !!previous).catch(() => null)
        : null,
  };
  const results = previous ? combine(previous, attempt, source) : attempt;
  if (previous && needStudy && results.macro) {
    const [published] = await query(
      `select count(*)::int n from cairn_forecast.runs
      where version=$1 and benchmark=$2 and kind='live' and not alternate
        and created_at >= ($3::date::timestamp at time zone 'Asia/Seoul')
        and created_at < (($3::date+1)::timestamp at time zone 'Asia/Seoul')`,
      [STATE_POLICY.version, BENCHMARK, lease.day],
    );
    results.macro.issued = Number(published.n);
  }
  const { study: scored, series } = results;
  const status =
    !scored && !series && !results.macro
      ? "failed"
      : (previous && (!previous.macro || !previous.series)) ||
          !collection ||
          (needStudy && !attempt.macro) ||
          !scored ||
          !series ||
          !results.macro ||
          results.macro.issues.length ||
          series.failed ||
          series.deferred ||
          scored.issues.length
        ? "partial"
        : "completed";
  const rows = await query(
    `update cairn_forecast.jobs set finished_at=clock_timestamp(),status=$3,summary=$4::jsonb
    where day=$1::date and lease=$2::uuid and status='running' returning 1`,
    [lease.day, lease.id, status, JSON.stringify(results)],
  );
  return { status: rows.length ? status : "lease_expired" };
}
