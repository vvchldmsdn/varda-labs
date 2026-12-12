import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { importUiWithPorts } from "./helpers/import-ui-with-ports.mjs";

import {
  buildTodayMovementAttribution,
  selectTodayHoldingHistory,
} from "../src/lib/today-movement-view.ts";
import { buildTodayQuoteFreshness, formatTodayEvidenceRange } from "../src/lib/today-quote-freshness.ts";

describe("today exclusion account labels", () => {
  it("uses authorized names unchanged in both languages and never substitutes internal account codes", async () => {
    const [view, locale] = await importUiWithPorts([
      "src/components/today-movement.tsx", "src/components/i18n/locale-provider.tsx",
    ], {
      "next/navigation":{useRouter:()=>({refresh:()=>{}})},
      "next/link": { default: ({ children, href }) => createElement("a", { href }, children) },
      "@/components/portfolio-primary-navigation": { PortfolioPrimaryNavigation: () => null },
      "@/components/portfolio-analysis-scope-tabs": { PortfolioAnalysisScopeTabs: () => null },
      "@/components/today/today-contribution-explorer": { TodayContributionExplorer: () => null },
      "@/components/today/holding-detail-drawer": { HoldingDetailDrawer: () => null },
      "@/components/presentation/presentation-dialog": { PresentationDialog: ({ children, title }) => title === "변동 계산 제외 근거" ? children : null },
    });
    const accounts = ["acct_summary", "acct_scope", "acct_unknown", null];
    const data = {
      holdings: [], selectedScope: { kind: "all", key: "all", label: "전체" },
      analysisScopes: [{ kind: "account", key: "account:a", accountCode: "acct_scope", label: "My first investments" }],
      accountSummaries: [{ code: "acct_summary", label: "계산 대기" }],
      generatedAt: "2026-09-10T08:00:00Z", movementBaselineDate: null,
      dataHealth: { latestFxRateDate: null, latestFxFetchedAt: null }, usdKrwRate: null,
      todayMovement: { ready: false, reason: "missing_snapshot", source: "daily_position_snapshot", contributionRows: [], returnPct: null,
        coverage: { currentCoveragePct: 0, snapshotCoveragePct: 0 }, movementExcludedCurrentValueKrw: 0,
        exclusions: accounts.map((account, index) => ({ subject: "holding", reason: "missing_fresh_live_prices", source: "daily_position_snapshot", holdingId: `holding-${index}`, account, assetName: `Excluded ${index}` })) },
    };
    const original = structuredClone(data);
    for (const language of ["ko", "en"]) {
      const html = renderToStaticMarkup(createElement(locale.LocaleProvider, { initialLocale: language }, createElement(view.TodayMovement, { data })));
      const text = html.replace(/<[^>]*>/g, "");
      assert.match(text, /My first investments/);
      assert.match(text, /계산 대기/, "the user account name must remain verbatim even when it matches translatable system copy");
      assert.doesNotMatch(text, /acct_summary|acct_scope|acct_unknown/);
      assert.ok(text.includes(language === "ko" ? "계좌" : "Account"));
      assert.ok(text.includes(language === "ko" ? "일일 포지션 스냅샷" : "Daily position snapshot"));
    }
    assert.deepEqual(data, original, "metadata identities and calculation evidence remain untouched");
  });
});

describe("today selected holding trade evidence",()=>{
  it("renders unknown net trades as missing, preserves confirmed zero, and never derives a value from an unknown flow",async()=>{
    const [view,locale,fixture]=await importUiWithPorts([
      "src/components/today-movement.tsx","src/components/i18n/locale-provider.tsx","src/lib/home-design-preview.ts",
    ],{
      "next/navigation":{useRouter:()=>({refresh:()=>{}})},
      "next/link":{default:({children,href})=>createElement("a",{href},children)},
      "@/components/portfolio-primary-navigation":{PortfolioPrimaryNavigation:()=>null},
      "@/components/portfolio-analysis-scope-tabs":{PortfolioAnalysisScopeTabs:()=>null},
      "@/components/today/today-contribution-explorer":{TodayContributionExplorer:()=>null},
      "@/components/today/selected-holding-history-chart":{SelectedHoldingHistoryChart:()=>null},
      "@/components/today/holding-detail-drawer":{HoldingDetailDrawer:({children})=>createElement("aside",{"data-test-selected-holding":true},children)},
      "@/components/presentation/presentation-dialog":{PresentationDialog:()=>null},
    });
    const data=fixture.buildHomeDesignPreview();
    const holding={...data.holdings[0],dailyChangeKrw:100,previousCloseValueKrw:1000};
    const original={...data.todayMovement.contributionRows.find(row=>row.holdingId===holding.id),holdingId:holding.id,previousValueKrw:1000,changeKrw:100};
    const detailQuery={holdingAccount:holding.account,ticker:holding.ticker,market:holding.market};
    const render=flow=>{
      const props={...data,holdings:[holding],todayMovement:{...data.todayMovement,contributionRows:flow===null?[]:[{...original,tradeFlowKrw:flow}]}};
      const before=structuredClone(props);
      const html=renderToStaticMarkup(createElement(locale.LocaleProvider,{initialLocale:"ko"},createElement(view.TodayMovement,{data:props,detailQuery})));
      assert.deepEqual(props,before,"Presentation must not alter stored financial evidence");
      const selected=html.slice(html.indexOf('<aside data-test-selected-holding="true">'));
      const field=label=>selected.match(new RegExp(`<dt[^>]*>${label}</dt>\\s*<dd[^>]*>([^<]+)</dd>`))?.[1];
      return {flow:field("순매매"),value:field("현재 비교 평가액")};
    };
    assert.deepEqual(render(null),{flow:"-",value:"-"});
    assert.deepEqual(render(0),{flow:"₩0",value:"₩1,100"});
    assert.deepEqual(render(200),{flow:"+₩200",value:"₩1,300"});
  });
});

