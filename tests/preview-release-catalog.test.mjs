import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { readPreviewReleaseCatalog, assertPreviewReleaseCatalog, readPreviewProtectedContent, assertPreviewProtectedContentPreserved, PREVIEW_PROTECTED_TABLES } from '../scripts/lib/preview-release-catalog.mjs';

const expected = JSON.parse(readFileSync(new URL('../scripts/fixtures/preview-release-catalog.json', import.meta.url), 'utf8'));
test('Preview current catalog attests actual activity, contribution, performance and reviewed-history SQL', async () => {
  const db = new PGlite();
  try {
    await db.exec(`create role varda_tenant_app; create table app_users(id uuid primary key); create table accounts(id uuid primary key,canonical_owner_user_id uuid,is_active boolean); create function investment_plan_tenant_active() returns boolean language sql as 'select false';`);
    await db.exec('create table daily_portfolio_snapshots(id uuid primary key); alter table accounts add unique(id,canonical_owner_user_id)');
    for (const tag of ['0047_member_activity','0064_contribution_effects','0065_snapshot_closing_performance','0066_account_history_reviews','0067_daily_valuation_fx']) await db.exec(readFileSync(new URL(`../drizzle/${tag}.sql`, import.meta.url), 'utf8').replaceAll('--> statement-breakpoint',''));
    const read = () => readPreviewReleaseCatalog(async q => (await db.query(q)).rows);
    assertPreviewReleaseCatalog(await read(), expected);
    for (const sql of [
      'alter table member_activity_daily no force row level security',
      'alter table member_activity_profiles alter column display_name type varchar(200)',
      'grant select on member_activity_profiles to varda_tenant_app',
      'alter table contribution_effects disable trigger contribution_effects_preserve_basis',
      'drop policy contribution_effects_tenant_v1 on contribution_effects',
      'alter table contribution_effects alter column document drop not null',
      'alter table contribution_effects drop constraint contribution_effects_revision_check',
      'drop index contribution_effects_owner_account_idx',
      'alter table daily_portfolio_snapshots drop column closing_performance',
      'alter table daily_portfolio_snapshots alter column closing_performance set not null',
      "alter table daily_portfolio_snapshots alter column closing_performance set default '{}'::jsonb",
      'alter table daily_portfolio_snapshots alter column closing_performance type json using closing_performance::json',
      'alter table account_history_reviews disable row level security',
      'alter policy account_history_reviews_owner on account_history_reviews using (true)',
      'grant select(evidence) on account_history_reviews to varda_tenant_app',
      'grant select(points) on account_history_reviews to public',
      'revoke select(points) on account_history_reviews from varda_tenant_app',
      'grant update on account_history_reviews to varda_tenant_app',
      'alter table account_history_reviews disable trigger account_history_reviews_immutable',
      'drop index account_history_reviews_latest',
      'alter table daily_valuation_fx disable trigger daily_valuation_fx_immutable',
      'grant insert on daily_valuation_fx to varda_tenant_app',
    ]) {
      await db.exec('begin');
      try {
        await db.exec(sql);
        const changed = await read();
        assert.throws(() => assertPreviewReleaseCatalog(changed, expected), /schema evidence differs/);
      } finally { await db.exec('rollback'); }
    }
  } finally { await db.close(); }
});

test('Preview preservation detects edited content even when every row count is unchanged', async () => {
  const db = new PGlite();
  try {
    for (const table of PREVIEW_PROTECTED_TABLES) await db.exec(`create table ${table}(id integer primary key, quantity numeric); insert into ${table} values(1,1.234567);`);
    const read = () => readPreviewProtectedContent(async q => (await db.query(q)).rows);
    const before = await read();
    assertPreviewProtectedContentPreserved(before, await read());
    await db.exec('update event_ledger_entries set quantity=9 where id=1');
    const after = await read();
    assert.deepEqual(before.map(r => r.row_count), after.map(r => r.row_count));
    assert.throws(() => assertPreviewProtectedContentPreserved(before, after), /changed protected row content/);
    assert.throws(() => assertPreviewProtectedContentPreserved([], []), /incomplete/);
  } finally { await db.close(); }
});

