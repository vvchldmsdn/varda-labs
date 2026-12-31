import {confirmOrder} from './lib/confirm-trade-order.mjs';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { writeFile, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, expect } from '@playwright/test';
import { drizzle } from 'drizzle-orm/node-postgres';
import { importWithPorts } from '../tests/helpers/import-with-ports.mjs';
import { sqlTransport } from './krw-usd-rc-rehearsal.mjs';
import { childEnvironment } from './reliability-ci.mjs';
import { runContributionUiCases, runLegacyContributionUiCase } from './reliability-contribution-ui-cases.mjs';
import { fillExecutedTrade } from './reliability-trade-ui-helpers.mjs';
import { seedFixtureClosingFx } from '../tests/helpers/closing-valuation-fx.mjs';
import { runUiContextCases } from './ui-convergence-fullapp-cases.mjs';
import { runAutoRefreshUiCases } from './reliability-auto-refresh-ui-cases.mjs';
import { runOnboardingQaCases } from './reliability-onboarding-qa-cases.mjs';
import { runSavedPlanFeedbackCases } from './reliability-saved-plan-feedback-cases.mjs';
import { runTradeRevisionCases } from './reliability-fullapp-trade-revisions.mjs';

/** Neon wire transport only. The app's SQL, tenant roles, transactions and RLS are unchanged. */
export function createSqlBridge({ worker, tenant, connectionStrings, token, unavailable }) {
  return createServer(async (request, response) => {
    const respond = (status, value) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(value)); };
    if (request.url !== '/sql' || request.method !== 'POST' || request.headers['x-cairn-test-bridge'] !== token) return respond(403, { message: 'invalid_test_transport' });
    const key = request.headers['neon-connection-string'];
    const pool = key === connectionStrings[0] ? worker : key === connectionStrings[1] ? tenant : null;
    if (!pool) return respond(403, { message: 'unreviewed_database' });
    let client;
    try {
      const chunks = []; let bytes = 0;
      for await (const chunk of request) { bytes += chunk.length; assert.ok(bytes < 24 * 1024 * 1024); chunks.push(chunk); }
      const body = JSON.parse(Buffer.concat(chunks).toString());
      if (unavailable?.(body.query)) return respond(503, {message:'synthetic_read_unavailable'});
      client = await pool.connect();
      const multiple = Array.isArray(body.queries);
      if (multiple) {
        const level = request.headers['neon-batch-isolation-level'] ?? 'ReadCommitted';
        const levels = { ReadCommitted: 'READ COMMITTED', RepeatableRead: 'REPEATABLE READ', Serializable: 'SERIALIZABLE' };
        assert.ok(levels[level]);
        await client.query(`BEGIN ISOLATION LEVEL ${levels[level]}${request.headers['neon-batch-read-only'] === 'true' ? ' READ ONLY' : ''}`);
      }
      const results = [];
      for (const query of multiple ? body.queries : [body]) {
        const result = await client.query({ text: query.query, values: query.params ?? [], rowMode: 'array', types: { getTypeParser: () => value => value } });
        results.push({ rows: result.rows, fields: result.fields.map(field => ({ name: field.name, dataTypeID: field.dataTypeID })), rowCount: result.rowCount, command: result.command, rowAsArray: true });
      }
      if (multiple) await client.query('COMMIT');
      respond(200, multiple ? { results } : results[0]);
    } catch (error) {
      if (client) await client.query('ROLLBACK').catch(() => {});
      // SQL text and values are never placed in server logs or reports.
      respond(400, { message: 'synthetic_database_query_failed', code: error.code ?? 'TEST_TRANSPORT_FAILED' });
    } finally { client?.release(); }
  });
}

async function port() {
  const server = createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const value = server.address().port; await new Promise(resolve => server.close(resolve)); return value;
}

