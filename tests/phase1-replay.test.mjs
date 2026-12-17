import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { importWithPorts } from "./helpers/import-with-ports.mjs";

// A private in-memory database with the real revision, invalidation and worker
// triggers. The application ports below never consult runtime DB credentials.
const pg = new PGlite();
before(async () => {
  await pg.exec("create role varda_tenant_app");
  for (const { tag } of JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")).entries) {
    await pg.exec(readFileSync(`drizzle/${tag}.sql`, "utf8"));
  }
  await pg.query("select set_trade_reliability_mode('compatible','Synthetic revision tests')");
  await pg.query("select set_config('app.trade_reliability_version','0059',false)");
});
after(() => pg.close());

function transport(tenant = false) {
  return {
    transaction: build => pg.transaction(async tx => {
      if (tenant) await tx.exec("set local role varda_tenant_app");
      const rows = [];
      for (const { text, params } of build({ query: (text, params = []) => ({ text, params }) })) {
        rows.push((await tx.query(text, params)).rows);
      }
      return rows;
    }),
  };
}

const [ledger, repair, work, periods, investment, rebuild] = await importWithPorts([
  "src/db/queries/native-portfolio-ledger.ts",
  "src/lib/snapshots/holdings-revision-repair.ts",
  "src/lib/snapshots/durable-work.ts",
  "src/lib/cairn-v2/period-attribution-read.ts",
  "src/db/queries/native-investment-basis.ts",
  "src/lib/snapshots/holdings-revision-rebuild.ts",
], {
  "@/db/client": { db: drizzle(pg), sqlClient: { ...transport(), query: async (sql, params) => (await pg.query(sql, params)).rows } },
  "@/db/tenant-client": { getTenantSqlClient: () => transport(true) },
  "@/db/tenant-transaction-context": { runTenantReadTransaction: async (owner, build) => {
    const [, ...rows] = await transport(true).transaction(tx => [
      tx.query("select set_config('app.current_user_id',$1,true)", [owner]), ...build(tx),
    ]);
    return rows;
  } },
});

const D0 = "2026-05-11", D1 = "2026-05-12", D2 = "2026-05-13", D3 = "2026-05-14";
const near = (actual, expected, tolerance = 1e-9) => {
  assert.ok(typeof actual === "number" && Math.abs(actual - expected) < tolerance, `expected ${expected}, got ${actual}`);
};

