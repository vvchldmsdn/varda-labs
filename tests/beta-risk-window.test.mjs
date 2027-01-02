import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { composePortfolioRiskReadModel } from "../src/lib/portfolio-risk-read-model.ts";
import { parseBetaRiskWindow } from "../src/lib/beta-risk-window.ts";
import { riskController } from "../src/lib/mobile-v42.ts";
import { riskAtWindow } from "../src/lib/cairn-v2/risk-series.ts";
import { createVisitMemory, visitKey } from "../src/lib/cairn-v2/visit-memory.ts";
import { loadPreselectedPortfolioRiskReadModel, normalizePortfolioRiskWindow } from "../src/lib/portfolio-risk-read-loader.ts";
import { resolveSnapshotCycle } from "../src/lib/snapshots/market-calendar.ts";
import { portfolioRiskReadModelFixture } from "./fixtures/portfolio-risk-read-model.mjs";
import { importWithPorts } from "./helpers/import-with-ports.mjs";
import { importUiWithPorts } from "./helpers/import-ui-with-ports.mjs";

const scope = { kind: "account", key: "account:11111111-1111-4111-8111-111111111111", label: "A" };
const tenantContext = { ownerUserId: "test-owner", role: "member" };
const catalog = { scopes: [scope] };
const resolved = { state: "ready", catalog, resolution: { state: "resolved", scope } };
const context = { mode: "domain", scope: scope.key, analysis: "risk", currency: "USD", fixture: "standard" };
const query = { mode: "domain", scope: scope.key, analysis: "risk", currency: "USD" };
const now = new Date("2026-07-10T01:00:00Z");
const session = async () => ({ ok: true, tenantContext });

test("mobile portfolio analysis presents the matrix and observation control before the risk report", async () => {
  const risk = composePortfolioRiskReadModel(portfolioRiskReadModelFixture({ observationCount: 117 }));
  const [{ RiskReport }] = await importUiWithPorts(["src/components/cairn-v2/v42/tension-matrix.tsx"], {
    "next/link": { default: ({ href, children }) => createElement("a", { href }, children) },
    "next/navigation": { useRouter: () => ({}) },
    "@/components/i18n/locale-provider": { useI18n: () => ({ t: (_, english) => english, locale: "en" }) },
    "../beta-provider": { useBetaPreferences: () => ({ positions: {} }), useBetaReadFreshness: () => null },
    "../v16-holding-read": { HoldingReadStatus: () => null },
  });
  const view = { domain: { state: "ready" } };
  const html = renderToStaticMarkup(createElement(RiskReport, {
    context, view, read: { context, view }, state: "ready", rows: [], markets: [],
    query: { enabled: true, period: 117, data: { risk, state: "ready" } },
  }));
  const labels = ["Correlation matrix", "117 observations", "Risk and diversification",
    "Effective holdings", "Metrics and calculations", "Risk contribution", "Concentration and exposure", "Target vs current"];
  let previous = -1;
  for (const label of labels) {
    const current = html.indexOf(label);
    assert.ok(current > previous, label);
    previous = current;
  }
  const definitions = html.match(/<details([^>]*)><summary>Metrics and calculations<\/summary>(.*?)<\/details>/);
  assert.ok(definitions);
  assert.doesNotMatch(definitions[1], /\bopen\b/);
  assert.match(definitions[2], /ENB.*HHI/);
  assert.match(html, /KODEX 200 · VOO correlation/);
  assert.match(html, />KODEX 200<\/span>/);
  assert.doesNotMatch(html, />069500<\/span>/);
});

