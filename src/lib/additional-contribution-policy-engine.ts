import { parseSaleExclusionKeys } from './additional-contribution-sale-exclusions.ts';
import { Decimal } from './money.ts';
import { unavailableContributionModifiers, contributionModifierOrder, resolveContributionMultipliers, roundedContributionPenalty, type ContributionEvidence, type ContributionFxExposure, type ContributionModifiers } from './additional-contribution-modifiers.ts';

export const ADDITIONAL_CONTRIBUTION_REBALANCE_POLICY = Object.freeze({
  version: "gyeol_fin_explainable_rebalance_base_v7",
  targetWeightTotalBps: 10_000,
  trimLandingTargetMultiplier: 1.05,
  trimDriftThresholdPct: 12,
  trimRequiresNonnegativeUnrealizedReturn: false,
  trimRounding: "floor_krw_with_sub_krw_holding_remainder",
  allocation: "post_trim_target_deficit_proportional_then_ma_buy_amount",
  rounding: "integer_krw_largest_remainder_then_allocation_key_with_deficit_cap",
  minimumExecution: "recycled_proceeds_plus_configured_ratio_of_new_cash",
  unavailableMaEvidence: "do_not_reduce_buy_amount",
  ma120BufferPct: 3,
  ma120ClassMultipliers: Object.freeze({
    broad_index: 0.8,
    dividend_quality: 0.8,
    large_growth: 0.7,
    thematic: 0.5,
    defensive_gold: 1,
    bond: 1,
    other: 0.8,
  }),
  unsupportedDynamicModifiers: Object.freeze([
    "fx_entry_timing",
    "risk_contribution",
    "market_regime",
    "news_event",
    "performance_watch",
  ]),
  orders: "calculation_only",
} as const);
export const ADDITIONAL_CONTRIBUTION_MODIFIER_POLICY = Object.freeze({
  ...ADDITIONAL_CONTRIBUTION_REBALANCE_POLICY,
  version: 'gyeol_fin_explainable_rebalance_v7',
  minimumExecution: 'recycled_proceeds_plus_configured_ratio_of_new_cash',
  unsupportedDynamicModifiers: Object.freeze(["market_regime", "news_event", "performance_watch"]),
  missingModifierEvidence: 'unapplied_with_explicit_status',
  groupExecution: 'unavailable_without_verified_member_execution_policy',
  fxFunding: 'krw_funded_usd_exposure_only',
} as const);

export type AdditionalContributionMa120Status =
  | "above_ma"
  | "at_ma"
  | "below_ma"
  | "insufficient_history"
  | "invalid_history"
  | "unavailable";

export type AdditionalContributionPolicyBlocker =
  | "invalid_sale_exclusions"
  | "invalid_cash_amount"
  | "empty_valuation_universe"
  | "invalid_current_value"
  | "invalid_cost_basis"
  | "invalid_target_weight"
  | "duplicate_allocation_key"
  | "target_policy_incomplete"
  | "unallocatable_target_deficit"
  | "invalid_policy_parameter"
  | "allocation_invariant_failed";

// "nonnegative" is retained for older calculation links that grouped gains and flat positions.
export type ContributionPnlSign = "gain" | "loss" | "flat" | "nonnegative";

export type AdditionalContributionPolicyRow<T> = Readonly<{
  allocationKey: string;
  instrumentKey?: string | null;
  assetType: string | null;
  buyable: boolean;
  costBasisKrw: number | null;
  /** Exact comparisons before conversion to floating-point reporting units. */
  hasExactLoss?: boolean;
  hasExactGain?: boolean;
  currentValueKrw: number;
  ma120Evidence: Readonly<{
    distanceFromMaPct: number | null;
    status: AdditionalContributionMa120Status;
  }>;
  maAssetClass: string | null;
  maRuleEnabled: boolean;
  metadata: T;
  targetWeightBps: number;
  targetExplicit?: boolean;
  trimDriftThresholdPct?: number;
  riskContribution?: ContributionEvidence<number>;
  fxExposureType?: ContributionFxExposure;
}>;

type MaAdjustmentReason =
  | "above_or_at_ma120"
  | "below_ma120_buffer"
  | "below_ma120_full_adjustment"
  | "asset_class_exempt"
  | "asset_rule_disabled"
  | "evidence_unavailable";

type TrimReason =
  | "target_unset"
  | "user_sale_excluded"
  | "eligible_overweight"
  | "eligible_zero_target_exit"
  | "not_overweight"
  | "loss_position"
  | "cost_basis_unavailable"
  | "target_zero_but_loss"
  | "target_zero_cost_basis_unavailable";

