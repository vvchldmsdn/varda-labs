// Atomic per-instrument edits preserve concurrent changes to other keys.
// The count guard rolls back a combined target save if its account disappeared.
export const UPDATE_CONTRIBUTION_BUY_HOLD = `
  with write_lock as materialized (
    select pg_advisory_xact_lock(hashtextextended('varda.portfolio_mutation.v1:' || $1::uuid::text,0))
  ), updated as (update accounts
  set contribution_buy_holds = case when $4::boolean
    then contribution_buy_holds || jsonb_build_object($3::text, true)
    else contribution_buy_holds - $3::text end
  from write_lock where canonical_owner_user_id = $1::uuid and id = $2::uuid and is_active
  returning id)
  select 1 / count(*)::int as saved from updated
`;

// Both plan writers already hold the owner's portfolio mutation lock at this point.
export function contributionHoldsUnchanged(parameter: '$8' | '$9') {
  return `not exists (
    select 1 from jsonb_to_recordset(${parameter}::jsonb) h("accountId" uuid, key text, value boolean)
    where not exists (select 1 from accounts a where a.canonical_owner_user_id=$1::uuid and a.id=h."accountId"
      and a.is_active and coalesce(a.contribution_buy_holds->h.key='true'::jsonb,false)=h.value)
  )`;
}
