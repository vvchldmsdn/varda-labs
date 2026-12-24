import { readFileSync } from 'node:fs';
import { neon } from '@neondatabase/serverless';

// The operator supplies the account, trade and cutoff confirmed by the account
// owner. Preview is the default. An apply archives the original close and
// appends evidence only, without changing captured values or execution time.
const match = `
with matched as materialized (
  select s.*, r.marker_sequence as confirmed_revision,
    '; confirmed_after_cutoff_revision=' || r.marker_sequence || '@' ||
      to_char(s.cycle_end_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as evidence_tag
  from daily_portfolio_snapshots s
  join accounts a on a.id=s.account_id and a.canonical_owner_user_id=s.canonical_owner_user_id
    and a.code=s.account and a.is_active
  join native_ledger_revisions r on r.account_id=a.id and r.canonical_owner_user_id=a.canonical_owner_user_id
    and r.marker_sequence=$4::integer
  join event_ledger_entries m on m.canonical_owner_user_id=r.canonical_owner_user_id and m.account_id=r.account_id
    and m.native_operation_id=r.operation_id and m.native_sequence=r.marker_sequence
  join assets h on h.canonical_owner_user_id=a.canonical_owner_user_id and h.account_id=a.id and upper(h.ticker)=$6
  cross join lateral (
    select e#>'{data,event}' as fill, e#>'{data,state,positions}' as positions
    from jsonb_array_elements(r.effective_entries) e
    where e#>>'{data,event,sequence}'=r.marker_sequence::text
      and e#>>'{data,event,assetId}'=h.id::text
  ) f
  cross join lateral (
    select e#>'{data,state,positions}' as positions
    from jsonb_array_elements(r.effective_entries) e
    where (e#>>'{data,event,sequence}')::integer<r.marker_sequence
    order by (e#>>'{data,event,sequence}')::integer desc limit 1
  ) prior
  where s.canonical_owner_user_id=$1::uuid and s.account_id=$2::uuid and s.snapshot_date=$3::date
    and s.source='varda_manual_daily_snapshot' and s.rule_version='varda-manual-daily-snapshot-v1'
    and not s.is_sample and s.description ~ '(^|; )snapshot_status=complete(;|$)'
    and s.cycle_end_at=$5::timestamptz
    and r.affected_at=(s.snapshot_date + time '07:00') at time zone 'Asia/Seoul'
    and r.recorded_at>greatest(s.cycle_end_at,s.captured_at)
    and m.event_type='native_revision' and m.rule_version='native_revision_v1' and not m.is_sample
    and m.native_data#>>'{event,type}'='revision'
    and m.native_data#>'{request,history,replaces}' is null and m.native_data#>'{request,history,void}' is null
    and f.fill->>'type'='sell' and f.fill->>'quantity'=$7 and f.fill->>'price'=$8
    and f.fill->'dateEvidence'=jsonb_build_object('reportedDate',$3::date::text,
      'precision','date_only','policy','service_day_midpoint','timeZone','Asia/Seoul')
    and exists(select 1 from daily_position_snapshots p,
      jsonb_array_elements(prior.positions) before_sale,
      jsonb_array_elements(f.positions) after_sale
      where p.canonical_owner_user_id=s.canonical_owner_user_id and p.account_id=s.account_id
        and p.snapshot_date=s.snapshot_date and p.source=s.source and p.asset_id=h.id and not p.is_sample
        and before_sale->>'assetId'=h.id::text and after_sale->>'assetId'=h.id::text
        and p.quantity=(before_sale->>'quantity')::numeric
        and p.quantity-$7::numeric=(after_sale->>'quantity')::numeric)
    and not exists(select 1 from native_ledger_revisions later
      where later.canonical_owner_user_id=r.canonical_owner_user_id and later.account_id=r.account_id
        and later.marker_sequence>r.marker_sequence and later.affected_at<=s.cycle_end_at)
), basket as materialized (
  select p.*
  from matched s join daily_position_snapshots p on p.canonical_owner_user_id=s.canonical_owner_user_id
    and p.account_id=s.account_id and p.snapshot_date=s.snapshot_date and p.source=s.source and not p.is_sample
), eligible as (
  select * from matched s where (select count(*) from matched)=1
    and s.num_assets=(select count(*) from basket)
    and abs(s.total_market_value-(select sum(p.market_value_krw) from basket p))<=0.00001
    and not exists(select 1 from basket p where p.cycle_end_at is distinct from s.cycle_end_at
      or p.account is distinct from s.account or p.market_value_krw is null
      or p.description is null or p.description like '%confirmed_after_cutoff_revision=%')
    and s.description not like '%confirmed_after_cutoff_revision=%'
)`;

const inputPath = process.argv[2];
const apply = process.argv.includes('--apply');
if (!inputPath || !process.env.DATABASE_URL) throw new Error('Pass the confirmation JSON file and DATABASE_URL');
const input = JSON.parse(readFileSync(inputPath,'utf8'));
if (!Array.isArray(input.confirmations) || !input.confirmations.length || input.confirmations.length>10
  || new Set(input.confirmations.map(row=>row.date)).size!==input.confirmations.length) throw new Error('Invalid close confirmations');
const binds = input.confirmations.map(row=>[input.ownerId,input.accountId,row.date,row.sequence,row.cutoff,row.ticker,row.quantity,row.price]);
const sql = neon(process.env.DATABASE_URL);
const proof = `select snapshot_date::text as date, confirmed_revision, num_assets as positions from eligible`;
const write = `, archived as (
  insert into holdings_snapshot_repair_archive(canonical_owner_user_id,account_id,snapshot_date,revision,portfolio_id,portfolio,positions)
  select s.canonical_owner_user_id,s.account_id,s.snapshot_date,s.confirmed_revision,s.id,
    to_jsonb(s)-'confirmed_revision'-'evidence_tag',(select jsonb_agg(to_jsonb(p) order by p.id) from basket p)
  from eligible s returning portfolio_id
), stamped_positions as (
  update daily_position_snapshots p set description=p.description||s.evidence_tag
  from eligible s join archived a on a.portfolio_id=s.id
  where p.id in (select id from basket) returning p.id
), stamped_close as (
  update daily_portfolio_snapshots p set description=p.description||s.evidence_tag
  from eligible s join archived a on a.portfolio_id=s.id
  where p.id=s.id returning p.id
)
select 1 / case when (select count(*) from stamped_close)=1
  and (select count(*) from stamped_positions)=(select num_assets from eligible) then 1 else 0 end as confirmed`;

const results = await sql.transaction(tx=>apply ? [
  tx.query("select set_config('app.trade_reliability_version','0059',true),set_config('lock_timeout','3s',true)"),
  tx.query('select pg_advisory_xact_lock(hashtextextended($1,0))',[`varda.portfolio_mutation.v1:${input.ownerId}`]),
  ...binds.map(args=>tx.query(match+write,args)),
] : binds.map(args=>tx.query(match+proof,args)),{readOnly:!apply,isolationLevel:apply?'Serializable':'RepeatableRead'});
const confirmed = results.slice(apply?2:0);
if (confirmed.some(rows=>rows.length!==1)) throw new Error('A close did not match the confirmation');
console.log(JSON.stringify({applied:apply,confirmed}));