test("mobile contribution modes distinguish absolute shares, signed contributions, gaps and missing values", async () => {
  const [{ RiskDetails }] = await importUiWithPorts(["src/components/cairn-v2/v42/risk-summary.tsx"], {
    "@/components/i18n/locale-provider": { useI18n: () => ({ t: (_, english) => english, locale: "en" }) },
    "../v16-holding-read": { HoldingReadStatus: () => null },
  });
  const risk = composePortfolioRiskReadModel(portfolioRiskReadModelFixture({ observationCount: 90 }));
  const instruments = risk.calculation.instruments.map((row, i) => ({
    ...row, weight: i ? .25 : .75, absoluteRiskSharePct: i ? 20 : 80,
    signedRiskContributionPct: i ? -100 / 3 : 400 / 3, volatilityAnnualized: i ? .12 : .16,
  }));
  const render = metric => renderToStaticMarkup(createElement(RiskDetails, {
    model: { calculation: { ...risk.calculation, instruments } }, metric, select() {}, picker: () => null,
  }));
  assert.match(render("share"), /80%.*of risk/);
  assert.match(render("gap"), /\+5\.0 pp.*−5\.0 pp/);
  assert.match(render("signed"), /\+133\.3%.*−33\.3%/);
  assert.doesNotMatch(render("signed"), /of risk/);
  instruments[0].absoluteRiskSharePct = null;
  instruments[1].absoluteRiskSharePct = null;
  assert.match(render("share"), /Metric unavailable/);
  assert.doesNotMatch(render("gap"), /0\.0 pp/);
  assert.match(render("volatility"), /16\.0%.*12\.0%/);
});

test("a returning matrix restores its own period and filters without presenting old correlations as current", async () => {
  const memory = createVisitMemory();
  const serviceDate = "2026-07-10";
  const visit = { page: "/beta/investment-lab/portfolio", key: visitKey(query), binding: "current", serviceDate };
  const repo = repository(100);
  const prices = await repo.loadPrices();
  for (const [i, row] of prices.entries()) row.closePrice = 100 + Math.abs(Math.floor(i / 2) - 49);
  const risk = await loadPreselectedPortfolioRiskReadModel(repo, { now, window: 117 });
  const first = risk.calculation.instruments[0].instrumentKey;
  const saved = { scope: scope.key, serviceDate, readEpoch: "fresh", state: "partial", risk };
  const result = memory.slot(visit, "en", "risk", false);
  const filters = memory.slot(visit, "en", "risk-filters", false);
  result.save(saved);
  filters.save({ period: 117, pair: [first, first], down: true, signed: true });
  let preview = true;
  const [{ MobilePortfolioResearch }] = await importUiWithPorts(["src/components/cairn-v2/mobile-portfolio-research.tsx"], {
    "next/link": { default: ({ children }) => children },
    "next/navigation": { useRouter: () => ({}) },
    "@/components/i18n/locale-provider": { useI18n: () => ({ t: (_, english) => english, locale: "en" }) },
    "@/components/cairn-v2/beta-provider": { useBetaPreferences: () => ({ positions: {} }), useBetaReadFreshness: () => null },
    "./beta-shell": { BetaShell: ({ children }) => children },
    "./use-beta-context": { useBetaContext: value => [value] },
    "./use-beta-view": { useBetaView: (_, read) => read.view },
    "@/components/cairn-v2/v16-holding-read": { useHoldingRead: () => ({ rows: [], state: "ready" }), HoldingReadStatus: () => null },
    "./v42/mobile": { useV42: () => true },
    "./mobile-research-tabs": { MobileResearchTabs: () => null },
    "./research-sheet": { ResearchSheet: () => null },
    "./v54/research-tool": { ResearchTool: () => null },
    "@/components/cairn-v2/visit-context": { useVisitSlot: name => memory.slot(visit, "en", name, preview) },
  });
  const render = (changes = {}) => renderToStaticMarkup(createElement(MobilePortfolioResearch, {
    initialContext: context,
    read: { context, serviceDate, readEpoch: "fresh", view: { domain: { state: "ready" } },
      displayBinding: preview ? undefined : "current", ...changes },
  }));
  for (preview of [true, false]) {
    const html = render();
    // DomainScreen already announces the entire page during a full preview.
    if (preview) assert.doesNotMatch(html, /Previous analysis · Updating/);
    else assert.match(html, /Previous analysis · Updating/);
    assert.match(html, /aria-busy="true"/);
    assert.match(html, /Only eligible holdings and observations are included/);
    assert.match(html, /117 observations/);
    assert.match(html, /Down days 49 \/ 100/);
    assert.match(html, /data-stress="true"/);
    assert.match(html, /data-signed="true"/);
    assert.match(html, /data-index="0"[^>]*aria-pressed="true"/);
    assert.doesNotMatch(html, /Concentration and exposure|Target vs current/);
  }
  for (const changes of [{ displayBinding: undefined }, { serviceDate: "2026-07-11" }, { readEpoch: "other" }]) {
    assert.doesNotMatch(render(changes), /Pair correlations/);
  }
  result.save({ ...saved, scope: "all" });
  assert.doesNotMatch(render(), /Pair correlations/);
  result.save(saved);
  filters.save({ ...filters.read(), period: 90 });
  assert.doesNotMatch(render(), /Pair correlations/);
  filters.save({ ...filters.read(), period: 117 });
  memory.clear();
  assert.doesNotMatch(render(), /Pair correlations/);
});