describe("today quote retrieval evidence", () => {
  const now = "2026-09-10T03:37:00.000Z";
  const holding = (overrides = {}) => ({ movementEligible: true, currency: "KRW", currentPrice: 100, priceStatus: "ok", priceFetchedAt: "2026-09-10T03:36:00.000Z", priceAsOf: "2026-09-09T06:30:00.000Z", ...overrides });
  it("keeps oldest and newest retrieval times separate from market evidence and render time", () => {
    const result = buildTodayQuoteFreshness({ holdings: [holding(), holding({ priceFetchedAt: "2026-09-10T03:33:40.000Z", priceAsOf: now })], fxFetchedAt: null, now });
    assert.deepEqual(result.fetched, { oldest: "2026-09-10T03:33:40.000Z", newest: "2026-09-10T03:36:00.000Z" });
    assert.deepEqual(result.observed, { oldest: "2026-09-09T06:30:00.000Z", newest: now });
    assert.equal(result.staleQuoteCount, 0, "a newly retrieved closed-market price is not a stale retrieval");
    assert.equal(formatTodayEvidenceRange(result.fetched, now), "12:33:40–12:36:00 KST");
    assert.equal(formatTodayEvidenceRange(result.observed, now), "2026-09-09 15:30:00–2026-09-10 12:37:00 KST");
  });
  it("does not let a freshly retrieved holding hide another stale quote or FX rate", () => {
    const result = buildTodayQuoteFreshness({ holdings: [holding(), holding({ currency: "USD", priceFetchedAt: "2026-09-10T03:20:00Z" })], fxFetchedAt: "2026-09-10T03:30:00Z", now });
    assert.equal(result.staleQuoteCount, 1);
    assert.equal(result.hasFxExposure, true);
    assert.equal(result.fxNeedsRefresh, true);
    assert.equal(result.fxFetchedAt, "2026-09-10T03:30:00.000Z");
  });
  it("retains missing retrieval evidence instead of replacing it with price or render time", () => {
    const result = buildTodayQuoteFreshness({ holdings: [holding({ priceFetchedAt: null, priceAsOf: now, currency: "USD" }), holding({ priceFetchedAt: "invalid" }), holding({ priceStatus: "error" }), holding({ priceFetchedAt: "2026-09-10T04:00:00Z" })], fxFetchedAt: "invalid", now });
    assert.equal(result.missingQuoteCount, 4);
    assert.deepEqual(result.fetched, { oldest: null, newest: null });
    assert.equal(formatTodayEvidenceRange(result.fetched, now), "—");
    assert.equal(result.fxFetchedAt, null);
    assert.equal(result.fxNeedsRefresh, true);
  });
  it("excludes manually valued non-movement holdings and ignores FX for a KRW-only scope", () => {
    const result = buildTodayQuoteFreshness({ holdings: [holding(), holding({ movementEligible: false, currency: "USD", priceFetchedAt: null })], fxFetchedAt: null, now });
    assert.equal(result.missingQuoteCount, 0);
    assert.equal(result.hasFxExposure, false);
    assert.equal(result.fxNeedsRefresh, false);
    assert.equal(formatTodayEvidenceRange(result.fetched, now), "12:36:00 KST");
  });
  it("shows one retrieval time when timestamps differ only below display precision", () => {
    const range = { oldest: "2026-09-10T04:02:58.102Z", newest: "2026-09-10T04:02:58.963Z" };
    assert.equal(formatTodayEvidenceRange(range, "2026-09-10T04:03:00Z"), "13:02:58 KST");
  });
});

