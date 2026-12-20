import "server-only";

/** Receipt revisions are cash-neutral entries in the existing immutable ledger.
 * Evaluate supersession before any date filter or pagination. Trade replay keeps
 * the original IDs of these non-trade entries. */
export function effectiveIncomeSql(alias = "e") {
  if (!/^[a-z][a-z0-9_]*$/.test(alias)) throw new Error("invalid_alias");
  return `(${alias}.native_data#>'{event,income}' is null or (
    ${alias}.native_data#>>'{event,income,void}' is distinct from 'true'
    and not exists(select 1 from event_ledger_entries successor
      where successor.canonical_owner_user_id=${alias}.canonical_owner_user_id
        and successor.account_id=${alias}.account_id
        and successor.native_data#>>'{event,income,replaces}'=${alias}.id::text)))`;
}

// Same repeatable-read snapshot as the account's expected sequence. The native
// writer checks it again under the owner lock, including simultaneous creates.
export const INCOME_GUARDS_SQL = `
  with input as (select $3::jsonb as v), records as materialized (
    select e.id::text as id,e.native_data->'event' as row
    from effective_native_ledger_entries e
    where e.canonical_owner_user_id=$1::uuid and e.account_id=$2::uuid
      and e.native_data#>>'{event,type}' in ('dividend','fee') and ${effectiveIncomeSql()}
  )
  select
    v#>>'{income,replaces}' is null or exists(select 1 from records where id=v#>>'{income,replaces}'
      and row->>'type'=v->>'type' and row->>'cashTracking'='excluded' and row#>>'{income,paidOn}' is not null
      and (v#>>'{income,void}' is null or
        ((row->>'amount')::numeric = (v->>'amount')::numeric and row->>'currency'=v->>'currency'
         and row->>'assetId' is not distinct from v->>'assetId' and row#>>'{income,paidOn}'=v#>>'{income,paidOn}'
         and row#>>'{income,kind}'=v#>>'{income,kind}'))) as target,
    exists(select 1 from records where id is distinct from v#>>'{income,replaces}'
      and lower(row#>>'{income,broker}')=lower(v#>>'{income,broker}')
      and lower(row#>>'{income,reference}')=lower(v#>>'{income,reference}')) as duplicate,
    exists(select 1 from records where id is distinct from v#>>'{income,replaces}'
      and row->>'type'=v->>'type' and row#>>'{income,paidOn}'=v#>>'{income,paidOn}'
      and (row->>'assetId' is null or v->>'assetId' is null or row->>'assetId'=v->>'assetId')
      and row->>'currency'=v->>'currency'
      and (row->>'amount')::numeric=(v->>'amount')::numeric
      and (row#>>'{income,reference}' is null or v#>>'{income,reference}' is null))
    or (v->>'type'='dividend' and exists(select 1 from records where row->>'type'='fee'
      and row#>>'{income,paidOn}'=v#>>'{income,paidOn}' and row->>'currency'=v->>'currency'
      and (row->>'amount')::numeric in ((v#>>'{income,withholding}')::numeric,(v#>>'{income,otherDeduction}')::numeric)))
    or (v#>>'{income,source}'='photo' and v#>>'{income,replaces}' is null and exists(
      select 1 from event_ledger_entries e cross join lateral(select e.native_data->'event' as original) proof
      where e.canonical_owner_user_id=$1::uuid and e.account_id=$2::uuid and not e.is_sample
        and original->>'type'=v->>'type' and original#>>'{income,paidOn}'=v#>>'{income,paidOn}'
        and original->>'currency'=v->>'currency' and (original->>'amount')::numeric=(v->>'amount')::numeric
        and (original->>'assetId' is null or v->>'assetId' is null or original->>'assetId'=v->>'assetId')))
    or (v->>'type'='fee' and (
      exists(select 1 from records where row->>'type'='dividend'
        and row#>>'{income,paidOn}'=v#>>'{income,paidOn}' and row->>'currency'=v->>'currency'
        and (v->>'amount')::numeric in ((row#>>'{income,withholding}')::numeric,(row#>>'{income,otherDeduction}')::numeric))
      or exists(select 1 from effective_native_ledger_entries t
        cross join lateral (select t.native_data->'event' as trade) q
        where t.account_id=$2::uuid and t.canonical_owner_user_id=$1::uuid and trade->>'type' in ('buy','sell')
          and coalesce((trade#>>'{dateEvidence,reportedDate}')::date,
            ((trade->>'at')::timestamptz at time zone 'Asia/Seoul')::date) = (v#>>'{income,paidOn}')::date
          and trade->(v#>>'{income,kind}')->>'currency'=v->>'currency'
          and (trade->(v#>>'{income,kind}')->>'amount')::numeric=(v->>'amount')::numeric)
      )) as similar,
    v#>>'{income,reinvestmentId}' is null or exists(select 1 from effective_native_ledger_entries b
      where b.canonical_owner_user_id=$1::uuid and b.account_id=$2::uuid and b.id::text=v#>>'{income,reinvestmentId}'
        and b.native_data#>>'{event,type}'='buy'
        and coalesce((b.native_data#>>'{event,dateEvidence,reportedDate}')::date,
          ((b.native_data#>>'{event,at}')::timestamptz at time zone 'Asia/Seoul')::date) >= (v#>>'{income,paidOn}')::date)
      as reinvestment
  from input`;
