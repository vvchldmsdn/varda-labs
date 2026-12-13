import { createHash } from "node:crypto";
import { MACRO_CATALOG, collectMacroSeries, type MacroObservation } from "./macro.ts";
import { shiftRiskDate } from "../shared-domain/portfolio-risk-calendar.ts";
import { STATE_POLICY } from "./state-input.ts";

export type ResearchQuery = (query: string, params: unknown[]) => Promise<Record<string, unknown>[]>;
export type Lease = { day: string; id: string };
export const held =
  "exists (select 1 from cairn_forecast.jobs where day=$1::date and lease=$2::uuid and status='running')";
export const hash = (x: unknown) => createHash("sha256").update(JSON.stringify(x)).digest("hex");
export type Series = (typeof MACRO_CATALOG)[number];

// Only a publication already received and admitted by the service can enter a
// live model. Unversioned historical imports cannot establish earlier availability.
export async function knownAt(query: ResearchQuery, key: string, asOf: Date, from: string) {
  return query(
    `select distinct on (period) period::text as date, value, released_at, received_at, details, fingerprint
    from cairn_forecast.observations where series=$1 and received_at <= $2::timestamptz
    and period<=($2::timestamptz at time zone 'Asia/Seoul')::date and value is not null
    and (released_at is null or released_at <= $2::timestamptz) and period >= $3::date
    order by period,received_at desc,id desc`,
    [key, asOf.toISOString(), from],
  );
}

export async function appendSeries(
  query: ResearchQuery,
  lease: Lease,
  series: Series,
  observations: readonly MacroObservation[],
) {
  if (!observations.length) return 0;
  const days = new Set<string>();
  const rows = observations.map((o) => {
    if (days.has(o.date) || (o.value === null ? series.frequency !== "event" : !Number.isFinite(o.value)))
      throw new Error("invalid_batch");
    days.add(o.date);
    return {
      ...o,
      fingerprint: hash([
        series.source,
        series.sourceSeriesId,
        series.unit,
        o.date,
        o.value,
        o.releasedAt,
        o.details,
      ]),
    };
  });
  const result = await query(
    `with batch as (
    select * from jsonb_to_recordset($7::jsonb) as x(date date,value float8,"releasedAt" timestamptz,details jsonb,fingerprint text)
  ), saved as (
    insert into cairn_forecast.observations (series,source,series_id,unit,period,value,released_at,details,fingerprint)
    select $3,$4,$5,$6,b.date,b.value,b."releasedAt",b.details,b.fingerprint from batch b
    where ${held} and (b.value is not null or not exists (
      select 1 from cairn_forecast.observations prior where prior.series=$3 and prior.period=b.date and prior.value is not null))
    and b.fingerprint is distinct from
    (select fingerprint from cairn_forecast.observations o where o.series=$3 and o.period=b.date
     order by received_at desc,id desc limit 1) returning 1
  ) select count(*)::int as n from saved`,
    [
      lease.day,
      lease.id,
      series.key,
      series.source,
      series.sourceSeriesId,
      series.unit,
      JSON.stringify(rows),
    ],
  );
  return Number(result[0].n);
}

export function seriesWindow(
  series: Series,
  day: string,
  before: string | null,
  repair: string | null,
  historic: boolean,
) {
  const shift = shiftRiskDate;
  const event = series.frequency === "event";
  const last = event ? shift(day, 62) : day;
  const end =
    historic && before
      ? shift(before, -1)
      : repair
        ? [last, shift(repair, Math.min(60, series.maxSpanDays - 1))].sort()[0]
        : last;
  const span =
    historic && before
      ? Math.min(1800, series.maxSpanDays)
      : Math.min(series.maxSpanDays, event ? 365 : series.frequency === "monthly" ? 550 : 120);
  // Bootstrap the five model inputs in one request per source. Subsequent
  // daily windows keep the shorter update/repair lookback.
  const warmup = !before && !repair && !historic && STATE_POLICY.factors.some((key) => key === series.key);
  const from = [
    series.fromDate,
    shift(end, 1 - (warmup ? Math.min(1800, series.maxSpanDays) : span)),
  ].sort()[1];
  return { fromDate: from, toDate: end };
}

