import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { importUiWithPorts } from "./helpers/import-ui-with-ports.mjs";
import { trackedCurrencyFixture } from "../src/lib/currency-tracked-fixture.ts";
import { buildTrackedCurrencyPortfolio } from "../src/lib/currency-tracked-portfolio.ts";
import { importWithPorts } from "./helpers/import-with-ports.mjs";
const [{ buildTrackedCurrencyReports }] = await importWithPorts(["src/lib/server/currency-tracked-reports.ts"], {});

const walk = node => node && typeof node === "object" ? [node, ...[node.props?.children].flat(Infinity).flatMap(walk)] : [];
const textOf = node => typeof node === "string" || typeof node === "number" ? String(node) : node?.props ? [node.props.children].flat(Infinity).map(textOf).join("") : "";
const ring = () => null;
const i18n = { useI18n: () => ({ locale: "en", t: (_ko, en) => en ?? _ko }) };
const basePorts = {
  "@/components/recovery/recovery-notice": { RecoveryNotice: () => null },
  "@/components/quick-trade-actions": { QuickTradeActions: () => null },
  react: { useState: value => [value, () => {}], useMemo: fn => fn() },
  "@/components/i18n/locale-provider": i18n,
  "@/components/portfolio/portfolio-allocation-ring": { PortfolioAllocationRing: ring },
  "@/components/native-contribution-planner": { NativeContributionPlanner: () => null },
};
const importView = async (ports = {}) => {
  const View = (await importUiWithPorts(["src/components/currency-tracked-view.tsx"], { ...basePorts, ...ports }))[0].CurrencyTrackedView;
  return props => View({ ...props, reports: props.reports ?? buildTrackedCurrencyReports(props.evidence) });
};
const contributionPolicy = { trimDriftThresholdPct: 12, minimumExecutionRatioPct: 85 };

