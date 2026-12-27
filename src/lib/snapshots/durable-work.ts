import { holdingsPortfolioSql } from "@/lib/portfolio-presentation-policy";
import "server-only";
import { closeCalendarReferenceDateForAsset } from "./market-calendar";
import { confirmedAfterCloseSql, holdingsRevisionValidSql, snapshotWorkRevisionAppliesSql } from "./holdings-revision-policy";
import { readClosingPerformance } from "./closing-performance";
import { CANONICAL_REVIEW_RULE } from "../cairn-v2/canonical-close";
import { sqlClient } from "@/db/client";
import {snapshotFence,snapshotDeadline} from "./write-context";
export {snapshotFence,snapshotDeadline} from "./write-context";
export const SNAPSHOT_RETRY_POLICY = { lookbackDays:3, maxTasks:30, maxDiscovery:300, maxAttempts:4, leaseSeconds:90, timeBudgetMs:60000 } as const;
export type SnapshotWork = { id:string; ownerUserId:string; accountId:string; code:string; role:"user"|"admin"; snapshotDate:string; revision:number; generation:number; returnOnly?:boolean };
async function queueWrite(query:string,parameters:unknown[]) {
  const results=await sqlClient.transaction(tx=>[
    tx.query("select set_config('app.trade_reliability_version','0059',true)"),
    tx.query("select assert_trade_reliability_write(false)"),
    tx.query(query,parameters),
  ]);
  return results.at(-1)??[];
}
export async function discoverSnapshotWork(stage:"legacy"|"native", snapshotDate:string) {
  const rows=await queueWrite(`with candidates as materialized (select a.canonical_owner_user_id,a.id as account_id,d::date as snapshot_date,$1 as stage,coalesce(r.revision,0) as revision
   from accounts a join app_users u on u.id=a.canonical_owner_user_id
   cross join generate_series($2::date-2,$2::date,interval '1 day') d
   cross join lateral(select a.id as account_id,u.id as canonical_owner_user_id,d::date as snapshot_date,$1::text as stage) w
   left join lateral(select max(r.marker_sequence) revision from native_ledger_revisions r where r.account_id=a.id and r.canonical_owner_user_id=u.id and ${snapshotWorkRevisionAppliesSql("w")}) r on true
   where u.status='active' and u.role in('user','admin') and a.is_active
    and (($1='native' and (a.native_state is not null and not ${holdingsPortfolioSql("a")}) and (a.native_state->>'startedAt')::timestamptz<(d::date::timestamp AT TIME ZONE 'Asia/Seoul')+interval '7 hours')
     or ($1='legacy' and ${holdingsPortfolioSql("a")} and a.account_type<>'cash' and exists(select 1 from assets h where h.account_id=a.id and h.canonical_owner_user_id=u.id and h.archived_at is null and coalesce(h.asset_type,'etf') in('etf','stock','pension','commodity') and (h.quantity>0 or h.fractional_krw_value>0))))
   ), missing as materialized (
    select c.* from candidates c where not exists(select 1 from daily_snapshot_work w where w.account_id=c.account_id and w.snapshot_date=c.snapshot_date and w.stage=c.stage and w.revision=c.revision)
   ), inserted as (
    insert into daily_snapshot_work(canonical_owner_user_id,account_id,snapshot_date,stage,revision)
    select * from missing order by snapshot_date,account_id limit 300 on conflict do nothing returning id
   ) select ((select count(*) from missing)-(select count(*) from inserted))::int as deferred`,[stage,snapshotDate]);
  return Number(rows[0]?.deferred ?? 0);
}
export type RepairTarget = Pick<SnapshotWork, "ownerUserId" | "accountId">;
// An operator may have confirmed ordering after the worker stopped. Only
// acknowledge this exact archived basket, never replay or replace its prices.
const confirmedBasket = `s.source='varda_manual_daily_snapshot' and not s.is_sample
  and s.rule_version='varda-manual-daily-snapshot-v1' and s.num_assets>0
  and ${holdingsRevisionValidSql("s")}
  and exists (
    select 1 from holdings_snapshot_repair_archive ar join native_ledger_revisions proof
      on proof.account_id=ar.account_id and proof.canonical_owner_user_id=ar.canonical_owner_user_id
      and proof.marker_sequence=ar.revision
    where ar.portfolio_id=s.id and ar.account_id=w.account_id and ar.canonical_owner_user_id=w.canonical_owner_user_id
      and ar.snapshot_date=w.snapshot_date and ar.revision=w.revision
      and ar.portfolio-'description'=to_jsonb(s)-'description'
      and ar.portfolio->>'description'=split_part(s.description,'; confirmed_after_cutoff_revision=',1)
      and jsonb_array_length(ar.positions)=s.num_assets and ${confirmedAfterCloseSql("s","proof")}
      and (select count(*)=s.num_assets and bool_and(
          p.cycle_end_at=s.cycle_end_at and ${confirmedAfterCloseSql("p","proof")}
          and exists(select 1 from jsonb_array_elements(ar.positions) prior
            where prior-'description'=to_jsonb(p)-'description'
              and prior->>'description'=split_part(p.description,'; confirmed_after_cutoff_revision=',1)))
        from daily_position_snapshots p
        where p.account_id=s.account_id and p.canonical_owner_user_id=s.canonical_owner_user_id
          and p.snapshot_date=s.snapshot_date and not p.is_sample and p.source=s.source))`;