function repository(observations) {
  const data = portfolioRiskReadModelFixture({ observationCount: observations });
  return {
    loadAssets: async () => data.assetRows,
    loadPrices: async () => data.priceRows,
    loadFxRates: async () => data.fxRows,
  };
}

test("a single risk series replays each selected window using dated KRW returns, including gaps and down days", async () => {
  const repo = repository(252);
  const prices = await repo.loadPrices();
  prices.forEach((row, i) => { row.closePrice = 200 + Math.sin(i / 5) * 50; });
  const fx = await repo.loadFxRates();
  fx.splice(215, 10);
  const calls = [];
  const counted = Object.fromEntries(Object.entries(repo).map(([name, read]) =>
    [name, async (...args) => { calls.push(name); return read(...args); }]));
  let series;
  await loadPreselectedPortfolioRiskReadModel(counted, { now, window: 90, onSeries: value => {
    const wire = JSON.stringify(value);
    assert.doesNotMatch(wire, /closePrice|usdKrw|quantity|endValueKrw|legacyBase44Id|11111111-/);
    series = JSON.parse(wire);
  } });
  assert.deepEqual(calls, ["loadAssets", "loadPrices", "loadFxRates"]);
  for (const window of [21, 30, 31, 40, 59, 90, 117, 251, 252]) {
    const actual = riskAtWindow(series, window);
    const expected = await loadPreselectedPortfolioRiskReadModel(repo, { now, window });
    assert.equal(actual.selection.window, window);
    assert.deepEqual(actual.calculation.portfolio, expected.calculation.portfolio);
    assert.deepEqual(actual.pathAnalytics, expected.pathAnalytics);
    assert.deepEqual(actual.inputHealth, expected.inputHealth);
    assert.equal(actual.provenance.firstServiceDate, expected.provenance.firstServiceDate);
    assert.equal(actual.provenance.usableReturnObservations, expected.provenance.usableReturnObservations);
    assert.equal(actual.provenance.weightAsOfServiceDate, expected.provenance.weightAsOfServiceDate);
  }
  assert.throws(() => riskAtWindow(series, 29), RangeError);

  const [{ createRiskReadController }, { HISTORY_BINDING_HEADER }] = await importWithPorts([
    "src/components/cairn-v2/v42/risk-read.ts", "src/lib/cairn-v2/home-history-read.ts",
  ], {});
  const request = { scope: scope.key, displayBinding: "current", serviceDate: "2026-07-10" };
  const events = [], loaded = Promise.withResolvers();
  let fetches = 0;
  const controller = createRiskReadController(request, event => {
    events.push(event);
    if (event.status !== "loading") loaded.resolve(event.status);
  }, async (_, init) => {
    fetches++;
    assert.equal(init.headers["X-Cairn-Risk-Series"], "1");
    return Response.json({ ...request, risk: riskAtWindow(series, 90), series, state: "partial" },
      { headers: { [HISTORY_BINDING_HEADER]: "current" } });
  });
  controller.request(90, true);
  assert.equal(await loaded.promise, "ready");
  for (const days of [30, 31, 32, 90, 252, 21]) {
    controller.request(days, false);
    controller.commit();
    assert.equal(events.at(-1).data.risk.selection.window, days);
  }
  assert.equal(events.filter(event => event.status === "loading").length, 1);
  assert.equal(fetches, 1);
  controller.cancel();

  const sent = Promise.withResolvers(), release = Promise.withResolvers(), drawn = Promise.withResolvers();
  let callsWhilePending = 0;
  const delayed = createRiskReadController(request, event => {
    if (event.status !== "loading") drawn.resolve(event);
  }, async () => {
    callsWhilePending++;
    sent.resolve();
    await release.promise;
    return Response.json({...request, risk: riskAtWindow(series, 90), series, state: "partial"},
      {headers: {[HISTORY_BINDING_HEADER]: "current"}});
  });
  delayed.request(90, true);
  await sent.promise;
  delayed.request(30, true);
  delayed.request(252, true);
  release.resolve();
  const last = await drawn.promise;
  assert.equal(last.data.risk.selection.window, 252);
  assert.equal(callsWhilePending, 1);
  delayed.cancel();
});