type WorkingRow<T> = AdditionalContributionPolicyRow<T> & {
  action: "buy" | "hold" | "trim";
  allocationKrw: number;
  baseNeedKrw: number;
  currentWeightPct: number;
  driftRatioPct: number | null;
  effectiveTargetValueKrw: number;
  effectiveTargetWeightBps: number;
  maAdjustmentReason: MaAdjustmentReason;
  maBaseMultiplier: number;
  maEffectiveMultiplier: number;
  postTradeValueKrw: number;
  postTradeWeightPct: number;
  postTrimValueKrw: number;
  priorityBuyKrw: number;
  buyExcluded: boolean;
  saleBucket: 'A' | 'B' | null;
  requestedTrimKrw: number;
  strategicAllocationKrw: number;
  strategicNeedKrw: number;
  strategicTargetValueKrw: number;
  trimAmountKrw: number;
  trimReason: TrimReason;
  trimTriggered: boolean;
  unrealizedReturnPct: number | null;
};

export function calculateExplainableAdditionalContribution<T>({
  cashAmountKrw,
  excludedSellKeys,
  pnlSigns,
  minimumExecutionRatioPct,
  rows: inputs,
  trimDriftThresholdPct,
  modifiers,
  buyOnly = false,
  saleCapsKrw,
}: {
  cashAmountKrw: number;
  excludedSellKeys?: readonly string[];
  pnlSigns?: Readonly<Record<string, ContributionPnlSign>>;
  buyOnly?: boolean;
  saleCapsKrw?: Readonly<Record<string, number>>;
  minimumExecutionRatioPct: number;
  rows: readonly (Omit<AdditionalContributionPolicyRow<T>, "targetWeightBps"> & {targetWeightBps?: number | null})[];
  trimDriftThresholdPct: number;
  modifiers?: ContributionModifiers;
}) {
  const sourceRows = inputs.map(row => ({
    ...row, targetWeightBps: row.targetWeightBps ?? 0, targetExplicit: row.targetWeightBps != null && row.targetExplicit !== false,
  }));
  const saleSelection = parseSaleExclusionKeys(excludedSellKeys);
  if (!saleSelection.ok || saleSelection.keys.some(key => !sourceRows.some(row => row.allocationKey === key))) return blocked(new Set(["invalid_sale_exclusions"]));
  const excludedSales = new Set(saleSelection.keys);

  if (saleCapsKrw && Object.values(saleCapsKrw).some(cap => !Number.isSafeInteger(cap) || cap < 0)) {
    return blocked(new Set(["invalid_policy_parameter"]));
  }
  function capSale(key: string, requested: number) {
    return saleCapsKrw && Object.hasOwn(saleCapsKrw, key) ? Math.min(requested, saleCapsKrw[key]) : requested;
  }

  const blockers = validateInputs({
    cashAmountKrw,
    minimumExecutionRatioPct,
    rows: sourceRows,
    trimDriftThresholdPct,
  });
  if (blockers.size > 0) return blocked(blockers);

  const currentPortfolioTotalKrw = sum(sourceRows, (row) => row.currentValueKrw);
  if (currentPortfolioTotalKrw <= 0 || !Number.isFinite(currentPortfolioTotalKrw)) {
    return blocked(new Set(["empty_valuation_universe"]));
  }
  if (currentPortfolioTotalKrw > Number.MAX_SAFE_INTEGER - cashAmountKrw) {
    return blocked(new Set(["allocation_invariant_failed"]));
  }
  const driftBasisKrw = currentPortfolioTotalKrw + cashAmountKrw;
  function saleSign(row: typeof sourceRows[number]) {
    const manual = pnlSigns?.[row.allocationKey];
    if (manual) return manual;
    const cost = row.costBasisKrw;
    if (row.hasExactLoss ?? (cost !== null && cost > 0 && row.currentValueKrw < cost)) return "loss";
    if (row.hasExactGain ?? (cost !== null && cost > 0 && row.currentValueKrw > cost)) return "gain";
    return undefined;
  }
  // Converting a holding to cash funds provisional buys without increasing NAV.
  const zeroTargets = sourceRows.filter(row => row.targetExplicit && row.targetWeightBps === 0);
  const exitInstruments = new Set(zeroTargets.map(row => row.instrumentKey ?? row.allocationKey));
  const exitProceeds = buyOnly ? 0 : sum(zeroTargets, row => excludedSales.has(row.allocationKey) || saleSign(row) === "gain"
    ? 0 : capSale(row.allocationKey, Math.floor(row.currentValueKrw)));
  const initialBuys = allocateWithCaps(cashAmountKrw + exitProceeds, sourceRows
    .filter(row => row.buyable && row.targetExplicit && row.targetWeightBps > 0 &&
      !exitInstruments.has(row.instrumentKey ?? row.allocationKey))
    .map(row => ({
      key: row.allocationKey,
      needKrw: Math.max(0, driftBasisKrw * (row.targetWeightBps / 10_000) - row.currentValueKrw),
    })));
  const initialBuyByKey = new Map(initialBuys.map(row => [row.key, row.amountKrw]));
  const rows: WorkingRow<T>[] = sourceRows.map((row) => {
    const currentWeightPct = (row.currentValueKrw / currentPortfolioTotalKrw) * 100;
    const targetWeightPct = row.targetWeightBps / 100;
    const provisionalValue = row.currentValueKrw + (initialBuyByKey.get(row.allocationKey) ?? 0);
    const weightForTrimPct = (provisionalValue / driftBasisKrw) * 100;
    const driftRatioPct = targetWeightPct > 0
      ? ((weightForTrimPct - targetWeightPct) / targetWeightPct) * 100
      : null;
    const unrealizedReturnPct = row.costBasisKrw !== null && row.costBasisKrw > 0
      ? ((row.currentValueKrw - row.costBasisKrw) / row.costBasisKrw) * 100
      : null;
    const pnlSign = saleSign(row);
    const trim = buyOnly || excludedSales.has(row.allocationKey) ? trimResult(0, "user_sale_excluded") : row.targetExplicit === false ? trimResult(0, "target_unset") : resolveTrim({
      currentValueKrw: row.currentValueKrw,
      driftRatioPct,
      postContributionTotalKrw: driftBasisKrw,
      targetWeightBps: row.targetWeightBps,
      trimDriftThresholdPct: ADDITIONAL_CONTRIBUTION_REBALANCE_POLICY.trimDriftThresholdPct,
    });
    // Only a confirmed gain releases a zero-target sale from priority reinvestment.
    const prioritySale = trim.reason === "eligible_zero_target_exit" ? pnlSign !== "gain" : pnlSign === "loss";
    const ma = resolveMaAdjustment(row);
    const trimAmountKrw = capSale(row.allocationKey, trim.amountKrw);
    const postTrimValueKrw = row.currentValueKrw - trimAmountKrw;

    return {
      ...row,
      action: "hold",
      allocationKrw: 0,
      baseNeedKrw: 0,
      currentWeightPct,
      driftRatioPct,
      effectiveTargetValueKrw: 0,
      effectiveTargetWeightBps: row.targetWeightBps,
      maAdjustmentReason: ma.reason,
      maBaseMultiplier: ma.baseMultiplier,
      maEffectiveMultiplier: ma.multiplier,
      postTradeValueKrw: 0,
      postTradeWeightPct: 0,
      postTrimValueKrw,
      priorityBuyKrw: 0,
      buyExcluded: false,
      requestedTrimKrw: trim.amountKrw,
      saleBucket: trim.amountKrw === 0 ? null : prioritySale ? "A" : "B",
      strategicAllocationKrw: 0,
      strategicNeedKrw: 0,
      strategicTargetValueKrw: 0,
      trimAmountKrw,
      trimReason: trim.reason,
      trimTriggered: trimAmountKrw > 0,
      unrealizedReturnPct,
    };
  });

  const excludedInstruments = new Set(rows.filter(row => row.trimAmountKrw > 0 ||
    (row.targetExplicit !== false && row.targetWeightBps === 0)).map(row => row.instrumentKey ?? row.allocationKey));
  for (const row of rows) row.buyExcluded = excludedInstruments.has(row.instrumentKey ?? row.allocationKey);
  const generalProceedsKrw = sum(rows, row => row.saleBucket === "B" ? row.trimAmountKrw : 0);
  const postContributionTotalKrw = driftBasisKrw - generalProceedsKrw;
  for (const row of rows) {
    const target = postContributionTotalKrw * (row.targetWeightBps / 10_000);
    row.strategicTargetValueKrw = row.effectiveTargetValueKrw = target;
    row.strategicNeedKrw = row.baseNeedKrw = Math.max(0, target - row.postTrimValueKrw);
  }
  const candidates = rows.filter(isBuyCandidate);
  const prioritySales = rows.filter(row => row.saleBucket === "A");
  const totalBuyCapacityKrw = sum(candidates, row => Math.floor(row.baseNeedKrw));
  const priorityProceedsKrw = Math.min(totalBuyCapacityKrw, sum(prioritySales, row => row.trimAmountKrw));
  // Fund full exits before partial loss sales if the remaining target gaps are small.
  const exits = prioritySales.filter(row => row.trimReason === "eligible_zero_target_exit");
  const lossTrims = prioritySales.filter(row => row.trimReason === "eligible_overweight");
  const saleAmounts = new Map<string, number>();
  let remainingSaleCapacity = priorityProceedsKrw;
  for (const group of [exits, lossTrims]) {
    const supported = allocateWithCaps(remainingSaleCapacity, group.map(row => ({ key: row.allocationKey, needKrw: row.trimAmountKrw })));
    for (const sale of supported) {
      saleAmounts.set(sale.key, sale.amountKrw);
      remainingSaleCapacity -= sale.amountKrw;
    }
  }
  for (const row of rows) {
    if (row.saleBucket === "A") {
      row.trimAmountKrw = saleAmounts.get(row.allocationKey) ?? 0;
      row.postTrimValueKrw = row.currentValueKrw - row.trimAmountKrw;
      row.trimTriggered = row.trimAmountKrw > 0;
      row.baseNeedKrw = row.strategicNeedKrw = Math.max(0, row.strategicTargetValueKrw - row.postTrimValueKrw);
    }
  }
  const totalTrimProceedsKrw = priorityProceedsKrw + generalProceedsKrw;
  const totalAvailableFundsKrw = cashAmountKrw + priorityProceedsKrw;
  if (!Number.isSafeInteger(totalAvailableFundsKrw)) {
    return blocked(new Set(["allocation_invariant_failed"]));
  }
  const hasGeneralExit = rows.some(row => row.saleBucket === "B" && row.trimReason === "eligible_zero_target_exit" && row.trimAmountKrw > 0);
  for (const row of rows) {
    if (totalAvailableFundsKrw > 0 && !hasGeneralExit && !prioritySales.length && !row.trimTriggered && row.baseNeedKrw > EPSILON_KRW && !row.buyable) {
      blockers.add("unallocatable_target_deficit");
    }
  }
  if (blockers.size > 0) return blocked(blockers);

  const strategicAllocations = allocateWithCaps(
    totalAvailableFundsKrw,
    candidates.map((row) => ({
      needKrw: row.strategicNeedKrw,
      key: row.allocationKey,
    })),
  );
  const strategicByKey = new Map(strategicAllocations.map(row => [row.key, row.amountKrw]));
  const afterMaByKey = new Map<string, number>();
  for (const row of rows) {
    row.strategicAllocationKrw = strategicByKey.get(row.allocationKey) ?? 0;
    const afterMa = Decimal.from(row.strategicAllocationKrw).mul(row.maEffectiveMultiplier);
    afterMaByKey.set(row.allocationKey, Number(afterMa.minor('KRW', 'nearest')));
  }
  const totalBaseNeedKrw = sum(candidates, row => row.baseNeedKrw);
  const minimumExecutionTargetKrw = priorityProceedsKrw + minimumExecutionKrw(cashAmountKrw, minimumExecutionRatioPct);
  const modifierRows = applyModifiers(rows, afterMaByKey, totalAvailableFundsKrw, minimumExecutionTargetKrw, modifiers);
  for (const row of rows) {
    row.allocationKrw = modifierRows.allocations.get(row.allocationKey) ?? 0;
    row.action = row.trimAmountKrw > 0 ? "trim" : row.allocationKrw > 0 ? "buy" : "hold";
    row.postTradeValueKrw = row.postTrimValueKrw + row.allocationKrw;
  }
  const holdingsAfterPlan = sum(rows, row => row.postTradeValueKrw);
  // Attribute recycled funds for the receipt only after the pooled allocation.
  const attribution = allocateWithCaps(priorityProceedsKrw, rows.map(row => ({
    key: row.allocationKey,
    needKrw: row.allocationKrw,
  })));
  for (const [index, row] of rows.entries()) {
    row.priorityBuyKrw = attribution[index].amountKrw;
    row.postTradeWeightPct = holdingsAfterPlan > 0 ? (row.postTradeValueKrw / holdingsAfterPlan) * 100 : 0;
  }
  const totalAllocatedKrw = sum(rows, (row) => row.allocationKrw);
  const residualCashKrw = totalAvailableFundsKrw - totalAllocatedKrw;
  if (!invariantsHold({
    currentPortfolioTotalKrw,
    postContributionTotalKrw,
    residualCashKrw,
    rows,
    totalAllocatedKrw,
    totalAvailableFundsKrw,
    totalTrimProceedsKrw,
  })) {
    return blocked(new Set(["allocation_invariant_failed"]));
  }

  return Object.freeze({
    status: "ready" as const,
    policy: modifiers ? ADDITIONAL_CONTRIBUTION_MODIFIER_POLICY : ADDITIONAL_CONTRIBUTION_REBALANCE_POLICY,
    modifierEvidence: modifiers ?? null,
    minimumExecutionEvidenceAvailable: true,
    effectiveMinimumRatioPct: minimumExecutionRatioPct,
    minimumTopupCapacityKrw: modifierRows.minimumTopupCapacityKrw,
    parameters: Object.freeze({ minimumExecutionRatioPct, trimDriftThresholdPct: ADDITIONAL_CONTRIBUTION_REBALANCE_POLICY.trimDriftThresholdPct }),
    cashAmountKrw,
    currentPortfolioTotalKrw,
    postContributionTotalKrw,
    totalTrimProceedsKrw,
    totalAvailableFundsKrw,
    totalBaseNeedKrw,
    totalBuyCapacityKrw,
    minimumExecutionTargetKrw,
    priorityProceedsKrw, generalProceedsKrw,
    minimumExecutionSatisfied: totalAllocatedKrw >= minimumExecutionTargetKrw,
    totalAllocatedKrw,
    residualCashKrw,
    rows: Object.freeze(rows.toSorted((a, b) => a.allocationKey.localeCompare(b.allocationKey)).map((row) => Object.freeze({
      action: row.action,
      buyExcluded: row.buyExcluded,
      allocationKey: row.allocationKey,
      allocationKrw: row.allocationKrw,
      manualPnlSign: pnlSigns?.[row.allocationKey],
      saleBucket: row.saleBucket, requestedTrimKrw: row.requestedTrimKrw, priorityBuyKrw: row.priorityBuyKrw,
      rawAllocationKrw: afterMaByKey.get(row.allocationKey) ?? 0,
      ruleSteps: allocationRuleSteps(row.strategicAllocationKrw, afterMaByKey.get(row.allocationKey) ?? 0, modifiers ? modifierRows.details.get(row.allocationKey)?.multipliers : undefined, row.allocationKrw),
      modifierBreakdown: modifierRows.details.get(row.allocationKey) ?? null,
      baseNeedKrw: row.baseNeedKrw,
      costBasisKrw: row.costBasisKrw,
      currentValueKrw: row.currentValueKrw,
      currentWeightPct: row.currentWeightPct,
      driftRatioPct: row.driftRatioPct,
      effectiveTargetValueKrw: row.effectiveTargetValueKrw,
      effectiveTargetWeightBps: row.effectiveTargetWeightBps,
      maAdjustmentReason: row.maAdjustmentReason,
      maBaseMultiplier: row.maBaseMultiplier,
      maEffectiveMultiplier: row.maEffectiveMultiplier,
      metadata: row.metadata,
      postTradeValueKrw: row.postTradeValueKrw,
      postTradeWeightPct: row.postTradeWeightPct,
      postTrimValueKrw: row.postTrimValueKrw,
      strategicAllocationKrw: row.strategicAllocationKrw,
      strategicNeedKrw: row.strategicNeedKrw,
      strategicTargetValueKrw: row.strategicTargetValueKrw,
      targetWeightBps: row.targetWeightBps,
      trimAmountKrw: row.trimAmountKrw,
      trimReason: row.trimReason,
      trimTriggered: row.trimTriggered,
      unrealizedReturnPct: row.unrealizedReturnPct,
    }))),
    blockers: Object.freeze([] as AdditionalContributionPolicyBlocker[]),
  });
}