export async function claimSnapshotWork(stage:"legacy"|"native", snapshotDate:string, target?: RepairTarget & {workId?:string}):Promise<SnapshotWork|null> {
  // A worker that disappears on its final reserved attempt must not remain
  // "running" forever. Keep the exhausted row for explicit operator recovery.
  await queueWrite(`update daily_snapshot_work set status='failed',reason='worker_interrupted_retry_exhausted',lease_until=null,next_attempt_at=null,finished_at=clock_timestamp(),updated_at=clock_timestamp()
    where stage=$1 and snapshot_date<=$2::date and status='running' and attempts>=4 and (lease_until is null or lease_until<=clock_timestamp())
    and ($3::uuid is null or (canonical_owner_user_id=$3::uuid and account_id=$4::uuid))
    and ($5::uuid is null or (id=$5::uuid and snapshot_date=$2::date))`,[stage,snapshotDate,target?.ownerUserId??null,target?.accountId??null,target?.workId??null]);
  const rows=await queueWrite(`with due as materialized (
    select w.id from daily_snapshot_work w join accounts a on a.id=w.account_id and a.canonical_owner_user_id=w.canonical_owner_user_id join app_users u on u.id=w.canonical_owner_user_id
    where stage=$1 and snapshot_date<=$2::date and attempts<4 and a.is_active and u.status='active' and u.role in('user','admin') and (($1='native' and (a.native_state is not null and not ${holdingsPortfolioSql("a")})) or ($1='legacy' and ${holdingsPortfolioSql("a")}))
     and ($4::uuid is null or (w.canonical_owner_user_id=$4::uuid and w.account_id=$5::uuid))
     and ($7::uuid is null or (w.id=$7::uuid and w.snapshot_date=$2::date))
     and w.status<>'completed' and (w.status<>'running' or lease_until is null or lease_until<=clock_timestamp())
     and (w.status<>'blocked' or (w.stage='legacy' and w.reason='revision_intraday_order_unknown'
       and exists(select 1 from daily_portfolio_snapshots s where s.account_id=w.account_id
         and s.canonical_owner_user_id=w.canonical_owner_user_id and s.snapshot_date=w.snapshot_date
         and ${confirmedBasket})) or (
       w.reason in ('missing_cutoff_price_evidence','missing_fx_rate','closing_valuation_unavailable')
       and w.snapshot_date >= $2::date-($3::int-1)
       and (w.finished_at < (($2::date+time '07:00') at time zone 'Asia/Seoul')
         or (w.reason in ('missing_fx_rate','closing_valuation_unavailable') and w.snapshot_date=$2::date
          and exists (
            select 1 from daily_valuation_fx fx where fx.service_date=w.snapshot_date
              and fx.base_currency='USD' and fx.quote_currency='KRW' and fx.rate>0
              and fx.evidence_kind='closing_reference' and fx.fetched_at>w.finished_at and fx.fetched_at<=clock_timestamp()
          ))
         or (w.reason='missing_cutoff_price_evidence' and w.snapshot_date=$2::date
          and exists (
            select 1 from assets h join asset_price_snapshots p
              on p.market=h.market and p.currency=h.currency and p.ticker=upper(h.ticker)
            where h.account_id=w.account_id and h.canonical_owner_user_id=w.canonical_owner_user_id
              and h.market='us' and h.currency='USD' and h.asset_type in ('etf','stock','pension','commodity')
              and p.date=$6::date and not p.is_sample and p.close_price>0
              and p.provider_symbol=p.ticker and p.provider_exchange in ('AMS','NAS','NYS')
              and p.source in ('kis_overseas_dailyprice:'||p.provider_exchange,'kis_overseas_dailyprice:'||p.provider_exchange||':raw_v2')
              and p.fetched_at>w.finished_at and p.fetched_at<=clock_timestamp()
              and (p.fetched_at at time zone 'America/New_York')::date>p.date
          )))
     ))
     and (next_attempt_at is null or next_attempt_at<=clock_timestamp())
     and revision=coalesce((select max(marker_sequence) from native_ledger_revisions r where r.account_id=a.id and r.canonical_owner_user_id=w.canonical_owner_user_id and ${snapshotWorkRevisionAppliesSql("w")}),0)
    order by (w.status='blocked'),snapshot_date,w.id limit 1 for update of w skip locked
   ), claimed as(update daily_snapshot_work set status='running',generation=generation+1,attempts=attempts+1,started_at=clock_timestamp(),lease_until=clock_timestamp()+interval '90 seconds',updated_at=clock_timestamp() where id in(select id from due) returning *)
   select c.id,c.canonical_owner_user_id as "ownerUserId",c.account_id as "accountId",a.code,u.role,c.snapshot_date::text as "snapshotDate",c.revision,c.generation,
     (c.reason in ('previous_close_updated','revision_intraday_order_unknown')) is true as "returnOnly"
   from claimed c join accounts a on a.id=c.account_id join app_users u on u.id=c.canonical_owner_user_id`,[stage,snapshotDate,SNAPSHOT_RETRY_POLICY.lookbackDays,target?.ownerUserId??null,target?.accountId??null,
     closeCalendarReferenceDateForAsset({market:"us",currency:"USD"},snapshotDate),target?.workId??null]);
  return (rows[0] as SnapshotWork|undefined) ?? null;
}
export async function finishSnapshotWork(work:SnapshotWork,status:"completed"|"blocked"|"failed"|"deferred",reason:string|null) {
  // Claim reserves one failure slot so crashes are bounded. A successful run,
  // absent evidence, or lock contention refunds that reservation; only a real
  // failure/interrupted worker consumes it. Recent missing market data can be
  // checked at a subsequent cutoff or on a newly finalized US close receipt.
  const rows=await queueWrite(`update daily_snapshot_work set status=case when $3='deferred' then 'pending' else $3 end,
   reason=case when reason='revision_intraday_order_unknown' and $3='blocked' then 'closing_valuation_source_conflict'
     when reason in ('previous_close_updated','revision_intraday_order_unknown') and ($3='deferred' or ($3='failed' and attempts<4)) then reason else $4 end,
   finished_at=clock_timestamp(),lease_until=null,
   attempts=greatest(0,attempts-case when $3='failed' then 0 else 1 end),
   next_attempt_at=case when $3 in ('completed','blocked') then null when $3='deferred' then clock_timestamp()+interval '1 minute' when attempts>=4 then null else clock_timestamp()+interval '5 minutes'*power(2,attempts-1) end,updated_at=clock_timestamp()
   where id=$1::uuid and generation=$2 and status='running' and lease_until>clock_timestamp()
     and canonical_owner_user_id=$5::uuid and account_id=$6::uuid returning id`,[work.id,work.generation,status,reason,work.ownerUserId,work.accountId]);
  return rows.length===1;
}