function temporary(issue: string) {
  return /^(provider_(timeout|aborted|unavailable|deferred|http_(408|429|5\d\d))|refresh_failed|empty)$/.test(
    issue,
  );
}
// If the first process exited without returning its checklist, recover from
// durable per-series progress. Never infer a current failure from a retro gap.
export async function missingCurrentSeries(query: ResearchQuery, day: string) {
  const rows = await query(
    `select series,issues,
    (last_success at time zone 'Asia/Seoul')::date=$1::date ok,
    (checked_at at time zone 'Asia/Seoul')::date=$1::date checked
    from cairn_forecast.series_state`,
    [day],
  );
  return MACRO_CATALOG.filter((s) => {
    const row = rows.find((r) => r.series === s.key);
    return !row?.ok && (!row?.checked || (Array.isArray(row.issues) && row.issues.some(temporary)));
  }).map((s) => s.key);
}

export async function refreshSeries(
  query: ResearchQuery,
  lease: Lease,
  deadline: number,
  ecosApiKey?: string,
  read = collectMacroSeries,
  recoveryKeys?: readonly string[],
  recovery = !!recoveryKeys,
) {
  const prev = await query(
    `select series,cursor_before::text,repair_from::text,attempts,issues,
    checked_at::text from cairn_forecast.series_state order by checked_at`,
    [],
  );
  const bySeries = new Map(prev.map((s) => [s.series, s]));
  const priority = (s: Series) => (STATE_POLICY.factors.some((key) => key === s.key) ? 0 : 1);
  const order = MACRO_CATALOG.filter((s) => !recoveryKeys || recoveryKeys.includes(s.key)).sort(
    (a, b) =>
      priority(a) - priority(b) ||
      String(bySeries.get(a.key)?.checked_at ?? "").localeCompare(
        String(bySeries.get(b.key)?.checked_at ?? ""),
      ),
  );
  const summary = { checked: 0, failed: 0, calls: 0, added: 0, backfills: 0 };
  const publicPages = new Map<string, string>();
  const retry = new Set(order.map((s) => s.key));
  const transient: Record<string, string> = {};
  const reserved = { calls: 0 };
  const limit = recoveryKeys ? 32 : 46;
  const reserveCall = () => {
    if (reserved.calls >= limit || Date.now() >= deadline) return false;
    reserved.calls++;
    return true;
  };
  const budgetSignal = AbortSignal.timeout(Math.max(1, deadline - Date.now()));
  async function run(s: Series, historic: boolean, repairing = false) {
    const state = bySeries.get(s.key);
    const cursor = (state?.cursor_before as string | null) ?? null;
    const repair = (state?.repair_from as string | null) ?? null;
    const batch = seriesWindow(s, lease.day, cursor, repairing ? repair : null, historic);
    const missingKey = s.requiresEcosKey && !ecosApiKey;
    const issues: string[] = [];
    let calls = 0,
      added = 0,
      accepted = false;
    let nextRepair = repair;
    try {
      if (missingKey) issues.push("missing_ecos_key");
      else {
        const r = await read({
          ...batch,
          key: s.key,
          asOfDate: lease.day,
          ecosApiKey,
          publicPages,
          signal: budgetSignal,
          reserveCall,
          recovery,
        });
        calls = r.providerCallCount;
        issues.push(...r.issues.filter((v) => /^[a-z0-9_:-]{1,64}$/.test(v)).slice(0, 12));
        if (!r.observations.length && !issues.length && s.frequency !== "event") issues.push("empty");
        if (r.observations.some((o) => o.date < batch.fromDate || o.date > batch.toDate))
          throw new Error("range");
        added = await appendSeries(query, lease, s, r.observations);
        const gaps = r.issues.filter((v) =>
          /^(missing_month|daily_gap|target_pair_missing|unconfirmed_decision):\d{4}-\d{2}-\d{2}$/.test(v),
        );
        const interrupted = r.issues.some(
          (v) =>
            v.startsWith("provider_") ||
            v.startsWith("invalid_") ||
            (v.startsWith("calendar_unavailable:") && v.split(":")[1] <= lease.day.slice(0, 4)),
        );
        accepted = !interrupted && r.observations.some((o) => o.value !== null);
        // A gap can start on a weekend. Re-evaluate continuity, not the
        // presence of an observation on that exact calendar date.
        if (
          accepted &&
          repair &&
          batch.fromDate <= repair &&
          repair <= batch.toDate &&
          r.observations.some((o) => o.value !== null && o.date >= repair) &&
          !gaps.some((g) => g.split(":")[1] <= repair)
        )
          nextRepair = null;
        if (gaps.length && !nextRepair) nextRepair = gaps[0].split(":")[1];
        if (historic && gaps.length) accepted = false;
      }
    } catch {
      issues.push("refresh_failed");
    }
    const fault = issues.find(temporary);
    if (!historic && !repairing) {
      if (fault) transient[s.key] = fault;
      else retry.delete(s.key);
    }
    const nextCursor = accepted && (historic || !cursor) && !repairing ? batch.fromDate : cursor;
    const previousIssues = (state?.issues as string[]) ?? [];
    if (historic || repairing) issues.push(...previousIssues.filter((v) => v !== "backfill_pending"));
    if (historic ? !accepted : previousIssues.includes("backfill_pending")) issues.push("backfill_pending");
    bySeries.set(s.key, { cursor_before: nextCursor, repair_from: nextRepair, issues });
    await query(
      `insert into cairn_forecast.series_state as st(series,checked_at,last_success,cursor_before,repair_from,issues,attempts,calls,added)
      select $3,clock_timestamp(),case when $4 then clock_timestamp() end,$5::date,$6::date,$7::text[],1,$8::int,$9::int where ${held}
      on conflict(series) do update set checked_at=excluded.checked_at,
      last_success=coalesce(excluded.last_success,st.last_success), cursor_before=excluded.cursor_before,
      repair_from=excluded.repair_from, issues=excluded.issues, attempts=st.attempts+1,calls=excluded.calls,added=excluded.added`,
      [
        lease.day,
        lease.id,
        s.key,
        accepted && !historic && !repairing && !issues.includes("stale"),
        nextCursor,
        nextRepair,
        [...new Set(issues)],
        calls,
        added,
      ],
    );
    summary.calls += calls;
    summary.added += added;
    summary.checked++;
    if (issues.length) summary.failed++;
    if (historic || repairing) summary.backfills++;
    return fault;
  }
  // The two FRED consumers share a queue and stop together on rate limiting
  // or consecutive network failures. Korean sources continue independently.
  const usesFed = (s: Series) => s.source === "FRED" || s.source === "Fed+FRED";
  const fed = order.filter(usesFed),
    other = order.filter((s) => !usesFed(s));
  let streak = 0,
    blocked = false;
  async function drain(queue: Series[], us: boolean) {
    while (queue.length && !(us && blocked) && Date.now() + 1500 < deadline) {
      const fault = await run(queue.shift()!, false);
      if (us) {
        streak = fault && fault !== "empty" ? streak + 1 : 0;
        if (streak >= 4 || fault === "provider_http_429") blocked = true;
      }
    }
  }
  // Settle all started writes before the lease can be completed.
  const settled = await Promise.allSettled([drain(fed, true), drain(fed, true), drain(other, false)]);
  if (settled.some((s) => s.status === "rejected")) throw Error("forecast_collection_failed");
  if (!recoveryKeys && summary.checked === order.length) {
    const eligible = order.filter((s) => !retry.has(s.key) && !(blocked && usesFed(s)));
    const pending = eligible.filter(
      (s) =>
        String(bySeries.get(s.key)?.cursor_before ?? "") > s.fromDate && (!s.requiresEcosKey || ecosApiKey),
    );
    const start = Math.floor(Date.parse(lease.day) / 86400000) * 4;
    const repairs = eligible.filter(
      (s) => bySeries.get(s.key)?.repair_from && (!s.requiresEcosKey || ecosApiKey),
    );
    if (repairs.length && Date.now() + 1500 < deadline && summary.calls < 42)
      await run(repairs[(start / 4) % repairs.length], false, true);
    for (
      let i = 0;
      i < Math.min(4, pending.length) && Date.now() + 1500 < deadline && summary.calls < 46;
      i++
    ) {
      await run(pending[(start + i) % pending.length], true);
    }
  }
  return {
    ...summary,
    deferred: order.length - summary.checked + summary.backfills,
    retryKeys: [...retry],
    transient,
    transport: recovery ? "fred_ipv4" : "fetch",
  };
}