async function fixture(missingOpeningCost = false) {
  const ownerUserId = randomUUID(), accountId = randomUUID(), assetId = randomUUID();
  const code = "stock_" + accountId.slice(0, 8), start = D0 + "T02:00:00Z";
  const tenant = { ownerUserId, role: "user" };
  const target = { ownerUserId, accountId };
  await pg.query("insert into app_users(id,status,role) values($1,'active','user')", [ownerUserId]);
  await pg.query("insert into accounts(id,canonical_owner_user_id,code,name,account_type,currency) values($1,$2,$3,'Synthetic','brokerage','KRW')", [accountId, ownerUserId, code]);
  await pg.query(`insert into assets(id,canonical_owner_user_id,account_id,account,name,ticker,market,currency,asset_type,quantity,current_price)
    values($1,$2,$3,$4,'Synthetic',$5,'korea','KRW','stock',10,999)`, [assetId, ownerUserId, accountId, code, missingOpeningCost ? "123456" : "SYN"]);

  const write = request => ledger.writeNativeMutation(tenant, request);
  const opening = await write({ accountId, operationId: randomUUID(), expectedSequence: null,
    opening: { at: start, cashTracking: "excluded", positions: [{ assetId, currency: "KRW", quantity: "10",
      costLots: missingOpeningCost ? null : [{ amount: "1000", currency: "KRW", at: start, source: "user_native_ledger", remaining: { n: "1", d: "1" } }] }] } });
  assert.equal(opening.status, "created", opening.reason);

  // Storage date is the following 07:00 KST cutoff. The current asset price
  // above intentionally differs from every retained observation.
  for (const [cutoff, price] of [[D1, 100], [D2, 100], [D3, 110]]) {
    const args = [ownerUserId, accountId, code, cutoff, cutoff + "T07:00:00+09:00", price];
    await pg.query(`insert into daily_portfolio_snapshots(canonical_owner_user_id,account_id,account,snapshot_date,source,num_assets,
      total_market_value,cycle_end_at,captured_at,description) values($1,$2,$3,$4,'varda_manual_daily_snapshot',1,10*$6::numeric,
      $5,$5,'snapshot_status=complete; expected_positions=1')`, args);
    await pg.query(`insert into daily_position_snapshots(canonical_owner_user_id,account_id,account,snapshot_date,source,cycle_end_at,captured_at,
      asset_id,asset_name,ticker,market,currency,source_type,price_source,price_basis,quantity,total_quantity,unit_price,market_value_krw,cost_krw)
      values($1,$2,$3,$4,'varda_manual_daily_snapshot',$5,$5,$7,'Synthetic','SYN','korea','KRW','listed','synthetic_close',
      'official_close',10,10,$6,10*$6::numeric,1000)`, [...args, assetId]);
  }
  const trade = (type, day, quantity, price) => ({
    type, assetId, quantity, price, currency: "KRW", settlementStatus: "unconfirmed",
    at: day + "T10:00:00.000Z",
    dateEvidence: { precision: "date_only", reportedDate: day, timeZone: "Asia/Seoul", policy: "service_day_midpoint" },
  });
  const request = (expectedSequence, event, replaces, afterEventId) => ({
    expectedSequence, accountId, operationId: randomUUID(), ...(event && { event }),
    history: { reason: "Synthetic correction", notInOpening: true, ...(replaces && { replaces }),
      ...(!event && { void: true }), ...(afterEventId && { afterEventId }) },
  });
  const read = () => ledger.readNativeLedger(tenant, accountId, { includeSnapshots: false });
  const curve = () => periods.readPeriodPerformance({ tenantContext: tenant, includeLive: false,
    scope: { kind: "account", accountId, accountCode: code, key: "account:" + accountId, label: code },
    range: { start: D0, end: D2 } });
  const saved = async () => (await pg.query(`select s.total_market_value::float8 as value, p.cost_krw::float8 as cost,
      p.current_weight::float8 as weight, s.closing_performance as receipt, s.description
      from daily_portfolio_snapshots s left join daily_position_snapshots p using(account_id,snapshot_date,canonical_owner_user_id,source)
      where s.account_id=$1 order by s.snapshot_date`, [accountId])).rows;
  const recompute = async () => {
    for (const day of [D2, D3]) {
      const claim = await work.claimSnapshotWork("legacy", D3, target);
      if (!claim) break;
      assert.ok(claim.snapshotDate >= day);
      const result = await work.snapshotFence.run(claim, () => repair.repairHoldingsSnapshotRevisions(tenant, claim.snapshotDate, code, false));
      assert.deepEqual(result, { status: "ready", repaired: 1 });
      assert.equal(await work.finishValuedSnapshot(claim), true);
    }
    assert.equal(await work.claimSnapshotWork("legacy", D3, target), null);
  };
  return { ...target, assetId, code, tenant, write, request, trade, read, saved, curve, recompute };
}

test("only matching approved closes restore missing opening lots and leave original state intact", async () => {
  const f = await fixture(true), other = await fixture();
  const key = "a".repeat(64);
  const item = { key: "KRW:123456", ticker: "123456", market: "korea", currency: "KRW", name: "Synthetic", price: 90, fxRate: 1 };
  const points = [{ date: D0, valueKrw: 900, returnPct: 0, dailyReturnPct: null, segment: D0, estimated: true,
    positions: [{ ...item, quantity: 10, valueKrw: 900 }], trades: [{ ...item, quantityDelta: 10, flowKrw: 900 }] }];
  await pg.query(`insert into account_history_reviews(canonical_owner_user_id,account_id,evidence_hash,captured_revision,start_date,end_date,
    excluded_labels,points,evidence) values($1,$2,$3,0,$4,$4,'{}',$5,'{"version":1,"basis":"reviewed_holdings_excluding_cash","currency":"KRW"}')`,
  [f.ownerUserId, f.accountId, key, D0, JSON.stringify(points)]);
  const read = () => investment.loadNativeInvestmentBasis(f.tenant, undefined, false, f.accountId);
  assert.equal((await read())[0].positions[0].costKrw, null);
  await pg.query(`insert into daily_portfolio_snapshots(canonical_owner_user_id,account_id,account,snapshot_date,source,num_assets,
    total_market_value,rule_version,closing_performance) values($1,$2,$3,$4,'varda_manual_daily_snapshot',1,900,'broker_account_review_close_v1',$5)`,
  [f.ownerUserId, f.accountId, f.code, D0, JSON.stringify({reviewEvidenceHash:key})]);
  const [account] = await read();
  assert.equal(account.positions[0].costKrw, "900");
  assert.equal(account.positions[0].costEstimated, true);
  assert.equal(account.trades.length, 0);
  assert.deepEqual(await investment.loadNativeInvestmentBasis(other.tenant, undefined, false, f.accountId), []);
  const original = await ledger.readNativeLedger(f.tenant, f.accountId, {includeSnapshots:false});
  assert.equal(original.accounts[0].state.positions[0].costLots, null);
  assert.equal(original.entries.length, 1);
});