export async function runFullAppCases({ admin, worker, tenant, report, output, stage, browserCache }) {
  const owner = randomUUID(), other = randomUUID(), account = randomUUID(), asset = randomUUID();
  const otherAccount = randomUUID(), otherAsset = randomUUID(), legacyOwner = randomUUID(), legacyAccount = randomUUID(), legacyAsset = randomUUID();
  const autoRefreshOwner = randomUUID();
  const identities = { [randomBytes(24).toString('hex')]: owner, [randomBytes(24).toString('hex')]: other, [randomBytes(24).toString('hex')]: legacyOwner, [randomBytes(24).toString('hex')]: autoRefreshOwner };
  const revisionOwner = randomUUID(), revisionToken = randomBytes(24).toString('hex');
  identities[revisionToken] = revisionOwner;
  const sessionTokens = Object.keys(identities);
  const context = { ownerUserId: owner, role: 'user' };
  const sql = sqlTransport(worker, new Set()), tenantSql = sqlTransport(tenant, new Set());
  const [ledger, snapshots, cutoff, legacySnapshots, closingRates] = await importWithPorts(['src/db/queries/native-portfolio-ledger.ts', 'src/db/queries/native-portfolio-snapshots.ts', 'src/lib/snapshots/native-cutoff-evidence.ts', 'src/lib/snapshots/daily.ts', 'src/db/queries/daily-valuation-fx.ts'], {
    '@/db/client': { sqlClient: sql, db: drizzle(worker) }, '@/db/tenant-client': { getTenantSqlClient: () => tenantSql },
  });
  async function seedClosingRate(serviceDate) {
    const fx = await seedFixtureClosingFx(admin, serviceDate, '1400');
    const stored = await closingRates.loadDailyValuationFx(serviceDate);
    assert.equal(stored?.id, fx.fixing.id);
    assert.equal(Number(stored.rate), Number(fx.rate));
    return fx;
  }
  const now = new Date(), quoteAt = new Date(now.getTime() - 3600000).toISOString();
  await admin.query("insert into app_users(id,status,role) values($1,'active','user'),($2,'active','user')", [owner, other]);
  await admin.query("insert into auth_identities(app_user_id,provider,provider_subject) values($1::uuid,'neon_auth',$1::text),($2::uuid,'neon_auth',$2::text)", [owner, other]);
  for (const row of [{ id: account, owner, asset, code: 'brokerage', name: 'Synthetic USD', currency: 'USD', ticker: 'TESTUSD', market: 'us', price: 100 },
    { id: otherAccount, owner: other, asset: otherAsset, code: 'brokerage', name: 'Synthetic KRW', currency: 'KRW', ticker: 'TESTKR', market: 'korea', price: 10000 }]) {
    await admin.query("insert into accounts(id,canonical_owner_user_id,code,name,account_type,currency) values($1,$2,$3,$4,'brokerage',$5)", [row.id, row.owner, row.code, row.name, row.currency]);
    await admin.query("insert into assets(id,canonical_owner_user_id,account_id,account,name,ticker,market,currency,asset_type,category,quantity,current_price,price_source,price_status,price_quote_type,price_as_of,price_fetched_at) values($1,$2,$3,$4,$5,$6,$7,$8,'stock','국내주식',10,$9,'kis','ok','close',$10,$10)", [row.asset, row.owner, row.id, row.code, row.name + ' holding', row.ticker, row.market, row.currency, row.price, quoteAt]);
    const result = await ledger.writeNativeMutation({ ownerUserId: row.owner, role: 'user' }, { operationId: randomUUID(), accountId: row.id, expectedSequence: null,
      opening: { at: '2026-08-01T00:00:00Z', cash: { KRW: row.currency === 'KRW' ? '100000' : '0', USD: row.currency === 'USD' ? '1000' : '0' }, positions: [{ assetId: row.asset, currency: row.currency, quantity: '10', costLots: null }] } });
    assert.equal(result.status, 'created');
  }
  await admin.query("insert into app_users(id,status,role) values($1,'active','user')", [legacyOwner]);
  await admin.query("insert into auth_identities(app_user_id,provider,provider_subject) values($1::uuid,'neon_auth',$1::text)", [legacyOwner]);
  await admin.query("insert into accounts(id,canonical_owner_user_id,code,name,account_type,currency,created_at,updated_at) values($1,$2,'brokerage','Synthetic legacy','brokerage','KRW','2026-08-01','2026-08-01')", [legacyAccount, legacyOwner]);
  await admin.query("insert into assets(id,canonical_owner_user_id,account_id,account,name,ticker,market,currency,asset_type,category,quantity,current_price,price_source,price_status,price_quote_type,price_as_of,price_fetched_at,created_at,updated_at) values($1,$2,$3,'brokerage','Synthetic legacy holding','999998','korea','KRW','stock','국내주식',10,120,'kis','ok','live',$4,$4,'2026-08-01','2026-08-01')", [legacyAsset, legacyOwner, legacyAccount,quoteAt]);
  for (const row of [{ date: '2026-08-04', price: 110, snapshotDate: '2026-08-05' }, { date: '2026-08-05', price: 120, snapshotDate: '2026-08-06' }]) {
    await admin.query("insert into asset_price_snapshots(ticker,market,currency,date,close_price,source,fetched_at) values('999998','korea','KRW',$1,$2,'kis',$3)", [row.date, row.price, `${row.date}T21:00:00Z`]);
    await admin.query("insert into live_price_quotes(ticker,market,currency,price,source,provider,quote_type,status,price_as_of,fetched_at) values('999998','korea','KRW',$1,'kis','kis','live','ok',$2,$2) on conflict(market,ticker,provider) do update set price=excluded.price,price_as_of=excluded.price_as_of,fetched_at=excluded.fetched_at", [row.price, `${row.date}T21:59:59Z`]);
    await admin.query("insert into fx_rates(date,usdkrw,source,status,observed_at,fetched_at,rate_kind) values($1,1400,'synthetic','ok',$2,$2,'spot') on conflict do nothing", [row.date, `${row.date}T21:00:00Z`]);
    await seedClosingRate(row.snapshotDate);
    const result = await legacySnapshots.runDailySnapshot({ tenantContext: { ownerUserId: legacyOwner, role: 'user' }, dryRun: false, snapshotDate: row.snapshotDate, now: new Date(`${row.snapshotDate}T01:00:00Z`), account: 'brokerage' });
    assert.equal(result.writeReady, true);
  }
  assert.deepEqual((await admin.query('select total_market_value::text from daily_portfolio_snapshots where account_id=$1 order by snapshot_date', [legacyAccount])).rows.map(row => Number(row.total_market_value)), [1100, 1200]);
  await admin.query("select set_trade_reliability_mode('compatible','Synthetic full-app rehearsal')");
  const secrets = [randomBytes(24).toString('hex'), randomBytes(24).toString('hex')];
  const connectionStrings = [`postgresql://rc_writer:${secrets[0]}@ep-cairn-fullapp.synthetic.neon.tech/postgres`, `postgresql://varda_tenant_app:${secrets[1]}@ep-cairn-fullapp.synthetic.neon.tech/postgres`];
  const token = randomBytes(24).toString('hex');
  let simulateScopeOutage = false;
  const bridge = createSqlBridge({ worker, tenant, connectionStrings, token,
    unavailable: query => simulateScopeOutage && typeof query === 'string' && /from "accounts"/i.test(query) });
  await new Promise(resolve => bridge.listen(0, '127.0.0.1', resolve));
  const bridgeUrl = `http://127.0.0.1:${bridge.address().port}/sql`;
  const transportFile = path.join(output, 'local-transport.json');
  await writeFile(transportFile, JSON.stringify({ bridge: bridgeUrl, connectionStrings, token }), { mode: 0o600 });
  const environment = { ...childEnvironment(process.env, stage, 'browser-journeys', browserCache), NODE_ENV: 'production',
    DATABASE_URL: connectionStrings[0], DATABASE_URL_UNPOOLED: connectionStrings[0], TENANT_DATABASE_URL: connectionStrings[1],
    CAIRN_FULLAPP_IDENTITIES: JSON.stringify(identities), CAIRN_FULLAPP_TRANSPORT_FILE: transportFile, NATIVE_LEDGER_ROLLOUT: 'qa', NATIVE_LEDGER_QA_OWNERS: `${owner},${other},${legacyOwner},${revisionOwner}` };
  environment.NODE_OPTIONS += ` --import=${pathToFileURL(path.join(stage, 'scripts/reliability-fullapp-preload.mjs')).href}`;
  // Next normalizes loopback Request.url to localhost. Keep browser Origin equal
  // to the actual route origin so the unchanged same-origin guard is exercised.
  const appPort = await port(), url = `http://localhost:${appPort}`;
  const logfile = createWriteStream(path.join(output, 'next.log'));
  const server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', String(appPort)],
    { cwd: stage, env: environment, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.pipe(logfile, { end: false }); server.stderr.pipe(logfile, { end: false });
  const browser = await chromium.launch({ headless: true }); let page;
  const browserContext = await browser.newContext({ viewport: { width: 1440, height: 900 }, timezoneId: 'Asia/Seoul' });
  await browserContext.route('**/*', route => ['127.0.0.1', 'localhost'].includes(new URL(route.request().url()).hostname) ? route.continue() : route.abort());
  const readState = async () => (await ledger.readNativeLedger(context, account)).accounts[0].state;
  const setIdentity = async token => { await browserContext.clearCookies(); if (token) await browserContext.addCookies([{ name: 'cairn_fullapp_identity', value: token, url, httpOnly: true, sameSite: 'Lax' }]); };
  async function visitAccountEvents(accountName) {
    await page.goto(url + '/portfolio/events?account=all');
    await expect(page.getByRole('heading', { name: '내 계좌에 연결된 거래와 자산 변경 기록', exact: true })).toBeVisible();
    await expect(page.locator('body')).toContainText(accountName);
  }
  async function visitValuation(route) {
    await page.goto(url + route);
    // Streamed Next markup can contain values before it becomes visible.
    await expect(page.getByRole('region', { name: '현재 평가', exact: true })).toBeVisible();
    if (route.startsWith('/history')) await expect(page.getByRole('heading', { name: '확인된 평가 기록', exact: true })).toBeVisible();
    if (route.startsWith('/today')) await expect(page.getByRole('heading', { name: '무엇이 변했나요?', exact: true })).toBeVisible();
  }
  async function check(name, callback) {
    const row = { name, status: 'FAIL' }; report.cases.push(row);
    try {
      await callback();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'Actual app page has horizontal overflow');
      row.viewport = page.viewportSize(); row.status = 'PASS';
    }
    catch (error) { await page?.screenshot({ path: path.join(output, 'failure.png'), fullPage: true }); if (page) await writeFile(path.join(output, 'failure-visible.txt'), await page.locator('body').innerText()); throw error; }
  }
  try {
    for (let attempt = 0; attempt < 120; attempt++) {
      if (server.exitCode !== null) throw new Error('Next production server exited');
      try { if ((await fetch(url + '/start')).ok) break; } catch { /* readiness only */ }
      if (attempt === 119) throw new Error('Next production server did not start');
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    page = await browserContext.newPage();
    page.on('response', async response => {
      if (new URL(response.url()).pathname !== '/api/portfolio/ledger' || response.status() < 400) return;
      const body = await response.json().catch(() => ({}));
      (report.ledgerHttpFailures ??= []).push({ status: response.status(), method: response.request().method(), error: body.error ?? 'non_json_error' });
    });
    await setIdentity(sessionTokens[0]);
    if (process.env.CAIRN_NAV_BENCHMARK === '1') {
      const { benchmarkBetaNavigation } = await import('./beta-navigation-benchmark.mjs');
      await benchmarkBetaNavigation({page,url,bridge,output,scopeOutage:value=>{simulateScopeOutage=value;}});
      await page.setViewportSize({ width:1440, height:900 });
    }
    const usdQuantity = async () => (await readState()).positions[0].quantity;
    const krwQuantity = async () => (await ledger.readNativeLedger({ ownerUserId: other, role:'user' },otherAccount)).accounts[0].state.positions[0].quantity;
    await check('fullapp-native-home-quick-buy-sell-clock-skew-real-router-refresh', async () => {
      await page.clock.install({ time: new Date(Date.now() + 60_000) });
      await visitValuation('/?currency=USD');
      await expect(page.getByRole('button', { name: 'TESTUSD 매수', exact: true })).toBeVisible();
      await expect(page.getByRole('region', { name: '현재 평가' })).toContainText('1,000.00');
      await page.getByRole('button', { name: 'TESTUSD 매수', exact: true }).click();
      const dialog = page.getByRole('dialog'); await expect(dialog).toBeVisible();
      await fillExecutedTrade(dialog, '2', '200');
      const buyResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/portfolio/ledger' && response.request().method() === 'POST' && !!response.request().postDataJSON()?.mutation);
      await dialog.getByRole('button', { name: '매수 기록 저장', exact: true }).click();
      assert.equal((await buyResponse).status(), 201, 'Fast device clock must not reject the default trade time');
      await expect(dialog).not.toBeVisible(); assert.equal((await readState()).positions[0].quantity, '12');
      await expect(page.getByRole('region', { name: '보유자산' })).toContainText('1,200.00');
      await page.clock.setSystemTime(new Date(Date.now() - 60_000));
      await page.getByRole('button', { name: 'TESTUSD 매도', exact: true }).click();
      await fillExecutedTrade(dialog, '1', '110');
      await confirmOrder(page, dialog, dialog.getByRole('button', {name:'매도 기록 저장',exact:true}), usdQuantity);
      const sellResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/portfolio/ledger' && response.request().method() === 'POST' && !!response.request().postDataJSON()?.mutation);
      await dialog.getByRole('button', { name: '매도 기록 저장', exact: true }).click();
      assert.equal((await sellResponse).status(), 201, 'Slow device clock must not reject the default trade time');
      await expect(dialog).not.toBeVisible(); assert.equal((await readState()).positions[0].quantity, '11'); assert.equal((await readState()).cash.USD, '1000');
      await expect(page.getByRole('region', { name: '현재 평가' })).toContainText('1,100.00');
      await page.screenshot({ path: path.join(output, 'desktop-home.png'), fullPage: true });
      await page.clock.setSystemTime(new Date());
    });
    await check('fullapp-transactions-today-history-native-missing-evidence', async () => {
      await visitAccountEvents('Synthetic USD');
      await visitValuation('/today?currency=USD'); await expect(page.getByRole('region', { name: '현재 평가' })).toContainText('1,100.00');
      await visitValuation('/history?currency=USD');
      await expect(page.locator('body')).toContainText('과거 수량과 가격 시각이 확인돼야');
      await page.screenshot({ path: path.join(output, 'desktop-history-missing.png'), fullPage: true });
    });
    await check('fullapp-postcommit-response-loss-refresh-identity-return-exactly-one', async () => {
      let lost = true;
      await page.route('**/api/portfolio/ledger', async route => {
        const request = route.request();
        if (lost && request.method() === 'POST' && request.postDataJSON()?.mutation?.history?.afterEventId) { const response=await route.fetch(); assert.equal(response.status(),201); await route.abort('failed'); }
        else await route.continue();
      });
      await page.goto(url + `/portfolio/ledger?accountId=${account}&assetId=${asset}&action=buy`);
      await fillExecutedTrade(page, '1', '100');
      await confirmOrder(page, page, page.getByRole('button', {name:'매수 기록 저장',exact:true}), usdQuantity);
      await page.getByRole('button', { name: '매수 기록 저장', exact: true }).click();
      await expect(page.getByText('저장 결과를 확인하지 못했어요.', { exact: false })).toBeVisible();
      assert.equal((await readState()).positions[0].quantity, '12');
      await setIdentity(null); lost = false; await page.reload(); await expect(page).toHaveURL(/\/auth\/sign-in/);
      await setIdentity(sessionTokens[0]); await page.goto(url + `/portfolio/ledger?accountId=${account}&assetId=${asset}&action=buy`);
      await expect(page.getByText('기록했어요. 홈에서 변경된 보유 정보를 확인할 수 있어요.', { exact: true })).toBeVisible();
      assert.equal((await readState()).positions[0].quantity, '12'); assert.equal((await readState()).sequence, 3);
      await page.unroute('**/api/portfolio/ledger');
    });
    await check('fullapp-historical-entry-invalidates-and-rebuilds-real-cutoff-history', async () => {
      const serviceDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.now() - 86400000));
      const cutoffAt = new Date(`${serviceDate}T07:00:00+09:00`).toISOString();
      const observedAt = new Date(Date.parse(cutoffAt) - 60000).toISOString();
      const fixing = await seedClosingRate(serviceDate);
      const evidence = { ownerId: owner, reporting: 'USD', asOf: now.toISOString(),
        current: { at: now.toISOString(), source: 'synthetic_test_observation', scopeComplete: true, positions: [{ id: asset, ownerId: owner, accountId: account, kind: 'holding', name: 'Synthetic USD holding', ticker: 'TESTUSD', market: 'us',
          observation: { quantity: '12', price: '100', currency: 'USD', at: observedAt, priceObservedAt: observedAt, priceFetchedAt: observedAt, basis: 'raw', source: 'kis' } }] }, history: [], trades: null, fx: [fixing], maxPriceAgeMs: 86400000, maxFxAgeMs: 86400000 };
      const initial = cutoff.buildNativeCutoffEvidence(evidence, await ledger.readNativeLedger(context, account), serviceDate, now.toISOString());
      assert.equal(initial.current.positions.find(row => row.id === asset).observation.quantity, '10');
      assert.equal((await snapshots.saveNativeCutoffSnapshots(context, initial, serviceDate, now.toISOString())).created, 1);
      await visitValuation('/history?currency=USD');
      await expect(page.locator('body')).toContainText('2,000.00');
      await page.goto(url + `/portfolio/ledger?accountId=${account}&assetId=${asset}&action=buy`);
      await fillExecutedTrade(page, '1', '100');
      await page.locator('input[name="tradeDate"]').fill('2026-08-02');
      await page.getByRole('button', { name: '매수 기록 저장', exact: true }).click();
      await expect(page.getByText('기록했어요. 홈에서 변경된 보유 정보를 확인할 수 있어요.', { exact: true })).toBeVisible();
      const revised = await ledger.readNativeLedger(context, account);
      assert.equal(revised.accounts[0].state.positions[0].quantity, '13'); assert.equal(revised.accounts[0].state.cash.USD, '1000');
      assert.equal(revised.snapshots.length, 0, 'A superseded capture must disappear before rebuilding');
      await visitValuation('/history?currency=USD'); await expect(page.locator('body')).toContainText('과거 수량과 가격 시각이 확인돼야');
      const observations = await ledger.readNativeSnapshotObservations(context, account);
      const archivedOnly = { ...evidence, current: { ...evidence.current, positions: [] } };
      assert.equal(cutoff.buildNativeCutoffEvidence(archivedOnly, { ...revised, observations }, serviceDate, now.toISOString()), null,
        'Execution alone cannot establish a historical cash-inclusive snapshot');
      // Simulate receiving verified settlement evidence for the legacy ledger.
      // Correct exactly the backdated fill, preserving the later execution-only entries.
      const fill = revised.entries.find(row => row.data.event.dateEvidence?.reportedDate === '2026-08-02');
      assert.ok(fill, 'Expected one historical fill for August 2');
      assert.equal(fill.data.event.settlementStatus, 'unconfirmed');
      const { at, dateEvidence, executionTotal } = fill.data.event;
      assert.deepEqual(executionTotal, { currency: 'USD', amount: '100' });
      const corrected = await ledger.writeNativeMutation(context, {
        operationId: randomUUID(), accountId: account, expectedSequence: revised.accounts[0].state.sequence,
        event: { type: 'buy', assetId: asset, currency: 'USD', quantity: '1', at, dateEvidence,
          executionTotal, settlement: { currency: 'USD', amount: '100' },
          fee: { currency: 'USD', amount: '0' }, tax: { currency: 'USD', amount: '0' } },
        history: { replaces: fill.id, reason: 'Synthetic confirmed settlement', notInOpening: true },
      });
      assert.equal(corrected.status, 'created');
      const confirmed = await ledger.readNativeLedger(context, account);
      assert.equal(confirmed.accounts[0].state.positions[0].quantity, '13');
      assert.equal(confirmed.accounts[0].state.cash.USD, '900');
      const rebuilt = cutoff.buildNativeCutoffEvidence(archivedOnly, { ...confirmed, observations }, serviceDate, now.toISOString());
      assert.equal(rebuilt.current.positions.find(row => row.id === asset).observation.quantity, '11');
      assert.equal((await snapshots.saveNativeCutoffSnapshots(context, rebuilt, serviceDate, now.toISOString())).created, 1);
      await visitValuation('/?currency=USD'); await expect(page.getByRole('region', { name: '보유자산' })).toContainText('1,300.00');
      await visitValuation('/today?currency=USD'); await expect(page.getByRole('region', { name: '현재 평가' })).toContainText('1,300.00');
      await visitValuation('/history?currency=USD'); await expect(page.locator('body')).toContainText('2,000.00');
      await expect(page.locator('body')).not.toContainText('과거 수량과 가격 시각이 확인돼야');
      await page.screenshot({ path: path.join(output, 'desktop-rebuilt-history.png'), fullPage: true });
    });
    await check('fullapp-expired-local-input-keeps-server-operation-fence', async () => {
      const operationId = randomUUID();
      const identity = await (await browserContext.request.get(url + '/api/portfolio/ledger')).json();
      const storageKey = 'cairn:pending-trade:v1:' + identity.sessionKey;
      const before = await readState();
      await page.evaluate(({ storageKey, draft }) => localStorage.setItem(storageKey, JSON.stringify(draft)), { storageKey,
        draft: { sessionKey: identity.sessionKey, savedAt: Date.now() - 25 * 3600000,
          mutation: { operationId, accountId: account, expectedSequence: before.sequence, event: { type: 'buy', at: new Date().toISOString(), assetId: asset, currency: 'USD', quantity: '1', settlement: { currency: 'USD', amount: '100' } } } } });
      await page.goto(url + `/portfolio/ledger?accountId=${account}&assetId=${asset}&action=buy`);
      await expect(page.getByRole('button', { name: '미저장 요청 종료', exact: true })).toBeVisible();
      const expired = JSON.parse(await page.evaluate(key => localStorage.getItem(key), storageKey));
      assert.equal(expired.operationId, operationId); assert.equal(expired.mutation, undefined);
      await page.getByRole('button', { name: '미저장 요청 종료', exact: true }).click();
      await expect(page.getByRole('button', { name: '매수 기록 저장', exact: true })).toBeEnabled();
      assert.equal(await ledger.readNativeOperation(context, operationId), 'cancelled');
      await page.reload(); assert.deepEqual(await readState(), before);
      assert.equal(await ledger.readNativeOperation(context, operationId), 'cancelled');
    });
    await check('fullapp-owner-switch-mobile-refresh-and-no-overflow', async () => {
      await setIdentity(sessionTokens[1]); await visitValuation('/?currency=KRW');
      await expect(page.getByRole('button', { name: 'Synthetic KRW holding 매수', exact: true })).toBeVisible();
      await expect(page.locator('body')).not.toContainText('Synthetic USD');
      await expect(page.getByRole('region', { name: '현재 평가' })).toContainText('100,000');
      await page.setViewportSize({ width: 390, height: 844 }); await page.reload();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await page.getByRole('button', { name: 'Synthetic KRW holding 매수', exact: true }).click();
      const dialog = page.getByRole('dialog'); await expect(dialog).toBeVisible();
      await fillExecutedTrade(dialog, '1', '10000');
      await page.screenshot({ path: path.join(output, 'mobile-krw-trade.png'), fullPage: true });
      await dialog.getByRole('button', { name: '매수 기록 저장', exact: true }).click(); await expect(dialog).not.toBeVisible();
      await expect(page.getByRole('region', { name: '보유자산' })).toContainText('110,000');
      await page.getByRole('button', { name: 'Synthetic KRW holding 매도', exact: true }).click();
      await fillExecutedTrade(dialog, '1', '11000');
      await confirmOrder(page, dialog, dialog.getByRole('button',{name:'매도 기록 저장',exact:true}), krwQuantity);
      await dialog.getByRole('button', { name: '매도 기록 저장', exact: true }).click(); await expect(dialog).not.toBeVisible();
      const otherState = (await ledger.readNativeLedger({ ownerUserId: other, role: 'user' }, otherAccount)).accounts[0].state;
      assert.equal(otherState.positions[0].quantity, '10'); assert.equal(otherState.cash.KRW, '100000');
      await expect(page.getByRole('region', { name: '현재 평가' })).toContainText('100,000');
      await page.setViewportSize({ width: 320, height: 844 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await page.screenshot({ path: path.join(output, 'mobile-320-home.png'), fullPage: true });
      await visitAccountEvents('Synthetic KRW');
      await visitValuation('/today?currency=KRW'); await expect(page.getByRole('region', { name: '현재 평가' })).toContainText('100,000');
      await visitValuation('/history?currency=KRW');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    });
    await runContributionUiCases({page,check,admin,owner:other,account:otherAccount,asset:otherAsset,url,output});
    await check('fullapp-journey-owner-refresh-clears-prior-plan-client-state', async () => {
      const isPlanRead=r=>new URL(r.url()).pathname==='/api/native-contribution-plans'&&r.request().method()==='GET';
      const priorRead=page.waitForResponse(isPlanRead);
      await page.goto(url + '/additional-contribution/plan?scope=account%3A'+otherAccount+'&currency=KRW');
      const priorSession=(await (await priorRead).json()).sessionKey;
      const planner=page.getByRole('region',{name:'추가 투자 계획',exact:true});
      let allScopeReads=0;
      const observeRead=request=>{if(new URL(request.url()).pathname==='/api/native-contribution-plans'&&new URL(request.url()).searchParams.get('scope')==='all')allScopeReads++;};
      page.on('request',observeRead);
      await page.goto(url + '/additional-contribution/plan?scope=all&currency=KRW');
      await expect(planner.getByRole('status')).toContainText('투자할 계좌 하나를 선택해 주세요.');
      await expect(planner.getByRole('navigation',{name:'투자할 계좌 선택'})).toContainText('Synthetic KRW');
      await setIdentity(sessionTokens[0]);
      await page.evaluate(()=>window.dispatchEvent(new Event('cairn-fullapp-refresh')));
      await expect(planner.getByRole('navigation',{name:'투자할 계좌 선택'})).toContainText('Synthetic USD');
      await expect(planner.getByRole('heading',{name:'저장한 계획',exact:true})).not.toBeVisible();
      await expect(planner).not.toContainText('Synthetic KRW');
      assert.equal(allScopeReads,0,'Choose an account before fetching plan data');
      page.off('request',observeRead);
      const nextRead=page.waitForResponse(isPlanRead);
      await planner.getByRole('navigation',{name:'투자할 계좌 선택'}).getByRole('link',{name:'Synthetic USD',exact:true}).click();
      assert.notEqual((await (await nextRead).json()).sessionKey,priorSession,'Owner change must reload client data, not just navigation labels');
    });
    await check('fullapp-legacy-history-heatmap-selection-preserves-real-snapshots', async () => {
      await setIdentity(sessionTokens[2]); await page.setViewportSize({ width: 1366, height: 768 });
      await page.goto(url + '/history?scope=account%3A' + legacyAccount);
      // Fixed historical fixtures must not age out of the default rolling 90-day window.
      const allDates = page.getByRole('group', { name: '조회 기간', exact: true }).getByRole('button', { name: '전체', exact: true });
      await allDates.click();
      await expect(allDates).toHaveAttribute('aria-pressed', 'true');
      await page.getByRole('button', { name: /^기간 요약 살펴보기/ }).click();
      await expect(page.getByRole('heading', { name: '기록 리듬', exact: true })).toBeVisible();
      // The graph shows the valuation date, one day before the daily save date.
      const firstDate = page.getByRole('button', { name: /^2026\.08\.04 이전 저장점 대비/ });
      const secondDate = page.getByRole('button', { name: /^2026\.08\.05 이전 저장점 대비/ });
      const cells = await firstDate.evaluate(element => {
        // Measure layout, not the parent dialog's opening scale animation.
        return { width: element.offsetWidth, height: element.offsetHeight };
      });
      assert.equal(cells.width, 17, 'Calendar cells must retain their chart width');
      assert.equal(cells.height, 17, 'Form button minimum height must not overlap adjacent dates');
      await firstDate.click(); await expect(page.locator('[data-history-inspected-value]')).toContainText('1,100');
      await secondDate.click(); await expect(page.locator('[data-history-inspected-value]')).toContainText('1,200');
      await page.screenshot({ path: path.join(output, 'desktop-legacy-history-heatmap.png'), fullPage: true });
      await page.setViewportSize({ width: 390, height: 844 }); await page.reload();
      await allDates.click();
      await expect(allDates).toHaveAttribute('aria-pressed', 'true');
      await page.getByRole('button', { name: /^기간 요약 살펴보기/ }).click();
      await firstDate.click();
      await expect(page.locator('[data-history-inspected-value]')).toContainText('1,100');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await page.screenshot({ path: path.join(output, 'mobile-legacy-history-heatmap.png'), fullPage: true });
      assert.deepEqual((await admin.query('select total_market_value::text from daily_portfolio_snapshots where account_id=$1 order by snapshot_date', [legacyAccount])).rows.map(row => Number(row.total_market_value)), [1100, 1200]);
    });
    await check('fullapp-legacy-home-router-refresh-retains-scroll-desktop-mobile', async()=>{
      await setIdentity(sessionTokens[2]);
      // Replace the external collection response only; RSC, DAL, ownership and DB stay real.
      let nextSyncState='fresh';const syncCalls=[];
      await page.route('**/api/portfolio/live-prices/sync', async route=>{
        syncCalls.push(route.request().postDataJSON().reason);
        const state=nextSyncState; nextSyncState='fresh';
        await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({state})});
      });
      report.scrollRefresh = [];
      for(const width of [1440,1366,390]) {
        await page.setViewportSize({width,height:844});
        await page.goto(url+'/?scope=account%3A'+legacyAccount);
        const refresh=page.getByRole('button',{name:'실시간 시세 갱신',exact:true}).first();
        await expect(refresh).toBeEnabled();
        await page.evaluate(()=>document.fonts.ready);
        // Wait for the holding layout to stop changing before setting the baseline.
        await expect.poll(async()=>page.evaluate(()=>document.documentElement.scrollHeight)).toBeGreaterThan(1000);
        await page.evaluate(async()=>{
          await document.fonts.ready;
          const animations=document.getAnimations().filter(a=>a.effect?.getComputedTiming().iterations!==Infinity);
          await Promise.all(animations.map(a=>a.finished.catch(()=>{})));
          window.scrollTo({top:Math.min(650,document.documentElement.scrollHeight-innerHeight),behavior:'instant'});
          await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        });
        const before=await page.evaluate(()=>scrollY);assert.ok(before>100,'must test a scrolled real Home');
        for(let attempt=0;attempt<2;attempt++) {
          const refreshed=page.waitForResponse(r=>new URL(r.url()).pathname==='/' && r.request().headers().rsc==='1');
          await refresh.evaluate(button=>button.click()); // avoid Playwright scrolling to the header itself
          await refreshed;await expect(refresh).toBeEnabled();
          await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
          const after=await page.evaluate(()=>scrollY);
          report.scrollRefresh.push({width,attempt,before,after,geometry:await page.evaluate(()=>({height:document.documentElement.scrollHeight,viewport:innerHeight,anchors:[...document.querySelectorAll("main section")].map(e=>({top:e.getBoundingClientRect().top,height:e.getBoundingClientRect().height}))}))});
          await page.screenshot({path:path.join(output,`home-refresh-debug-${width}-${attempt}.png`),fullPage:true});
          assert.ok(Math.abs(after-before)<=2,`refresh moved page from ${before} to ${after}`);
        }
        // Time and focus alone cannot collect quotes or move the current screen.
        const beforeFocus=syncCalls.length;
        await page.clock.runFor(360000);
        await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
        await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
        assert.equal(syncCalls.length,beforeFocus,'focus must not request quotes');
        assert.ok(Math.abs(await page.evaluate(()=>scrollY)-before)<=2,'focus moved Home');
        await page.clock.setSystemTime(new Date());
        // Exercise the actual polling hook; only the remote collection boundary is synthetic.
        nextSyncState='queued';
        const queued=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/portfolio/live-prices/sync');
        await refresh.evaluate(button=>button.click()); await queued;
        const pollRefresh=page.waitForResponse(r=>new URL(r.url()).pathname==='/' && r.request().headers().rsc==='1');
        await pollRefresh; await expect(refresh).toBeEnabled();
        await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
        assert.ok(Math.abs(await page.evaluate(()=>scrollY)-before)<=2,'queued polling refresh moved Home');
        report.scrollRefresh.push({width,scrollY:before,result:'retained after manual/queued refresh; time and focus caused no collection'});
        await page.screenshot({path:path.join(output,`home-refresh-${width}.png`)});
      }
      await page.unroute('**/api/portfolio/live-prices/sync');
    });
    await runLegacyContributionUiCase({page,check,admin,owner:legacyOwner,account:legacyAccount,asset:legacyAsset,url,output});
    await check('fullapp-beta-home-manual-quote-refresh-after-navigation', async()=>{
      await setIdentity(sessionTokens[0]);
      const calls=[];
      await page.route('**/api/portfolio/live-prices/sync', async route=>{
        const reason=route.request().postDataJSON().reason;
        calls.push(reason);
        await route.fulfill({status:reason==='poll'?200:202,contentType:'application/json',body:JSON.stringify({state:reason==='poll'?'fresh':'queued'})});
      });
      for(const width of [1440,390,320]){
        await page.setViewportSize({width,height:844});
        const prior=calls.length;
        await page.goto(url+'/beta?mode=domain&scope=account%3A'+account+'&currency=USD');
        // The mobile header includes the live status and optional quote time.
        const refresh=page.getByRole('button',{name:width===1440 ? /^실시간 시세 갱신$/ : /^시세 갱신 · .+/})
          .and(page.locator('[data-home-refresh]'));
        await expect(refresh).toBeEnabled();
        await page.clock.runFor(360000);
        await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
        assert.equal(calls.length,prior,'entering or focusing beta must not collect quotes');
        const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/portfolio/live-prices/sync'&&r.request().postDataJSON().reason==='poll');
        const manual=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/portfolio/live-prices/sync'&&r.request().postDataJSON().reason==='manual');
        await refresh.click();await manual;
        await page.clock.runFor(10000);await response;
        assert.equal(calls[prior],'manual');
        assert.equal(calls.slice(prior).filter(reason=>reason==='manual').length,1);
        assert.equal(calls.includes('page_view'),false);
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
        await page.screenshot({path:path.join(output,`beta-quote-refresh-${width}.png`),fullPage:true});
      }
      await page.unroute('**/api/portfolio/live-prices/sync');
    });
    await check('fullapp-target-explicit-zero-refresh-and-stale-tab-save',async()=>{
      await setIdentity(sessionTokens[2]);
      const secondAsset=randomUUID(),c=await admin.connect();
      try {
        await c.query('BEGIN');await c.query("select set_config('app.trade_reliability_version','0059',true)");
        await c.query("insert into assets(id,canonical_owner_user_id,account_id,account,name,ticker,market,currency,asset_type,quantity,current_price,price_source,price_status,price_quote_type,price_as_of,price_fetched_at) values($1,$2,$3,'brokerage','Synthetic second target','999997','korea','KRW','stock',4,100,'kis','ok','live',$4,$4)",[secondAsset,legacyOwner,legacyAccount,quoteAt]);
        await c.query('COMMIT');
      }catch(error){await c.query('ROLLBACK');throw error;}finally{c.release();}
      const targetUrl=url+'/portfolio/targets?scope=account%3A'+legacyAccount;
      const stale=await browserContext.newPage();
      const input=(p,name)=>p.locator('ol > li').filter({hasText:name}).locator('input[type="number"]');
      try {
        await page.goto(targetUrl);await stale.goto(targetUrl);
        // Establish a hydrated, edited revision-1 draft before another tab saves.
        // Navigation alone can finish before this streamed form has hydrated.
        await input(stale,'Synthetic legacy holding').fill('50');await input(stale,'Synthetic second target').fill('50');
        await expect(stale.getByRole('button',{name:'입력 되돌리기',exact:true})).toBeEnabled();
        await expect(stale.locator('input[name="approvalRevision"]')).toHaveValue('1');
        await input(page,'Synthetic legacy holding').fill('0');await input(page,'Synthetic second target').fill('100');
        await page.getByRole('button',{name:'목표비중 저장',exact:true}).click();
        try { await expect(page.getByRole('status').filter({hasText:'이 범위의 목표비중을 저장했습니다.'})).toBeVisible(); } catch(error) { report.targetFailureText=await page.locator('main').innerText(); throw error; }

        await stale.evaluate(()=>window.dispatchEvent(new Event('cairn-fullapp-refresh')));
        await expect(stale.getByText('승인본 2 편집',{exact:true})).toBeVisible();
        await expect(stale.locator('input[name="approvalRevision"]')).toHaveValue('1');
        await input(stale,'Synthetic legacy holding').fill('100');await input(stale,'Synthetic second target').fill('0');
        await stale.getByRole('button',{name:'목표비중 저장',exact:true}).click();
        await expect(stale.getByRole('status').filter({hasText:'다른 저장이 먼저 완료되었습니다.'})).toBeVisible();
        await page.reload();await expect(input(page,'Synthetic legacy holding')).toHaveValue('0');
        await expect(input(page,'Synthetic second target')).toHaveValue('100');
        for(const width of [1440,390]) {
          await page.setViewportSize({width,height:width===1440?900:844});
          await expect(input(page,'Synthetic legacy holding')).toBeVisible();
          await expect(input(page,'Synthetic second target')).toBeVisible();
          await expect(page.getByRole('button',{name:'목표비중 저장',exact:true})).toBeVisible();
          await page.evaluate(()=>document.fonts.ready);
          await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
          assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
          await page.screenshot({path:path.join(output,'target-zero-'+width+'.png'),fullPage:true});
        }
        assert.equal((await admin.query("select count(*)::int n from portfolio_target_policy_revisions where canonical_owner_user_id=$1",[legacyOwner])).rows[0].n,2);
        assert.equal(Number((await admin.query("select quantity from assets where id=$1",[secondAsset])).rows[0].quantity),4);
        await admin.query("insert into etf_masters(id,name,ticker,market,currency,is_active,is_sample) values($1,'Synthetic unheld target','999996','korea','KRW',true,false)",[randomUUID()]);
        const countBefore=(await admin.query('select count(*)::int n from assets where canonical_owner_user_id=$1',[legacyOwner])).rows[0].n;
        await page.getByText('목표 종목 추가',{exact:true}).click();
        await page.getByLabel('목표에 넣을 종목').fill('999996');
        await page.getByRole('button',{name:/Synthetic unheld target/}).click();
        await input(page,'Synthetic second target').fill('50');
        await input(page,'Synthetic unheld target').fill('50');
        await page.getByRole('button',{name:'목표비중 저장',exact:true}).click();
        try { await expect(page.getByRole('status').filter({hasText:'이 범위의 목표비중을 저장했습니다.'})).toBeVisible(); } catch(error) { report.targetFailureText=await page.locator('main').innerText(); throw error; }
        await page.reload();
        await expect(input(page,'Synthetic unheld target')).toHaveValue('50');
        assert.equal((await admin.query('select count(*)::int n from assets where canonical_owner_user_id=$1',[legacyOwner])).rows[0].n,countBefore);
        for(const width of [1440,390]) {
          await page.setViewportSize({width,height:width===1440?900:844});
          await expect(input(page,'Synthetic unheld target')).toBeVisible();
          assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
          await page.screenshot({path:path.join(output,'target-candidate-'+width+'.png'),fullPage:true});
        }

      }finally{await stale.close();}
    });
    await check('fullapp-beta-target-approved-save-reload-shared-policy',async()=>{
      // Reuse the preceding original-screen lifecycle, including its unheld target.
      // Only the real beta action writes; all evidence uses the disposable database.
      await setIdentity(sessionTokens[2]);
      await browserContext.addCookies([{name:'varda-locale',value:'ko',url}]);
      await page.setViewportSize({width:1440,height:900});
      const scope='account:'+legacyAccount;
      const revisions=async()=>(await admin.query("select id,approval_revision,lifecycle_status from portfolio_target_policy_revisions where canonical_owner_user_id=$1 and scope_kind='account' and scope_account_id=$2 order by approval_revision",[legacyOwner,legacyAccount])).rows;
      const financialState=async()=>Promise.all([
        admin.query('select id,account_id,quantity::text from assets where canonical_owner_user_id=$1 order by id',[legacyOwner]),
        admin.query('select id,native_state from accounts where canonical_owner_user_id=$1 order by id',[legacyOwner]),
        admin.query('select id from event_ledger_entries where canonical_owner_user_id=$1 order by id',[legacyOwner]),
        admin.query('select id,amount::text from transactions where canonical_owner_user_id=$1 order by id',[legacyOwner]),
      ]).then(results=>results.map(result=>result.rows));
      const beforeRevisions=await revisions(),beforeFinancial=await financialState();
      const approvedBefore=beforeRevisions.filter(row=>row.lifecycle_status==='approved');
      assert.equal(approvedBefore.length,1);
      const nextRevision=approvedBefore[0].approval_revision+1;
      const weights=[['Synthetic legacy holding','25'],['Synthetic second target','35'],['Synthetic unheld target','40']];
      // A previous route can remain mounted but hidden during a Next navigation.
      const editor=page.locator('[data-target-editor-state="ready"]:visible');
      const revision=editor.locator('form:visible input[name="approvalRevision"]');
      const weight=(root,name)=>root.locator('ol > li').filter({hasText:name}).locator('input[name^="targetWeight:"]');
      await page.goto(url+'/beta/portfolio/targets?'+new URLSearchParams({mode:'domain',scope,currency:'KRW'}));
      await expect(editor).toBeVisible();
      await expect(editor).toHaveCount(1);
      await expect(revision).toHaveValue(String(approvedBefore[0].approval_revision));
      // The streamed form can already display the revision while it is inert.
      await expect(editor.locator('[inert] form:visible')).toHaveCount(0);
      await weight(editor,weights[0][0]).click();
      for(const [name,value] of weights)await weight(editor,name).fill(value);
      await expect(editor.getByRole('button',{name:'입력 되돌리기',exact:true})).toBeEnabled();
      const saved=page.waitForResponse(response=>new URL(response.url()).pathname==='/beta/portfolio/targets'&&response.request().method()==='POST');
      await editor.getByRole('button',{name:'목표비중 저장',exact:true}).click();
      assert.equal((await saved).status(),200);
      await expect(page).toHaveURL(current=>current.pathname==='/beta/portfolio/targets'&&current.searchParams.get('scope')===scope&&!!current.searchParams.get('_betaRead'));
      await expect(revision).toHaveCount(1);
      await expect(revision).toHaveValue(String(nextRevision));
      await expect(editor.getByRole('status').filter({hasText:'이 범위의 목표비중을 저장했습니다.'})).toBeVisible();
      const afterRevisions=await revisions(),approvedAfter=afterRevisions.filter(row=>row.lifecycle_status==='approved');
      assert.equal(afterRevisions.length,beforeRevisions.length+1);
      assert.equal(approvedAfter.length,1);assert.equal(approvedAfter[0].approval_revision,nextRevision);
      assert.equal(afterRevisions.find(row=>row.id===approvedBefore[0].id).lifecycle_status,'superseded');
      const stored=(await admin.query('select account_id,ticker,target_weight_bps from portfolio_target_policy_rows where canonical_owner_user_id=$1 and approval_revision_id=$2 union all select account_id,ticker,target_weight_bps from portfolio_target_plan_rows where canonical_owner_user_id=$1 and approval_revision_id=$2 order by ticker',[legacyOwner,approvedAfter[0].id])).rows;
      assert.deepEqual(stored,[{account_id:legacyAccount,ticker:'999996',target_weight_bps:4000},{account_id:legacyAccount,ticker:'999997',target_weight_bps:3500},{account_id:legacyAccount,ticker:'999998',target_weight_bps:2500}]);
      await page.reload();
      await expect(revision).toHaveValue(String(nextRevision));
      for(const [name,value] of weights)await expect(weight(editor,name)).toHaveValue(value);
      await expect(editor.getByRole('button',{name:'입력 되돌리기',exact:true})).toBeDisabled();
      for(const width of [1440,390]) {
        await page.setViewportSize({width,height:width===1440?900:844});
        await expect(editor.getByRole('button',{name:'목표비중 저장',exact:true})).toBeVisible();
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
        await page.screenshot({path:path.join(output,`beta-target-approved-${width}.png`),fullPage:true});
      }
      await editor.getByRole('link',{name:'기존 목표 화면',exact:true}).click();
      await expect(page).toHaveURL(current=>current.pathname==='/portfolio/targets'&&current.searchParams.get('scope')===scope);
      const original=page.locator('form:visible').filter({has:page.locator('input[name="approvalRevision"]')});
      await expect(original).toHaveCount(1);
      await expect(original.locator('input[name="approvalRevision"]')).toHaveValue(String(nextRevision));
      for(const [name,value] of weights)await expect(weight(original,name)).toHaveValue(value);
      assert.deepEqual(await financialState(),beforeFinancial,'Target approval must not create holdings, trades or cash changes');
      assert.deepEqual(await revisions(),afterRevisions,'Reload and cross-front reads must not create another approval');
    });
    await runUiContextCases({page,check,admin,setIdentity,legacyToken:sessionTokens[2],legacyOwner,legacyAccount,nativeToken:sessionTokens[1],nativeAccount:otherAccount,nativeAsset:otherAsset,readNativeState:async()=>(await ledger.readNativeLedger({ownerUserId:other,role:'user'},otherAccount)).accounts[0].state,url,output});
    await check('fullapp-beta-onboarding-shares-native-account-admission', async () => {
      // Follow the existing UI fixture transaction contract without changing earlier portfolio journeys.
      const balanceAccount = randomUUID(), client = await admin.connect();
      try {
        await client.query('BEGIN');
        await client.query("select set_config('app.trade_reliability_version','0059',true)");
        await client.query("insert into accounts(id,canonical_owner_user_id,code,name,account_type,currency) values($1,$2,'isa','Synthetic balance account','isa','KRW')", [balanceAccount, other]);
        await client.query('COMMIT');
      } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
      await setIdentity(sessionTokens[1]);
      await browserContext.addCookies([{ name: 'varda-locale', value: 'ko', url }]);
      await page.goto(url + `/beta/portfolio/holdings/new?mode=domain&scope=account:${otherAccount}&currency=KRW`);
      await expect(page.getByRole('link', { name: '거래 기록에서 계속하기', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: '잔고 사진 선택', exact: true })).toHaveCount(0);
      await expect(page.getByRole('link', { name: '거래 기록에서 계속하기', exact: true })).toHaveAttribute('href', `/portfolio/ledger?accountId=${otherAccount}&action=buy`);
      const admittedUrl = page.url();
      await page.getByRole('combobox', { name: '보유 계좌', exact: true }).selectOption(balanceAccount);
      await page.getByRole('button', { name: '자료 입력하기', exact: true }).click();
      await expect(page.getByRole('button', { name: '잔고 사진 선택', exact: true })).toBeVisible();
      await expect(page.locator('[data-holding-onboarding-read-state]')).toHaveAttribute('data-holding-onboarding-read-state', 'ready');
      assert.equal(page.url(), admittedUrl, 'Form account changes must not invalidate the beta server read');
      await page.getByRole('combobox', { name: '보유 계좌', exact: true }).selectOption(otherAccount);
      await expect(page.getByRole('link', { name: '거래 기록에서 계속하기', exact: true })).toBeVisible();
      await page.reload();
      await expect(page.getByRole('link', { name: '거래 기록에서 계속하기', exact: true })).toBeVisible();
    });
    // Execution-only evidence intentionally leaves cash unconfirmed; run after cash-dependent journeys.
    await check('fullapp-default-fractional-execution-preserves-cash-and-roundtrips-holdings', async () => {
      await setIdentity(sessionTokens[1]);
      await browserContext.addCookies([{ name: 'varda-locale', value: 'ko', url }]);
      const ctx = { ownerUserId: other, role: 'user' };
      const before = (await ledger.readNativeLedger(ctx, otherAccount)).accounts[0].state;
      const expectedBuy = (await admin.query('select ($1::numeric + 0.01070901)::text as quantity',[before.positions[0].quantity])).rows[0].quantity;
      for (const action of ['buy', 'sell']) {
        await page.goto(url + `/portfolio/ledger?accountId=${otherAccount}&assetId=${otherAsset}&action=${action}`);
        await page.getByLabel('체결 수량', { exact: true }).fill('0.01070901');
        await page.getByLabel('체결 단가 · KRW', { exact: true }).fill('10000.123456');
        const submit = page.getByRole('button', { name: action === 'buy' ? '매수 기록 저장' : '매도 기록 저장', exact: true });
        await confirmOrder(page, page, submit, krwQuantity);
        await submit.click();
        await expect(page.getByText('기록했어요. 홈에서 변경된 보유 정보를 확인할 수 있어요.', { exact: true })).toBeVisible();
        const after = (await ledger.readNativeLedger(ctx, otherAccount)).accounts[0].state;
        assert.deepEqual(after.cash, before.cash, 'Execution-only records must not invent cash settlement');
        assert.equal(after.positions[0].quantity, action === 'buy' ? expectedBuy : before.positions[0].quantity);
      }
    });
    await runSavedPlanFeedbackCases({page,check,url});
    await runAutoRefreshUiCases({admin,browser,owner:autoRefreshOwner,identityToken:sessionTokens[3],url,output,report});
    await runOnboardingQaCases({page,check,admin,setIdentity,token:sessionTokens[2],owner:legacyOwner,url,output});
    const { runLedgerMonthCases } = await import('./reliability-ledger-month.mjs');
    await runLedgerMonthCases({ page, check, url, output, setIdentity, token:sessionTokens[1],
      accountId:otherAccount, read:async()=> (await ledger.readNativeLedger({ownerUserId:other, role:'user'},otherAccount)).accounts[0].state });
    await check('fullapp-private-draft-retry-and-session-change', async () => {
      await setIdentity(sessionTokens[0]);
      await page.setViewportSize({width:390,height:844});
      await page.goto(url + '/try/analyze');
      const name = page.getByLabel('자산 1 이름', {exact:true});
      await name.fill('Synthetic draft A');
      await expect.poll(() => page.evaluate(() => Object.keys(localStorage).some(key =>
        /^cairn:draft:[a-f0-9]{64}:cairn\.quick-portfolio-workspace/.test(key) &&
          localStorage.getItem(key).includes('Synthetic draft A')))).toBe(true);
      const endpoint = '**/api/portfolio/workspace';
      await page.route(endpoint, route => route.fulfill({status:503,json:{error:'unavailable'}}), {times:1});
      // Exercise the same persisted-pageshow listener as a tab restored by the OS.
      const resume = () => page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
      await resume();
      await expect(name).toBeHidden();
      await page.getByRole('button',{name:'다시 확인',exact:true}).click();
      await expect(name).toBeVisible();
      await expect(name).toHaveValue('Synthetic draft A');
      await setIdentity(sessionTokens[1]);
      await resume();
      await expect(page).toHaveURL(/\/auth\/(?:session|sign-in)/);
      await page.goto(url + '/try/analyze');
      await expect(name).toHaveValue('');
      assert.equal(await page.evaluate(() => Object.keys(localStorage).filter(key =>
        key.startsWith('cairn:draft:') && localStorage.getItem(key).includes('Synthetic draft A')).length),1);
    });
    await runTradeRevisionCases({page, check, ledger, admin, setIdentity, url, owner:revisionOwner, token:revisionToken});
    report.fullApp = { url, mode: 'Next production build and real App Router; no design preview', data: 'synthetic local PostgreSQL; unchanged app query/writer/RLS',
      authBoundary: 'external verified identity substituted in disposable build only; real email/OAuth and auth provider cookies NOT RUN',
      notCovered: ['Native History has no heatmap UI; tested its available saved-valuation surface separately', 'Provider collection is disabled', 'Real provider logout/login is not represented by test identity removal/return'] };
  } finally {
    await browser.close(); server.kill();
    await Promise.race([new Promise(resolve => server.once('close', resolve)), new Promise(resolve => setTimeout(resolve, 10000))]);
    await new Promise(resolve => logfile.end(resolve)); await new Promise(resolve => bridge.close(resolve));
    // The file contains only synthetic transport tokens, but need not survive the run.
    const { unlink } = await import('node:fs/promises'); await unlink(transportFile).catch(() => {});
    report.fullAppServerStopped = server.exitCode !== null || server.signalCode !== null;
    if (!report.fullAppServerStopped) throw new Error('Full-app server did not stop');
    const source = await readFile(path.join(stage, 'src/lib/auth/current-session-subject.ts'), 'utf8');
    assert.ok(source.includes('cairn_fullapp_identity'), 'Disposable test identity boundary must be explicit');
  }
}