function validateInputs<T>({ cashAmountKrw, minimumExecutionRatioPct, rows, trimDriftThresholdPct }: {
  cashAmountKrw: number;
  minimumExecutionRatioPct: number;
  rows: readonly AdditionalContributionPolicyRow<T>[];
  trimDriftThresholdPct: number;
}) {
  const blockers = new Set<AdditionalContributionPolicyBlocker>();
  // A zero contribution may still be funded by eligible trim proceeds.
  if (!Number.isSafeInteger(cashAmountKrw) || cashAmountKrw < 0) blockers.add("invalid_cash_amount");
  if (rows.length === 0) blockers.add("empty_valuation_universe");
  if (!validPercent(minimumExecutionRatioPct) || !validPercent(trimDriftThresholdPct)) blockers.add("invalid_policy_parameter");
  const keys = new Set<string>();
  for (const row of rows) {
    if (!row.allocationKey || keys.has(row.allocationKey)) blockers.add("duplicate_allocation_key");
    keys.add(row.allocationKey);
    if (!validMoney(row.currentValueKrw)) blockers.add("invalid_current_value");
    if (row.costBasisKrw !== null && !validMoney(row.costBasisKrw)) blockers.add("invalid_cost_basis");
    if (row.hasExactGain !== undefined && (typeof row.hasExactGain !== "boolean" || (row.hasExactGain && row.hasExactLoss))) blockers.add("invalid_cost_basis");
    if (row.hasExactLoss !== undefined && typeof row.hasExactLoss !== "boolean") blockers.add("invalid_cost_basis");
    if (row.targetExplicit === false && row.targetWeightBps > 0) blockers.add('target_policy_incomplete');
    if (row.trimDriftThresholdPct !== undefined && !validPercent(row.trimDriftThresholdPct)) blockers.add('invalid_policy_parameter');
    if (!Number.isSafeInteger(row.targetWeightBps) || row.targetWeightBps < 0 || row.targetWeightBps > 10_000) blockers.add("invalid_target_weight");
  }
  if (rows.length > 0 && sum(rows, (row) => row.targetWeightBps) !== 10_000) blockers.add("target_policy_incomplete");
  return blockers;
}