describe("owned portfolio currency view", () => {
  it("declares whether cash participates in structure without hiding unknown cash or changing totals", async () => {
    const View = await importView();
    const evidence = trackedCurrencyFixture();
    for (const reporting of ['KRW','USD']) {
      const only = { ...evidence, reporting };
      assert.match(textOf(View({ evidence: only, surface: 'structure' })), /1 investment positions · Cash excluded/);
      const withCash = structuredClone(only);
      withCash.current.positions.push({ id:'cash',ownerId:evidence.ownerId,kind:'cash',name:'Cash',observation:null,unsupportedReason:'cash_not_observed' });
      const html = textOf(View({ evidence: withCash, surface: 'structure' }));
      assert.match(html,/1 investment positions · Includes 1 cash entries · Cash balance needs verification/);
      assert.match(html,/Subtotal with evidence/);
      assert.equal(buildTrackedCurrencyPortfolio(withCash).current.complete,false);
    }
  });
  it("labels an official close by its session date and a receipt by collection time", async () => {
    const View = await importView();
    const evidence = trackedCurrencyFixture();
    const observation = evidence.current.positions[0].observation;
    Object.assign(observation, {priceKind:"close",timestampBasis:"daily_close",priceReferenceDate:"2026-09-01",priceFetchedAt:evidence.current.at});
    delete observation.priceObservedAt;
    let report = buildTrackedCurrencyPortfolio(evidence);
    assert.equal(report.current.positions[0].priceObservedAt,null);
    assert.equal(report.current.positions[0].priceReferenceDate,"2026-09-01");
    let rendered = textOf(View({evidence}));
    assert.match(rendered,/Close session · 2026-09-01/);
    assert.doesNotMatch(rendered,/Price observed ·/);
    Object.assign(observation,{priceKind:"live",timestampBasis:"collection",priceObservedAt:evidence.current.at});
    report = buildTrackedCurrencyPortfolio(evidence);
    assert.equal(report.current.positions[0].priceObservedAt,null);
    rendered = textOf(View({evidence}));
    assert.match(rendered,/Quote collected ·/);
    assert.doesNotMatch(rendered,/Price observed ·/);
  });
  it("shows complete USD valuation and separates dates from performance claims", async () => {
    const View = await importView();
    const tree = View({ evidence: trackedCurrencyFixture(), timeZone: "America/New_York", contributionPolicy });
    assert.match(textOf(tree), /\$1,100\.00/);
    assert.match(textOf(tree), /2026-09-01 20:00/);
    assert.match(textOf(tree), /does not adjust for portfolio-wide/);
    assert.ok(walk(tree).some(node => node.type === ring));
  });
  it("keeps investment-only current value separate from full-account cash and period return", async () => {
    const View = await importView();
    const evidence = { ...trackedCurrencyFixture(), ledgerComplete: true, cashFlows: [], realizedTrades: [], realizedTradesComplete: true };
    const investmentReports = buildTrackedCurrencyReports(evidence);
    for (const frame of [evidence.current, ...evidence.history]) frame.positions.push({
      id: "cash-usd", ownerId: evidence.ownerId, kind: "cash", name: "USD cash",
      observation: { quantity: "900", price: "1", currency: "USD", at: frame.at, basis: "raw", source: "synthetic_fixture" },
    });
    const reports = buildTrackedCurrencyReports(evidence);
    assert.equal(reports.USD.current.total, "2000");
    assert.ok(Math.abs(reports.USD.performanceReturn.totalReturn - 100 / 1900) < 1e-12);
    const tree = View({ evidence, reports, investmentReports, surface: "home" });
    const value = walk(tree).find(node => node.props?.["aria-label"] === "Current valuation");
    assert.match(textOf(value), /Investment value · excluding cash\$1,100.00/);
    assert.match(textOf(value), /Account period return · including cash5.26%/);
    assert.doesNotMatch(textOf(value), /\$2,000.00/);
    evidence.current.positions[1].observation = null;
    const incomplete = buildTrackedCurrencyReports(evidence);
    assert.equal(incomplete.USD.current.complete, false);
    const changed = View({ evidence, reports: incomplete, investmentReports, surface: "home" });
    assert.match(textOf(changed), /Investment value · excluding cash\$1,100.00/);
    assert.match(textOf(changed), /Account period return · including cash—/);
    assert.doesNotMatch(textOf(changed), /Account period return · including cash5.26%/);
    const grouped = { ...evidence, groupEvidence: { policy: "current_membership_whole_cash_direct_holdings", stableSince: evidence.history[0].at, reason: null } };
    const groupTree = View({ evidence: grouped, reports: incomplete, investmentReports, surface: "home" });
    assert.match(textOf(groupTree), /Period return in the selected scope/);
    assert.doesNotMatch(textOf(groupTree), /Account (?:period return|value change|changes) · including cash/);
    const holdingsOnly = { ...grouped, current: { ...grouped.current, source: "owned_investments_current_only", positions: grouped.current.positions.filter(row => row.kind !== "cash") } };
    const contribution = View({ evidence: holdingsOnly, reports: buildTrackedCurrencyReports(holdingsOnly), surface: "contribution" });
    assert.match(textOf(contribution), /Cash is excluded/);
    assert.doesNotMatch(textOf(contribution), /Selected accounts include their cash/);
  });
  it("recalculates native USD values in KRW and renders a loss although USD rose", async () => {
    const View = await importView();
    const tree = View({ evidence: { ...trackedCurrencyFixture(), reporting: "KRW" } });
    assert.match(textOf(tree), /1,386,000/);
    assert.match(textOf(tree), /-₩14,000/);
    assert.match(textOf(tree), /Example US asset/);
  });
  it("uses the current investment evidence for details and quick recording even if full-account pricing is unavailable", async () => {
    const QuickTrade = () => null;
    const View = await importView({ "@/components/quick-trade-actions": { QuickTradeActions: QuickTrade } });
    const investmentEvidence = trackedCurrencyFixture();
    investmentEvidence.current.source = "owned_investments_current_only";
    Object.assign(investmentEvidence.current.positions[0], { kind: "holding", accountId: "owned-account" });
    const evidence = structuredClone(investmentEvidence);
    evidence.current.positions[0].observation = null;
    const tree = View({ evidence, investmentEvidence, investmentReports: buildTrackedCurrencyReports(investmentEvidence), surface: "home" });
    const trigger = walk(tree).find(node => node.type === QuickTrade && node.props.assetId === "example");
    assert.equal(trigger.props.quantity, "1");
    assert.equal(trigger.props.accountId, "owned-account");
    assert.match(textOf(tree), /1 × \$1,100.00/);
  });
  it("labels partial rings as verified-subtotal shares and still blocks incomplete allocation", async () => {
    const View = await importView();
    for (const evidence of [
      { ...trackedCurrencyFixture(), reporting: "KRW", fx: [] },
      { ...trackedCurrencyFixture(), current: { ...trackedCurrencyFixture().current, scopeComplete: false } },
    ]) {
      const tree = View({ evidence, contributionPolicy });
      assert.equal(walk(tree).some(node => node.type === "form"), false);
      const report=buildTrackedCurrencyPortfolio(evidence);
      const allocation=walk(tree).find(node => node.type === ring);
      assert.equal(!!allocation,report.current.coverage.valued>0);
      if(allocation)assert.match(textOf(tree),/Shares of the verified subtotal/);
      assert.ok(report.current.positions.every(row=>row.weightPct===null));
      assert.match(textOf(tree), /Subtotal with evidence/);
      assert.match(textOf(tree), /full total and weights are unavailable/);
      assert.doesNotMatch(textOf(tree), /100\.00%/);
    }
  });
  it("does not render mixed-owner names even if upstream evidence is incorrect", async () => {
    const View = await importView();
    const evidence = trackedCurrencyFixture();
    evidence.current.positions[0].ownerId = "other";
    evidence.current.positions[0].name = "Must never appear";
    const tree = View({ evidence, contributionPolicy });
    assert.match(textOf(tree), /unavailable/);
    assert.doesNotMatch(textOf(tree), /Must never appear/);
  });
  it("does not turn zero verified holdings into a zero-value claim", async () => {
    const View = await importView();
    const evidence = { ...trackedCurrencyFixture(), reporting: "KRW", fx: [] };
    const tree = View({ evidence, contributionPolicy });
    assert.match(textOf(tree), /0 of 1 holdings/);
    assert.doesNotMatch(textOf(tree), /₩0/);
  });
  it("passes exact native valuation and original dated cost to the shared contribution engine", async () => {
    const evidence = trackedCurrencyFixture();
    const row = evidence.current.positions[0];
    row.observation.quantity = "0.1";
    row.observation.price = "0.2";
    row.cost.amount = "0.020000000000000001";
    let stateIndex = 0, captured;
    const states = ["USD", "Asia/Seoul", "", "10.25", "USD", { example: "100" }, null, ""];
    const View = await importView({
      react: { useMemo: fn => fn(), useState: () => [states[stateIndex++], () => {}] },
      "@/lib/currency-contribution": { calculateCurrencyContribution: input => { captured = input; return { status: "blocked", reason: "test_capture" }; } },
    });
    const tree = View({ evidence, contributionPolicy });
    walk(tree).find(node => node.type === "form").props.onSubmit({ preventDefault() {} });
    assert.equal(captured.rows[0].value.amount, "0.02");
    assert.equal(captured.rows[0].value.currency, "USD");
    assert.deepEqual(captured.rows[0].cost, row.cost);
    assert.equal(captured.rows[0].ma120Evidence.status, "unavailable");
    assert.equal(captured.funds[0].amount, "10.25");
  });
  it("does not display an older calculation after the valuation evidence is replaced", async () => {
    let stateIndex = 0;
    const evidence = trackedCurrencyFixture();
    const states = ["USD", "Asia/Seoul", "", "10.25", "USD", { example: "100" }, { evidence: trackedCurrencyFixture(), result: { status: "ready", context: { reportingCurrency: "USD" } } }, ""];
    const View = await importView({ react: { useMemo: fn => fn(), useState: () => [states[stateIndex++], () => {}] } });
    const tree = View({ evidence, contributionPolicy });
    assert.doesNotMatch(textOf(tree), /Calculated allocation/);
  });
  it("renders and switches server-computed reports with a slow or fast browser clock", async t => {
    const evidence = trackedCurrencyFixture(), serverNow = Date.parse(evidence.asOf) + 1000;
    let now = serverNow, index = 0;
    t.mock.method(Date, "now", () => now);
    const reports = buildTrackedCurrencyReports(evidence);
    const states = [];
    const View = await importView({ react: { useState: initial => {
      const i = index++; if (!(i in states)) states[i] = initial;
      return [states[i], value => { states[i] = typeof value === "function" ? value(states[i]) : value; }];
    } } });
    const render = () => { index = 0; return View({ evidence, reports, surface: "home" }); };
    for (const offset of [-60_000, 60_000]) {
      now = serverNow + offset;
      if (offset < 0) assert.equal(buildTrackedCurrencyPortfolio(evidence).current, null, "the unchanged engine still rejects evidence future-dated to its own clock");
      let tree = render();
      walk(tree).find(node => node.type === "select" && ["USD", "KRW"].includes(node.props.value)).props.onChange({ target: { value: "USD" } });
      tree = render(); assert.match(textOf(tree), /\$1,100\.00/);
      walk(tree).find(node => node.type === "select" && node.props.value === "USD").props.onChange({ target: { value: "KRW" } });
      tree = render(); assert.match(textOf(tree), /1,386,000/); assert.match(textOf(tree), /-₩14,000/);
      assert.doesNotMatch(textOf(tree), /sign in again|valuation is unavailable/);
    }
  });
  it("keeps genuine future evidence, foreign ownership and missing FX blocked on the server", t => {
    const evidence = trackedCurrencyFixture(), serverNow = Date.parse(evidence.asOf) + 1000;
    t.mock.method(Date, "now", () => serverNow);
    const future = buildTrackedCurrencyReports({ ...evidence, asOf: new Date(serverNow + 1).toISOString() });
    assert.equal(future.KRW.current, null); assert.equal(future.USD.current, null);
    const other = structuredClone(evidence); other.current.positions[0].ownerId = "foreign-owner";
    const blocked = buildTrackedCurrencyReports(other);
    assert.equal(blocked.USD.reason, "owner_scope_mismatch"); assert.equal(blocked.KRW.current, null);
    const missing = buildTrackedCurrencyReports({ ...evidence, fx: [] });
    assert.equal(missing.USD.current.total, "1100"); assert.equal(missing.KRW.current.complete, false);
    assert.equal(missing.KRW.current.total, null);
  });
  it("passes plain serializable reports including Modified Dietz through the real server surface", async () => {
    const Client = () => null;
    const [{ CurrencyPortfolioSurface }] = await importUiWithPorts(["src/components/currency-portfolio-surface.tsx"], {
      "@/components/currency-portfolio-surface-client": { CurrencyPortfolioSurfaceClient: Client },
      "@/lib/auth/current-tenant-context": { resolveCurrentTenantContext: async () => { throw new Error("All-scope surface must not reread tenant"); } },
      "@/db/queries/period-return-recovery": { readRecoveredReturnCurve: async () => { throw new Error("All-scope surface must not read account recovery"); } },
    });
    const evidence = { ...trackedCurrencyFixture(), ledgerComplete: true, cashFlows: [], realizedTrades: [], realizedTradesComplete: true };
    const scope = { kind: "all", key: "all", label: "All" };
    const tree = await CurrencyPortfolioSurface({ evidence, surface: "home", scopes: [scope], selectedScope: scope });
    assert.equal(tree.type, Client);
    const assertPlain = value => {
      assert.notEqual(typeof value, "bigint"); assert.notEqual(typeof value, "function");
      if (value && typeof value === "object") { assert.ok(Array.isArray(value) || Object.getPrototypeOf(value) === Object.prototype); Object.values(value).forEach(assertPlain); }
    };
    assertPlain(tree.props.reports);
    const reports = JSON.parse(JSON.stringify(tree.props.reports));
    assert.equal(reports.USD.performanceReturn.status, "ready");
    assert.ok(Math.abs(reports.USD.performanceReturn.totalReturn - 0.1) < 1e-12);
    assert.ok(Math.abs(reports.KRW.performanceReturn.totalReturn + 0.01) < 1e-12);
    const changed = structuredClone(evidence); changed.ownerId = "second-owner";
    for (const frame of [changed.current, ...changed.history]) for (const position of frame.positions) position.ownerId = changed.ownerId;
    changed.current.positions[0].observation.price = "900";
    const second = await CurrencyPortfolioSurface({ evidence: changed, surface: "home", scopes: [scope], selectedScope: scope });
    assert.equal(second.props.reports.USD.current.total, "900", "server results must not be cached across owners or evidence refreshes");
    assert.equal(tree.props.reports.USD.current.total, "1100");
  });
  it("computes both reports after the reporting page's authenticated tenant read", async () => {
    const View = () => null, tenant = { ownerUserId: "synthetic-only" }, scope = { key: "all", kind: "all" };
    const evidence = trackedCurrencyFixture(); let reads = 0;
    const [{ default: Page }] = await importUiWithPorts(["src/app/portfolio/reporting/page.tsx"], {
      "next/navigation": { redirect() { throw new Error("unexpected redirect"); } },
      "@/lib/auth/current-tenant-context": { resolveCurrentTenantContext: async () => ({ ok: true, tenantContext: tenant }) },
      "@/db/queries/portfolio-analysis-scopes": { getReadOnlyTenantPortfolioAnalysisScopeContext: async ({ tenantContext }) => { assert.equal(tenantContext, tenant); return { state: "ready", resolution: { state: "resolved", scope } }; } },
      "@/db/queries/currency-tracked-portfolio": { getTrackedCurrencyEvidence: async (owner, selected) => { assert.equal(owner, tenant); assert.equal(selected, scope); reads++; return evidence; } },
      "@/components/portfolio-analysis-scope-boundary": { PortfolioAnalysisScopeBoundary: () => null },
      "@/components/secondary-page-header": { SecondaryPageHeader: () => null },
      "@/components/currency-tracked-view": { CurrencyTrackedView: View },
    });
    const tree = await Page({ searchParams: Promise.resolve({ currency: "USD" }) });
    const result = walk(tree).find(node => node.type === View);
    assert.equal(reads, 1); assert.equal(result.props.evidence, evidence);
    assert.equal(result.props.reports.USD.current.total, "1100");
    assert.equal(result.props.reports.KRW.current.total, "1386000");
  });
});
