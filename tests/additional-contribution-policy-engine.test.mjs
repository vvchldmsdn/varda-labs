import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { calculateExplainableAdditionalContribution } from "../src/lib/additional-contribution-policy-engine.ts";

describe("explainable additional contribution policy", () => {
  it("trims a profitable overweight holding and holds the entire proceeds outside the investment portfolio", () => {
    const result = calculateExplainableAdditionalContribution({
      cashAmountKrw: 200_000,
      minimumExecutionRatioPct: 85,
      trimDriftThresholdPct: 12,
      rows: [row("a", 700_000, 500_000, 5_000), row("b", 300_000, 300_000, 5_000)],
    });

    assert.equal(result.status, "ready");
    assert.equal(result.totalTrimProceedsKrw, 70_000);
    assert.equal(result.totalAvailableFundsKrw, 200_000);
    assert.deepEqual(result.rows.map((item) => [item.allocationKey, item.action, item.trimAmountKrw, item.allocationKrw]), [
      ["a", "trim", 70_000, 0],
      ["b", "buy", 0, 200_000],
    ]);
  });

  it("uses the selected sign for partial sales without overwriting cost", () => {
    for (const [cost, sign, target, expected] of [
      [null, "loss", 5000, "A"], [null, undefined, 5000, "B"],
      [950000, "nonnegative", 5000, "B"], [700000, "loss", 5000, "A"],
    ]) {
      const result = calculate([row("a", 900000, cost, target), row("b", 100000, null, 10000 - target)], {
        cashAmountKrw: 0, pnlSigns: sign ? {a: sign} : undefined,
      });
      assert.equal(result.status, "ready");
      assert.equal(result.rows[0].saleBucket, expected);
      assert.equal(result.rows[0].costBasisKrw, cost);
      assert.equal(result.rows[0].manualPnlSign, sign);
      assertConservation(result);
    }
  });

  it("sends a confirmed profitable full exit to B at its entire sale value", () => {
    const receiver = row("buy", 500_000, null, 10000, {
      maAssetClass: "thematic", ma120Evidence: {status: "below_ma", distanceFromMaPct: -5},
    });
    const result = calculate([row("exit", 1_000_000, 800_000, 0), receiver], {
      cashAmountKrw: 0, minimumExecutionRatioPct: 80,
    });
    assert.equal(result.status, "ready");
    const exit = result.rows.find(r => r.allocationKey === "exit");
    assert.deepEqual([exit.saleBucket, exit.trimAmountKrw, exit.allocationKrw], ["B", 1_000_000, 0]);
    assert.deepEqual([result.generalProceedsKrw, result.priorityProceedsKrw], [1_000_000, 0]);
    assert.deepEqual([result.totalAllocatedKrw, result.residualCashKrw], [0, 0]);
    assertConservation(result);

    const noBuys = calculate([row("exit", 1_000_000, 800_000, 0), {...receiver, buyable:false}], {
      cashAmountKrw: 0, minimumExecutionRatioPct: 80,
    });
    assert.equal(noBuys.status, "ready");
    assert.deepEqual([noBuys.totalTrimProceedsKrw, noBuys.totalAllocatedKrw, noBuys.residualCashKrw],
      [1_000_000, 0, 0]);
  });

  it("classifies explicit exits using manual, exact or admitted cost evidence", () => {
    for (const [cost, manualSign, exact, bucket] of [
      [null, "gain", {}, "B"], [110, "gain", {}, "B"],
      [90, "loss", {}, "A"], [90, "flat", {}, "A"],
      [null, "nonnegative", {}, "A"],
      [100, undefined, {}, "A"], [null, undefined, {}, "A"],
      [101, undefined, {}, "A"], [99, undefined, {}, "B"],
      [100, undefined, {hasExactGain:true}, "B"],
    ]) {
      const result = calculate([row("exit", 100, cost, 0, exact), row("keep", 100, null, 10000)], {
        cashAmountKrw: 0, pnlSigns: manualSign ? {exit:manualSign} : undefined,
      });
      assert.equal(result.status, "ready");
      const exit = result.rows.find(r => r.allocationKey === "exit");
      assert.equal(exit.saleBucket, bucket, JSON.stringify({cost,manualSign,exact}));
      assert.equal(exit.trimAmountKrw, 100);
      assert.equal(exit.costBasisKrw, cost);
      assertConservation(result);
    }
  });

  it("withdraws profitable sale proceeds without adding a buy order when new cash is zero", () => {
    const result = calculate([
      row("a", 900_000, 400_000, 5_000),
      row("b", 100_000, 50_000, 5_000),
    ], { cashAmountKrw: 0 });

    assert.equal(result.status, "ready");
    // 1,000,000 × 50% × 105% = 525,000 retained in A; sell 375,000.
    assert.equal(result.totalTrimProceedsKrw, 375_000);
    assert.equal(result.totalAvailableFundsKrw, 0);
    assert.equal(result.totalAllocatedKrw, 0);
    assert.equal(result.residualCashKrw, 0);
    assert.deepEqual(result.rows.map(item => [item.allocationKey, item.trimAmountKrw, item.allocationKrw, item.postTradeValueKrw]), [
      ["a", 375_000, 0, 525_000],
      ["b", 0, 0, 100_000],
    ]);
    assertConservation(result);
  });

  it("does not manufacture buying funds when zero cash has no eligible sales", () => {
    for (const cost of [null, 0, 1_000_000]) {
      const result = calculate([
        row("a", 900_000, cost, 5_000),
        row("b", 100_000, 50_000, 5_000),
      ], { cashAmountKrw: 0, excludedSellKeys: ["a"] });
      assert.equal(result.status, "ready");
      assert.equal(result.totalTrimProceedsKrw, 0);
      assert.equal(result.totalAvailableFundsKrw, 0);
      assert.equal(result.totalAllocatedKrw, 0);
      assert.equal(result.residualCashKrw, 0);
      assert.ok(result.rows.every(item => item.action === "hold"));
      assertConservation(result);
    }
    const balanced = calculate([row("a", 100, 50, 10_000)], { cashAmountKrw: 0 });
    assert.equal(balanced.status, "ready");
    assert.equal(balanced.rows[0].postTradeValueKrw, 100);
    assert.equal(balanced.totalAvailableFundsKrw, 0);
  });

  it("keeps the exit in NAV and uses provisional buys only to judge the post-funding drift", () => {
    const rows = [row("exit", 2_000_000, null, 0), row("over", 2_300_000, null, 2_000),
      row("under", 5_700_000, null, 8_000)];
    for (const caps of [undefined, { exit: 0 }, { exit: 500_000 }]) {
      const result = calculate(rows, {cashAmountKrw: 1_000_000, saleCapsKrw: caps});
      assert.equal(result.status, "ready");
      const over = result.rows.find(r => r.allocationKey === "over");
      assert.ok(Math.abs(over.driftRatioPct - 4.54545454545) < 1e-8);
      assert.equal(over.trimAmountKrw, 0);
      assert.equal(result.postContributionTotalKrw, 11_000_000);
      assert.equal(result.totalAllocatedKrw, 1_000_000 + (caps?.exit ?? 2_000_000));
      assertConservation(result);
    }
  });

  it("pools 400,000 recycled with one million in new funds, withdraws 200,000 and buys at least 1,200,000", () => {
    const rows = [row("exit", 400_000, null, 0), row("trim", 2_510_000, 2_000_000, 2_000),
      row("buy", 7_090_000, null, 8_000, { maAssetClass: "thematic",
        ma120Evidence: { status: "below_ma", distanceFromMaPct: -5 } })];
    const result = calculate(rows, { cashAmountKrw: 1_000_000, minimumExecutionRatioPct: 80 });
    assert.equal(result.status, "ready");
    assert.deepEqual([result.priorityProceedsKrw, result.generalProceedsKrw], [400_000, 200_000]);
    const buy = result.rows.find(r => r.allocationKey === "buy");
    assert.equal(buy.modifierBreakdown.penalizedAllocationKrw, 700_000);
    assert.equal(buy.modifierBreakdown.topupAllocationKrw, 500_000);
    assert.equal(result.minimumExecutionTargetKrw, 1_200_000);
    assert.equal(result.totalAllocatedKrw, 1_200_000);
    assert.equal(result.residualCashKrw, 200_000);
    assertConservation(result);
  });

  it("separates all four sale types and excludes idle cash from projected holding weights", () => {
    const result = calculate([
      row("loss-exit",100,120,0), row("gain-exit",100,80,0),
      row("loss-trim",300,320,2000), row("gain-trim",300,280,2000),
      row("buy",200,200,6000,{maAssetClass:"thematic",ma120Evidence:{status:"below_ma",distanceFromMaPct:-5}}),
    ], {cashAmountKrw:100, minimumExecutionRatioPct:80});
    assert.equal(result.status,"ready");
    assert.deepEqual([result.totalTrimProceedsKrw,result.priorityProceedsKrw,result.generalProceedsKrw],[338,169,169]);
    assert.deepEqual([result.postContributionTotalKrw,result.totalAvailableFundsKrw,result.minimumExecutionTargetKrw],[931,269,249]);
    assert.deepEqual([result.totalAllocatedKrw,result.residualCashKrw],[249,20]);
    const buy = result.rows.find(r => r.allocationKey === "buy");
    assert.ok(Math.abs(buy.postTradeWeightPct - 449 / 911 * 100) < 1e-10);
    assertConservation(result);
  });

  it("uses a 1.5m floor for 1m new cash plus 500k from a loss exit and 200k from a loss trim", () => {
    const result = calculate([
      row("loss-exit",500_000,600_000,0), row("profit-exit",300_000,200_000,0),
      row("loss-trim",2_300_000,2_500_000,2000), row("profit-trim",2_500_000,2_400_000,2000),
      row("buyer",3_400_000,3_400_000,6000,{maAssetClass:"thematic",ma120Evidence:{status:"below_ma",distanceFromMaPct:-5}}),
    ], {cashAmountKrw:1_000_000,minimumExecutionRatioPct:80});
    assert.equal(result.status,"ready");
    assert.deepEqual([result.priorityProceedsKrw,result.generalProceedsKrw],[700_000,700_000]);
    assert.deepEqual([result.totalAvailableFundsKrw,result.minimumExecutionTargetKrw,result.totalAllocatedKrw],
      [1_700_000,1_500_000,1_500_000]);
    assertConservation(result);
  });

  it("classifies loss trims as A and unknown-cost trims as B", () => {
    const loss = calculateExplainableAdditionalContribution({
      cashAmountKrw: 200_000,
      minimumExecutionRatioPct: 85,
      trimDriftThresholdPct: 12,
      rows: [row("a", 700_000, 800_000, 5_000), row("b", 300_000, 300_000, 5_000)],
    });
    const unknown = calculateExplainableAdditionalContribution({
      cashAmountKrw: 200_000,
      minimumExecutionRatioPct: 85,
      trimDriftThresholdPct: 12,
      rows: [row("a", 700_000, null, 5_000), row("b", 300_000, 300_000, 5_000)],
    });

    assert.equal(loss.status, "ready");
    assert.equal(unknown.status, "ready");
    assert.equal(loss.rows[0].saleBucket, "A");
    assert.equal(unknown.rows[0].saleBucket, "B");
    assert.equal(loss.totalTrimProceedsKrw, 70_000);
    assert.equal(unknown.totalTrimProceedsKrw, 70_000);
  });

  it("applies reductions to the pool and tops up to recycled proceeds plus the new cash minimum", () => {
    const rows = [row("exit", 200000, 300000, 0), row("trim", 500000, 450000, 3000),
      row("buy", 300000, 300000, 7000, {maAssetClass:"thematic", ma120Evidence:{status:"below_ma",distanceFromMaPct:-5}})];
    const missing = {status:"unavailable", reason:"missing"};
    const result = calculate(rows, {cashAmountKrw:100000, minimumExecutionRatioPct:80,
      modifiers:{fundingBasis:"KRW", fx:missing, regime:missing, eventScore:missing, performance:missing}});
    assert.equal(result.status, "ready");
    assert.deepEqual([result.priorityProceedsKrw,result.generalProceedsKrw,result.minimumExecutionTargetKrw],[200000,153500,280000]);
    const buy = result.rows.find(row => row.allocationKey === "buy");
    assert.deepEqual([buy.priorityBuyKrw,buy.allocationKrw,result.residualCashKrw],[200000,280000,20000]);
    assert.equal(result.minimumExecutionSatisfied,true);
    assertConservation(result);
  });

  it("preserves unset targets, sale exclusions and zero-cash dilution semantics", () => {
    const unset = calculate([row("unset",100,null,null),row("keep",100,null,10000)],{cashAmountKrw:0});
    assert.deepEqual([unset.rows.find(r => r.allocationKey === "unset").trimReason,unset.totalAllocatedKrw],["target_unset",0]);
    const diluted = calculate([row("a",700,800,5000),row("b",300,300,5000)],{cashAmountKrw:400});
    assert.equal(diluted.totalTrimProceedsKrw,0);
    const excluded = calculate([row("a",700,800,0),row("b",300,300,10000)],{cashAmountKrw:0,excludedSellKeys:["a"]});
    assert.equal(excluded.totalTrimProceedsKrw,0);
  });

  it("holds an A exit when the only gap is locked or the same instrument in another account", () => {
    for (const receiver of [{buyable:false},{instrumentKey:"same"}]) {
      const result = calculate([row("exit",400,500,0,{instrumentKey:"same"}),row("other",600,600,10000,receiver)],{cashAmountKrw:0});
      assert.equal(result.status,"ready");
      assert.equal(result.rows[0].requestedTrimKrw,400);
      assert.equal(result.totalTrimProceedsKrw,0);
      assert.equal(result.totalAllocatedKrw,0);
      assertConservation(result);
    }
  });

  it("keeps gold eligible while exempting it from the MA120 reduction", () => {
    const result = calculateExplainableAdditionalContribution({
      cashAmountKrw: 400_000,
      minimumExecutionRatioPct: 85,
      trimDriftThresholdPct: 100,
      rows: [
        row("broad", 250_000, 250_000, 2_500, { maAssetClass: "broad_index", ma120Evidence: { status: "below_ma", distanceFromMaPct: -4 } }),
        row("gold", 250_000, 250_000, 2_500, { assetType: "commodity", maAssetClass: "defensive_gold", ma120Evidence: { status: "below_ma", distanceFromMaPct: -8 } }),
        row("thematic", 250_000, 250_000, 2_500, { maAssetClass: "thematic", ma120Evidence: { status: "below_ma", distanceFromMaPct: -5 } }),
        row("other", 250_000, 250_000, 2_500),
      ],
    });

    assert.equal(result.status, "ready");
    const byKey = new Map(result.rows.map((item) => [item.allocationKey, item]));
    assert.equal(byKey.get("broad").maEffectiveMultiplier, 0.8);
    assert.equal(byKey.get("thematic").maEffectiveMultiplier, 0.5);
    assert.equal(byKey.get("gold").maEffectiveMultiplier, 1);
    assert.equal(byKey.get("gold").maAdjustmentReason, "asset_class_exempt");
    assert.ok(byKey.get("gold").allocationKrw > 0);
  });

  it("keeps strategic and MA-adjusted allocations separately explainable", () => {
    const result = calculateExplainableAdditionalContribution({
      cashAmountKrw: 200_000,
      minimumExecutionRatioPct: 85,
      trimDriftThresholdPct: 100,
      rows: [
        row("a", 400_000, 400_000, 5_000, { maAssetClass: "thematic", ma120Evidence: { status: "below_ma", distanceFromMaPct: -5 } }),
        row("b", 600_000, 600_000, 5_000),
      ],
    });

    assert.equal(result.status, "ready");
    const adjusted = result.rows.find((item) => item.allocationKey === "a");
    assert.equal(adjusted.effectiveTargetWeightBps, 5_000);
    assert.equal(adjusted.effectiveTargetValueKrw, 600_000);
    assert.equal(adjusted.baseNeedKrw, 200_000);
    assert.equal(adjusted.strategicAllocationKrw, 200_000);
    assert.equal(adjusted.rawAllocationKrw, 100_000);
    assert.equal(adjusted.allocationKrw, 170_000);
    assert.equal(result.totalAllocatedKrw + result.residualCashKrw, result.totalAvailableFundsKrw);
  });

  it("allocates integer KRW deterministically", () => {
    const result = calculateExplainableAdditionalContribution({
      excludedSellKeys: ['c'], cashAmountKrw: 1_001,
      minimumExecutionRatioPct: 85,
      trimDriftThresholdPct: 100,
      rows: [row("b", 0, 0, 4_000), row("a", 0, 0, 4_000), row("c", 1_000, null, 2_000)],
    });
    assert.equal(result.status, "ready");
    assert.deepEqual(result.rows.map((item) => [item.allocationKey, item.allocationKrw]), [["a", 501], ["b", 500], ["c", 0]]);
  });

  it("blocks an incomplete target vector", () => {
    const result = calculateExplainableAdditionalContribution({
      cashAmountKrw: 100_000,
      minimumExecutionRatioPct: 85,
      trimDriftThresholdPct: 12,
      rows: [row("a", 1_000_000, 1_000_000, 9_999)],
    });
    assert.equal(result.status, "blocked");
    assert.ok(result.blockers.includes("target_policy_incomplete"));
  });

  it("uses the exact deficits for largest-remainder priority and preserves input order independence", () => {
    const rows = [row("a", 48.9, null, 2_500), row("b", 48.8, null, 2_500), row("c", 101.3, null, 5_000)];
    const forward = calculate(rows, { cashAmountKrw: 1 });
    const reverse = calculate([...rows].reverse(), { cashAmountKrw: 1 });
    assert.equal(forward.status, "ready");
    assert.equal(reverse.status, "ready");
    const allocations = (result) => result.rows.map((item) => [item.allocationKey, item.allocationKrw, item.strategicAllocationKrw]);
    assert.deepEqual(allocations(forward), [["a", 0, 0], ["b", 1, 1], ["c", 0, 0]]);
    assert.deepEqual(allocations(reverse), allocations(forward));
    assertConservation(forward);
  });

  it("retains cash when an extra won would exceed an effective target deficit", () => {
    const result = calculate([
      row("a", 50.2, null, 5_000),
      row("b", 25.9, null, 2_500),
      row("c", 23.9, null, 2_500),
    ], { cashAmountKrw: 5 });
    assert.equal(result.status, "ready");
    assert.equal(result.totalAllocatedKrw, 4);
    assert.equal(result.residualCashKrw, 1);
    assertConservation(result);
  });

  it("floors zero-target exits without selling more than the holding", () => {
    for (const currentValueKrw of [100, 100.4, 100.6, 0.4, 0.6]) {
      const result = calculate([
        row("exit", currentValueKrw, currentValueKrw / 2, 0),
        row("keep", 100, 100, 10_000),
      ], { cashAmountKrw: 1 });
      assert.equal(result.status, "ready");
      const exit = result.rows.find((item) => item.allocationKey === "exit");
      assert.equal(exit.trimAmountKrw, Math.floor(currentValueKrw));
      assert.equal(exit.trimReason, "eligible_zero_target_exit");
      assert.ok(exit.postTradeValueKrw >= 0 && exit.postTradeValueKrw < 1);
      assert.equal(exit.allocationKrw, 0);
      assertConservation(result);
    }
  });

  it("exits explicit zero targets regardless of cost or loss", () => {
    for (const cost of [200, null, 0]) {
      const result = calculate([row("exit", 100, cost, 0), row("keep", 100, 100, 10_000)]);
      assert.equal(result.status, "ready");
      const exit = result.rows.find((item) => item.allocationKey === "exit");
      assert.equal(exit.trimAmountKrw, 100);
      assert.equal(exit.saleBucket, "A");
      assertConservation(result);
    }
  });

  it("treats zero cost as unavailable and allows a genuine break-even trim", () => {
    for (const [cost, expectedReason, expectedTrim] of [[0, "eligible_overweight", 70_000], [null, "eligible_overweight", 70_000], [700_000, "eligible_overweight", 70_000]]) {
      const result = calculate([row("a", 700_000, cost, 5_000), row("b", 300_000, 300_000, 5_000)]);
      assert.equal(result.status, "ready");
      assert.equal(result.rows[0].trimReason, expectedReason);
      assert.equal(result.rows[0].trimAmountKrw, expectedTrim);
    }
  });

  it("lands within one won above 105 percent without rounding a sale upward", () => {
    const result = calculate([row("a", 700_000.75, 500_000, 5_000), row("b", 300_000.25, 300_000, 5_000)]);
    assert.equal(result.status, "ready");
    const trimmed = result.rows[0];
    const landing = (result.currentPortfolioTotalKrw + result.cashAmountKrw) * 0.5 * 1.05;
    assert.equal(trimmed.trimAmountKrw, 70_000);
    assert.ok(trimmed.postTrimValueKrw >= landing);
    assert.ok(trimmed.postTrimValueKrw - landing < 1);
    assertConservation(result);
  });

  it("includes the 12 percent relative drift boundary despite floating-point representation", () => {
    const boundary = calculate([row("a", 22.4, 20, 2_000), row("b", 77.6, 77.6, 8_000)], { cashAmountKrw: 0 });
    const below = calculate([row("a", 22.399999, 20, 2_000), row("b", 77.600001, 77, 8_000)], { cashAmountKrw: 0 });
    assert.equal(boundary.status, "ready");
    assert.equal(below.status, "ready");
    assert.equal(boundary.rows[0].trimAmountKrw, 1);
    assert.equal(below.rows[0].trimAmountKrw, 0);
    assert.equal(below.rows[0].trimReason, "not_overweight");
    assertConservation(boundary);
  });

  it("does not suppress a buy when a potential trim has zero executable KRW", () => {
    const result = calculate([row("a", 1, 1, 5_000), row("b", 1, 1, 5_000)], { cashAmountKrw: 3, trimDriftThresholdPct: 0 });
    assert.equal(result.status, "ready");
    assert.ok(result.rows.every((item) => !item.trimTriggered));
    assert.equal(result.totalAllocatedKrw, 2);
    assert.equal(result.residualCashKrw, 1);
    assertConservation(result);
  });

  it("uses each MA class ratio at and below the three-percent boundary", () => {
    for (const [assetClass, ratio] of [["broad_index", 0.8], ["dividend_quality", 0.8], ["large_growth", 0.7], ["thematic", 0.5], ["other", 0.8]]) {
      for (const distance of [-3, -8]) {
        const result = calculate([row("a", 100, 100, 10_000, { maAssetClass: assetClass, ma120Evidence: { status: "below_ma", distanceFromMaPct: distance } })], { cashAmountKrw: 100 });
        assert.equal(result.status, "ready");
        assert.equal(result.rows[0].maEffectiveMultiplier, ratio);
        assert.equal(result.rows[0].maAdjustmentReason, "below_ma120_full_adjustment");
        assertConservation(result);
      }
    }
  });

  it("interpolates continuously in the MA120 buffer", () => {
    for (const distance of [-0.0003, -1.5, -2.9997]) {
      const result = calculate([row("a", 100, 100, 10_000, { maAssetClass: "thematic", ma120Evidence: { status: "below_ma", distanceFromMaPct: distance } })], { cashAmountKrw: 100 });
      assert.equal(result.status, "ready");
      assert.ok(Math.abs(result.rows[0].maEffectiveMultiplier - (1 + distance / 3 * 0.5)) < 1e-12);
      assert.equal(result.rows[0].maAdjustmentReason, "below_ma120_buffer");
    }
  });

  it("rounds a half-won MA adjustment using the decimal class multiplier", () => {
    const result = calculate([row("a", 100, 100, 10_000, {
      maAssetClass: "large_growth", ma120Evidence: { status: "below_ma", distanceFromMaPct: -5 },
    })], { cashAmountKrw: 45 });
    assert.equal(result.rows[0].rawAllocationKrw, 32);
  });

  it("exempts gold and bonds and respects the holding rule switch", () => {
    for (const overrides of [{ maAssetClass: "defensive_gold" }, { maAssetClass: "bond" }, { assetType: "pension" }, { maRuleEnabled: false }]) {
      const result = calculate([row("a", 100, 100, 10_000, { maAssetClass: "thematic", ma120Evidence: { status: "below_ma", distanceFromMaPct: -8 }, ...overrides })], { cashAmountKrw: 100 });
      assert.equal(result.status, "ready");
      assert.equal(result.rows[0].maEffectiveMultiplier, 1);
      assert.equal(result.totalAllocatedKrw, 100);
      assert.equal(result.rows[0].maAdjustmentReason, overrides.maRuleEnabled === false ? "asset_rule_disabled" : "asset_class_exempt");
    }
  });

  it("does not invent a reduction from missing, invalid, or contradictory MA evidence", () => {
    for (const evidence of [
      { status: "above_ma", distanceFromMaPct: 1 }, { status: "at_ma", distanceFromMaPct: 0 },
      { status: "unavailable", distanceFromMaPct: null }, { status: "insufficient_history", distanceFromMaPct: -5 },
      { status: "invalid_history", distanceFromMaPct: -5 }, { status: "below_ma", distanceFromMaPct: null },
      { status: "below_ma", distanceFromMaPct: NaN }, { status: "below_ma", distanceFromMaPct: -Infinity },
      { status: "below_ma", distanceFromMaPct: 1 },
    ]) {
      const result = calculate([row("a", 100, 100, 10_000, { maAssetClass: "thematic", ma120Evidence: evidence })], { cashAmountKrw: 100 });
      assert.equal(result.status, "ready");
      assert.equal(result.rows[0].maEffectiveMultiplier, 1);
      assert.equal(result.totalAllocatedKrw, 100);
    }
  });

  it("falls back to other for unknown classes without using prototype properties", () => {
    for (const assetClass of [null, "unknown", "constructor", "__proto__"]) {
      const result = calculate([row("a", 100, 100, 10_000, { maAssetClass: assetClass, ma120Evidence: { status: "below_ma", distanceFromMaPct: -3 } })], { cashAmountKrw: 100 });
      assert.equal(result.status, "ready");
      assert.equal(result.rows[0].maEffectiveMultiplier, 0.8);
    }
  });

  it("restores the ordinary minimum when all eligible holdings are below their MA", () => {
    const rows = [row("a", 100, 100, 10_000, { maAssetClass: "thematic", ma120Evidence: { status: "below_ma", distanceFromMaPct: -3 } })];
    const result = calculate(rows, { cashAmountKrw: 100 });
    assert.equal(result.status, "ready");
    assert.equal(result.minimumExecutionTargetKrw, 85);
    assert.equal(result.minimumExecutionSatisfied, true);
    assert.equal(result.totalAllocatedKrw, 85);
    assert.equal(result.residualCashKrw, 15);
    assert.equal(result.rows[0].strategicAllocationKrw, 100);
    const noMinimum = calculate(rows, { cashAmountKrw: 100, minimumExecutionRatioPct: 0 });
    assert.equal(noMinimum.minimumExecutionTargetKrw, 0);
    assert.equal(noMinimum.minimumExecutionSatisfied, true);
  });

  it("uses the next whole won for a fractional minimum execution reference", () => {
    const result = calculate([row("a", 100, 100, 10_000)], { cashAmountKrw: 1 });
    assert.equal(result.status, "ready");
    assert.equal(result.minimumExecutionTargetKrw, 1);
    assert.equal(result.minimumExecutionSatisfied, true);
    for (const [cashAmountKrw, minimumExecutionRatioPct, target] of [[100, 7, 7], [101, 7, 8], [100, 7.5, 8], [100, 1e-7, 1], [100, 100, 100]]) {
      const reference = calculate([row("a", 100, 100, 10_000)], { cashAmountKrw, minimumExecutionRatioPct });
      assert.equal(reference.status, "ready");
      assert.equal(reference.minimumExecutionTargetKrw, target);
    }
  });

  it("blocks invalid and unsafe monetary inputs and aggregate overflow", () => {
    for (const value of [NaN, Infinity, -1, Number.MAX_SAFE_INTEGER + 1]) {
      const result = calculate([row("a", value, 100, 10_000)]);
      assert.equal(result.status, "blocked");
      assert.ok(result.blockers.includes("invalid_current_value"));
      const cost = calculate([row("a", 100, value, 10_000)]);
      assert.equal(cost.status, "blocked");
      assert.ok(cost.blockers.includes("invalid_cost_basis"));
    }
    for (const value of [NaN, -1, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      const result = calculate([row("a", 100, 100, 10_000)], { cashAmountKrw: value });
      assert.equal(result.status, "blocked");
      assert.ok(result.blockers.includes("invalid_cash_amount"));
    }
    const overflow = calculate([row("a", Number.MAX_SAFE_INTEGER, 100, 10_000)], { cashAmountKrw: 1 });
    assert.equal(overflow.status, "blocked");
    assert.ok(overflow.blockers.includes("allocation_invariant_failed"));
    const aggregate = calculate([row("a", Number.MAX_SAFE_INTEGER / 2 + 100, 100, 5_000), row("b", Number.MAX_SAFE_INTEGER / 2 + 100, 100, 5_000)], { cashAmountKrw: 1 });
    assert.equal(aggregate.status, "blocked");
    assert.ok(aggregate.blockers.includes("allocation_invariant_failed"));
  });

  it("preserves cash and holdings for a large safe portfolio", () => {
    const result = calculate([row("a", 700_000_000_000, 500_000_000_000, 5_000), row("b", 300_000_000_000, 300_000_000_000, 5_000)], { cashAmountKrw: 200_000_000_000 });
    assert.equal(result.status, "ready");
    assert.equal(result.totalTrimProceedsKrw, 70_000_000_000);
    assertConservation(result);
  });

  it("accepts fractional valuations at portfolio scale while keeping every cash won exact", () => {
    let seed = 7;
    const next = () => {
      seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
      return seed / 2 ** 32;
    };
    for (let index = 0; index < 200; index += 1) {
      const rows = Array.from({ length: 10 }, (_, holding) => row(String(holding), next() * 2e9, null, 1_000));
      const result = calculate(rows, { cashAmountKrw: 10_000_000 });
      assert.equal(result.status, "ready", `portfolio ${index}`);
      assert.equal(result.totalAllocatedKrw + result.residualCashKrw, 10_000_000 + result.priorityProceedsKrw);
      assert.ok(result.rows.every((item) => item.allocationKrw <= item.baseNeedKrw && Number.isSafeInteger(item.allocationKrw)));
      const difference = Math.abs(result.rows.reduce((total, item) => total + item.postTradeValueKrw, 0) + result.residualCashKrw - result.postContributionTotalKrw);
      assert.ok(difference < 0.001, `portfolio ${index}: ${difference}`);
    }
  });

  it("blocks duplicate keys, unavailable buy targets, invalid parameters, and empty valuations", () => {
    const cases = [
      [calculate([row("a", 100, 100, 5_000), row("a", 100, 100, 5_000)]), "duplicate_allocation_key"],
      [calculate([row("a", 100, 100, 10_000, { buyable: false })]), "unallocatable_target_deficit"],
      [calculate([row("a", 100, 100, 10_000)], { trimDriftThresholdPct: -1 }), "invalid_policy_parameter"],
      [calculate([row("a", 100, 100, 10_000)], { minimumExecutionRatioPct: 101 }), "invalid_policy_parameter"],
      [calculate([row("a", 0, 0, 10_000)]), "empty_valuation_universe"],
      [calculate([]), "empty_valuation_universe"],
      [calculate([row("a", 100, 100, 10_001)]), "invalid_target_weight"],
    ];
    for (const [result, blocker] of cases) {
      assert.equal(result.status, "blocked");
      assert.ok(result.blockers.includes(blocker));
    }
  });
});

function calculate(rows, overrides = {}) {
  return calculateExplainableAdditionalContribution({ rows, cashAmountKrw: 200_000, minimumExecutionRatioPct: 85, trimDriftThresholdPct: 12, ...overrides });
}

function assertConservation(result) {
  assert.equal(result.totalAllocatedKrw + result.residualCashKrw, result.totalAvailableFundsKrw);
  assert.equal(result.cashAmountKrw + result.priorityProceedsKrw, result.totalAvailableFundsKrw);
  assert.equal(result.generalProceedsKrw + result.postContributionTotalKrw, result.currentPortfolioTotalKrw + result.cashAmountKrw);
  assert.ok(Math.abs(result.rows.reduce((total, item) => total + item.postTradeValueKrw, 0) + result.residualCashKrw - result.postContributionTotalKrw) < 1e-6);
  for (const item of result.rows) {
    assert.ok(Number.isSafeInteger(item.allocationKrw) && item.allocationKrw >= 0);
    assert.ok(Number.isSafeInteger(item.trimAmountKrw) && item.trimAmountKrw >= 0);
    assert.ok(item.trimAmountKrw <= item.currentValueKrw);
    assert.ok(item.allocationKrw <= item.baseNeedKrw);
    assert.ok(item.strategicAllocationKrw <= item.strategicNeedKrw);
    assert.ok(item.trimAmountKrw === 0 || item.allocationKrw === 0);
  }
}

function row(allocationKey, currentValueKrw, costBasisKrw, targetWeightBps, overrides = {}) {
  return Object.freeze({
    allocationKey,
    assetType: "etf",
    buyable: true,
    costBasisKrw,
    currentValueKrw,
    ma120Evidence: Object.freeze({ status: "above_ma", distanceFromMaPct: 5 }),
    maAssetClass: "other",
    maRuleEnabled: true,
    metadata: Object.freeze({ allocationKey }),
    targetWeightBps,
    ...overrides,
  });
}