function resolveTrim({ currentValueKrw, driftRatioPct, postContributionTotalKrw, targetWeightBps, trimDriftThresholdPct }: {
  currentValueKrw: number;
  driftRatioPct: number | null;
  postContributionTotalKrw: number;
  targetWeightBps: number;
  trimDriftThresholdPct: number;

}) {
  if (targetWeightBps === 0 && currentValueKrw > 0) {
    return trimResult(Math.floor(currentValueKrw), "eligible_zero_target_exit");
  }
  if (driftRatioPct === null || belowThreshold(driftRatioPct, trimDriftThresholdPct)) return trimResult(0, "not_overweight");
  const landing = Decimal.from(postContributionTotalKrw).mul(targetWeightBps).div(10_000)
    .mul(ADDITIONAL_CONTRIBUTION_REBALANCE_POLICY.trimLandingTargetMultiplier);
  const sale = Decimal.from(currentValueKrw).sub(landing);
  return trimResult(Math.max(0, Number(sale.minor("KRW", "floor"))), "eligible_overweight");
}

function trimResult(amountKrw: number, reason: TrimReason) {
  return { amountKrw, reason };
}

function resolveMaAdjustment<T>(row: AdditionalContributionPolicyRow<T>) {
  const assetType = normalize(row.assetType);
  const assetClass = normalize(row.maAssetClass) ?? "other";
  const baseMultiplier = maClassMultiplier(assetClass);
  if (!row.maRuleEnabled) return { baseMultiplier, multiplier: 1, reason: "asset_rule_disabled" as const };
  if (["savings", "pension", "housing_subscription", "fixed_deposit"].includes(assetType ?? "") || assetClass === "defensive_gold" || assetClass === "bond") {
    return { baseMultiplier: 1, multiplier: 1, reason: "asset_class_exempt" as const };
  }
  if (row.ma120Evidence.status !== "below_ma" || row.ma120Evidence.distanceFromMaPct === null || !Number.isFinite(row.ma120Evidence.distanceFromMaPct) || row.ma120Evidence.distanceFromMaPct >= 0) {
    const known = row.ma120Evidence.status === "above_ma" || row.ma120Evidence.status === "at_ma";
    return { baseMultiplier, multiplier: 1, reason: known ? "above_or_at_ma120" as const : "evidence_unavailable" as const };
  }
  const gapPct = Math.max(0, -row.ma120Evidence.distanceFromMaPct);
  if (gapPct >= ADDITIONAL_CONTRIBUTION_REBALANCE_POLICY.ma120BufferPct) {
    return { baseMultiplier, multiplier: baseMultiplier, reason: "below_ma120_full_adjustment" as const };
  }
  const progress = gapPct / ADDITIONAL_CONTRIBUTION_REBALANCE_POLICY.ma120BufferPct;
  return { baseMultiplier, multiplier: 1 - progress * (1 - baseMultiplier), reason: "below_ma120_buffer" as const };
}