test("D0–D2: late buy, price-only revision and void reprice the same ledger and re-link the daily returns", async () => {
  const f = await fixture(), other = await fixture();
  const untouched = await other.saved();
  const sale = f.request(0, f.trade("sell", D2, "5", "120"));
  const buy = f.request(1, f.trade("buy", D1, "2", "90"));
  const edit = f.request(2, { ...buy.event, price: "95" }, buy.operationId);
  const remove = f.request(3, null, edit.operationId);
  for (const [command, v1, v2, cost, daily, linked] of [
    [sale, 1000, 550, 500, 0, 15],
    [buy, 1200, 770, 1180 * 7 / 12, 2, 16.45],
    [edit, 1200, 770, 1190 * 7 / 12, 1, 100 * (1.01 * 1370 / 1200 - 1)],
    [remove, 1000, 550, 500, 0, 15],
  ]) {
    const result = await f.write(command);
    assert.equal(result.status, "created", result.reason);
    assert.equal((await f.write(command)).status, "existing");
    const stale = await f.curve();
    assert.equal(stale.points.find(p => p.date === D2)?.returnPct ?? null, null, "stale returns hidden until repaired");
    await f.recompute();
    const original = await f.saved();
    for (let retry = 0; retry < 2; ++retry) {
      await f.recompute();
      assert.deepEqual(await f.saved(), original);
      const curve = await f.curve();
      assert.deepEqual(curve.gaps, []);
      assert.equal(curve.basis, "invested_assets_excluding_cash");
      near(curve.points.find(p => p.date === D1).dailyReturnPct, daily);
      near(curve.points.find(p => p.date === D2).returnPct, linked);
      const { entries } = await f.read();
      assert.deepEqual(entries.filter(row => row.data.event.type === "sell").map(row => row.data.event.quantity), ["5"]);
      assert.deepEqual(await other.saved(), untouched);
    }
    assert.deepEqual(original.map(row => row.value), [1000, v1, v2]);
    near(original[2].receipt.dailyReturnPct, (v2 + 600 - v1) / v1 * 100);
    near(original[2].weight, 100);
    near(original[2].cost, cost, 1e-6);
    const [basis] = await investment.loadNativeInvestmentBasis(f.tenant, D3 + "T07:00:00+09:00", false, f.accountId);
    near(Number(basis.positions[0].costKrw), cost);
    const realized = basis.trades.find(row => row.id === sale.operationId);
    near(Number(realized.realizedPnlKrw), 600 - cost * 5 / (v2 / 110));
  }
  const archive = await pg.query("select count(*)::int as n from holdings_snapshot_repair_archive where account_id=$1", [f.accountId]);
  assert.equal(archive.rows[0].n, 7, "D2 once, then both D1 and D2 for each correction");
});

test("moving a fill in either direction invalidates both closes, preserving the immutable earlier requests", async () => {
  const f = await fixture();
  const buy = f.request(0, f.trade("buy", D1, "2", "90"));
  const later = f.request(1, f.trade("buy", D2, "2", "90"), buy.operationId);
  const earlier = f.request(2, buy.event, later.operationId);
  for (const [command, values] of [[buy, [1000, 1200, 1320]], [later, [1000, 1000, 1320]], [earlier, [1000, 1200, 1320]]]) {
    const result = await f.write(command);
    assert.equal(result.status, "created", result.reason);
    const pending = await pg.query(`select snapshot_date::text as day from daily_snapshot_work
      where account_id=$1 and status='pending' order by snapshot_date`, [f.accountId]);
    assert.deepEqual(pending.rows.map(row => row.day), [D2, D3]);
    await f.recompute();
    assert.deepEqual((await f.saved()).map(row => row.value), values);
  }
  const history = await pg.query(`select native_data->'request' as request from event_ledger_entries
    where account_id=$1 and event_type='native_revision' order by native_sequence`, [f.accountId]);
  assert.deepEqual(history.rows.map(row => row.request), [buy, later, earlier]);
});

