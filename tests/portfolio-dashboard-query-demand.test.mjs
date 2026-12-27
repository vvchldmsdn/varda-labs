import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getTableName } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { PgDialect } from "drizzle-orm/pg-core";
import { PGlite } from "@electric-sql/pglite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { importWithPorts } from "./helpers/import-with-ports.mjs";
import { importUiWithPorts } from "./helpers/import-ui-with-ports.mjs";

const ownerId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const accountId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const otherAccountId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbc";
const assetId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const otherAssetId = "cccccccc-cccc-4ccc-8ccc-cccccccccccd";
const scope = { kind: "all", key: "all", label: "All" };
const tenantContext = { ownerUserId: ownerId };
const emptyDetail = { ticker: null, market: null, holdingAccount: null };
const selectedDetail = { ticker: "QQQ", market: "us", holdingAccount: "brokerage" };
const baseAsset = { id: assetId, accountId, account: "brokerage", ticker: "QQQ", name: "QQQ", market: "us", currency: "USD", assetType: "etf", legacyBase44Id: null, quantity: "10", averageCost: "100", currentPrice: "110", fractionalKrwValue: "0", fractionalAvgCost: null, groupId: null, targetWeight: "50" };
const assets = [baseAsset, { ...baseAsset, id: otherAssetId, accountId: otherAccountId, account: "isa" }];
const event = { id: "event-fixture", assetId, accountId, account: "brokerage", ticker: "QQQ", eventDate: "2025-01-02", eventType: "sell", amountKrw: "154000", quantityDelta: "-1", beforeValue: { average_cost: 100, quantity: 11, currency: "USD" }, afterValue: { average_cost: 100, quantity: 10, currency: "USD" }, price: "110", fxRate: "1400", isSample: false };
const deferred = () => { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; };

async function fixture({ settingsGate, eventsGate, targets, assetRows = assets, baselineRows = [], closingRows = [], liveRows = [], priceRows = [], eventRows = [event], fxRows, withStructure = false } = {}) {
  const trace = [];
  const fxLimits = [];
  const dialect = new PgDialect();
  const db = { select(projection) {
    const request = { projection, joins: [], limit: null, table: null, predicate: null };
    const builder = {
      from(table) { request.table = getTableName(table); return builder; },
      innerJoin(table, predicate) { request.joins.push({ table: getTableName(table), predicate: dialect.sqlToQuery(predicate) }); return builder; },
      where(predicate) { request.predicate = dialect.sqlToQuery(predicate); return builder; },
      orderBy() { return builder; },
      limit(value) { request.limit = value; return builder; },
      then(resolve, reject) {
        trace.push(request);
        let rows = [];
        if (request.table === "accounts") rows = [{ id: accountId, code: "brokerage", name: "Brokerage" }, { id: otherAccountId, code: "isa", name: "ISA" }];
        if (request.table === "assets") rows = assetRows;
        if (request.table === "daily_position_snapshots" && request.projection?.id) rows = baselineRows;
        if (request.table === "daily_portfolio_snapshots") rows = closingRows;
        if (request.table === "live_price_quotes") rows = liveRows;
        if (request.table === "asset_price_snapshots") rows = priceRows;
        if (request.projection?.count) rows = [{ count: 0 }];
        if (request.table === "event_ledger_entries") rows = eventRows;
        const gate = request.table === "event_ledger_entries" ? eventsGate?.promise : undefined;
        return Promise.resolve(gate).then(() => rows).then(resolve, reject);
      },
    };
    return builder;
  } };
  const [query, model, structure] = await importWithPorts([
    "src/db/queries/portfolio-dashboard.ts", "src/lib/portfolio-dashboard.ts",
    ...(withStructure ? ["src/db/queries/portfolio-structure.ts"] : []),
  ], {
    "@/db/client": { db, sqlClient: { query: async () => { throw new Error("Unexpected market SQL in legacy dashboard fixture"); } } },
    "@/db/queries/portfolio-analysis-scope-targets": { getPortfolioAnalysisScopeTargets: async () => targets ?? ({ includesAllOwnedAccounts: true, wholeAccountIds: [], directAssetIds: [] }) },
    ...(withStructure ? {
      // Model one React server render. Each memoized function uses identity
      // comparison for object arguments and belongs only to this fixture.
      react: { cache: fn => {
        const entries = [];
        return (...args) => {
          const entry = entries.find(row => row.args.length === args.length && args.every((v, i) => Object.is(v, row.args[i])));
          if (entry) return entry.result;
          const result = fn(...args);
          entries.push({args, result});
          return result;
        };
      } },
      "@/db/tenant-transaction-context": { runTenantReadTransaction: async (owner, build) =>
        Promise.all(build({ query: async sql => {
          trace.push({table: sql.match(/from public\.(\w+)/)?.[1], owner});
          return [];
        } })) },
    } : { "@/db/queries/tenant-group-reads": { loadActiveTenantAllocationGroups: async () => [] } }),
    "@/db/queries/tenant-settings": { loadLatestTenantPortfolioSettingsRows: async () => { await settingsGate?.promise; return [{ usdKrwRate: "1400" }]; } },
    "@/db/queries/portfolio-fx-rates": { loadUsablePortfolioFxRows: async (limit, { asOf, includeHistory }) => {
      fxLimits.push({ limit, includeHistory });
      return fxRows ?? [{ rateDate: asOf.toISOString().slice(0, 10), usdKrw: "1400", status: "ok", isSample: false,
        source: "fixture", rateKind: "spot", observedAt: asOf, fetchedAt: asOf }];
    } },
  });
  const read = (demand) => query.getReadOnlyTenantPortfolioDashboardSources({ scope, serviceDate: "2026-09-08", tenantContext, demand });
  return { read, trace, fxLimits, model, structure };
}

const historicalPositionReads = (trace) => trace.filter((request) => request.table === "daily_position_snapshots" && request.limit !== null);