test('trade release verifies 0071–0077, preserves existing holdings and refuses schema or privilege drift', async () => {
  const {verifyTradeRelease} = await import('../scripts/lib/trade-release-evidence.mjs');
  const {verifyPublishedIdentityGuard} = await import('../scripts/migrate-reviewed-archived-identity.mjs');
  const db = new PGlite();
  try {
    await db.exec('create role varda_tenant_app');
    const query = async text => (await db.query(text)).rows;
    const journal = JSON.parse(readFileSync('drizzle/meta/_journal.json', 'utf8'));
    let beforeClosure;
    for (const {tag,idx} of journal.entries) {
      await db.exec(readFileSync('drizzle/' + tag + '.sql','utf8'));
      if (idx < 71 || idx > 77) continue;
      await verifyPublishedIdentityGuard(db, tag);
      const catalog = await verifyTradeRelease(query, tag);
      assertPreviewReleaseCatalog(await readPreviewReleaseCatalog(query),catalog);
      if (idx === 74) {
        await db.exec(`with member as (
            insert into app_users(id,status) values(gen_random_uuid(),'active') returning id
          ), account as (
            insert into accounts(canonical_owner_user_id,code,name,account_type)
            select id,'fixture','Example','brokerage' from member returning id,canonical_owner_user_id
          ), asset as (
            insert into assets(canonical_owner_user_id,account_id,account,name,ticker,market,currency,quantity,current_price)
            select canonical_owner_user_id,id,'fixture','Example','SYN','us','USD',2.123456,30 from account
            returning id,canonical_owner_user_id,account_id,quantity,current_price,currency
          )
          insert into holding_onboarding_evidence(canonical_owner_user_id,account_id,asset_id,quantity,current_price,currency,price_source,recorded_at)
          select canonical_owner_user_id,account_id,id,quantity,current_price,currency,'manual','2025-02-01T00:00:00Z' from asset`);
        beforeClosure = await readPreviewProtectedContent(query);
        assert.equal(beforeClosure.find(r => r.table_name === 'holding_onboarding_evidence').row_count, '1');
      }
      if (idx >= 75) assertPreviewProtectedContentPreserved(beforeClosure, await readPreviewProtectedContent(query));
    }
    await db.exec('update assets set quantity=2.12345601');
    const changedQuantity = await readPreviewProtectedContent(query);
    assert.throws(() => assertPreviewProtectedContentPreserved(beforeClosure, changedQuantity), /changed protected row content/);
    await db.exec('update assets set quantity=2.123456');
    assertPreviewProtectedContentPreserved(beforeClosure, await readPreviewProtectedContent(query));
    await db.exec("update holding_onboarding_evidence set balance_date = date '2025-01-31'");
    const dated = await readPreviewProtectedContent(query);
    assert.throws(() => assertPreviewProtectedContentPreserved(beforeClosure, dated), /changed protected row content/);
    await db.exec('update holding_onboarding_evidence set balance_date = null, current_price = 31');
    const repriced = await readPreviewProtectedContent(query);
    assert.throws(() => assertPreviewProtectedContentPreserved(beforeClosure, repriced), /changed protected row content/);

    const latest = '0077_native_quantity_precision';
    const catalog = await verifyTradeRelease(query, latest);
    await db.exec('alter function public.preserve_account_history_review() reset search_path');
    const changed = await readPreviewReleaseCatalog(query);
    assert.throws(() => assertPreviewReleaseCatalog(changed, catalog), /schema evidence differs: functions/);
    await db.exec('alter table holding_state_corrections alter column previous_quantity type numeric(20,6)');
    await assert.rejects(verifyTradeRelease(query, latest), /holding_quantity_schema_mismatch/);
    await db.exec('alter table holding_onboarding_evidence drop column balance_date');
    await assert.rejects(verifyTradeRelease(query, latest), /opening_balance_schema_mismatch/);
    await db.exec('grant execute on function enqueue_holdings_snapshot_revision() to public');
    await assert.rejects(verifyTradeRelease(query,'0073_holdings_cutoff_boundary'), /trade_function_mismatch/);
    await assert.rejects(verifyTradeRelease(query,'0074_forecast_research'), /trade_function_mismatch/);
    await assert.rejects(verifyTradeRelease(query,'0075_member_closure'), /trade_function_mismatch/);
    await assert.rejects(verifyTradeRelease(query,latest), /trade_function_mismatch/);
  } finally { await db.close(); }
});