test("an approved close stays intact when a later ledger correction requires review", async () => {
  const f = await fixture();
  await pg.query("update daily_portfolio_snapshots set rule_version='broker_account_review_close_v1' where account_id=$1 and snapshot_date=$2", [f.accountId, D3]);
  const before = await f.saved();
  const result = await f.write(f.request(0, f.trade("buy", D2, "2", "90")));
  assert.equal(result.status, "created", result.reason);
  assert.deepEqual(await repair.repairHoldingsSnapshotRevisions(f.tenant, D3, f.code, false),
    { status: "blocked", reason: "canonical_close_revision_requires_review" });
  assert.deepEqual(await f.saved(), before);
});

test("manual totals remain observations and only acquisition-day references can value foreign lots", () => {
  const common = { canonicalOwnerUserId: "owner", accountId: "id", account: "brokerage", snapshotDate: D3,
    source: "varda_manual_daily_snapshot", cycleEndAt: new Date(D3 + "T07:00:00+09:00"), isSample: false };
  const at = D1 + "T10:00:00Z";
  const fx = { base: "USD", quote: "KRW", source: "test_reference", rate: "1300", kind: "daily_reference", observedAt: at, fetchedAt: at };
  const input = {
    portfolio: { ...common, numAssets: 2, usdKrw: "1400" },
    positions: [
      { ...common, assetId: "gold", ticker: "GOLD", priceSource: "user_confirmed_total_valuation", priceBasis: "confirmed_manual_total",
        marketValueKrw: "178123", costKrw: null, quantity: "1" },
      { ...common, assetId: "usd", ticker: "SYN", market: "us", currency: "USD", unitPrice: "100", fxRate: "1400",
        priceSource: "saved", priceBasis: "official_close", marketValueKrw: "280000", quantity: "2" },
    ],
    state: { accountId: "id", at, positions: [{ assetId: "usd", currency: "USD", quantity: "1", costLots: [
      { currency: "USD", amount: "100", remaining: { n: "1", d: "1" }, at, source: "user_native_ledger" },
    ] }] },
    revision: 1,
  };
  for (const [rates, cost] of [[[fx], "130000"], [[], null], [[{ ...fx, kind: "spot" }], null],
    [[{ ...fx, observedAt: D2 + "T10:00:00Z", fetchedAt: D2 + "T10:00:00Z" }], null]]) {
    const result = rebuild.buildHoldingsRevisionSnapshot({ ...input, acquisitionFx: rates });
    assert.equal(result.status, "ready", result.reason);
    assert.equal(result.positions[0].marketValueKrw, "178123");
    assert.equal(result.positions[1].marketValueKrw, "140000");
    assert.equal(result.positions[1].costKrw, cost);
    assert.equal(result.portfolio.totalMarketValue, "318123");
  }
  const mismatch = { ...input.state, positions: [...input.state.positions, { assetId: "gold", currency: "KRW", quantity: "2" }] };
  assert.deepEqual(rebuild.buildHoldingsRevisionSnapshot({ ...input, state: mismatch }),
    { status: "blocked", reason: "revision_manual_quantity_conflict", assetIds: ["gold"] });
  const delayed = new Date(D3 + "T07:03:00+09:00");
  const delayedInput = { ...input, portfolio: { ...input.portfolio, cycleEndAt: delayed },
    positions: input.positions.map(row => ({ ...row, cycleEndAt: delayed })),
    state: { ...input.state, at: delayed.toISOString() } };
  assert.equal(rebuild.buildHoldingsRevisionSnapshot(delayedInput).status, "ready");
});

test("an overselling revision returns the first conflicting date and exact shortage without a partial write", async () => {
  const f = await fixture();
  const buy = f.request(0, f.trade("buy", D1, "2", "90"));
  const sell = f.request(1, f.trade("sell", D2, "10.00000001", "120"));
  for (const command of [buy, sell]) assert.equal((await f.write(command)).status, "created");
  const before = await f.read(), original = await f.saved();
  const result = await f.write(f.request(2, null, buy.operationId));
  assert.equal(result.reason, "insufficient_quantity");
  assert.equal(result.issue.date, D2);
  assert.equal(result.issue.quantity, "10.00000001");
  assert.equal(result.issue.shortage, "0.00000001");
  assert.deepEqual(await f.read(), before);
  assert.deepEqual(await f.saved(), original);
});