test("risk bootstrap retains exact reads when price admission changes or full history is blocked", async () => {
  const repo = repository(252);
  const prices = await repo.loadPrices();
  const fail = () => assert.fail("unusable series must not be reused");
  const exact = await loadPreselectedPortfolioRiskReadModel({
    ...repo, loadWindowPrices: async () => ({ rows: prices, stable: false }),
  }, { now, window: 30, onSeries: fail });
  assert.equal(exact.calculation.portfolio.observationCount, 30);
  prices.push(prices[0]);
  const narrow = await loadPreselectedPortfolioRiskReadModel(repo, { now, window: 30, onSeries: fail });
  assert.equal(narrow.calculation.portfolio.observationCount, 30);
});

test("beta risk parses all 223 return windows and never drops a non-preset into the legacy 90 default", async () => {
  const [{ resolveFrontendChoice }, { originalHref, betaHref }] = await importWithPorts([
    "src/lib/cairn-v2/frontend-choice.ts", "src/lib/cairn-v2/navigation.ts",
  ], {});
  const choice = window => resolveFrontendChoice({ feature: "risk", current: "beta",
    context: { ...context, window }, admittedScopeKeys: [scope.key] });
  for (let n = 30; n <= 252; n++) {
    const window = String(n);
    assert.equal(parseBetaRiskWindow(window), n);
    assert.equal(new URL(betaHref("/beta/analysis", { ...context, window }), "https://test.invalid").searchParams.get("window"), window);
    if ([30, 90, 252].includes(n)) {
      assert.equal(choice(window).state, "ready");
      assert.ok(originalHref("/portfolio/risk", { ...context, window }).includes("window=" + window));
    } else {
      assert.equal(normalizePortfolioRiskWindow(n), 90);
      assert.equal(choice(window).state, "selection-required");
      assert.equal(choice(window).originalHref, null);
      assert.throws(() => originalHref("/portfolio/risk", { ...context, window }), /30·90·252/);
    }
  }
  for (const window of ["29", "253", "117.0", " 117", "0117", "1e2", "117\n", ["117"], ["30", "90"], 117]) {
    assert.equal(parseBetaRiskWindow(window), null);
    assert.equal(choice(window).state, "invalid");
  }
});