describe("today movement view attribution", () => {
  it("keeps trade flow outside price and FX performance attribution", () => {
    assert.deepEqual(
      buildTodayMovementAttribution({
        ready: true,
        changeKrw: 700,
        priceChangeKrw: 500,
        fxChangeKrw: 200,
        scopePreviousTotalKrw: 10_000,
        scopeCurrentTotalKrw: 11_700,
        movementExcludedCurrentValueKrw: 0,
        tradeFlowKrw: 1_000,
      }),
      {
        changeKrw: 700,
        currentEvidenceKrw: 11_700,
        fxImpactKrw: 200,
        movementExcludedCurrentValueKrw: 0,
        previousEvidenceKrw: 10_000,
        priceImpactKrw: 500,
        tradeFlowKrw: 1_000,
      },
    );
  });

  it("returns pending values when aggregate movement is not ready", () => {
    assert.deepEqual(
      buildTodayMovementAttribution({
        ready: false,
        changeKrw: null,
        priceChangeKrw: null,
        fxChangeKrw: 200,
        scopePreviousTotalKrw: null,
        scopeCurrentTotalKrw: null,
        movementExcludedCurrentValueKrw: 1_806_000,
        tradeFlowKrw: 1_000,
      }),
      {
        changeKrw: null,
        currentEvidenceKrw: null,
        fxImpactKrw: null,
        movementExcludedCurrentValueKrw: 1_806_000,
        previousEvidenceKrw: null,
        priceImpactKrw: null,
        tradeFlowKrw: null,
      },
    );
  });

  it("keeps non-movement holdings in both scope totals without attributing movement", () => {
    assert.deepEqual(
      buildTodayMovementAttribution({
        ready: true,
        changeKrw: -9_932,
        priceChangeKrw: -9_932,
        fxChangeKrw: 0,
        scopePreviousTotalKrw: 25_748_395,
        scopeCurrentTotalKrw: 25_738_463,
        movementExcludedCurrentValueKrw: 1_806_000,
        tradeFlowKrw: 0,
      }),
      {
        changeKrw: -9_932,
        currentEvidenceKrw: 25_738_463,
        fxImpactKrw: 0,
        movementExcludedCurrentValueKrw: 1_806_000,
        previousEvidenceKrw: 25_748_395,
        priceImpactKrw: -9_932,
        tradeFlowKrw: 0,
      },
    );
  });
});

describe("today selected holding history", () => {
  it("selects only finite stored valuation evidence for the requested holding", () => {
    const history = {
      dates: ["2026-08-20", "2026-08-21", "2026-08-22"],
      rows: [
        {
          holdingId: "holding-a",
          name: "Alpha",
          ticker: "AAA",
          account: "brokerage",
          currentWeight: 50,
          cells: [
            { date: "2026-08-20", changePct: 1, marketValueKrw: 100, changeKrw: 1, priceChangeKrw: 1, fxChangeKrw: 0, basis: "unit_value" },
            { date: "2026-08-21", changePct: null, marketValueKrw: null, changeKrw: null, priceChangeKrw: null, fxChangeKrw: null, basis: "missing" },
            { date: "2026-08-22", changePct: -2, marketValueKrw: 98, changeKrw: -2, priceChangeKrw: -2, fxChangeKrw: 0, basis: "unit_value" },
          ],
        },
        {
          holdingId: "holding-b",
          name: "Beta",
          ticker: "BBB",
          account: "isa",
          currentWeight: 50,
          cells: [
            { date: "2026-08-20", changePct: 3, marketValueKrw: 300, changeKrw: 9, priceChangeKrw: 9, fxChangeKrw: 0, basis: "unit_value" },
          ],
        },
      ],
      observedCellCount: 3,
      expectedCellCount: 4,
      coveragePct: 75,
    };

    assert.deepEqual(selectTodayHoldingHistory(history, "holding-a"), [
      { basis: "market_value", chartValue: 100, changePct: 1, date: "2026-08-20", marketValueKrw: 100 },
      { basis: "market_value", chartValue: 98, changePct: -2, date: "2026-08-22", marketValueKrw: 98 },
    ]);
    assert.deepEqual(selectTodayHoldingHistory(history, "missing"), []);
  });

  it("uses a normalized return path when legacy rows lack valuation amounts", () => {
    const history = {
      dates: ["2026-08-20", "2026-08-21", "2026-08-22"],
      rows: [{
        holdingId: "holding-a",
        name: "Alpha",
        ticker: "AAA",
        account: "brokerage",
        currentWeight: 100,
        cells: [
          { date: "2026-08-20", changePct: 1, marketValueKrw: null, changeKrw: null, priceChangeKrw: null, fxChangeKrw: null, basis: "unit_value" },
          { date: "2026-08-21", changePct: -2, marketValueKrw: null, changeKrw: null, priceChangeKrw: null, fxChangeKrw: null, basis: "unit_value" },
          { date: "2026-08-22", changePct: 3, marketValueKrw: null, changeKrw: null, priceChangeKrw: null, fxChangeKrw: null, basis: "unit_value" },
        ],
      }],
      observedCellCount: 3,
      expectedCellCount: 3,
      coveragePct: 100,
    };

    const points = selectTodayHoldingHistory(history, "holding-a");
    assert.equal(points.length, 3);
    assert.deepEqual(points.map((point) => point.basis), [
      "normalized_return",
      "normalized_return",
      "normalized_return",
    ]);
    assert.equal(points[0].chartValue, 100);
    assert.equal(points[1].chartValue, 98);
    assert.ok(Math.abs(points[2].chartValue - 100.94) < 1e-9);
  });
});
