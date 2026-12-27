export function holdingsCutoffAppliesSql(alias:string, affectedAtSql:string) {
  const cutoff = `coalesce(${alias}.cycle_end_at,(${alias}.snapshot_date::timestamp AT TIME ZONE 'Asia/Seoul')+interval '7 hours')`;
  return `(${affectedAtSql} < ${cutoff} or (${affectedAtSql} = ${cutoff}
    and (${alias}.description like '%valuation_policy=execution_collection_v1%' or
      ${alias}.cycle_end_at > (${alias}.snapshot_date::timestamp AT TIME ZONE 'Asia/Seoul')+interval '7 hours')))`;
}

/** Derive a holdings close's sequence independently of the result it authenticates.
 * Only literal, code-owned aliases are accepted. */
export function holdingsCloseRevisionSql(alias: "stamp" | "daily_portfolio_snapshots") {
  return `coalesce((select max(r.marker_sequence) from public.native_ledger_revisions r
    where r.canonical_owner_user_id=${alias}.canonical_owner_user_id
      and r.account_id=${alias}.account_id
      and ${holdingsCutoffAppliesSql(alias, "r.affected_at")}),0)`;
}

/** Old regular closes lack a revision tag. The validity predicate also excludes
 * later corrections. Neither a receipt nor an invalid explicit tag can supply it. */
export function labCloseRevisionSql() {
  const s = "daily_portfolio_snapshots";
  return `case
    when ${s}.native_evidence is not null then coalesce((${s}.native_evidence->>'revision')::int,0)
    when ${s}.source='varda_manual_daily_snapshot' and ${s}.rule_version='varda-manual-daily-snapshot-v1'
      and ${s}.description like '%confirmed_after_cutoff_revision=%'
      and ${holdingsRevisionValidSql(s)}
      and exists(select 1 from public.native_ledger_revisions verified
        where verified.account_id=${s}.account_id and verified.canonical_owner_user_id=${s}.canonical_owner_user_id
        and to_jsonb(verified.marker_sequence)=${s}.closing_performance->'revision'
        and ${confirmedAfterCloseSql(s,"verified")})
      then (${s}.closing_performance->>'revision')::int
    when ${s}.description like '%native_revision=%' then
      coalesce(substring(${s}.description from '(?:^|; )native_revision=([0-9]+)(?:;|$)')::int,-1)
    when ${s}.source='varda_manual_daily_snapshot' and ${s}.rule_version='varda-manual-daily-snapshot-v1'
      then case when ${s}.cycle_end_at is not null and ${s}.captured_at is not null
        and ${s}.closing_performance is not null
        and ${s}.description ~ '(^|; )snapshot_status=complete(;|$)'
        then ${holdingsCloseRevisionSql(s)} else -1 end
    else 0 end`;
}

// Account close writers may record a verified ordering for a single immutable
// revision in the archived snapshot metadata. Keep the actual captured ledger
// revision intact, and never admit a later or unrelated revision by this tag.
export function confirmedAfterCloseSql(alias: string, revision: string) {
  return `(${alias}.account <> 'all'
    and ${alias}.cycle_end_at is not null
    and ${revision}.recorded_at > ${alias}.cycle_end_at
    and ${revision}.affected_at = (${alias}.snapshot_date + time '07:00') at time zone 'Asia/Seoul'
    and position(('; confirmed_after_cutoff_revision=' || ${revision}.marker_sequence || '@' ||
      to_char(${alias}.cycle_end_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || ';')
      in (coalesce(${alias}.description, '') || ';')) > 0)`;
}

/** Only code-owned identifiers are accepted by callers. A correction affects
 * the original valuation instant, not the delayed repair's wall clock. */
export function holdingsRevisionInvalidSql(alias: string, revision = "revision") {
  return `${alias}.source='varda_manual_daily_snapshot'
    and ${revision}.canonical_owner_user_id=${alias}.canonical_owner_user_id
    and (${revision}.account_id=${alias}.account_id or ${alias}.account='all')
    and ${holdingsCutoffAppliesSql(alias, revision+".affected_at")}
    and ${revision}.recorded_at > coalesce(${alias}.captured_at,${alias}.created_at)
    and not ${confirmedAfterCloseSql(alias, revision)}
    and ((${alias}.account<>'all' and ${revision}.marker_sequence > coalesce(substring(${alias}.description from '(?:^|; )native_revision=([0-9]+)(?:;|$)')::integer,0))
      or (${alias}.account='all' and ${revision}.recorded_at>coalesce(${alias}.updated_at,${alias}.captured_at,${alias}.created_at)))`;
}

// Only a live movement comparison can use the actual quantities captured before
// a newly logged service-day fill. Never certify that frame as a revised close.
function laterMovementFill(alias: string, day: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new TypeError("Invalid movement day");
  return ` and not exists (select 1 from public.event_ledger_entries marker
    where marker.canonical_owner_user_id=revision.canonical_owner_user_id
      and marker.account_id=revision.account_id and marker.native_sequence=revision.marker_sequence
      and marker.native_operation_id=revision.operation_id and not marker.is_sample
      and marker.rule_version='native_revision_v1'
      and marker.native_data#>>'{request,accountId}'=revision.account_id::text
      and ${alias}.snapshot_date=date '${day}'
      and revision.affected_at=(date '${day}' + time '07:00') at time zone 'Asia/Seoul'
      and revision.recorded_at > ${alias}.captured_at and revision.recorded_at > ${alias}.cycle_end_at
      and marker.native_data#>>'{event,type}'='revision'
      and marker.native_data#>'{request,history}' is null
      and marker.native_data#>>'{request,event,type}' in ('buy','sell')
      and marker.native_data#>'{request,event,dateEvidence}' =
        jsonb_build_object('reportedDate','${day}','precision','date_only','policy','service_day_midpoint','timeZone','Asia/Seoul'))`;
}

export function holdingsRevisionValidSql(alias: string, scopeAccountsSql?: string, movementDay?: string) {
  const own = `not exists(select 1 from public.native_ledger_revisions revision where ${holdingsRevisionInvalidSql(alias)}${movementDay ? laterMovementFill(alias,movementDay) : ""})`;
  if (!scopeAccountsSql) return own;
  // A combined scope cannot quietly drop its invalidated account and look whole.
  return `${own} and not exists(select 1 from public.daily_portfolio_snapshots revision_snapshot
    join public.native_ledger_revisions revision on (${holdingsRevisionInvalidSql("revision_snapshot")})
    where revision_snapshot.canonical_owner_user_id=${alias}.canonical_owner_user_id
      and revision_snapshot.snapshot_date=${alias}.snapshot_date and not revision_snapshot.is_sample
      and (${scopeAccountsSql.replaceAll("recovery.account_id", "revision.account_id")}))`;
}

/** Native closing frames exclude an event at exactly 07:00. A holdings repair
 * uses the source row's actual cutoff, as does its revision enqueue trigger. */
export function snapshotWorkRevisionAppliesSql(alias: string) {
  const scheduled = `(${alias}.snapshot_date::timestamp AT TIME ZONE 'Asia/Seoul')+interval '7 hours'`;
  return `case when ${alias}.stage='native' then r.affected_at < ${scheduled}
    else coalesce((select ${holdingsCutoffAppliesSql("s","r.affected_at")} from daily_portfolio_snapshots s
    where s.account_id=${alias}.account_id and s.canonical_owner_user_id=${alias}.canonical_owner_user_id
      and s.snapshot_date=${alias}.snapshot_date and s.source='varda_manual_daily_snapshot' and not s.is_sample limit 1),
    r.affected_at < ${scheduled}) end`;
}