test("beta analysis requests actual scope-specific returns plus their prior price and preserves partial, empty and insufficient evidence", async () => {
  const [{ readBetaAnalysis }] = await importWithPorts(["src/lib/cairn-v2/analysis-service.ts"], {});
  let reads = 0;
  const ports = {
    now: () => now, session, scopes: async () => resolved,
    risk: args => {
      reads++;
      assert.equal(args.scope, scope);
      assert.equal(args.tenantContext, tenantContext);
      return loadPreselectedPortfolioRiskReadModel(repository(args.window), args);
    },
  };
  const supported = [21, 30, 31, 90, 117, 251, 252];
  for (const n of supported) {
    const value = await readBetaAnalysis({ ...query, window: String(n) }, ports);
    assert.equal(value.state, "ready");
    assert.equal(value.context.window, String(n));
    assert.equal(value.risk.selection.window, n);
    assert.equal(value.risk.provenance.requestedReturnObservations, n);
    assert.equal(value.risk.provenance.usableReturnObservations, n);
    assert.equal(value.risk.calculation.portfolio.observationCount, n);
    assert.equal(value.risk.calculation.portfolio.stress.correlationMatrix, null);
    assert.equal(value.risk.calculation.portfolio.stress.weightedAverageCorrelation.value, null);
  }
  for (const window of ["29", "253", ["117", "90"], "031"]) {
    const value = await readBetaAnalysis({ ...query, window }, ports);
    assert.equal(value.state, "unauthorized");
  }
  assert.equal(reads, supported.length);
  const request = repo => readBetaAnalysis({ ...query, window: "117" }, {
    ...ports, risk: args => loadPreselectedPortfolioRiskReadModel(repo, args),
  });
  const partial = await request(repository(100));
  assert.equal(partial.state, "partial");
  assert.equal(partial.risk.provenance.usableReturnObservations, 100);
  assert.equal(partial.risk.provenance.requestedReturnObservations, 117);
  assert.equal((await request(repository(40))).state, "unavailable");
  assert.equal((await request({ loadAssets: async () => [] })).state, "empty");

  // The same 118 prices supply 117 returns, 49 of which are negative in KRW.
  const scenario = repository(117);
  const prices = await scenario.loadPrices();
  for (const [i, row] of prices.entries()) row.closePrice = 100 + Math.abs(Math.floor(i / 2) - 49);
  const value = await request(scenario);
  assert.equal(value.risk.inputHealth.downDayObservations, 49);
  assert.equal(value.risk.provenance.usableReturnObservations, 117);
  assert.equal(value.risk.calculation.portfolio.stress.correlationMatrix.length, 2);
});

test("mobile risk endpoint validates binding, scope, cycle and input before reading, and returns domain state independently of transport", async () => {
  const calls = [];
  const [{ GET }, { displayBindingForScopes }, { HISTORY_BINDING_HEADER }] = await importWithPorts([
    "src/app/beta/api/analysis/route.ts", "src/lib/cairn-v2/display-session.ts", "src/lib/cairn-v2/home-history-read.ts",
  ], {
    "@/lib/cairn-v2/server-access": { requireBetaFixtureAccess: async () => {} },
    "@/lib/auth/current-tenant-context": { resolveCurrentTenantContext: session },
    "@/db/queries/portfolio-analysis-scopes": { getReadOnlyTenantPortfolioAnalysisScopeContext: async () => resolved },
    "@/db/queries/portfolio-structure": { getReadOnlyTenantPortfolioStructureForScope: () => assert.fail("Unexpected holdings request") },
    "@/db/queries/portfolio-risk": { getReadOnlyTenantPortfolioRiskForScope: args => {
      calls.push(args);
      return loadPreselectedPortfolioRiskReadModel({ loadAssets: async () => [] }, args);
    } },
  });
  const marker = displayBindingForScopes(tenantContext, catalog);
  const epoch = "22222222-2222-4222-8222-222222222222";
  const serviceDate = resolveSnapshotCycle(new Date()).snapshotDate;
  const get = (changes = {}, binding = marker, suffix = "") => GET(new Request("https://test.invalid/beta/api/analysis?" +
    new URLSearchParams({ scope: scope.key, window: "117", serviceDate, _betaRead: epoch, ...changes }) + suffix,
    { headers: { [HISTORY_BINDING_HEADER]: binding } }));
  assert.equal((await get({ window: "117.5" })).status, 400);
  assert.equal((await get({}, marker, "&window=31")).status, 400);
  assert.equal((await get({ ownerUserId: "other" })).status, 400);
  assert.equal((await get({ _betaRead: "bad" })).status, 400);
  assert.equal((await get({ scope: "all" })).status, 403);
  assert.equal((await get({}, "old")).status, 409);
  assert.equal((await get({ serviceDate: "2000-01-01" })).status, 409);
  assert.equal(calls.length, 0);
  const response = await get();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get(HISTORY_BINDING_HEADER), marker);
  assert.match(response.headers.get("cache-control"), /private, no-store/);
  const result = await response.json();
  assert.equal(result.state, "empty");
  assert.equal(result.scope, scope.key);
  assert.equal(result.readEpoch, epoch);
  assert.equal(result.serviceDate, serviceDate);
  assert.equal(result.risk.provenance.requestedReturnObservations, 117);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].tenantContext, tenantContext);
  assert.equal(calls[0].scope, scope);
});