/** Publish the derived return and acknowledge the work together. A worker whose
 * lease or ledger revision changed while it was reading cannot publish its result. */
export async function finishValuedSnapshot(work: SnapshotWork) {
  const receipt = await readClosingPerformance(work);
  if (!receipt) return finishSnapshotWork(work, "blocked", "closing_valuation_unavailable");
  const rows = await queueWrite(`with active as materialized (
    select w.* from daily_snapshot_work w
    where w.id=$1::uuid and w.generation=$2 and w.status='running' and w.lease_until>clock_timestamp()
      and w.account_id=$3::uuid and w.canonical_owner_user_id=$4::uuid
      and w.revision=coalesce((select max(r.marker_sequence) from native_ledger_revisions r
        where r.account_id=w.account_id and r.canonical_owner_user_id=w.canonical_owner_user_id
          and ${snapshotWorkRevisionAppliesSql("w")}),0)
    for update of w
  ), target as materialized (
    select s.id, (s.rule_version='${CANONICAL_REVIEW_RULE}' and s.closing_performance->>'reviewEvidenceHash' ~ '^[a-f0-9]{64}$')
      is not true and w.reason is distinct from 'revision_intraday_order_unknown'
      and s.closing_performance is distinct from $6::jsonb as changed
    from daily_portfolio_snapshots s join active w on w.account_id=s.account_id
      and w.canonical_owner_user_id=s.canonical_owner_user_id and w.snapshot_date=s.snapshot_date
    where s.id=$5::uuid and not s.is_sample
      and (w.reason is distinct from 'revision_intraday_order_unknown' or
        (w.stage='legacy' and ${confirmedBasket} and jsonb_typeof(s.closing_performance->'dailyReturnPct')='number'
          and s.closing_performance-'revision' = ($6::jsonb)-'revision'
          and (s.closing_performance->>'revision'=w.revision::text or
            s.closing_performance->>'revision'=substring(s.description from '(?:^|; )native_revision=([0-9]+)(?:;|$)'))))
      and (
      (w.stage='legacy' and s.source='varda_manual_daily_snapshot') or
      (w.stage='native' and (s.source='native_ledger_cutoff_v2' or s.source ~ '^native_ledger_cutoff_v3:r[0-9]+$')))
    for update of s
  ), persist as (
    update daily_portfolio_snapshots s set closing_performance=$6::jsonb
    from target t where s.id=t.id and t.changed returning s.id
  ), retry_next as (
    -- A later day could have finished before this missing or revised opening
    -- was available. Recheck that one-day link even outside normal discovery.
    update daily_snapshot_work n set status='pending',
      reason=case when n.reason='revision_intraday_order_unknown' then n.reason
        when n.status='completed' or n.reason='previous_close_updated' then 'previous_close_updated' end,
      lease_until=null,next_attempt_at=null,
      generation=n.generation+1,attempts=0,finished_at=null,updated_at=clock_timestamp()
    from active w where w.reason is distinct from 'previous_close_updated' and exists(select 1 from persist)
      and n.canonical_owner_user_id=w.canonical_owner_user_id and n.account_id=w.account_id
      and n.stage=w.stage and n.snapshot_date=w.snapshot_date+1
      and n.status in ('completed','running')
      and n.revision=coalesce((select max(r.marker_sequence) from native_ledger_revisions r
        where r.account_id=n.account_id and r.canonical_owner_user_id=n.canonical_owner_user_id
          and ${snapshotWorkRevisionAppliesSql("n")}),0)
    returning n.id
  )
  update daily_snapshot_work w set status=case when exists(select 1 from target) then 'completed' else 'blocked' end,
    reason=case when exists(select 1 from target) then null else 'closing_valuation_source_conflict' end,
    finished_at=clock_timestamp(),lease_until=null,
    attempts=greatest(0,w.attempts-1),next_attempt_at=null,updated_at=clock_timestamp()
  from active where w.id=active.id returning w.id`,
    [work.id, work.generation, work.accountId, work.ownerUserId, receipt.snapshotId, JSON.stringify(receipt.value)]);
  return rows.length === 1;
}
export function isSnapshotLockContention(error:unknown) {
  let value:unknown=error;
  for(let depth=0;depth<4 && value && typeof value==='object';depth++) {
    if('code' in value && value.code==='55P03') return true;
    value='cause' in value ? value.cause : null;
  }
  return false;
}
export async function runSnapshotWork(stage:"legacy"|"native",snapshotDate:string,execute:(work:SnapshotWork)=>Promise<{status:"completed"|"blocked"|"deferred";reason?:string}>,options:{discover?:boolean;target?:RepairTarget}={}) {
  const deferred=options.target || options.discover===false ? 0 : await discoverSnapshotWork(stage,snapshotDate);
  const deadline=Math.min(snapshotDeadline.getStore()??Infinity,Date.now()+SNAPSHOT_RETRY_POLICY.timeBudgetMs);
  for(let count=0;count<(options.target ? 3 : SNAPSHOT_RETRY_POLICY.maxTasks) && Date.now()<deadline;count++) {
    const work=await claimSnapshotWork(stage,snapshotDate,options.target); if(!work) break;
    try {
      // Yesterday's recovered valuation changes today's daily return. Today's
      // saved closing balance still supplies the same opening for tomorrow.
      if (work.returnOnly) {
        await finishValuedSnapshot(work);
        continue;
      }
      const result = await snapshotFence.run(work, () => execute(work));
      if (result.status === "completed") await finishValuedSnapshot(work);
      else await finishSnapshotWork(work, result.status, result.reason ?? null);
    }
    catch(error) { await finishSnapshotWork(work,isSnapshotLockContention(error) ? "deferred" : "failed",isSnapshotLockContention(error) ? "snapshot_lock_busy" : "snapshot_write_failed"); }
  }
  const rows=await sqlClient.query(`select w.status,count(*)::int as count,count(*) filter(where w.attempts>=4)::int as exhausted from daily_snapshot_work w join accounts a on a.id=w.account_id join app_users u on u.id=w.canonical_owner_user_id
    where stage=$1 and snapshot_date<=$2::date and (snapshot_date >= $2::date-2 or w.status<>'completed') and a.is_active and u.status='active' and u.role in('user','admin') and (($1='native' and (a.native_state is not null and not ${holdingsPortfolioSql("a")})) or ($1='legacy' and ${holdingsPortfolioSql("a")}))
    and w.revision=coalesce((select max(marker_sequence) from native_ledger_revisions r where r.account_id=a.id and r.canonical_owner_user_id=w.canonical_owner_user_id and ${snapshotWorkRevisionAppliesSql("w")}),0)
    and ($3::uuid is null or (w.canonical_owner_user_id=$3::uuid and w.account_id=$4::uuid))
    group by w.status`,[stage,snapshotDate,options.target?.ownerUserId??null,options.target?.accountId??null]);
  const counts=Object.fromEntries(rows.map(r=>[String(r.status),Number(r.count)]));
  return {targetCount:deferred+rows.reduce((sum,r)=>sum+Number(r.count),0),writtenCount:counts.completed??0,failedCount:counts.failed??0,blockedCount:deferred+(counts.blocked??0)+(counts.pending??0)+(counts.running??0),exhaustedCount:rows.reduce((sum,r)=>sum+Number(r.exhausted??0),0),evidenceBlockedCount:counts.blocked??0};
}
