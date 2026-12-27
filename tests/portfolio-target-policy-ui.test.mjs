import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buildPortfolioTargetNavigation } from "../src/lib/portfolio-target-navigation.ts";
import { currentTargetEditorWeights, parseDisplayedTargetPercent } from "../src/components/portfolio-target-policy-editor.ts";
import { parseTargetWeightPercent } from "../src/lib/portfolio-target-policy.ts";
import { importUiWithPorts } from "./helpers/import-ui-with-ports.mjs";

const scope = "account:11111111-1111-4111-8111-111111111111";
const targetNavigationPort = { usePathname: () => "/portfolio/targets", useSearchParams: () => new URLSearchParams({ scope }), useRouter: () => ({}) };
const fixtureRow = (overrides = {}) => ({ accountName: "Test account", assetName: "Example fund", market: "korea", currency: "KRW", ticker: "123456", buyability: "buyable", currentValueKrw: 300, targetWeightBps: 10_000, ...overrides });

describe("target-weight editing and navigation", () => {
  it("keeps the draft revision through success, transient rejection and retry without adopting refreshed props", async () => {
    let reducer, persistedState;
    const responses = [
      { status: "success", message: "saved", approvalRevision: 2, approvalId: "approval-two" },
      { status: "invalid", message: "retry" },
      { status: "success", message: "saved", approvalRevision: 3, approvalId: "approval-three" },
      { status: "success", message: "revoked", approvalRevision: 0, approvalId: null },
    ];
    const [{ PortfolioTargetPolicyForm }] = await importUiWithPorts(["src/components/portfolio-target-policy-form.tsx"], {
      "next/navigation": targetNavigationPort,
      "next/link": { default: () => null },
      "@/app/portfolio/targets/actions": { savePortfolioTargetPolicy: async () => responses.shift() },
      "@/components/i18n/locale-provider": { useI18n: () => ({ locale: "en", t: (ko, en) => en ?? ko }) },
      "@/components/i18n/management-text": { ManagementText: () => null },
      "@/components/onboarding/instrument-search": { InstrumentSearch: () => null },
      react: {
        createElement,
        useActionState: (action, initial) => { reducer=action; persistedState ??= initial; return [persistedState,()=>{},false]; },
        useState: initial => [typeof initial === "function" ? initial() : initial,()=>{}],
        useMemo: calculate => calculate(),
        useRef: initial => ({ current: initial }),
        useCallback: callback => callback,
        useEffect: () => {},
      },
    });
    const render = revision => PortfolioTargetPolicyForm({ rows: [fixtureRow()], universeHash: "same", scopeKey: scope, approvalRevision: revision });
    render(1);
    persistedState = await reducer(persistedState, new FormData());
    assert.equal(persistedState.approvalRevision,2);
    render(99);
    assert.equal(persistedState.approvalRevision,2,"RSC props must not rebase the current draft");
    persistedState = await reducer(persistedState,new FormData());
    assert.equal(persistedState.status,"invalid");
    assert.equal(persistedState.approvalRevision,2,"failure must not revert the successful revision");
    assert.equal(persistedState.approvalId,"approval-two","retries retain the immutable approval identity");
    persistedState = await reducer(persistedState,new FormData());
    assert.equal(persistedState.approvalRevision,3);
    assert.equal(persistedState.approvalId,"approval-three");
    persistedState = await reducer(persistedState,new FormData());
    assert.equal(persistedState.approvalRevision,0);
    assert.equal(persistedState.approvalId,null,"revocation must clear the old approval identity");
  });

  it("offers target setup only for missing or changed target policies, never data failures", async () => {
    const [view] = await importUiWithPorts(["src/components/additional-contribution/additional-contribution-page-view.tsx"], {
      "next/link": { default: () => null },
      "next/navigation": targetNavigationPort,
      "./additional-contribution-result": { AdditionalContributionAllocationTable: () => null, AdditionalContributionFlowScene: () => null, AdditionalContributionWeightScene: () => null },
      "./additional-contribution-logic-dialog": { AdditionalContributionLogicDialog: () => null },
      "./contribution-adjustment-dialog": { ContributionAdjustmentDialog: () => null },
      "@/components/home/portfolio-refresh-button": { PortfolioRefreshButton: () => null },
      "@/components/portfolio-primary-navigation": { PortfolioPrimaryNavigation: () => null },
      "@/components/presentation/presentation-dialog": { PresentationDialog: () => null },
    });
    for (const blocker of ["portfolio_target_policy_missing", "target_policy_missing"]) assert.equal(view.contributionTargetAction([blocker]), "set");
    for (const blocker of ["portfolio_target_policy_universe_changed", "target_policy_universe_mismatch"]) assert.equal(view.contributionTargetAction([blocker]), "review");
    for (const blockers of [[], ["invalid_current_value"], ["portfolio_target_policy_conflict"], ["target_policy_not_effective"], ["portfolio_target_policy_integrity_error"], ["unknown_future_blocker"], ["portfolio_target_policy_missing", "invalid_current_value"]]) {
      assert.equal(view.contributionTargetAction(blockers), undefined);
    }
  });
  it("routes the currently typed amount through target setup and back, with the same scope and preview", async () => {
    const pushes = [];
    const [{ ContributionCalculator, ContributionTargetAction }] = await importUiWithPorts(["src/components/additional-contribution/contribution-calculator.tsx"], {
      "next/navigation": { useRouter: () => ({ push: (...args) => pushes.push(args) }) },
      "@/components/portfolio/portfolio-text": { PortfolioText: () => null, usePortfolioText: () => (ko, en) => en ?? ko },
      "@/components/onboarding/instrument-search": { InstrumentSearch: () => null },
      react: { useState: initial => [initial, () => {}], useTransition: () => [false, callback => callback()], useContext: () => null },
    });
    function elements(tree) {
      if (!tree || typeof tree !== "object") return [];
      if (Array.isArray(tree)) return tree.flatMap(elements);
      return [tree, ...elements(tree.props?.children)];
    }
    const originalFormData = globalThis.FormData;
    // DOM form collection is the only substituted browser port; run the real submit handler.
    globalThis.FormData = class { constructor(form) { this.amount = form.amount; } get() { return this.amount; } };
    try {
      for (const targetAction of ["set", "review"]) {
        const tree = elements(ContributionCalculator({ amountKrw: 1_000_000, scopeKey: scope, isDesignPreview: true, status: "blocked", targetAction }));
        const form = tree.find(element => element.type === "form");
        const externalAction = ContributionTargetAction({ action: targetAction });
        assert.equal(externalAction.props.form, form.props.id);
        assert.equal(externalAction.props.formNoValidate, true);
        form.props.onSubmit({ preventDefault() {}, currentTarget: { amount: " 7,500,000 " } });
        const entry = new URL(pushes.at(-1)[0], "http://local.test");
        assert.equal(entry.pathname, "/portfolio/targets");
        assert.equal(entry.searchParams.get("amount"), "7500000");
        assert.equal(entry.searchParams.get("scope"), scope);
        assert.equal(entry.searchParams.get("from"), "contribution");
        assert.equal(entry.searchParams.get("preview"), "design");
        const back = buildPortfolioTargetNavigation({ scopeKey: entry.searchParams.get("scope"), from: entry.searchParams.get("from"), amount: entry.searchParams.get("amount"), isDesignPreview: true });
        assert.equal(new URL(back.returnHref, "http://local.test").searchParams.get("amount"), "7500000");
        form.props.onSubmit({ preventDefault() {}, currentTarget: { amount: "" } });
        assert.equal(new URL(pushes.at(-1)[0], "http://local.test").searchParams.has("amount"), false);
      }
      const form = elements(ContributionCalculator({ amountKrw: 1_000_000, scopeKey: scope, isDesignPreview: false, status: "blocked" })).find(element => element.type === "form");
      form.props.onSubmit({ preventDefault() {}, currentTarget: { amount: "2,000,000" } });
      assert.equal(new URL(pushes.at(-1)[0], "http://local.test").pathname, "/additional-contribution");
    } finally { globalThis.FormData = originalFormData; }
  });
  it("labels the target-first action explicitly in Korean and English", async () => {
    const [{ ContributionCalculator }, { LocaleProvider }] = await importUiWithPorts([
      "src/components/additional-contribution/contribution-calculator.tsx", "src/components/i18n/locale-provider.tsx",
    ], { "next/navigation": { useRouter: () => ({ push() { throw new Error("SSR must not navigate"); } }) } });
    for (const locale of ["ko", "en"]) {
      for (const targetAction of ["set", "review"]) {
        const html = renderToStaticMarkup(createElement(LocaleProvider, { initialLocale: locale }, createElement(ContributionCalculator, {
          amountKrw: 1_000_000, scopeKey: scope, isDesignPreview: false, status: "blocked", targetAction,
        })));
        assert.match(html, locale === "en" ? targetAction === "set" ? /Set target weights/ : /Review target weights/ : targetAction === "set" ? /목표비중 설정/ : /목표비중 다시 확인/);
        assert.match(html, /action="\/portfolio\/targets"/);
      }
    }
  });
  it("preserves account scope, contribution amount, and explicit demo context in both directions", () => {
    const navigation = buildPortfolioTargetNavigation({ scopeKey: scope, from: "contribution", amount: "5000000", isDesignPreview: true });
    const entry = new URL(navigation.settingsHref, "http://local.test");
    const back = new URL(navigation.returnHref, "http://local.test");
    assert.equal(entry.pathname, "/portfolio/targets");
    assert.equal(entry.searchParams.get("scope"), scope);
    assert.equal(entry.searchParams.get("from"), "contribution");
    assert.equal(back.pathname, "/additional-contribution");
    for (const params of [entry.searchParams, back.searchParams]) {
      assert.equal(params.get("amount"), "5000000");
      assert.equal(params.get("preview"), "design");
      assert.equal(params.get("scope"), scope);
      assert.equal(params.has("account"), false);
    }
  });
  it("accepts only named internal return destinations and omits unrelated or invalid amounts", () => {
    for (const from of ["https://outside.test", "//outside.test", "constructor", ["home", "contribution"], undefined]) {
      const navigation = buildPortfolioTargetNavigation({ scopeKey: "all", from, amount: "10" });
      assert.equal(navigation.returnHref, "/portfolio/manage?scope=all");
    }
    for (const amount of ["-1", "0", "Infinity", "1.2", "100000000001", ["10", "20"]]) {
      assert.equal(buildPortfolioTargetNavigation({ scopeKey: "all", from: "contribution", amount }).returnHref, "/additional-contribution?scope=all");
    }
    assert.equal(buildPortfolioTargetNavigation({ scopeKey: scope, from: "home" }).returnHref, `/?scope=${encodeURIComponent(scope)}`);
  });
  it("matches the server's decimal validation, including hundredths and exact basis points", () => {
    for (const value of ["0", "100", "0.01", "33.33", "33.34", " 50.5 ", "100.01", "-1", "1e2", "1.234", "", ".5", "NaN"]) {
      assert.equal(parseDisplayedTargetPercent(value), parseTargetWeightPercent(value), value);
    }
    assert.equal(["33.33", "33.33", "33.34"].reduce((sum, value) => sum + parseDisplayedTargetPercent(value), 0), 10_000);
  });
  it("compares full current allocation with eligible targets and omits incomplete comparisons", async () => {
    const [{ TargetPolicyEditor }, { LocaleProvider }] = await importUiWithPorts([
      "src/components/cairn-v2/reused/target-policy-editor.tsx", "src/components/i18n/locale-provider.tsx",
    ], {
      "next/navigation": targetNavigationPort,
      "next/link": { default: ({ children }) => children },
    });
    const render = value => renderToStaticMarkup(createElement(LocaleProvider, {initialLocale:"en"},
      createElement(TargetPolicyEditor, {scopeKey:scope, accounts:[], approvalRevision:0, universeHash:"test",
        action:async () => { throw new Error("render must not save"); },
        rows:[
          fixtureRow({assetId:"a",heldAssetId:"a",currentValueKrw:600000,editorTargetWeightBps:10000}),
          fixtureRow({assetId:"b",heldAssetId:"b",currentValueKrw:value,editorTargetWeightBps:0,buyability:"not_buyable",ticker:null}),
        ],
      })));
    assert.match(render(400000), /Now 60.00%.*Target 100%.*Now 40.00%.*Target 0%/s);
    assert.doesNotMatch(render(null), /Now [0-9]/);
  });
  it("does not create current weights from missing, invalid, or zero-total valuations", () => {
    for (const value of [null, NaN, -10, Infinity]) assert.deepEqual(currentTargetEditorWeights([fixtureRow(), fixtureRow({ currentValueKrw: value })]), [null, null]);
    assert.deepEqual(currentTargetEditorWeights([fixtureRow({ currentValueKrw: 0 })]), [null]);
    assert.deepEqual(currentTargetEditorWeights([fixtureRow({ currentValueKrw: 200 }), fixtureRow({ currentValueKrw: 800 })]), [20, 80]);
  });
  it("renders editable gold, explicit zero-only rows, and safe demo controls in both languages", async () => {
    const [{ PortfolioTargetPolicyForm }, { LocaleProvider }] = await importUiWithPorts([
      "src/components/portfolio-target-policy-form.tsx", "src/components/i18n/locale-provider.tsx",
    ], {
      "@/app/portfolio/targets/actions": { savePortfolioTargetPolicy: async () => { throw new Error("A render must not write a policy"); } },
      "next/navigation": targetNavigationPort,
      "next/link": { default: ({ children, ...props }) => createElement("a", props, children) },
    });
    for (const locale of ["ko", "en"]) {
      const html = renderToStaticMarkup(createElement(LocaleProvider, { initialLocale: locale }, createElement(PortfolioTargetPolicyForm, {
        rows: [fixtureRow({ assetName: "금현물", ticker: "KRX-GOLD" }), fixtureRow({ assetName: "Manual asset", ticker: null, buyability: "tickerless", currentValueKrw: null, targetWeightBps: 0 })],
        scopeKey: scope, universeHash: "fixture-only", isDesignPreview: true,
      })));
      assert.match(html, /금현물/);
      const goldInput = html.match(/<input[^>]+id="target-weight-0"[^>]*>/)?.[0];
      assert.ok(goldInput);
      assert.doesNotMatch(goldInput, /disabled/);
      const hiddenZero = (html.match(/<input[^>]*>/g) ?? []).find(input => input.includes('name="targetWeight:1"') && input.includes('type="hidden"'));
      assert.ok(hiddenZero);
      assert.match(hiddenZero, /value="0"/);
      assert.match(html, /<button[^>]+disabled=""[^>]+type="submit"/);
      assert.doesNotMatch(html, /<form[^>]+action=/);
      assert.match(html, locale === "en" ? /Current weights are unavailable/ : /현재 비중은 표시하지 않습니다/);
      assert.match(html, locale === "en" ? /changes cannot be saved/ : /저장하지 않습니다/);
    }
  });
  it("keeps the production read boundary closed even when the URL requests a design preview", async () => {
    let sessionChecks = 0;
    const [{ default: TargetsPage }] = await importUiWithPorts(["src/app/portfolio/targets/page.tsx"], {
      "@/lib/i18n/server": { localizedMetadata: async () => ({}) },
      "@/components/portfolio-target-policy-view": { PortfolioTargetPolicyView: () => { throw new Error("Unauthorized policy view"); } },
      "@/components/portfolio-read-access-boundary": { PortfolioReadAccessBoundary: () => createElement("p", null, "Access required") },
      "@/components/portfolio-analysis-scope-boundary": { PortfolioAnalysisScopeBoundary: () => { throw new Error("Must authenticate first"); } },
      "@/lib/auth/current-tenant-context": { resolveCurrentTenantContext: async () => { sessionChecks += 1; return { ok: false }; } },
      "@/db/queries/portfolio-analysis-scopes": { getReadOnlyTenantPortfolioAnalysisScopeContext: async () => { throw new Error("Unauthorized scope read"); } },
      "@/db/queries/portfolio-target-policy": { getReadOnlyTenantPortfolioTargetPolicyModel: async () => { throw new Error("Unauthorized target read"); } },
    });
    const before = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      const result = await TargetsPage({ searchParams: Promise.resolve({ preview: "design", scope: "all" }) });
      assert.equal(renderToStaticMarkup(result), "<p>Access required</p>");
      assert.equal(sessionChecks, 1);
    } finally {
      if (before === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = before;
    }
  });
});