function maClassMultiplier(assetClass: string) {
  const values = ADDITIONAL_CONTRIBUTION_REBALANCE_POLICY.ma120ClassMultipliers;
  return Object.hasOwn(values, assetClass) ? values[assetClass as keyof typeof values] : values.other;
}

function allocateWithCaps(availableKrw: number, rows: readonly { needKrw: number; key: string }[]) {
  const totalNeedKrw = sum(rows, (row) => row.needKrw);
  const deployKrw = Math.min(availableKrw, totalNeedKrw);
  if (deployKrw <= 0 || totalNeedKrw <= 0) return rows.map((row) => ({ ...row, amountKrw: 0 }));
  const working = rows.map((row) => {
    // Keep the exact deficit as the weight; only executable KRW has an integer cap.
    const capKrw = Math.floor(row.needKrw);
    const idealKrw = deployKrw * (row.needKrw / totalNeedKrw);
    return { ...row, capKrw, amountKrw: Math.min(capKrw, Math.floor(idealKrw)), idealKrw };
  });
  let remainder = Math.floor(deployKrw) - sum(working, (row) => row.amountKrw);
  for (const row of working.toSorted((a, b) => fractionalPart(b.idealKrw) - fractionalPart(a.idealKrw) || a.key.localeCompare(b.key))) {
    if (remainder <= 0) break;
    if (row.amountKrw < row.capKrw) { row.amountKrw += 1; remainder -= 1; }
  }
  return working;
}

