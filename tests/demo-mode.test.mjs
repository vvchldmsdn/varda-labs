import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFile } from "node:fs/promises";
import { importWithPorts } from "./helpers/import-with-ports.mjs";

const [demo, contribution, design] = await importWithPorts(["src/lib/demo-portfolio.ts", "src/lib/demo-contribution.ts", "src/lib/additional-contribution-design-preview.ts"], {});
describe("public demo is an isolated deterministic product projection", () => {
  it("preserves every sample account and holding identity in navigation", () => {
    for (const account of demo.DEMO_ACCOUNTS) for (const view of demo.DEMO_VIEWS) {
      const url = new URL(demo.demoHref(view, account, "same ticker / other account"), "https://sample.invalid");
      assert.equal(url.pathname, `/demo/${view}`);
      assert.equal(url.searchParams.get("account"), account);
      assert.equal(url.searchParams.get("holding"), "same ticker / other account");
    }
  });
  it("keeps illustrative targets separate from approved targets and deviations", () => {
    for (const account of demo.DEMO_ACCOUNTS) {
      const { holdingRows } = demo.buildDemoPortfolio(account);
      assert.ok(holdingRows.every(row => row.targetPolicyStatus === "asset_target_raw" && row.effectiveTargetPct === null && row.driftPct === null));
      assert.ok(Math.abs(holdingRows.reduce((sum, row) => sum + row.sampleTargetPct, 0) - 100) < 1e-8);
      const plan = contribution.buildDemoContribution(holdingRows, 1_000_000);
      assert.ok(plan);
      // The sample calculator must not read a policy number from the display DTO.
      const changedDisplay = holdingRows.map(row => ({ ...row, effectiveTargetPct: 0 }));
      assert.deepEqual(contribution.buildDemoContribution(changedDisplay, 1_000_000).rows.map(row => row.allocationKrw), plan.rows.map(row => row.allocationKrw));
      assert.equal(plan.totalAllocatedKrw + plan.residualCashKrw, 1_000_000);
    }
  });
  it("allows only fixed views and account scopes", () => {
    for (const view of ["home", "today", "structure", "contribution", "lab", "simulation", "history"]) assert.equal(demo.isDemoView(view), true);
    for (const value of ["../auth", "owner", "account:private", ["brokerage"], null, undefined]) {
      assert.equal(demo.demoAccount(value), "all");
    }
    assert.equal(demo.isDemoView("auth"), false);
  });
  it("keeps account totals, structure and movement consistent across views", () => {
    const all = demo.buildDemoPortfolio();
    const accounts = ["brokerage", "isa", "irp"].map(demo.buildDemoPortfolio);
    assert.equal(accounts.reduce((sum, model) => sum + model.dashboard.totalValueKrw, 0), all.dashboard.totalValueKrw);
    for (const model of [all, ...accounts]) {
      assert.equal(model.holdingRows.reduce((sum, row) => sum + row.currentValueKrw, 0), model.dashboard.totalValueKrw);
      assert.ok(Math.abs(model.holdingRows.reduce((sum, row) => sum + row.currentWeightPct, 0) - 100) < 1e-10);
      assert.equal(model.dashboard.todayMovement.contributionRows.reduce((sum, row) => sum + row.changeKrw, 0), model.dashboard.todayChangeKrw);
      assert.deepEqual(model, demo.buildDemoPortfolio(model.account));
    }
  });
  it("recalculates contributions with conservation, amount and target changes", () => {
    const { holdingRows } = demo.buildDemoPortfolio();
    const first = contribution.buildDemoContribution(holdingRows, 1_000_000);
    const second = contribution.buildDemoContribution(holdingRows, 2_000_000);
    const equal = contribution.buildDemoContribution(holdingRows, 1_000_000, true);
    // Each holding keeps its planning cap while its allocation rounds to whole won.
    assert.deepEqual([first.totalAllocatedKrw,second.totalAllocatedKrw],[999995,1999995]);
    for (const plan of [first, second, equal]) {
      assert.ok(plan);
      assert.equal(plan.totalAvailableFundsKrw, plan.cashAmountKrw + plan.netSaleProceedsKrw);
      assert.equal(plan.buyBudgetKrw,plan.totalAvailableFundsKrw);
      assert.equal(plan.totalAllocatedKrw + plan.residualCashKrw, plan.totalAvailableFundsKrw);
      assert.equal(plan.postTopupTotalKrw, plan.currentPortfolioTotalKrw + plan.cashAmountKrw);
      assert.equal(plan.newBudgetKrw, plan.cashAmountKrw);
      assert.equal(plan.totalTrimProceedsKrw, plan.priorityProceedsKrw + plan.generalProceedsKrw);
      assert.equal(plan.ma120Evidence.usableCount, 0);
      assert.ok(plan.rows.every(row => (row.trimAmountKrw === 0 || row.allocationKrw === 0) && row.maEffectiveMultiplier === 1));
      assert.ok(Math.abs(plan.rows.reduce((sum, row) => sum + row.targetWeightPct, 0) - 100) < 1e-8);
    }
    assert.notDeepEqual(first.rows.map(row => row.allocationKrw), second.rows.map(row => row.allocationKrw));
    assert.notDeepEqual(first.rows.map(row => row.allocationKrw), equal.rows.map(row => row.allocationKrw));
    assert.ok(equal.priorityProceedsKrw > 0);
    assert.equal(equal.generalProceedsKrw, 0, "sale reinvestment is independent of cost basis");
  });
  it("retains execution and rule receipts in both public preview projections", () => {
    const { holdingRows } = demo.buildDemoPortfolio();
    const sample = holdingRows.slice(0, 2).map((row, index) => ({...row, sampleTargetPct:index === 0 ? 0 : 100}));
    const replay = contribution.buildDemoContribution(sample, 0);
    assert.equal(replay.priorityProceedsKrw, sample[0].currentValueKrw);
    assert.ok(replay.rows.some(row => row.saleBucket === "A" && row.buyExcluded && row.requestedTrimKrw === sample[0].currentValueKrw));
    const designPreview = design.buildAdditionalContributionDesignPreview({amountKrw:3_000_000,scopeInput:"all"}).preview;
    assert.ok(designPreview.rows.some(row => row.ma120ReductionKrw > 0));
    for (const plan of [replay, designPreview]) {
      assert.equal(plan.minimumExecutionEvidenceAvailable, true);
      assert.equal(plan.effectiveMinimumRatioPct, 85);
      assert.equal(plan.minimumExecutionTargetKrw, plan.netSaleProceedsKrw + Math.ceil(plan.cashAmountKrw * 85 / 100));
      assert.equal(plan.rows.reduce((sum, row) => sum + row.priorityBuyKrw, 0), Math.min(plan.priorityProceedsKrw, plan.totalAllocatedKrw));
      assert.equal(plan.ma120Evidence.totalReductionKrw, plan.rows.reduce((sum,row)=>sum + row.ma120ReductionKrw,0));
      for (const row of plan.rows) {
        assert.equal(row.ruleSteps.at(-1).afterKrw, row.allocationKrw);
        assert.equal(row.ma120ReductionKrw, row.strategicAllocationKrw - row.rawAllocationKrw);
        assert.equal(row.allocationKrw, row.modifierBreakdown.penalizedAllocationKrw + row.modifierBreakdown.topupAllocationKrw);
      }
    }
  });
  it("rejects invalid cash and keeps zero-cash honest", () => {
    const { holdingRows } = demo.buildDemoPortfolio();
    for (const amount of [-1, 0.1, NaN, Infinity, 1_000_000_001]) assert.equal(contribution.buildDemoContribution(holdingRows, amount), null);
    assert.equal(contribution.buildDemoContribution([], 100), null);
    const zero = contribution.buildDemoContribution(holdingRows, 0);
    // This fixture's sample targets are inside the trim boundary.
    assert.ok(zero);
    assert.equal(zero.status, "ready");
    assert.equal(zero.cashAmountKrw, 0);
    assert.equal(zero.totalAllocatedKrw, 0);
    assert.equal(zero.totalTrimProceedsKrw, 0);
    assert.equal(zero.totalAvailableFundsKrw, 0);
    assert.equal(zero.residualCashKrw, 0);
    assert.equal(zero.postTopupTotalKrw, holdingRows.reduce((sum, row) => sum + row.currentValueKrw, 0));
    for (const row of zero.rows) {
      assert.equal(row.action, "hold");
      assert.equal(row.allocationKrw, 0);
      assert.equal(row.trimAmountKrw, 0);
      assert.equal(row.postTopupValueKrw, row.currentValueKrw);
    }
  });
  it("does not import protected readers or route mutations in the public surface", async () => {
    for (const path of ["src/app/demo/[view]/page.tsx", "src/components/demo/demo-shell.tsx", "src/components/demo/demo-contribution.tsx", "src/components/demo/demo-research.tsx", "src/lib/demo-portfolio.ts", "src/lib/demo-contribution.ts"]) {
      const source = await readFile(path, "utf8");
      assert.doesNotMatch(source, /from ["'].*(?:\/db\/|\/auth\/)|fetch\(["']\/api\/(?:holdings|portfolio|market)|use server|localStorage|sessionStorage|window\.location/);
    }
  });
});
