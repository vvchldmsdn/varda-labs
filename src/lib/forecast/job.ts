import { randomUUID } from "node:crypto";
import { missingCurrentSeries, refreshSeries, type Lease, type ResearchQuery } from "./series.ts";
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

function combine(previous: Previous, retry: Report) {
  const old = previous.series,
    next = retry.series;
  const series =
    old && next
      ? {
          ...next,
          checked: old.checked + next.checked,
          calls: old.calls + next.calls,
          added: old.added + next.added,
          backfills: old.backfills,
          failed: Math.max(0, old.failed - Object.keys(old.transient ?? {}).length) + next.failed,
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
          issues: [...new Set([...before.issues.slice(before.liveIssueCount ?? 0), ...after.issues])],
        }
      : (after ?? before);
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
  }: {
    read?: Parameters<typeof refreshSeries>[4];
    study?: typeof runStudy;
    stateStudy?: typeof runStateStudy;
    recovery?: boolean;
  } = {},
) {
  const started = Date.now();
  const lease = await claimDay(query, recovery);
  if (!lease) return { status: "already_claimed" as const };
  // Do not let one upstream outage suppress the other independent workstream.
  const previous = lease.previous;
  const keys = previous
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
  const results = previous ? combine(previous, attempt) : attempt;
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