describe("dashboard query demand and independent market reads", () => {
  it("rejects prices fetched or observed after the pinned read while preserving cost, quantity and undated manual marks", async () => {
    const asOf = new Date("2026-09-08T01:00:00Z"), later = new Date(asOf.getTime() + 1);
    const quote = {ticker:"QQQ",market:"us",currency:"USD",price:"111",status:"ok",quoteType:"live",priceAsOf:asOf,fetchedAt:asOf};
    const manual = {...assets[1], ticker:null, name:"Manual", market:"kr", currency:"KRW", assetType:"commodity", currentPrice:"500"};
    const args = {scope,tenantContext,asOf,analysisScopes:[scope]};
    const f = await fixture({eventRows:[], assetRows:[{...baseAsset,priceFetchedAt:later},manual],
      liveRows:[{...quote,price:"999",fetchedAt:later},{...quote,price:"888",priceAsOf:later},quote]});
    let read;
    const result = await f.model.getPortfolioDashboard({...args,onValuationSources:reader=>{ read=reader; }});
    const shared = await read({scope,tenantContext,now:asOf,serviceDate:"2026-09-08"});
    assert.deepEqual(shared.liveQuoteRows.map(row=>row.price),["111"]);
    assert.equal(shared.assetRows[0].currentPrice,null);
    assert.equal(result.holdings.find(row=>row.id===assetId).currentPrice,111);
    assert.equal(result.holdings.find(row=>row.id===otherAssetId).currentPrice,500);
    const stale = await fixture({eventRows:[],assetRows:[{...baseAsset,priceAsOf:later}]});
    const [holding] = (await stale.model.getPortfolioDashboard(args)).holdings;
    assert.equal(holding.quantity,10);
    assert.equal(holding.costBasisKrw,1_400_000);
    assert.equal(holding.unrealizedPnlKrw,null);
    assert.equal(holding.priceStatus,"pending");
  });

  it("shares only the original authorized inputs at the exact dashboard cutoff and never carries them to another request", async () => {
    const asOf = new Date("2026-09-08T01:00:00.000Z");
    const liveRows = [{ ticker: "QQQ", market: "us", currency: "USD", provider:"kis", source:"kis", price: "111.125", status: "ok", quoteType: "live", priceAsOf: asOf, fetchedAt: asOf }];
    const f = await fixture({ liveRows });
    const args = { scope, tenantContext, asOf, analysisScopes: [scope] };
    let read;
    const home = await f.model.getPortfolioDashboard({ ...args, onValuationSources: reader => { read = reader; } });
    assert.equal(home.generatedAt, asOf.toISOString());
    const input = { tenantContext, scope, serviceDate: "2026-09-08", now: new Date(home.generatedAt) };
    const shared = await read(input);
    assert.deepEqual(Object.keys(shared).sort(), ["accountRows","assetRows","liveQuoteRows","openingFx","recentFxRows","settingsRows"]);
    assert.equal(shared.liveQuoteRows[0].price, "111.125");
    assert.equal(shared.assetRows[0].currentPrice, "110");
    for (const changed of [
      { tenantContext: { ...tenantContext } }, { tenantContext: { ownerUserId: otherAccountId } },
      { scope: { ...scope } }, { scope: { kind: "account", accountId } },
      { serviceDate: "2026-09-09" }, { now: new Date(asOf.getTime()+1) },
    ]) assert.equal(read({ ...input, ...changed }), undefined);
    assert.equal(f.trace.filter(row => row.table === "assets").length, 1);
    assert.equal(f.trace.filter(row => row.table === "live_price_quotes").length, 1);
    const first = read;
    await f.model.getPortfolioDashboard({ ...args, onValuationSources: reader => { read = reader; } });
    assert.notEqual(first, read);
    assert.equal(f.trace.filter(row => row.table === "assets").length, 2);
    assert.equal(f.fxLimits.length, 2);
    let reduced;
    await f.model.getPortfolioDashboard({ ...args, demand:{surface:"today",holdingDetail:emptyDetail}, onValuationSources: reader => { reduced = reader; } });
    assert.equal(reduced, undefined);
  });

  it("structure omits the portfolio and position series while preserving verified cost, movement and full FX evidence", async () => {
    const args = { scope, tenantContext, analysisScopes: [scope], asOf: new Date("2026-09-08T01:00:00Z") };
    const baseline = await fixture(), assetsRead = await fixture();
    const home = await baseline.model.getPortfolioDashboard(args);
    const structure = await assetsRead.model.getPortfolioDashboard({ ...args, demand: { surface: "structure" } });
    assert.deepEqual(structure.holdings, home.holdings);
    assert.deepEqual(structure.todayMovement, home.todayMovement);
    assert.equal(structure.realizedPnlKrw, 14000);
    assert.equal(historicalPositionReads(assetsRead.trace).length, 0);
    assert.equal(assetsRead.trace.some(row => row.projection?.count), false);
    assert.equal(structure.dataHealth.unmatchedSnapshotRowsAllTime, null);
    assert.equal(home.dataHealth.unmatchedSnapshotRowsAllTime, 0);
    assert.equal(assetsRead.trace.some(row => row.table === "daily_portfolio_snapshots"), false);
    assert.deepEqual(assetsRead.fxLimits, [{limit:260,includeHistory:true}]);
  });

  it("shares only the initial market and owner-group reads while keeping both account joins and later prices independent", async () => {
    const asOf = new Date("2026-09-08T01:00:00Z"), later = new Date(asOf.getTime() + 1);
    const quote = { market: "us", currency: "USD", ticker: "QQQ", status: "ok", price: "912", priceAsOf: later, fetchedAt: later };
    const usd = { ...baseAsset, priceFetchedAt: later };
    const f = await fixture({ withStructure: true, assetRows: [usd], liveRows: [quote], fxRows: [], eventRows: [] });
    const args = { scope, tenantContext, serviceDate: "2026-09-08", asOf };
    const [dashboard, initial] = await Promise.all([
      f.model.getPortfolioDashboard({ ...args, analysisScopes: [scope], demand: {surface:"structure"} }),
      f.structure.getReadOnlyTenantPortfolioStructureForScope(args),
    ]);
    const reads = table => f.trace.filter(row => row.table === table);
    assert.equal(dashboard.holdings[0].priceStatus, "pending");
    assert.equal(initial.exclusions[0].reason, "missing_price");
    assert.equal(reads("assets").length, 2);
    assert.ok(reads("assets").every(row => row.predicate.params.includes(ownerId)));
    assert.deepEqual(reads("asset_groups").map(row => row.owner), [ownerId]);
    assert.deepEqual(reads("asset_group_members").map(row => row.owner), [ownerId]);
    assert.equal(reads("live_price_quotes").length, 1);
    assert.equal(reads("daily_valuation_fx").length, 1);
    assert.equal(f.fxLimits.length, 1);
    const next = await f.structure.getReadOnlyTenantPortfolioStructureForScope({ ...args, asOf: later });
    assert.equal(next.holdingRows[0].currentPrice, 912);
    assert.equal(reads("live_price_quotes").length, 2);
    assert.equal(reads("daily_valuation_fx").length, 2);
    assert.equal(f.fxLimits.length, 2);
  });

  it("includes the same provider observation on both reads even when undated rows fill the raw row cap", async () => {
    const pg = new PGlite();
    try {
      await pg.exec(`create table fx_rates(id serial primary key, legacy_base44_id text, date date, usdkrw numeric,
        observed_at timestamptz, rate_kind text, source text, status text default 'ok', fetched_at timestamptz,
        is_sample boolean default false, base44_created_at timestamptz, base44_updated_at timestamptz,
        created_at timestamptz, updated_at timestamptz);
        insert into fx_rates(date,usdkrw,source,fetched_at)
          select '2026-09-10',1346.10,'kis','2026-09-10T02:00Z' from generate_series(1,3);
        insert into fx_rates(date,usdkrw,source,observed_at,fetched_at,rate_kind)
          values ('2026-09-09',1343.513843,'er_api','2026-09-09T00:02Z','2026-09-10T01:00Z','daily_reference'),
          ('2026-09-11',1350,'future','2026-09-11T00:02Z','2026-09-11T01:00Z','spot');`);
      const [{ loadUsablePortfolioFxRows }] = await importWithPorts(["src/db/queries/portfolio-fx-rates.ts"],
        { "@/db/client": { db: drizzle(pg) } });
      const asOf = new Date("2026-09-10T02:00Z");
      for (const includeHistory of [true, false]) {
        const rows = await loadUsablePortfolioFxRows(2, { asOf, includeHistory });
        assert.ok(rows.some(row => row.source === "er_api"));
        assert.equal(rows.length, includeHistory ? 2 : 1);
      }
    } finally { await pg.close(); }
  });
  it("values Home and Today at the same provider reference when the last collection has no market time", async (t) => {
    const now = new Date("2026-09-10T02:00:00Z");
    t.mock.timers.enable({ apis: ["Date"], now });
    const common = { status: "ok", isSample: false, fetchedAt: now };
    const collection = { ...common, rateDate: "2026-09-10", source: "kis", usdKrw: "1346.10", observedAt: null, rateKind: null };
    const reference = { ...common, rateDate: "2026-09-08", source: "er_api", usdKrw: "1343.513843",
      observedAt: new Date("2026-09-08T20:00:00Z"), rateKind: "daily_reference" };
    const args = { analysisScopes: [scope], scope, tenantContext };
    const f = await fixture({ assetRows: [baseAsset], eventRows: [], fxRows: [collection, reference] });
    for (const demand of [{ surface: "home" }, { surface: "today", holdingDetail: emptyDetail }]) {
      const data = await f.model.getPortfolioDashboard({ ...args, demand });
      assert.equal(data.usdKrwRate, 1343.513843);
      assert.equal(data.totalValueKrw, 1100 * data.usdKrwRate);
      assert.equal(data.dataHealth.latestFxRateKind, "daily_reference");
      assert.equal(data.dataHealth.latestFxRateDate, "2026-09-09");
      assert.equal(data.dataHealth.latestFxSource, "er_api");
    }
    const missing = await fixture({ assetRows: [baseAsset], eventRows: [], fxRows: [collection] });
    const dashboard = await missing.model.getPortfolioDashboard(args);
    assert.equal(dashboard.usdKrwRate, 0, "tenant settings cannot establish a live valuation rate");
    assert.equal(dashboard.dataHealth.latestFxRateKind, null);
  });
  it("includes closed/unmatched sales in the correct account without current holdings", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-09-10T08:00:00Z") });
    const closed = { ...event, assetId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", ticker: "CLOSED", beforeValue: null, afterValue: null };
    const otherClosed = { ...closed, id: "other-sale", account: "isa", accountId: otherAccountId, afterValue: { trade_metrics: { disposed_cost_krw: 200000, realized_pnl_krw: 50000 } } };
    for (const known of [false, true]) {
      const sale = known ? { ...closed, afterValue: { trade_metrics: { disposed_cost_krw: 100000, realized_pnl_krw: 25000 } } } : closed;
      const f = await fixture({ assetRows: [], eventRows: [sale, otherClosed] });
      const all = await f.model.getPortfolioDashboard({ analysisScopes: [scope], scope, tenantContext });
      assert.equal(all.totalValueKrw, 0);
      assert.deepEqual(all.holdings, []);
      assert.equal(all.realizedPnlKrw, known ? 75000 : null);
      const account = all.accountSummaries.find(row => row.code === "brokerage");
      assert.equal(account.holdingCount, 0);
      assert.equal(account.realizedPnlKrw, known ? 25000 : null);
      assert.equal(account.totalPnlKrw, known ? 25000 : null);
      assert.equal(account.totalReturnPct, known ? 25 : null);
      assert.equal(all.accountSummaries.find(row => row.code === "isa").realizedPnlKrw, 50000);

      const accountScope = { kind: "account", key: `account:${accountId}`, accountId, accountCode: "brokerage", label: "Brokerage" };
      const scoped = await fixture({ targets: { includesAllOwnedAccounts: false, wholeAccountIds: [accountId], directAssetIds: [] }, assetRows: [], eventRows: [sale] });
      const selected = await scoped.model.getPortfolioDashboard({ analysisScopes: [accountScope], scope: accountScope, tenantContext });
      assert.deepEqual(selected.accountSummaries.map(row => row.code), ["brokerage"]);
      assert.equal(selected.realizedPnlKrw, account.realizedPnlKrw);
      assert.equal(selected.accountSummaries[0].realizedPnlKrw, selected.realizedPnlKrw);
      const ledgerRead = scoped.trace.find(row => row.table === "event_ledger_entries");
      assert.ok(ledgerRead.predicate.params.includes(ownerId));
      assert.ok(ledgerRead.predicate.params.includes(accountId));
      assert.equal(ledgerRead.predicate.params.includes(otherAccountId), false);
      assert.match(ledgerRead.predicate.sql, /"event_ledger_entries"\."account_id" in/);
    }
  });

  it("does not expand direct-holding group totals to every historical sale in that account", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-09-10T08:00:00Z") });
    const group = { kind: "portfolio_group", key: "group:dddddddd-dddd-4ddd-8ddd-dddddddddddd", groupId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", label: "One holding" };
    const f = await fixture({ targets: { includesAllOwnedAccounts: false, wholeAccountIds: [], directAssetIds: [assetId] }, assetRows: [baseAsset], eventRows: [event] });
    const result = await f.model.getPortfolioDashboard({ analysisScopes: [group], scope: group, tenantContext });
    assert.equal(result.accountSummaries.length, 1);
    assert.equal(result.accountSummaries[0].realizedPnlKrw, result.realizedPnlKrw);
    assert.equal(result.realizedPnlKrw, 14000);
    const ledger = f.trace.filter(row => row.table === "event_ledger_entries");
    assert.equal(ledger.length, 1, "account summaries cannot perform an unscoped ledger reread");
    assert.ok(ledger[0].predicate.params.includes(assetId));
    assert.equal(ledger[0].predicate.params.includes(accountId), false, "a direct-holding scope cannot broaden to its whole account");
    assert.equal(ledger[0].predicate.params.includes(otherAssetId), false);
  });

  it("keeps late cost entry out of past realized returns and renders missing trade evidence in KO/EN", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-09-10T08:00:00Z") });
    const current = { ...baseAsset, averageCost: null };
    const sale = { ...event, beforeValue: null, afterValue: null };
    const f = await fixture({ assetRows: [current], eventRows: [sale] });
    const args = { analysisScopes: [scope], scope, tenantContext };
    const before = await f.model.getPortfolioDashboard(args);
    current.averageCost = "101";
    const after = await f.model.getPortfolioDashboard(args);
    assert.equal(after.totalValueKrw, before.totalValueKrw);
    assert.equal(after.holdings[0].quantity, before.holdings[0].quantity);
    assert.equal(after.costBasisKrw, 1414000);
    assert.equal(after.holdings[0].unrealizedPnlKrw, after.totalValueKrw - 1414000);
    for (const result of [before, after]) {
      for (const key of ["realizedCostBasisKrw", "realizedPnlKrw", "totalReturnPct", "totalPnlKrw"]) assert.equal(result[key], null, key);
      assert.equal(result.holdings[0].realizedPnlKrw, null);
      assert.equal(result.accountSummaries.find(row => row.code === "brokerage").realizedPnlKrw, null);
      assert.equal(result.eventActivity[0].realizedPnlKrw, null);
      assert.equal(result.eventActivity[0].missingCost, true);
    }
    assert.deepEqual(after.recentSnapshots, before.recentSnapshots);
    assert.deepEqual(after.todayMovement, before.todayMovement);
    const [{ PortfolioDashboard }, { HoldingStateCorrectionForm }, { LocaleProvider }] = await importUiWithPorts([
      "src/components/portfolio-dashboard.tsx", "src/components/holding-state-correction-form.tsx", "src/components/i18n/locale-provider.tsx",
    ], {
      "@/app/portfolio/holdings/actions": { correctHoldingState: async () => { throw new Error("SSR must not submit a correction"); } },
      "@/components/recovered-return-section": { RecoveredPortfolioHistoryChart: () => null },
      "next/dynamic": { default: () => () => null },
      "next/navigation": { usePathname: () => "/", useSearchParams: () => new URLSearchParams(), useRouter: () => ({ refresh() {} }) },
      "next/link": { default: ({ children, ...props }) => createElement("a", Object.fromEntries(Object.entries(props).filter(([name]) => !["prefetch", "scroll"].includes(name))), children), useLinkStatus: () => ({ pending: false }) },
      "next/image": { default: props => createElement("img", Object.fromEntries(Object.entries(props).filter(([name]) => name !== "priority"))) },
    });
    for (const [initialLocale, missingLabel, fxLabel, preservedLabel] of [
      ["ko", "매입원가·거래 확인 필요", "현재 환율 기준, 매입 이후 환차손익 제외", "과거 거래와 저장된 평가 기록은 바뀌지 않습니다"],
      ["en", "Cost and trades needed", "uses current FX and excludes FX gains or losses since purchase", "Past trades and saved valuations are not rewritten"],
    ]) {
      const render = component => renderToStaticMarkup(createElement(LocaleProvider, { initialLocale }, component));
      assert.match(render(createElement(PortfolioDashboard, { data: after })), new RegExp(missingLabel));
      const form = render(createElement(HoldingStateCorrectionForm, { holdingId: assetId, updatedAt: "2026-09-10T01:02:03.123456Z", quantity: current.quantity, averageCost: current.averageCost, currency: "USD" }));
      assert.ok(form.includes(fxLabel));
      assert.ok(form.includes(preservedLabel));
      assert.match(form, /value="2026-09-10T01:02:03\.123456Z"/);
    }
  });

  it("withholds a delayed cutoff's multi-day movement at 08:43 while keeping live value and price returns", async (t) => {
    const now = new Date("2026-09-09T23:43:00Z");
    t.mock.timers.enable({ apis: ["Date"], now });
    const koreanAsset = { ...baseAsset, ticker: "069500", name: "KODEX 200", market: "korea", currency: "KRW" };
    const f = await fixture({ assetRows: [koreanAsset], eventRows: [],
      baselineRows: [{ id: "delayed-snapshot", snapshotDate: "2026-09-09", assetId, account: "brokerage", ticker: "069500", assetType: "etf", quantity: "10", unitPrice: "100", marketValueKrw: "1000", fxRate: "1" }],
      liveRows: [{ ticker: "069500", market: "korea", currency: "KRW", price: "110", status: "ok", quoteType: "live", fetchedAt: now, priceAsOf: now }],
      priceRows: ["2026-09-08", "2026-09-09"].map(priceDate => ({ ticker: "069500", market: "korea", currency: "KRW", priceDate, closePrice: priceDate === "2026-09-09" ? "110" : "100", fxRate: "1" })),
    });
    const args = { analysisScopes: [scope], scope, tenantContext };
    const home = await f.model.getPortfolioDashboard(args);
    const today = await f.model.getPortfolioDashboard({ ...args, demand: { surface: "today", holdingDetail: emptyDetail } });
    assert.equal(home.totalValueKrw, 1100, "the current valuation is never replaced or cleared");
    assert.equal(home.movementBaselineDate, "2026-09-08", "keep the last historical baseline explicit");
    assert.equal(home.dataHealth.latestSnapshotPositions, 1);
    assert.equal(home.todayMovement.ready, false);
    assert.equal(home.todayMovement.reason, "stale_baseline_snapshot");
    assert.equal(home.dataHealth.movementReason, "stale_baseline_snapshot");
    for (const key of ["todayChangeKrw", "todayReturnPct", "todayFxChangeKrw"]) assert.equal(home[key], null, key);
    for (const key of ["changeKrw", "priceChangeKrw", "fxChangeKrw", "returnPct", "scopePreviousTotalKrw", "scopeCurrentTotalKrw"]) assert.equal(home.todayMovement[key], null, key);
    assert.deepEqual(home.todayMovement.contributionRows, []);
    assert.deepEqual(home.topMovers, []);
    assert.equal(home.holdings[0].dailyChangeKrw, null);
    assert.equal(home.holdings[0].dailyReturnPct, null);
    assert.deepEqual(home.todayMovement.exclusions.map(row => row.reason), ["stale_baseline_snapshot"]);
    assert.deepEqual(today.todayMovement, home.todayMovement);
    const cell = home.holdingHistory.rows[0].cells.at(-1);
    assert.equal(cell.date, "2026-09-10");
    assert.equal(cell.changePct, null, "missing valuation movement must not be replaced by native price return");
    assert.equal(cell.basis, "missing");
    assert.equal(cell.priceReturnEvidence.changePct, 0, "the separately evidenced unchanged unit price stays available in details");
    assert.equal(cell.marketValueKrw, 1100);
    assert.equal(cell.changeKrw, null, "the stale portfolio movement cannot leak into today's heatmap detail");

    const [{ PortfolioDashboard }, { TodayMovement }, { LocaleProvider }] = await importUiWithPorts([
      "src/components/portfolio-dashboard.tsx", "src/components/today-movement.tsx", "src/components/i18n/locale-provider.tsx",
    ], {
      "@/components/recovered-return-section": { RecoveredPortfolioHistoryChart: () => null },
      "next/dynamic": { default: () => () => null },
      "next/navigation": { usePathname: () => "/", useSearchParams: () => new URLSearchParams(), useRouter: () => ({ refresh() { throw new Error("SSR must not refresh"); } }) },
      "next/link": { default: ({ children, ...props }) => createElement("a", Object.fromEntries(Object.entries(props).filter(([name]) => !["prefetch", "scroll"].includes(name))), children), useLinkStatus: () => ({ pending: false }) },
      "next/image": { default: props => createElement("img", Object.fromEntries(Object.entries(props).filter(([name]) => name !== "priority"))) },
    });
    for (const [initialLocale, pendingLabel, baselineLabel] of [["ko", "일일 기준 기록 준비 중", "마지막 기준일"], ["en", "Awaiting the daily baseline", "Last baseline"]]) {
      for (const component of [PortfolioDashboard, TodayMovement]) {
        const html = renderToStaticMarkup(createElement(LocaleProvider, { initialLocale }, createElement(component, { data: home })));
        const summaryTitleId = component === TodayMovement ? "today-movement-title" : "portfolio-overview-title";
        const summary = html.match(new RegExp(`<section\\b[^>]*\\baria-labelledby="${summaryTitleId}"[^>]*>[\\s\\S]*?<\\/section>`))?.[0];
        assert.ok(summary, `${component.name}/${initialLocale}: the movement summary is rendered`);
        const expectedLabel = component === TodayMovement
          ? (initialLocale === "ko" ? "일부 계좌의 마감 기록 미확인" : "Today's change needs a daily baseline.")
          : pendingLabel;
        assert.ok(summary.replaceAll("&#x27;", "'").includes(expectedLabel), `${component.name}/${initialLocale}: cutoff evidence is missing without claiming work is running`);
        assert.ok(summary.includes(baselineLabel), `${component.name}/${initialLocale}: the older date is labeled as the last baseline`);
        assert.ok(summary.includes("2026.09.08"));
        assert.ok(summary.includes("stageWarning"), "the notice uses the visible mobile and desktop warning slot");
        if (component === PortfolioDashboard) {
          const todayMetric = summary.match(/<dl\b[^>]*>[\s\S]*?<\/dl>/)?.[0];
          assert.ok(todayMetric);
          assert.doesNotMatch(todayMetric, /%/, "a stale baseline must not show a fabricated daily rate");
        }
        assert.doesNotMatch(html, /data-holding-detail-trigger="(?:row|summary)"/, "there are no stale contribution actions");
      }
    }
  });

  for (const scenario of [
    { label: "the new cutoff's unchanged KRW prices", now: "2026-09-09T23:43:00Z", snapshotDate: "2026-09-10", currency: "KRW", fxRate: "1", expectedFx: 0 },
    { label: "FX-only movement with a current cutoff", now: "2026-09-09T23:43:00Z", snapshotDate: "2026-09-10", currency: "USD", fxRate: "1399", expectedFx: 1100 },
    { label: "the existing cycle immediately before 07:00", now: "2026-09-09T21:59:59Z", snapshotDate: "2026-09-09", currency: "KRW", fxRate: "1", expectedFx: 0 },
  ]) {
    it(`preserves ${scenario.label}`, async (t) => {
      const now = new Date(scenario.now);
      t.mock.timers.enable({ apis: ["Date"], now });
      const instrument = { ticker: scenario.currency === "USD" ? "QQQ" : "069500", market: scenario.currency === "USD" ? "us" : "korea", currency: scenario.currency };
      const f = await fixture({ assetRows: [{ ...baseAsset, ...instrument }], eventRows: [],
        baselineRows: [{ id: "current-snapshot", snapshotDate: scenario.snapshotDate, assetId, account: "brokerage", ...instrument, assetType: "etf", quantity: "10", unitPrice: "110", marketValueKrw: String(1100 * Number(scenario.fxRate)), fxRate: scenario.fxRate }],
        liveRows: [{ ...instrument, price: "110", status: "ok", quoteType: "live", fetchedAt: now, priceAsOf: now }],
      });
      const home = await f.model.getPortfolioDashboard({ analysisScopes: [scope], scope, tenantContext });
      assert.equal(home.todayMovement.ready, true);
      assert.equal(home.todayMovement.reason, null);
      assert.equal(home.todayMovement.changeKrw, scenario.expectedFx);
      assert.equal(home.todayMovement.priceChangeKrw, 0);
      assert.equal(home.todayMovement.fxChangeKrw, scenario.expectedFx);
      assert.equal(home.todayMovement.contributionRows.length, 1);
    });
  }

  it("connects today's KST heatmap to Today valuation return while preserving separate native price evidence", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-09-08T15:20:00Z") });
    const f = await fixture({ assetRows: [baseAsset], eventRows: [],
      baselineRows: [{ id: "snapshot-fixture", snapshotDate: "2026-09-08", assetId, legacyAssetId: null, account: "brokerage", ticker: "QQQ", assetName: "QQQ", assetType: "etf", currency: "USD", quantity: "10", unitPrice: "100", marketValueKrw: "1000000", fxRate: "1000" }],
      liveRows: [{ ticker: "QQQ", market: "us", currency: "USD", price: "103", status: "ok", quoteType: "live", fetchedAt: new Date("2026-09-08T15:19:30Z"), priceAsOf: new Date("2026-09-08T15:19:00Z") }],
      priceRows: [{ ticker: "QQQ", market: "us", currency: "USD", priceDate: "2026-09-04", closePrice: "100", adjustedClosePrice: "98", fxRate: "1000", closePriceKrw: "100000" }],
    });
    const home = await f.model.getPortfolioDashboard({ analysisScopes: [scope], scope, tenantContext });
    assert.equal(home.holdingHistory.dates.at(-1), "2026-09-09");
    const cell = home.holdingHistory.rows[0].cells.at(-1);
    assert.equal(home.holdings[0].dailyPriceReturn.changePct, 3);
    assert.equal(cell.changePct, 44.2);
    assert.equal(cell.basis, "live_movement");
    assert.equal(cell.priceReturnEvidence.changePct, 3);
    assert.equal(cell.changePct, home.todayMovement.contributionRows[0].returnPct);
    assert.equal(cell.changeKrw, home.todayMovement.contributionRows[0].changeKrw);
    assert.equal(cell.changeKrw, 442_000);
    assert.equal(cell.priceChangeKrw, 30_000);
    assert.equal(cell.fxChangeKrw, 412_000);
    assert.equal(home.holdings[0].dailyReturnPct, 44.2);
    assert.equal(home.totalValueKrw, 1_442_000);
  });

  it("checks each whole account on Home and Today before carrying a legacy gold mark into the estimated denominator", async (t) => {
    const now = new Date("2026-09-10T02:00:00Z"), snapshotDate = "2026-09-10";
    t.mock.timers.enable({ apis: ["Date"], now });
    const instrument = { ticker:"069500", market:"korea", currency:"KRW" };
    const source = "varda_manual_daily_snapshot", capturedAt = new Date("2026-09-09T22:00:00Z");
    const gold = { ...baseAsset, ...instrument, ticker:null, id:otherAssetId, assetType:"commodity", name:"금현물",
      canonicalOwnerUserId:ownerId, quantity:"2", currentPrice:"500",updatedAt:new Date("2026-09-09T02:00:00Z") };
    const quoted = { ...baseAsset, ...instrument, accountId:otherAccountId, account:"isa" };
    const baselineRows = [quoted,gold].map(asset=>({ ...asset, id:"snapshot-"+asset.id, assetId:asset.id, source,
      snapshotDate, capturedAt, priceBasis:asset===gold?"manual_current":"close", priceSource:asset===gold?"asset_current_price":"close",
      unitPrice:asset===gold?"500":"100", currentPrice:asset===gold?"500":"100",fxRate:"1",marketValueKrw:"1000",isSample:false }));
    const closingRows = [quoted,gold].map(asset=>({ account:asset.account, snapshotDate, source, totalMarketValue:"1000" }));
    const f = await fixture({assetRows:[quoted,gold],eventRows:[],baselineRows,closingRows,
      liveRows:[{...instrument,price:"110",status:"ok",quoteType:"live",fetchedAt:now,priceAsOf:now}]});
    const args = {analysisScopes:[scope],scope,tenantContext};
    for (const demand of [{surface:"home"}, {surface:"today",holdingDetail:emptyDetail}]) {
      const result = await f.model.getPortfolioDashboard({...args,demand});
      assert.equal(result.currentHoldingMovement.changeKrw,100);
      assert.equal(result.currentHoldingMovement.previousValueKrw,1000);
      assert.equal(result.manualCarryClose?.previousValueKrw,2000);
      assert.equal(result.manualCarryClose.manualMarks[0].priceAsOf,capturedAt.toISOString());
      assert.equal(result.todayMovement.returnPct,5);
    }
    assert.ok(f.trace.filter(r=>r.table==="daily_portfolio_snapshots").at(-1).predicate.params.includes(snapshotDate));
    gold.updatedAt = now;
    assert.equal((await f.model.getPortfolioDashboard(args)).manualCarryClose,null);
    gold.updatedAt = capturedAt;
    closingRows[0].totalMarketValue="900";
    closingRows[1].totalMarketValue="1100";
    assert.equal((await f.model.getPortfolioDashboard(args)).manualCarryClose,null);
  });

  it("keeps comparable amounts without presenting a whole-account return when the manual baseline is missing", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-09-08T15:20:00Z") });
    const manual={...baseAsset,id:otherAssetId,ticker:null,name:"Manual",market:"kr",currency:"KRW",assetType:"commodity",quantity:"1",currentPrice:"9000000"};
    const f=await fixture({assetRows:[baseAsset,manual],eventRows:[],
      baselineRows:[{id:"snapshot",snapshotDate:"2026-09-08",assetId,account:"brokerage",ticker:"QQQ",assetType:"etf",currency:"USD",quantity:"10",unitPrice:"100",marketValueKrw:"1000000",fxRate:"1000"}],
      liveRows:[{ticker:"QQQ",market:"us",currency:"USD",price:"103",status:"ok",quoteType:"live",fetchedAt:new Date("2026-09-08T15:19:30Z"),priceAsOf:new Date("2026-09-08T15:19:00Z")}]
    });
    const home=await f.model.getPortfolioDashboard({analysisScopes:[scope],scope,tenantContext});
    assert.equal(home.todayMovement.ready,true);
    assert.equal(home.totalValueKrw,10442000);
    assert.equal(home.todayMovement.scopePreviousTotalKrw,1000000);
    assert.equal(home.todayMovement.scopeCurrentTotalKrw,1442000);
    assert.equal(home.todayMovement.changeKrw,442000);
    assert.equal(home.todayMovement.returnPct,null);
    assert.equal(home.dataHealth.movementExcludedAssetCount,1);
    const [{ PortfolioDashboard }, { LocaleProvider }] = await importUiWithPorts([
      "src/components/portfolio-dashboard.tsx", "src/components/i18n/locale-provider.tsx",
    ], {
      "@/components/recovered-return-section": { RecoveredPortfolioHistoryChart: () => null },
      "next/dynamic": { default: () => () => null },
      "next/navigation": { usePathname: () => "/", useSearchParams: () => new URLSearchParams(), useRouter: () => ({ refresh() { throw new Error("SSR must not refresh"); } }) },
      "next/link": { default: ({ children, ...props }) => createElement("a", Object.fromEntries(Object.entries(props).filter(([name]) => !["prefetch", "scroll"].includes(name))), children), useLinkStatus: () => ({ pending: false }) },
      "next/image": { default: props => createElement("img", Object.fromEntries(Object.entries(props).filter(([name]) => name !== "priority"))) },
    });
    for (const initialLocale of ["ko", "en"]) {
      const html = renderToStaticMarkup(createElement(LocaleProvider, { initialLocale }, createElement(PortfolioDashboard, { data: home })));
      const summary = html.match(/<section\b[^>]*aria-labelledby="portfolio-overview-title"[^>]*>[\s\S]*?<\/section>/)?.[0];
      const todayMetric = summary?.match(/<dl\b[^>]*>[\s\S]*?<\/dl>/)?.[0];
      assert.ok(todayMetric, "the home summary includes today's movement metric");
      assert.match(todayMetric, /442,000/, "the amount uses the comparable holdings' valuation movement");
      assert.doesNotMatch(todayMetric, /\+44\.20%/, "an incomplete subtotal cannot represent a portfolio return");
      assert.match(todayMetric, /투자손익 소계|P&amp;L subtotal/);
      assert.match(todayMetric, /2026\.09\.07/, "the market baseline remains alongside the amount and rate");
    }
  });

  it("starts quote reads after assets even while settings and then the ledger remain pending", async () => {
    const settingsGate = deferred();
    const eventsGate = deferred();
    const f = await fixture({ settingsGate, eventsGate });
    const pending = f.read();
    await new Promise(setImmediate);
    assert.ok(f.trace.some((entry) => entry.table === "live_price_quotes"));
    assert.ok(f.trace.some((entry) => entry.table === "asset_price_snapshots"));
    assert.equal(f.trace.some((entry) => entry.table === "event_ledger_entries"), false);
    settingsGate.resolve();
    await new Promise(setImmediate);
    assert.ok(f.trace.some((entry) => entry.table === "event_ledger_entries"));
    eventsGate.resolve();
    await pending;
    assert.equal(f.trace.filter((entry) => entry.table === "live_price_quotes").length, 1);
  });

  it("omits unused Today history while retaining baseline, latest FX and uncapped cost/trade ledger", async () => {
    const f = await fixture();
    const result = await f.read({ surface: "today", holdingDetail: emptyDetail });
    assert.deepEqual(result.historyAssetIds, []);
    assert.deepEqual(result.recentPositionRows, []);
    assert.deepEqual(result.recentPortfolioRows, []);
    assert.equal(historicalPositionReads(f.trace).length, 0);
    assert.equal(f.trace.filter((entry) => entry.table === "daily_portfolio_snapshots").length, 0);
    assert.deepEqual(f.fxLimits, [{ limit: 260, includeHistory: false }]);
    const baseline = f.trace.find((entry) => entry.table === "daily_position_snapshots" && entry.projection?.id);
    assert.ok(baseline);
    assert.equal(baseline.limit, null);
    const ledger = f.trace.find((entry) => entry.table === "event_ledger_entries");
    assert.equal(ledger.limit, null);
    assert.deepEqual(result.eventRows, [event]);
    assert.match(ledger.predicate.sql, /canonical_owner_user_id/);
    assert.ok(ledger.predicate.params.includes(ownerId));
  });

  it("queries only the uniquely selected scoped UUID and carries snapshot cutoff metadata", async () => {
    const f = await fixture();
    const result = await f.read({ surface: "today", holdingDetail: selectedDetail });
    assert.deepEqual(result.historyAssetIds, [assetId]);
    const [history] = historicalPositionReads(f.trace);
    assert.equal(historicalPositionReads(f.trace).length, 1);
    assert.ok(history.projection.cycleEndAt);
    assert.equal(history.limit, 45 * 3);
    assert.match(history.predicate.sql, /"asset_id" in/);
    assert.ok(history.predicate.params.includes(assetId));
    assert.equal(history.predicate.params.includes(otherAssetId), false);
    assert.ok(history.predicate.params.includes(ownerId));
    assert.match(history.predicate.sql, /"daily_position_snapshots"\."account" = "accounts"\."code"/);
    assert.equal(history.joins[0].table, "accounts");
  });

  for (const detail of [
    { ticker: "QQQ", market: "us", holdingAccount: null },
    { ticker: "OTHER", market: "us", holdingAccount: "brokerage" },
    { ticker: "QQQ", market: "us", holdingAccount: "foreign-account" },
  ]) {
    it(`does not read holding history for an ambiguous or outside-scope selector ${JSON.stringify(detail)}`, async () => {
      const f = await fixture();
      const result = await f.read({ surface: "today", holdingDetail: detail });
      assert.deepEqual(result.historyAssetIds, []);
      assert.equal(historicalPositionReads(f.trace).length, 0);
    });
  }

  it("retains Home history reads and FX trend demand", async () => {
    const f = await fixture();
    const result = await f.read();
    assert.deepEqual(result.historyAssetIds, [assetId, otherAssetId]);
    assert.equal(historicalPositionReads(f.trace).length, 1);
    assert.equal(f.trace.filter((entry) => entry.table === "daily_portfolio_snapshots").length, 1);
    assert.deepEqual(f.fxLimits, [{ limit: 260, includeHistory: true }]);
  });

  it("keeps group/account authorization around a selected history UUID", async () => {
    const f = await fixture({ targets: { includesAllOwnedAccounts: false, wholeAccountIds: [], directAssetIds: [assetId] }, assetRows: [baseAsset] });
    await f.read({ surface: "today", holdingDetail: selectedDetail });
    const [history] = historicalPositionReads(f.trace);
    assert.ok(history.predicate.params.includes(ownerId));
    assert.equal(history.predicate.params.filter((param) => param === assetId).length, 2);
    const ledger = f.trace.find((entry) => entry.table === "event_ledger_entries");
    assert.ok(ledger.predicate.params.includes(assetId));
    assert.equal(ledger.limit, null);
  });

  it("keeps identical valuation, realized cost and intraday trade attribution while projecting only selected history", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-09-08T01:00:00Z") });
    const f = await fixture({
      assetRows: [{ ...baseAsset, quantity: "11" }, assets[1]],
      baselineRows: assets.map((asset) => ({ id: `snapshot-${asset.id}`, snapshotDate: "2026-09-08", assetId: asset.id, legacyAssetId: null, account: asset.account,
        ticker: "QQQ", assetName: "QQQ", assetType: "etf", currency: "USD", quantity: "10", unitPrice: "100", marketValueKrw: "1400000", fxRate: "1400" })),
      liveRows: [{ ticker: "QQQ", market: "us", currency: "USD", price: "110", status: "ok", quoteType: "live", priceAsOf: new Date("2026-09-08T01:00:00Z"), fetchedAt: new Date("2026-09-08T01:00:00Z") }],
      eventRows: [event, { ...event, id: "buy-today", eventDate: "2026-09-08", createdAt:new Date("2026-09-08T00:50:00Z"), eventType: "buy", quantityDelta: "1", beforeValue: {}, afterValue: {} }],
    });
    const args = { analysisScopes: [scope], scope, tenantContext };
    const home = await f.model.getPortfolioDashboard(args);
    const today = await f.model.getPortfolioDashboard({ ...args, demand: { surface: "today", holdingDetail: selectedDetail } });
    assert.deepEqual(today.holdings, home.holdings);
    assert.deepEqual(today.todayMovement, home.todayMovement);
    for (const key of ["totalValueKrw", "costBasisKrw", "realizedCostBasisKrw", "realizedPnlKrw", "totalPnlKrw", "totalReturnPct"]) assert.equal(today[key], home[key], key);
    assert.equal(today.dataHealth.eventLedgerCount, 2);
    assert.equal(today.todayMovement.ready, true);
    assert.equal(today.todayMovement.changeKrw, 280000);
    assert.equal(today.todayMovement.tradeFlowKrw, 154000);
    assert.equal(today.todayMovement.priceChangeKrw, 280000);
    assert.equal(today.todayMovement.fxChangeKrw, 0);
    assert.equal(today.realizedPnlKrw, 14000);
    assert.equal(today.realizedCostBasisKrw, 140000);
    assert.deepEqual(today.holdingHistory.rows.map((row) => row.holdingId), [assetId]);
    assert.equal(home.holdingHistory.rows.length, 2);
    assert.deepEqual(today.fxTrend, []);
    assert.deepEqual(today.recentSnapshots, []);
    assert.deepEqual(today.eventActivity, []);
    assert.equal(home.eventActivity.length, 2);
  });

  it("uses the opening mark for today's move and the remaining purchase cost for the holding return in one dashboard read", async (t) => {
    const now = new Date("2026-09-08T03:00:00Z");
    t.mock.timers.enable({ apis: ["Date"], now });
    const fx = 1400;
    const opening = { id: "opening", snapshotDate: "2026-09-08", assetId, account: "brokerage",
      ticker: "QQQ", assetName: "QQQ", assetType: "etf", currency: "USD", quantity: "10", unitPrice: "300",
      marketValueKrw: String(10 * 300 * fx), fxRate: String(fx) };
    const fill = { ...event, id: "buy-five", eventDate: "2026-09-08", eventType: "buy", quantityDelta: "5",
      price: "250", amountKrw: String(5 * 250 * fx), beforeValue: {quantity: 10}, afterValue: {quantity: 15},
      createdAt: new Date("2026-09-08T01:00:00Z") };
    for (const [quantity, averageCost, eventRows, dayChangeUsd, costUsd] of [
      ["10", "400", [], -1000, 4000],
      ["15", "350", [fill], -1250, 5250],
    ]) {
      const f = await fixture({ assetRows: [{ ...baseAsset, quantity, averageCost, currentPrice: "200" }],
        baselineRows: [opening], eventRows,
        liveRows: [{ticker: "QQQ", market: "us", currency: "USD", price: "200", status: "ok", quoteType: "live", priceAsOf: now, fetchedAt: now}] });
      const home = await f.model.getPortfolioDashboard({analysisScopes: [scope], scope, tenantContext, includeInvestmentReturn: true});
      assert.equal(home.currentHoldingMovement.changeKrw / fx, dayChangeUsd);
      assert.equal(home.investmentReturn.costKrw / fx, costUsd);
      assert.equal(home.investmentReturn.pnlKrw / fx, Number(quantity) * 200 - costUsd);
      assert.equal(Number(home.investmentReturn.returnPct.toFixed(2)), eventRows.length ? -42.86 : -50);
      assert.equal(f.trace.filter(read => read.table === "event_ledger_entries").length, 1);
    }
  });

  it("uses an overnight overseas fill in Home and Today, keeps the dollar gain available without estimating its won proceeds", async (t) => {
    const now = new Date("2026-09-09T06:30:00+09:00");
    t.mock.timers.enable({ apis: ["Date"], now });
    const date = "2026-09-09";
    const fill = { ...event, id: "overnight", eventType: "buy", eventDate: date,
      source: "broker_recovery_v1", price: null, amountKrw: null, fxRate: null,
      quantityDelta: "1", beforeValue: {quantity: "10"}, afterValue: {quantity: "11"},
      brokerRecoveryData: { version: 1, assetId, tradeDate: date, side: "buy", quantity: "1", executedAt: date + "T04:00:00+09:00",
        executionGross: {currency: "USD", amount: "105.00"}, orderUnitPrice: {currency: "USD", amount: "200"} } };
    const f = await fixture({ assetRows: [{ ...baseAsset, quantity: "11" }], eventRows: [fill],
      baselineRows: [{ id: "snapshot", snapshotDate: "2026-09-08", accountId, account: "brokerage", assetId, ticker: "QQQ",
        currency: "USD", quantity: "10", marketValueKrw: "1400000", unitPrice: "100", fxRate: "1400", assetType: "etf" }],
      liveRows: [{ ticker: "QQQ", market: "us", currency: "USD", price: "110", quoteType: "live", status: "ok", priceAsOf: now, fetchedAt: now }] });
    const args = { scope, analysisScopes: [scope], tenantContext };
    const home = await f.model.getPortfolioDashboard(args);
    const today = await f.model.getPortfolioDashboard({ ...args, demand: {surface: "today", holdingDetail: selectedDetail} });
    assert.deepEqual(today.currentHoldingMovement, home.currentHoldingMovement);
    assert.equal(home.currentHoldingMovement.changeKrw, null);
    assert.equal(home.todayMovement.changeKrw, null);
    const excluded = home.currentHoldingMovement.exclusions.find(row => row.holdingId === assetId);
    assert.equal(excluded.reason, "missing_trade_fx");
    assert.equal(excluded.localPurchases.buyPriceChangeLocal, 5);
    assert.equal(excluded.localPurchases.totalPriceChangeLocal, 105);
  });
});


