import { randomUUID } from "node:crypto";
import { refreshSeries, type Lease, type ResearchQuery } from "./series.ts";
import { runStudy, runStateStudy } from "./study.ts";

export async function claimDay(query: ResearchQuery): Promise<Lease | null> {
  const id = randomUUID();
  // One clock and one lease for the entire job. A terminated previous wake is reclaimable.
  const [row] = await query(
    `insert into cairn_forecast.jobs as j(day,lease,status)
    values ((clock_timestamp() at time zone 'Asia/Seoul')::date,$1::uuid,'running')
    on conflict(day) do update set lease=excluded.lease,status='running',started_at=clock_timestamp(),
      finished_at=null,summary='{}'::jsonb
    where (j.status='running' and j.started_at<clock_timestamp()-interval '5 minutes')
       or (j.status='failed' and j.started_at<clock_timestamp()-interval '10 minutes')
    returning day::text`,
    [id],
  );
  return row ? { day: String(row.day), id } : null;
}

export async function runForecastJob(
  query: ResearchQuery,
  ecosKey?: string,
  read?: Parameters<typeof refreshSeries>[4],
  study = runStudy,
  stateStudy = runStateStudy,
) {
  const started = Date.now();
  const lease = await claimDay(query);
  if (!lease) return { status: "already_claimed" as const };
  // Do not let one upstream outage suppress the other independent workstream.
  const results = {
    study: await study(query, lease, started + 52000).catch(() => null),
    series: await refreshSeries(query, lease, started + 102000, ecosKey, read).catch(() => null),
    macro:
      Date.now() < started + 138000
        ? await stateStudy(query, lease, started + 144000).catch(() => null)
        : null,
  };
  const { study: scored, series } = results;
  const status =
    !scored && !series && !results.macro
      ? "failed"
      : !scored ||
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