function isBuyCandidate<T>(row: WorkingRow<T>) {
  return !row.buyExcluded && row.targetExplicit !== false && row.targetWeightBps > 0 && !row.trimTriggered && row.buyable;
}

type AllocationRule = 'ma120' | typeof contributionModifierOrder[number] | 'minimum';
export type AllocationRuleStep = Readonly<{ rule: AllocationRule; beforeKrw: number; afterKrw: number; deltaKrw: number }>;
type TopupBlocker = 'no_buy_allocation' | 'target_gap_filled' | 'penalty_below_threshold' | 'ma_not_eligible';

// Attribute the combined penalty in a fixed order. Each prefix uses the same
// precision as the final penalty. Rounding intermediates into the next input
// would change actual allocations or report a change for a neutral rule.
function allocationRuleSteps(strategic: number, raw: number, multipliers: ReturnType<typeof resolveContributionMultipliers> | undefined, final: number) {
  const steps: AllocationRuleStep[] = [];
  let previous = strategic;
  function record(rule: AllocationRule, afterKrw: number) {
    steps.push({rule, beforeKrw: previous, afterKrw, deltaKrw: afterKrw - previous});
    previous = afterKrw;
  }
  record('ma120', raw);
  if (multipliers) {
    let product = 1;
    for (const rule of contributionModifierOrder) {
      product *= multipliers[rule].value;
      record(rule, Math.round(raw * roundedContributionPenalty(product)));
    }
  }
  record('minimum', final);
  return steps;
}