test("risk slider delays reads 120 ms, commits immediately and ignores cancelled and reversed responses", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = new Map(), messages = [];
  const controller = riskController((count, signal) => new Promise(resolve => pending.set(count, { signal, resolve })),
    result => messages.push(result));
  controller.request(31);
  t.mock.timers.tick(119);
  assert.equal(pending.size, 0);
  t.mock.timers.tick(1);
  controller.request(117);
  assert.ok(pending.get(31).signal.aborted);
  controller.request(117, true);
  t.mock.timers.tick(0);
  pending.get(117).resolve({ state: "partial" });
  pending.get(31).resolve({ state: "ready" });
  await Promise.resolve();
  assert.deepEqual(messages.filter(m => m.status === "ready"), [{ status: "ready", days: 117, data: { state: "partial" } }]);
  controller.request(251);
  controller.cancel();
  t.mock.timers.tick(120);
  assert.equal(pending.has(251), false);
});

test("a rejected mobile risk read cannot be reopened by selecting another period before a new domain read", async t => {
  const [{ createRiskReadController }, { HISTORY_BINDING_HEADER }] = await importWithPorts([
    "src/components/cairn-v2/v42/risk-read.ts", "src/lib/cairn-v2/home-history-read.ts",
  ], {});
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const request = { scope: scope.key, displayBinding: "current", serviceDate: "2026-07-10", readEpoch: "new" };
  const risk = await loadPreselectedPortfolioRiskReadModel(repository(100), { now, window: 117 });
  const reply = (changes = {}, binding = "current") => Response.json({ risk, ...request, state: "partial", ...changes },
    { headers: { [HISTORY_BINDING_HEADER]: binding } });
  async function ask(response) {
    const calls = [], events = [];
    const { promise, resolve } = Promise.withResolvers();
    const controller = createRiskReadController(request, event => {
      events.push(event);
      if (event.status !== "loading") resolve(event);
    }, async (url, init) => {
      calls.push({ url, init });
      return response;
    });
    controller.request(117, false);
    controller.commit();
    t.mock.timers.tick(0);
    const result = await promise;
    controller.commit();
    t.mock.timers.tick(120);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].init.headers[HISTORY_BINDING_HEADER], "current");
    assert.equal(new URL(calls[0].url, "https://test.invalid").searchParams.get("window"), "117");
    return { result, events, controller };
  }
  for (const response of [
    ...[401, 403, 409].map(status => new Response(null, { status })),
    reply({}, "old"), reply({ readEpoch: "old" }), reply({ scope: "all" }), reply({ serviceDate: "2026-07-09" }),
    reply({ risk: { ...risk, selection: { window: 90 } } }),
    reply({ risk: { ...risk, provenance: { ...risk.provenance, requestedReturnObservations: 90 } } }),
  ]) {
    const { result, controller, events } = await ask(response);
    assert.equal(result.status, "error");
    const count = events.length;
    assert.equal(controller.request(251, true), false);
    controller.commit();
    t.mock.timers.tick(120);
    assert.equal(events.length, count);
    assert.equal(events.at(-1), result);
  }
  const retry = await ask(new Response(null, { status: 503 }));
  assert.equal(retry.controller.request(117, true), true);
  retry.controller.cancel();
  const fresh = await ask(reply());
  assert.equal(fresh.result.status, "ready");
  assert.equal(fresh.result.data.state, "partial");
  assert.equal(fresh.result.data.risk.provenance.usableReturnObservations, 100);
});
