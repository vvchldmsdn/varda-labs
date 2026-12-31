import { readFileSync } from 'node:fs';

const commands = '0072_native_trade_commands';
const cutoff = '0073_holdings_cutoff_boundary';
const closure = '0075_member_closure';
const opening = '0076_opening_balance';
const precision = '0077_native_quantity_precision';

// A missing column and a historical NULL have the same preservation digest.
// Check the 0076 schema separately, even when the evidence table is empty.
const openingGuard = `exists(select 1 from pg_attribute
    where attrelid='public.holding_onboarding_evidence'::regclass and attname='balance_date'
      and atttypid='date'::regtype and not attnotnull and not atthasdef and not attisdropped)
  and (select count(*) from pg_attribute where attname='current_price' and not attnotnull and not attisdropped
    and attrelid in ('public.assets'::regclass,'public.holding_onboarding_evidence'::regclass)) = 2
  and exists(select 1 from pg_constraint where conrelid='public.holding_onboarding_evidence'::regclass
    and conname='opening_balance_evidence_check' and contype='c' and convalidated)`;

// Derive the expected schema from the verified applied frontier, never the
// database's own constraint text. Preflight can still be on an older release.
export async function verifyTradeRelease(query, tag) {
  const hasPrecision = tag === precision || tag === '0078_personal_forecasts';
  const hasOpening = tag === opening || hasPrecision;
  const hasClosure = tag === closure || hasOpening;
  const hasCutoff = tag === cutoff || tag === '0074_forecast_research' || hasClosure;
  const catalog = JSON.parse(readFileSync(new URL('../fixtures/preview-release-catalog.json', import.meta.url), 'utf8'));
  if (tag !== commands && !hasCutoff) return catalog;
  const expected = [[commands, 'apply_native_trade_revision(uuid,uuid,jsonb,jsonb)', true]];
  if (hasCutoff) {
    expected.push([cutoff, 'enqueue_holdings_snapshot_revision()', false]);
    const dates = catalog.constraints.find(c => c.table_name === 'account_history_reviews' && c.name === 'account_history_reviews_dates_check');
    dates.definition = 'CHECK (((end_date >= start_date) AND ((end_date - start_date) < 3660)))';
  }
  if (hasClosure) {
    // 0075 pins the path for cascades without changing the reviewed trigger body.
    const review = catalog.functions.find(f => f.name === 'preserve_account_history_review');
    review.config = ['search_path=pg_catalog, public, pg_temp'];
    review.definition = review.definition.replace(' LANGUAGE plpgsql\n',
      " LANGUAGE plpgsql\n SET search_path TO 'pg_catalog', 'public', 'pg_temp'\n");
  }
  for (const [migration, signature, callable] of expected) {
    const source = readFileSync(new URL('../../drizzle/' + migration + '.sql', import.meta.url), 'utf8');
    const body = source.split('$$')[1]?.replaceAll('\r\n','\n');
    const [row] = await query(`select p.prosrc as body, p.prosecdef and p.proconfig = ARRAY['search_path=pg_catalog']
      and has_function_privilege('varda_tenant_app',p.oid,'EXECUTE') = ${callable}
      and not exists (select 1 from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
        where a.grantee=0 and a.privilege_type='EXECUTE') as valid
      from pg_proc p where p.oid='public.${signature}'::regprocedure`);
    if (!body || !row?.valid || row.body.replaceAll('\r\n','\n') !== body) throw new Error('trade_function_mismatch');
  }
  const [guard] = await query(`select exists(select 1 from pg_constraint where conrelid='public.native_ledger_revisions'::regclass
      and conname='native_ledger_revisions_effective_entries_check' and convalidated) as valid,
    exists(select 1 from pg_trigger where tgrelid='public.native_ledger_revisions'::regclass
      and tgname='native_revision_holdings_work' and tgenabled='O' and tgtype=5
      and tgfoid='public.enqueue_holdings_snapshot_revision()'::regprocedure) as enabled,
    ${hasOpening ? openingGuard : 'true'} as opening_valid`);
  if (!guard?.valid || !guard.enabled) throw new Error('trade_revision_guard_mismatch');
  if (!guard.opening_valid) throw new Error('opening_balance_schema_mismatch');
  if (hasPrecision) {
    const [width] = await query(`select count(*) = 4 as valid from pg_attribute
      where (attrelid, attname) in (('public.assets'::regclass, 'quantity'),
        ('public.holding_onboarding_evidence'::regclass, 'quantity'),
        ('public.holding_state_corrections'::regclass, 'previous_quantity'),
        ('public.holding_state_corrections'::regclass, 'corrected_quantity'))
      and not attisdropped and attnotnull and format_type(atttypid, atttypmod) = 'numeric(22,8)'`);
    if (!width?.valid) throw new Error('holding_quantity_schema_mismatch');
  }
  return catalog;
}