function applyModifiers<T>(rows: WorkingRow<T>[], raw: Map<string, number>, available: number, minimumTarget: number, modifiers?: ContributionModifiers) {
  const evidence = modifiers ?? unavailableContributionModifiers();
  const working = rows.map(row => {
    const rawAmount = raw.get(row.allocationKey) ?? 0;
    const multipliers = resolveContributionMultipliers({
      modifiers: evidence, exposure: row.fxExposureType,
      riskContribution: modifiers ? row.riskContribution : undefined,
      targetFraction: row.targetWeightBps / 10_000,
    });
    const penalizedAllocationKrw = Math.round(rawAmount * multipliers.penaltyMult);
    const room = Math.max(0, Math.floor(row.baseNeedKrw) - penalizedAllocationKrw);
    const topupBlockers: TopupBlocker[] = [];
    if (!isBuyCandidate(row)) topupBlockers.push('no_buy_allocation');
    if (room === 0) topupBlockers.push('target_gap_filled');
    const topupEligible = topupBlockers.length === 0;
    return {
      key: row.allocationKey, rawAmount, multipliers, penalizedAllocationKrw,
      topupEligible, topupScore: topupEligible ? 100 * row.maEffectiveMultiplier * multipliers.penaltyMult : 0,
      topupBlockers, topupCapacityKrw: topupEligible ? room : 0, topupAllocationKrw: 0,
    };
  });
  const penalizedTotal = sum(working, row => row.penalizedAllocationKrw);
  const minimumTopupCapacityKrw = Math.min(available - penalizedTotal, sum(working, row => row.topupCapacityKrw));
  let remaining = Math.max(0, minimumTarget - penalizedTotal);
  const ranked = working.filter(row => row.topupEligible).sort((a, b) =>
    b.topupScore - a.topupScore || b.topupCapacityKrw - a.topupCapacityKrw || a.key.localeCompare(b.key));
  for (const row of ranked) {
    if (remaining === 0) break;
    row.topupAllocationKrw = Math.min(remaining, row.topupCapacityKrw);
    remaining -= row.topupAllocationKrw;
  }
  return {
    minimumTopupCapacityKrw,
    allocations: new Map(working.map(row => [row.key, row.penalizedAllocationKrw + row.topupAllocationKrw])),
    details: new Map(working.map(({key, ...detail}) => [key, detail])),
  };
}

