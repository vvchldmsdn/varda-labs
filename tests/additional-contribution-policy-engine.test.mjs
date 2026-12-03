import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { calculateExplainableAdditionalContribution } from "../src/lib/additional-contribution-policy-engine.ts";

describe("explainable additional contribution policy", () => {
  function example(values, cash, { targets = [0, 2000, 5000, 3000], distances = [0, 0, -3, 0], ...extra } = {}) {
    const rows = values.map((value, index) => row(["X", "Y", "P", "Q"][index], value * 10_000, null, targets[index], {
      ma120Evidence: {status: distances[index] < 0 ? "below_ma" : "above_ma", distanceFromMaPct: distances[index]},
    }));
    const result = calculate(rows, {cashAmountKrw: cash * 10_000, minimumExecutionRatioPct: 80, ...extra});
    assert.equal(result.status, "ready");
    assertConservation(result);
    return result;
  }

  function amounts(result, field) {
    return Object.fromEntries(result.rows.map(row => [row.allocationKey, row[field]]));
  }

  it("A: applies signals once to the pooled budget and tops up to net sales plus the new-money floor", () => {
    const plan = example([100, 260, 430, 210], 100);
    assert.equal(plan.postContributionTotalKrw, 11_000_000);
    assert.deepEqual(amounts(plan, "trimAmountKrw"), {X:1_000_000, Y:290_000, P:0, Q:0});
    assert.deepEqual([plan.netSaleProceedsKrw, plan.buyBudgetKrw, plan.minimumExecutionTargetKrw], [1_290_000, 2_290_000, 2_090_000]);
    assert.deepEqual(amounts(plan, "strategicAllocationKrw"), {X:0, Y:0, P:1_145_000, Q:1_145_000});
    assert.deepEqual(amounts(plan, "allocationKrw"), {X:0, Y:0, P:916_000, Q:1_174_000});
    assert.equal(plan.residualCashKrw, 200_000);
    const next = example([0, 231, 521.6, 327.4], 0);
    assert.deepEqual([next.totalTrimProceedsKrw, next.totalAllocatedKrw, next.residualCashKrw], [0, 0, 0]);
  });

  it("B: zero new money rebalances once using the proceeds of exits and ordinary sales", () => {
    const plan = example([100, 260, 430, 210], 0);
    assert.deepEqual([plan.postContributionTotalKrw, plan.netSaleProceedsKrw, plan.buyBudgetKrw, plan.minimumExecutionTargetKrw], [10_000_000,1_500_000,1_500_000,1_500_000]);
    assert.deepEqual(amounts(plan, "postTradeValueKrw"), {X:0, Y:2100000, P:4900000, Q:3000000});
    assert.deepEqual(amounts(plan, "allocationKrw"), {X:0, Y:0, P:600000, Q:900000});
    assert.equal(plan.residualCashKrw, 0);
  });

  it("C: includes liquidation proceeds once in the pooled budget and in the minimum principal", () => {
    for (const [exit, value, min, p, q] of [[0, 500, 800000, 400000, 500000], [100, 450, 1800000, 800000, 1000000]]) {
      const plan = example([exit, 0, value, value], 100, {targets:[0,0,5000,5000]});
      assert.equal(plan.postContributionTotalKrw, 11_000_000);
      assert.equal(plan.minimumExecutionTargetKrw, min);
      assert.deepEqual(amounts(plan, "allocationKrw"), {X:0, Y:0, P:p, Q:q});
    }
  });

  it("D: does not trim allocations which already exceed the minimum after one signal pass", () => {
    const plan = example([0, 0, 500, 500], 100, {targets:[0,0,5000,5000], distances:[0,0,-0.75,-0.75]});
    assert.deepEqual([plan.minimumExecutionTargetKrw, plan.totalTrimProceedsKrw, plan.residualCashKrw], [800000,0,50000]);
    assert.deepEqual(amounts(plan, "allocationKrw"), {X:0, Y:0, P:475000, Q:475000});
  });

  it("E: the full input budget prevents a spurious sale and equal preferences share the top-up", () => {
    const plan = example([100,245,445,210],100,{distances:[0,0,-3,-3]});
    assert.deepEqual([plan.postContributionTotalKrw, plan.buyBudgetKrw, plan.minimumExecutionTargetKrw, plan.residualCashKrw], [11000000,2000000,1800000,200000]);
    assert.deepEqual(amounts(plan, "trimAmountKrw"), {X:1000000,Y:0,P:0,Q:0});
    assert.deepEqual(amounts(plan, "allocationKrw"), {X:0,Y:0,P:840000,Q:960000});
  });

  it("keeps the gain/loss sign informational for exits and partial sales", () => {
    for (const [cost, sign] of [[null, "loss"], [null, undefined], [950000, "gain"], [700000, "flat"]]) {
      const result = calculate([row("a",900000,cost,5000),row("b",100000,null,5000)], {
        cashAmountKrw:0, pnlSigns:sign ? {a:sign} : undefined,
      });
      assert.equal(result.rows[0].trimAmountKrw,375000);
      assert.equal(result.rows[0].costBasisKrw,cost);
      assert.equal(result.rows[1].allocationKrw,375000);
      assertConservation(result);
    }
  });

  it("ignores unset targets, preserves sell exclusions, and honors explicit liquidation without buyers", () => {
    const result = calculate([row("unset",125,null,null), row("locked",200,null,0), row("exit",100,null,0),
      row("held",100,null,10000,{buyHold:true})], {cashAmountKrw:0,excludedSellKeys:["locked"]});
    assert.deepEqual(amounts(result,"trimAmountKrw"),{unset:0,locked:0,exit:100,held:0});
    assert.equal(result.netSaleProceedsKrw,100);
    assert.equal(result.residualCashKrw,100);
    assert.equal(result.totalAllocatedKrw,0);
    const allZero = calculate([row("exit",100,null,0,{buyHold:true})],{cashAmountKrw:0});
    assert.equal(allZero.status,"ready");
    assert.equal(allZero.rows[0].postTradeValueKrw,0);
    assert.equal(allZero.rows[0].postTradeWeightPct,null);
    assert.equal(allZero.residualCashKrw,100);
    assertConservation(allZero);
  });

  it("holds ordinary sales if every proposed purchase is held, prohibited or the same instrument", () => {
    const rows = [row("over",900,null,5000,{instrumentKey:"same"}),row("locked",50,null,3000,{buyHold:true}),
      row("other",50,null,2000,{buyable:false})];
    const plan = calculate(rows,{cashAmountKrw:100});
    assert.equal(plan.totalTrimProceedsKrw,0);
    assert.equal(plan.totalAllocatedKrw,0);
    assert.equal(plan.minimumExecutionTargetKrw,85);
    assert.equal(plan.minimumExecutionSatisfied,false);
    assertConservation(plan);
    const same = calculate([row("exit",100,null,0,{instrumentKey:"foo"}),row("other",100,null,10000,{instrumentKey:"foo"})],{cashAmountKrw:0});
    assert.equal(same.totalTrimProceedsKrw,100);
    assert.equal(same.totalAllocatedKrw,0);
  });

  it("replays rounded quantities and adds net sales to the budget exactly once", () => {
    const rows = [row("exit",1000,null,0),row("buy",1000,null,10000)];
    const replay = calculate(rows,{cashAmountKrw:100,
      saleCapsKrw:{exit:800}, saleNetKrw:{exit:780}});
    assert.deepEqual([replay.totalTrimProceedsKrw,replay.netSaleProceedsKrw,replay.buyBudgetKrw,replay.totalAllocatedKrw],[800,780,880,880]);
    assertConservation(replay);
  });

  it("uses the product FX exposure for pooled brokerage proceeds and keeps explicit native funding distinct", () => {
    const fx = { fundingBasis:"KRW", fx:{status:"ready", source:"test", asOf:"2026-01-01T00:00:00Z", value:{multiplier:0.55,observationCount:252}} };
    const buyer = row("buy",0,null,10000,{fxExposureType:"US_LISTED",settlementCurrency:"USD",fundingGroup:"broker-a/USD"});
    for (const sellerGroup of ["broker-a/USD", "broker-a/KRW"]) {
      const result = calculate([row("exit",100000,null,0,{fundingGroup:sellerGroup}), buyer],
        {cashAmountKrw:0, modifiers:fx});
      const buy = result.rows.find(item => item.allocationKey === "buy");
      assert.equal(buy.modifierBreakdown.multipliers.fx.value,0.55);
      assert.equal(buy.modifierBreakdown.penalizedAllocationKrw,55000);
      assert.equal(buy.modifierBreakdown.topupAllocationKrw,45000);
      assert.equal(result.minimumExecutionTargetKrw,100000);
      assert.equal(result.totalAllocatedKrw,100000);
    }
    const domestic = calculate([{...buyer,settlementCurrency:"KRW",fundingGroup:"broker-a/KRW",fxExposureType:"KR_UNHEDGED_GLOBAL"}],
      {cashAmountKrw:100000,minimumExecutionRatioPct:0,modifiers:fx,newFundingByGroup:{"broker-a/KRW":100000}});
    assert.equal(domestic.totalAllocatedKrw,100000);
    assert.equal(domestic.rows[0].modifierBreakdown.multipliers.fx.status,"not_applicable");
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

  it("keeps planning headroom when won rounding leaves fractional opening valuations", () => {
    const rows = [1100,1500,2100,2301,2999].map((bps,index) =>
      row(String(index), bps + bps / 20000, null, bps));
    const plan = calculate(rows, {cashAmountKrw:12345});
    assert.equal(plan.buyBudgetKrw,12345);
    assert.equal(plan.planTotalKrw, plan.currentPortfolioTotalKrw + 12345);
    assert.equal(plan.totalAllocatedKrw,12342);
    for (const position of plan.rows) {
      assert.equal(position.allocationKrw, Math.floor(plan.planTotalKrw * position.targetWeightBps / 10000 - position.currentValueKrw));
    }
    assertConservation(plan);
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
    assert.equal(result.buyBudgetKrw, 5);
    assert.equal(result.planTotalKrw, 105);
    assert.equal(result.totalAllocatedKrw, 4);
    assert.equal(result.residualCashKrw, 1);
    assert.deepEqual(amounts(result, "allocationKrw"), {a:2, b:0, c:2});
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

  it("uses a strict 12 percent relative drift test with decimal precision", () => {
    const boundary = calculate([row("a", 22.4, 20, 2_000), row("b", 77.6, 77.6, 8_000)], { cashAmountKrw: 0 });
    const below = calculate([row("a", 22.399999, 20, 2_000), row("b", 77.600001, 77, 8_000)], { cashAmountKrw: 0 });
    assert.equal(boundary.status, "ready");
    assert.equal(below.status, "ready");
    assert.equal(boundary.rows[0].trimAmountKrw, 0);
    const above = calculate([row("a", 22.400001, 20, 2000), row("b", 77.599999, 77, 8000)], {cashAmountKrw: 0});
    assert.equal(above.rows[0].trimAmountKrw, 1);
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
    })], { cashAmountKrw: 45, minimumExecutionRatioPct: 0 });
    assert.equal(result.rows[0].rawAllocationKrw, 32);
    assert.equal(result.rows[0].allocationKrw, 32);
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
      [calculate([row("a", 100, 100, 10_000)], { trimDriftThresholdPct: -1 }), "invalid_policy_parameter"],
      [calculate([row("a", 100, 100, 10_000)], { minimumExecutionRatioPct: 101 }), "invalid_policy_parameter"],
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
  assert.equal(result.postContributionTotalKrw, result.currentPortfolioTotalKrw + result.cashAmountKrw);
  const saleCosts = result.totalTrimProceedsKrw - result.netSaleProceedsKrw;
  const holdings = result.rows.reduce((total,item) => total + item.postTradeValueKrw, 0);
  assert.ok(Math.abs(holdings + result.residualCashKrw + saleCosts - result.currentPortfolioTotalKrw - result.cashAmountKrw) < 1e-6);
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
