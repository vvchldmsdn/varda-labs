/** Use the same valuation basis for reads and daily snapshot work. New
 * holdings ledgers opt out explicitly. Older execution-only ledgers required
 * a zero opening: never infer that convention from a current zero alone.
 * A previous cash balance or published cash snapshot preserves that history.
 * Only static, code-owned SQL aliases may be passed here. */
export function holdingsPortfolioSql(alias: "a" | "accounts") {
  return `(${alias}.native_state is null
  or ${alias}.native_state @> '{"cashTracking":"excluded","cash":{"KRW":null,"USD":null}}'::jsonb
  or (
    ${alias}.native_state @> '{"cash":{"KRW":"0","USD":"0"}}'::jsonb
    and ${alias}.native_state#>'{unsettledTrades,0}' is not null
    and not exists (
      select 1 from daily_portfolio_snapshots cash_history
      where cash_history.account_id=${alias}.id
        and cash_history.canonical_owner_user_id=${alias}.canonical_owner_user_id
        and not cash_history.is_sample and cash_history.native_evidence is not null
    )
    and not exists (
      select 1 from event_ledger_entries cash_event
      where cash_event.account_id=${alias}.id
        and cash_event.canonical_owner_user_id=${alias}.canonical_owner_user_id
        and not cash_event.is_sample and cash_event.native_data is not null
        and (cash_event.native_data#>'{state,cash}' is distinct from '{"KRW":"0","USD":"0"}'::jsonb
          or cash_event.native_data#>'{effect,cashLegs,0}' is not null)
    )
  ) or exists (
    select 1 from daily_portfolio_snapshots presentation_history
    where presentation_history.account_id=${alias}.id
      and presentation_history.canonical_owner_user_id=${alias}.canonical_owner_user_id
      and not presentation_history.is_sample and presentation_history.native_evidence is null
      and presentation_history.captured_at <= (${alias}.native_state->>'startedAt')::timestamptz
  ) or exists (
    select 1 from event_ledger_entries presentation_event
    where presentation_event.account_id=${alias}.id
      and presentation_event.canonical_owner_user_id=${alias}.canonical_owner_user_id
      and not presentation_event.is_sample and presentation_event.native_data is null
      and presentation_event.asset_id is not null
      and coalesce(presentation_event.recorded_at,presentation_event.created_at) <= (${alias}.native_state->>'startedAt')::timestamptz
  ))`;
}