function invariantsHold<T>({ currentPortfolioTotalKrw, postContributionTotalKrw, residualCashKrw, rows, totalAllocatedKrw, totalAvailableFundsKrw, totalTrimProceedsKrw }: {
  currentPortfolioTotalKrw: number;
  postContributionTotalKrw: number;
  residualCashKrw: number;
  rows: readonly WorkingRow<T>[];
  totalAllocatedKrw: number;
  totalAvailableFundsKrw: number;
  totalTrimProceedsKrw: number;
}) {
  if (![totalAllocatedKrw, totalTrimProceedsKrw, residualCashKrw, totalAvailableFundsKrw].every(Number.isSafeInteger)) return false;
  if (!validMoney(currentPortfolioTotalKrw) || !validMoney(postContributionTotalKrw)) return false;
  if (residualCashKrw < 0 || totalAllocatedKrw + residualCashKrw !== totalAvailableFundsKrw) return false;
  if (rows.some((row) =>
    !Number.isSafeInteger(row.allocationKrw) || !Number.isSafeInteger(row.trimAmountKrw) ||
    !Number.isSafeInteger(row.strategicAllocationKrw) ||
    row.allocationKrw < 0 || row.trimAmountKrw < 0 || row.strategicAllocationKrw < 0 ||
    row.allocationKrw > Math.floor(row.baseNeedKrw) ||
    row.strategicAllocationKrw > Math.floor(row.strategicNeedKrw) ||
    row.trimAmountKrw > row.currentValueKrw ||
    !validMoney(row.postTrimValueKrw) || !validMoney(row.postTradeValueKrw) ||
    !validMoney(row.baseNeedKrw) || !validMoney(row.strategicNeedKrw) ||
    !Number.isFinite(row.postTradeWeightPct) ||
    (row.unrealizedReturnPct !== null && !Number.isFinite(row.unrealizedReturnPct)) ||
    (row.trimAmountKrw > 0 && (row.allocationKrw > 0 || row.strategicAllocationKrw > 0)) ||
    (!row.buyable && (row.allocationKrw > 0 || row.strategicAllocationKrw > 0))
  )) return false;
  if (sum(rows, row => row.priorityBuyKrw) !== sum(rows, row => row.saleBucket === "A" ? row.trimAmountKrw : 0) ||
      rows.some(row => row.priorityBuyKrw > row.allocationKrw || row.buyExcluded && row.allocationKrw > 0)) return false;
  if (sum(rows, (row) => row.strategicAllocationKrw) > totalAvailableFundsKrw) return false;
  const holdingsAfterTradeKrw = sum(rows, (row) => row.postTradeValueKrw);
  const holdingsAfterTrimKrw = sum(rows, (row) => row.postTrimValueKrw);
  // Valuations may contain fractional KRW. Allow their accumulated floating-point
  // error while keeping every integer cash identity and row cap exact above.
  const valuationToleranceKrw = Math.min(0.25, Math.max(
    EPSILON_KRW,
    Number.EPSILON * Math.max(1, rows.length) * postContributionTotalKrw * 4,
  ));
  return Math.abs(holdingsAfterTrimKrw - (currentPortfolioTotalKrw - totalTrimProceedsKrw)) <= valuationToleranceKrw &&
    Math.abs(holdingsAfterTradeKrw + residualCashKrw - postContributionTotalKrw) <= valuationToleranceKrw;
}

function blocked(blockers: Set<AdditionalContributionPolicyBlocker>) {
  return Object.freeze({
    status: "blocked" as const,
    policy: ADDITIONAL_CONTRIBUTION_REBALANCE_POLICY,
    parameters: null,
    cashAmountKrw: null,
    currentPortfolioTotalKrw: null,
    postContributionTotalKrw: null,
    totalTrimProceedsKrw: null,
    totalAvailableFundsKrw: null,
    totalBaseNeedKrw: null,
    minimumExecutionTargetKrw: null,
    minimumExecutionSatisfied: null,
    totalAllocatedKrw: null,
    residualCashKrw: null,
    rows: Object.freeze([]),
    blockers: Object.freeze([...blockers].toSorted()),
  });
}

function validPercent(value: number) {
  return Number.isFinite(value) && value >= 0 && value <= 100;
}

function validMoney(value: number) {
  return Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER;
}

function minimumExecutionKrw(availableKrw: number, ratioPct: number) {
  // Compute decimal percentages exactly before rounding to an executable won.
  const [mantissa, exponent = "0"] = ratioPct.toString().split("e");
  const [whole, fractional = ""] = mantissa.split(".");
  const scale = Number(exponent) - fractional.length;
  const power = BigInt(`1${"0".repeat(Math.abs(scale))}`);
  const numerator = BigInt(`${whole}${fractional}`) * (scale > 0 ? power : BigInt(1));
  const denominator = BigInt(100) * (scale < 0 ? power : BigInt(1));
  const amount = BigInt(availableKrw) * numerator;
  return Number((amount + denominator - BigInt(1)) / denominator);
}

function belowThreshold(value: number, threshold: number) {
  const comparisonTolerance = Number.EPSILON * 16 * Math.max(1, Math.abs(value), threshold);
  return value < threshold - comparisonTolerance;
}

function normalize(value: string | null) {
  return value?.trim().toLowerCase() || null;
}

function fractionalPart(value: number) {
  return value - Math.floor(value);
}

function sum<T>(rows: readonly T[], select: (row: T) => number) {
  return rows.reduce((total, row) => total + select(row), 0);
}

const EPSILON_KRW = 1e-6;
