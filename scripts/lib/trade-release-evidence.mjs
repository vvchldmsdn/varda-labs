import { readFileSync } from 'node:fs';

const commands = '0072_native_trade_commands';
const cutoff = '0073_holdings_cutoff_boundary';

// Derive the expected schema from the verified applied frontier, never the
// database's own constraint text. Preflight can still be on an older release.
export async function verifyTradeRelease(query, tag) {
  // The private research schema has no authority to change the trade catalog.
  if (tag === "0074_forecast_research") tag = cutoff;
  const catalog = JSON.parse(readFileSync(new URL('../fixtures/preview-release-catalog.json', import.meta.url), 'utf8'));
  if (tag !== commands && tag !== cutoff) return catalog;
  const expected = [[commands, 'apply_native_trade_revision(uuid,uuid,jsonb,jsonb)', true]];
  if (tag === cutoff) {
    expected.push([cutoff, 'enqueue_holdings_snapshot_revision()', false]);
    const dates = catalog.constraints.find(c => c.table_name === 'account_history_reviews' && c.name === 'account_history_reviews_dates_check');
    dates.definition = 'CHECK (((end_date >= start_date) AND ((end_date - start_date) < 3660)))';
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
      and tgfoid='public.enqueue_holdings_snapshot_revision()'::regprocedure) as enabled`);
  if (!guard?.valid || !guard.enabled) throw new Error('trade_revision_guard_mismatch');
  return catalog;
}