it("executes Dashboard baseline SQL without bridging a recovered trade while preserving pre-trade history", async () => {
  const f = await fixture();
  await f.read({ surface: "home" });
  const reads = f.trace.filter(request => request.table === "daily_position_snapshots");
  const baseline = reads.find(request => request.projection?.id);
  const history = reads.find(request => request.projection?.snapshotDate && request.limit !== null);
  assert.ok(baseline && history);
  const pg = new PGlite();
  try {
    await pg.exec(`create table accounts(id uuid,canonical_owner_user_id uuid,is_active boolean,code text);
      create table daily_position_snapshots(id text,canonical_owner_user_id uuid,account_id uuid,account text,asset_id uuid,
        snapshot_date date,is_sample boolean,source text,captured_at timestamptz,created_at timestamptz,
        description text,cycle_end_at timestamptz,updated_at timestamptz);
      create table daily_portfolio_snapshots(canonical_owner_user_id uuid,account_id uuid,account text,snapshot_date date,
        is_sample boolean,source text,captured_at timestamptz,created_at timestamptz,description text,cycle_end_at timestamptz,updated_at timestamptz);
      create table native_ledger_revisions(canonical_owner_user_id uuid,account_id uuid,affected_at timestamptz,recorded_at timestamptz,marker_sequence integer,operation_id uuid);
      create table event_ledger_entries(canonical_owner_user_id uuid,account_id uuid,native_sequence integer,
        native_operation_id uuid,is_sample boolean,rule_version text,native_data jsonb);
      create table broker_recovery_batches(canonical_owner_user_id uuid,account_id uuid,manifest jsonb,recorded_at timestamptz);`);
    await pg.query("insert into accounts values($1,$2,true,'brokerage'),($3,$2,true,'isa')", [accountId,ownerId,otherAccountId]);
    await pg.query("insert into broker_recovery_batches values($1,$2,$3,'2026-09-08T02:00:00Z')", [ownerId,accountId,JSON.stringify({trades:[{tradeDate:"2026-09-08"}]})]);
    for (const [name,account,code,asset,date] of [
      ["old-brokerage",accountId,"brokerage",assetId,"2026-09-07"],
      ["old-isa",otherAccountId,"isa",otherAssetId,"2026-09-07"],
      ["affected",accountId,"brokerage",assetId,"2026-09-08"],
    ]) await pg.query("insert into daily_position_snapshots(id,canonical_owner_user_id,account_id,account,asset_id,snapshot_date,is_sample,source,captured_at,created_at) values($1,$2,$3,$4,$5,$6,false,'test','2026-09-08T01:00:00Z','2026-09-08T01:00:00Z')",[name,ownerId,account,code,asset,date]);
    const execute = async request => (await pg.query(`select daily_position_snapshots.id from daily_position_snapshots
      inner join accounts on daily_position_snapshots.account_id=accounts.id where ${request.predicate.sql}
      order by daily_position_snapshots.id`,request.predicate.params)).rows.map(row=>row.id);
    assert.deepEqual(await execute(baseline), ["old-isa"]);
    assert.deepEqual(await execute(history), ["old-brokerage","old-isa"]);
    await pg.query("insert into daily_position_snapshots(id,canonical_owner_user_id,account_id,account,asset_id,snapshot_date,is_sample,source,captured_at,created_at) values('corrected',$1,$2,'brokerage',$3,'2026-09-08',false,'test','2026-09-08T03:00:00Z','2026-09-08T03:00:00Z')",[ownerId,accountId,assetId]);
    assert.deepEqual(await execute(baseline), ["corrected","old-isa"]);
    assert.deepEqual(await execute(history), ["corrected","old-brokerage","old-isa"]);
    await pg.query("insert into daily_position_snapshots(id,canonical_owner_user_id,account_id,account,asset_id,snapshot_date,is_sample,source,captured_at,created_at) values('foreign-owner','ffffffff-ffff-4fff-8fff-ffffffffffff',$1,'isa',$2,'2026-09-08',false,'test',now(),now())",[otherAccountId,otherAssetId]);
    assert.deepEqual(await execute(baseline), ["corrected","old-isa"]);
  } finally { await pg.close(); }
});
