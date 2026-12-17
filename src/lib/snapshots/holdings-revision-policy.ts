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
    when ${s}.description like '%native_revision=%' then
      coalesce(substring(${s}.description from '(?:^|; )native_revision=([0-9]+)(?:;|$)')::int,-1)
    when ${s}.source='varda_manual_daily_snapshot' and ${s}.rule_version='varda-manual-daily-snapshot-v1'
      then case when ${s}.cycle_end_at is not null and ${s}.captured_at is not null
        and ${s}.closing_performance is not null
        and ${s}.description ~ '(^|; )snapshot_status=complete(;|$)'
        then ${holdingsCloseRevisionSql(s)} else -1 end
    else 0 end`;
}

/** Only code-owned identifiers are accepted by callers. A correction affects
 * the original valuation instant, not the delayed repair's wall clock. */
export function holdingsRevisionInvalidSql(alias: string, revision = "revision") {
  return `${alias}.source='varda_manual_daily_snapshot'
    and ${revision}.canonical_owner_user_id=${alias}.canonical_owner_user_id
    and (${revision}.account_id=${alias}.account_id or ${alias}.account='all')
    and ${holdingsCutoffAppliesSql(alias, revision+".affected_at")}
    and ${revision}.recorded_at > coalesce(${alias}.captured_at,${alias}.created_at)
    and ((${alias}.account<>'all' and ${revision}.marker_sequence > coalesce(substring(${alias}.description from '(?:^|; )native_revision=([0-9]+)(?:;|$)')::integer,0))
      or (${alias}.account='all' and ${revision}.recorded_at>coalesce(${alias}.updated_at,${alias}.captured_at,${alias}.created_at)))`;
}

export function holdingsRevisionValidSql(alias: string, scopeAccountsSql?: string) {
  const own = `not exists(select 1 from public.native_ledger_revisions revision where ${holdingsRevisionInvalidSql(alias)})`;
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
