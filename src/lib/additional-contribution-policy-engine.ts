import { parseSaleExclusionKeys } from './additional-contribution-sale-exclusions.ts';
import { Decimal } from './money.ts';
import { unavailableContributionModifiers, contributionModifierOrder, resolveContributionMultipliers, roundedContributionPenalty, type ContributionEvidence, type ContributionFxExposure, type ContributionModifiers } from './additional-contribution-modifiers.ts';

export const ADDITIONAL_CONTRIBUTION_REBALANCE_POLICY = Object.freeze({
  version: "gyeol_fin_explainable_rebalance_base_v8",
  targetWeightTotalBps: 10_000,
  trimLandingTargetMultiplier: 1.05,
  trimDriftThresholdPct: 12,
  trimRequiresNonnegativeUnrealizedReturn: false,
  trimRounding: "floor_krw_with_sub_krw_holding_remainder",
  allocation: "post_trim_target_deficit_proportional_then_ma_buy_amount",
  rounding: "integer_krw_largest_remainder_then_allocation_key_with_deficit_cap",
  minimumExecution: "a_only_reference_then_net_sales_plus_new_budget",
  unavailableMaEvidence: "unapplied_rank_after_measured_signals",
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
  version: 'gyeol_fin_explainable_rebalance_v8',
  minimumExecution: 'a_only_reference_then_net_sales_plus_new_budget',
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
  buyHold?: boolean;
  buyLimitKrw?: number;
  /** Verified account + settlement currency for same-plan sale proceeds. */
  fundingGroup?: string;
  settlementCurrency?: "KRW" | "USD";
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
  postTradeWeightPct: number | null;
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

export type ContributionBudgetReference = Readonly<{
  initialNewBudgetKrw: number;
  avoidanceBudgetsKrw: readonly number[];
}>;

export function calculateExplainableAdditionalContribution<T>({
  cashAmountKrw,
  excludedSellKeys,
  pnlSigns,
  minimumExecutionRatioPct,
  rows: inputs,
  trimDriftThresholdPct,
  modifiers,
  buyOnly = false,
  saleCapsKrw, saleNetKrw, sameCurrencyFundingKrwByBuyKey, newFundingByGroup, reference, newBudgetKrw: requestedBudget,
}: {
  cashAmountKrw: number;
  excludedSellKeys?: readonly string[];
  pnlSigns?: Readonly<Record<string, ContributionPnlSign>>;
  buyOnly?: boolean;
  saleCapsKrw?: Readonly<Record<string, number>>;
  saleNetKrw?: Readonly<Record<string, number>>;
  sameCurrencyFundingKrwByBuyKey?: Readonly<Record<string, number>>;
  /** Native origin of the input budget, valued in the same minor units as A. */
  newFundingByGroup?: Readonly<Record<string, number>>;
  reference?: ContributionBudgetReference;
  newBudgetKrw?: number;
  minimumExecutionRatioPct: number;
  rows: readonly (Omit<AdditionalContributionPolicyRow<T>, "targetWeightBps"> & {targetWeightBps?: number | null})[];
  trimDriftThresholdPct: number;
  modifiers?: ContributionModifiers;
}) {
  const sourceRows = inputs.map(row => {
    const weight = typeof row.targetWeightBps === "string" ? (row.targetWeightBps === "" ? null : NaN) : row.targetWeightBps;
    return {...row, targetWeightBps: weight ?? 0, targetExplicit: weight != null && row.targetExplicit !== false};
  });
  const saleSelection = parseSaleExclusionKeys(excludedSellKeys);
  if (!saleSelection.ok || saleSelection.keys.some(key => !sourceRows.some(row => row.allocationKey === key))) return blocked(new Set(["invalid_sale_exclusions"]));
  const excludedSales = new Set(saleSelection.keys);

  if ([saleCapsKrw,saleNetKrw,sameCurrencyFundingKrwByBuyKey,newFundingByGroup].some(map => map && Object.values(map).some(cap => !Number.isSafeInteger(cap) || cap < 0))
    || (newFundingByGroup && sum(Object.values(newFundingByGroup),value => value) > cashAmountKrw)) {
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
  sourceRows.sort((a, b) => a.allocationKey.localeCompare(b.allocationKey));

  const currentPortfolioTotalKrw = sum(sourceRows, (row) => row.currentValueKrw);
  if (!validMoney(currentPortfolioTotalKrw)) {
    return blocked(new Set(["allocation_invariant_failed"]));
  }
  if (currentPortfolioTotalKrw > Number.MAX_SAFE_INTEGER - cashAmountKrw) {
    return blocked(new Set(["allocation_invariant_failed"]));
  }
  const limitPct = ADDITIONAL_CONTRIBUTION_REBALANCE_POLICY.trimDriftThresholdPct;
  const minimumNewKrw = minimumExecutionKrw(cashAmountKrw, minimumExecutionRatioPct);
  const rows: WorkingRow<T>[] = sourceRows.map(row => {
    const ma = resolveMaAdjustment(row);
    return {
      ...row, action:"hold", allocationKrw:0, baseNeedKrw:0, buyExcluded:!!row.buyHold,
      currentWeightPct: currentPortfolioTotalKrw ? row.currentValueKrw / currentPortfolioTotalKrw * 100 : 0,
      driftRatioPct:null, effectiveTargetValueKrw:0, effectiveTargetWeightBps:row.targetWeightBps,
      maAdjustmentReason:ma.reason, maBaseMultiplier:ma.baseMultiplier, maEffectiveMultiplier:ma.multiplier,
      postTradeValueKrw:0, postTradeWeightPct:null, postTrimValueKrw:row.currentValueKrw,
      priorityBuyKrw:0, requestedTrimKrw:0, saleBucket:null, strategicAllocationKrw:0,
      strategicNeedKrw:0, strategicTargetValueKrw:0, trimAmountKrw:0, trimReason:"not_overweight",
      trimTriggered:false, unrealizedReturnPct:row.costBasisKrw !== null && row.costBasisKrw > 0
        ? ((row.currentValueKrw - row.costBasisKrw) / row.costBasisKrw) * 100 : null,
    };
  });

  function buildReference(): ContributionBudgetReference {
    const refTotal = currentPortfolioTotalKrw + cashAmountKrw;
    const referenceGaps = rows.filter(isBuyCandidate).map(row => {
      const gap = Decimal.from(refTotal).mul(row.targetWeightBps).div(10_000).sub(row.currentValueKrw);
      return {row, gap: row.buyLimitKrw !== undefined && gap.compare(row.buyLimitKrw) > 0 ? Decimal.from(row.buyLimitKrw) : gap};
    }).filter(({gap}) => gap.compare(0) > 0);
    const gapTotal = referenceGaps.reduce((total,{gap}) => total.add(gap), Decimal.from(0));
    const deployable = gapTotal.compare(cashAmountKrw) > 0 ? Decimal.from(cashAmountKrw) : gapTotal;
    const preferredGrants = referenceGaps.map(({row,gap}) => ({row,
      amount: deployable.mul(gap).div(gapTotal).mul(row.maEffectiveMultiplier)}));
    const groupNeeds = new Map<string, Decimal>();
    if (newFundingByGroup) for (const {row,amount} of preferredGrants) {
      if (row.fundingGroup) groupNeeds.set(row.fundingGroup, (groupNeeds.get(row.fundingGroup) ?? Decimal.from(0)).add(amount));
    }
    let preferred = Decimal.from(0);
    for (const {row,amount} of preferredGrants) {
      const groupNeed = row.fundingGroup ? groupNeeds.get(row.fundingGroup) : undefined;
      const sameCurrencyFraction = groupNeed && groupNeed.compare(0) > 0
        ? Math.min(1, (newFundingByGroup?.[row.fundingGroup!] ?? 0) / groupNeed.toNumber()) : 0;
      const multiplier = modifiers ? resolveContributionMultipliers({modifiers, exposure:row.fxExposureType,
        funding: newFundingByGroup && row.settlementCurrency ? {currency:row.settlementCurrency, sameCurrencyFraction, phase:'reference'} : undefined,
        riskContribution:row.riskContribution, targetFraction:row.targetWeightBps / 10_000}).penaltyMult : 1;
      preferred = preferred.add(amount.mul(multiplier));
    }
    // Each grant and its unused headroom belong to the same eligible set. We only need
    // their aggregate at this stage. Rounding individual gaps would discard usable funds.
    const initialNewBudgetKrw = Math.min(Number(deployable.minor("KRW","floor")),
      Math.max(minimumNewKrw, Number(preferred.minor("KRW","nearest"))));
    const choices = new Set<number>();
    if (!buyOnly && deployable.compare(initialNewBudgetKrw) > 0 && preferred.compare(deployable) < 0) {
      for (const row of rows) {
        if (!row.targetExplicit || !row.targetWeightBps || excludedSales.has(row.allocationKey)) continue;
        const boundary = Decimal.from(row.currentValueKrw).mul(1_000_000)
          .div(row.targetWeightBps * (100 + limitPct)).sub(currentPortfolioTotalKrw);
        if (boundary.compare(initialNewBudgetKrw) <= 0 || boundary.compare(cashAmountKrw) > 0) continue;
        choices.add(Number(-boundary.mul(-1).minor("KRW","floor")));
      }
    }
    return { initialNewBudgetKrw, avoidanceBudgetsKrw:[...choices].sort((a,b) => a-b) };
  }

  const budgetReference = reference ?? buildReference();
  const initialNewBudgetKrw = budgetReference.initialNewBudgetKrw;
  if (![initialNewBudgetKrw, ...budgetReference.avoidanceBudgetsKrw, requestedBudget ?? initialNewBudgetKrw]
    .every(value => Number.isSafeInteger(value) && value >= 0 && value <= cashAmountKrw)) {
    return blocked(new Set(["invalid_policy_parameter"]));
  }
  function saleNet(row: WorkingRow<T>) {
    const gross = capSale(row.allocationKey, row.requestedTrimKrw);
    const net = saleNetKrw?.[row.allocationKey];
    if (net === undefined || !gross) return row.trimAmountKrw;
    // Scaling a capped partial sale must also scale its provisional net proceeds.
    return Number(Decimal.from(row.trimAmountKrw).mul(net).div(gross).minor("KRW", "floor"));
  }

  function planAt(newBudget: number) {
    const total = currentPortfolioTotalKrw + newBudget;
    for (const row of rows) {
      row.driftRatioPct = total && row.targetWeightBps > 0
        ? (row.currentValueKrw / total * 10_000 / row.targetWeightBps - 1) * 100 : null;
      const trim = buyOnly || excludedSales.has(row.allocationKey) ? trimResult(0,"user_sale_excluded")
        : !row.targetExplicit ? trimResult(0,"target_unset") : resolveTrim(row.currentValueKrw, total, row.targetWeightBps, limitPct);
      row.requestedTrimKrw = trim.amountKrw;
      row.trimReason = trim.reason;
      row.trimAmountKrw = capSale(row.allocationKey, trim.amountKrw);
    }
    function applySales(targetTotal: number) {
      const sold = new Set(rows.filter(row => row.trimAmountKrw > 0).map(row => row.instrumentKey ?? row.allocationKey));
      for (const row of rows) {
        row.trimTriggered = row.trimAmountKrw > 0;
        row.saleBucket = row.trimTriggered ? "A" : null;
        row.buyExcluded = !!row.buyHold || !row.targetExplicit || row.targetWeightBps === 0 || sold.has(row.instrumentKey ?? row.allocationKey);
        row.postTrimValueKrw = row.currentValueKrw - row.trimAmountKrw;
        row.strategicTargetValueKrw = row.effectiveTargetValueKrw = targetValue(targetTotal, row.targetWeightBps);
        // Subtract before converting to Number. Flooring 2,200.055 - 1,100.055
        // in binary floating point would discard a full won of eligible headroom.
        row.strategicNeedKrw = Math.max(0, Decimal.from(targetTotal).mul(row.targetWeightBps).div(10_000)
          .sub(row.currentValueKrw).add(row.trimAmountKrw).toNumber());
        row.baseNeedKrw = Math.min(row.strategicNeedKrw, row.buyLimitKrw ?? row.strategicNeedKrw);
      }
    }
    const exits = rows.filter(row => row.trimReason === "eligible_zero_target_exit");
    const trims = rows.filter(row => row.trimReason === "eligible_overweight" && row.trimAmountKrw > 0);
    function restrictOrdinarySales(maximumNet: number) {
      const net = sum(trims, saleNet);
      if (net === 0 || net <= maximumNet) return false;
      const supported = allocateWithCaps(Math.max(0, maximumNet), trims.map(row => ({
        key: row.allocationKey, needKrw: saleNet(row),
      })));
      trims.forEach((row, index) => {
        const previousNet = saleNet(row);
        row.trimAmountKrw = previousNet ? Number(Decimal.from(row.trimAmountKrw)
          .mul(supported[index].amountKrw).div(previousNet).minor("KRW", "floor")) : 0;
      });
      return true;
    }

    function finalPurchases(budget: number) {
      const funding = new Map<string, number>();
      for (const row of rows) {
        if (row.trimAmountKrw > 0 && row.fundingGroup) {
          funding.set(row.fundingGroup, (funding.get(row.fundingGroup) ?? 0) + saleNet(row));
        }
      }
      return allocatePurchases(rows, budget, budget, modifiers, sameCurrencyFundingKrwByBuyKey, funding, newFundingByGroup, newBudget);
    }

    // The actual invested denominator can shrink when liquidations cannot be reinvested.
    // Recompute caps from that denominator without changing the reference contribution.
    const fundedTotal = () => total - sum(rows, row => row.trimAmountKrw) + sum(rows, saleNet);
    let capTotal = fundedTotal();
    for (let attempt = 0; attempt < rows.length + 8; attempt++) {
      applySales(capTotal);
      const available = sum(rows.filter(isBuyCandidate), row => Math.floor(row.baseNeedKrw));
      if (restrictOrdinarySales(available - newBudget - sum(exits, saleNet))) {
        capTotal = fundedTotal();
        continue;
      }
      const net = sum(rows, saleNet);
      const budget = newBudget + net;
      const allocation = finalPurchases(budget);
      const buys = sum(rows, row => allocation.allocations.get(row.allocationKey) ?? 0);
      const actualTotal = currentPortfolioTotalKrw - sum(rows, row => row.trimAmountKrw) + buys;
      if (rows.some(row => {
        const buy = allocation.allocations.get(row.allocationKey) ?? 0;
        return buy > 0 && Decimal.from(row.currentValueKrw).add(buy).mul(10_000)
          .compare(Decimal.from(actualTotal).mul(row.targetWeightBps)) > 0;
      })) {
        if (actualTotal >= capTotal) break;
        capTotal = nextTargetCap(rows, allocation.allocations, actualTotal);
        continue;
      }
      return {allocation, net, actualTotal, reconciliationLimited: false,
        ordinarySales: trims.filter(row => row.trimAmountKrw > 0).length, completelyInvested: buys === budget};
    }

    // If the search ends, preserve exits and use only headroom in already invested holdings.
    // Any resulting purchases can only increase this conservative denominator.
    for (const row of trims) row.trimAmountKrw = 0;
    const remainingHoldings = currentPortfolioTotalKrw - sum(rows, row => row.trimAmountKrw);
    applySales(remainingHoldings);
    const net = sum(rows, saleNet);
    const allocation = finalPurchases(newBudget + net);
    const actualTotal = remainingHoldings + sum(rows, row => allocation.allocations.get(row.allocationKey) ?? 0);
    return {allocation, net, actualTotal,
      reconciliationLimited: true, ordinarySales: 0, completelyInvested: false};
  }
  let newBudgetKrw = requestedBudget ?? initialNewBudgetKrw;
  let plan = planAt(newBudgetKrw);
  if (requestedBudget === undefined && plan.ordinarySales > 0) {
    // Quantity projection rechecks the thresholds with executable lots and their actual costs.
    const originalTrims = rows.filter(row => row.trimReason === "eligible_overweight" && row.trimTriggered);
    let bestCount = plan.ordinarySales;
    for (const candidate of budgetReference.avoidanceBudgetsKrw) {
      if (!bestCount) break;
      const trial = planAt(candidate);
      const avoidanceConfirmed = originalTrims.every(row => row.trimTriggered ||
        resolveTrim(row.currentValueKrw, trial.actualTotal, row.targetWeightBps, limitPct).reason !== "eligible_overweight");
      if (trial.completelyInvested && trial.ordinarySales < bestCount && avoidanceConfirmed) {
        newBudgetKrw = candidate;
        bestCount = trial.ordinarySales;
      }
    }
    plan = planAt(newBudgetKrw);
  }
  const postContributionTotalKrw = currentPortfolioTotalKrw + newBudgetKrw;
  const totalTrimProceedsKrw = sum(rows,row => row.trimAmountKrw);
  const netSaleProceedsKrw = plan.net;
  const priorityProceedsKrw = netSaleProceedsKrw;
  const generalProceedsKrw = 0;
  const totalAvailableFundsKrw = cashAmountKrw + netSaleProceedsKrw;
  const buyBudgetKrw = newBudgetKrw + netSaleProceedsKrw;
  const minimumExecutionTargetKrw = minimumNewKrw + netSaleProceedsKrw;
  const modifierRows = plan.allocation;
  const afterMaByKey = modifierRows.raw;
  const candidates = rows.filter(isBuyCandidate);
  const totalBuyCapacityKrw = sum(candidates,row => Math.floor(row.baseNeedKrw));
  const totalBaseNeedKrw = sum(candidates,row => row.baseNeedKrw);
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
    row.postTradeWeightPct = holdingsAfterPlan > 0 ? (row.postTradeValueKrw / holdingsAfterPlan) * 100 : null;
  }
  const totalAllocatedKrw = sum(rows, (row) => row.allocationKrw);
  const residualCashKrw = totalAvailableFundsKrw - totalAllocatedKrw;
  if (!invariantsHold({
    currentPortfolioTotalKrw,
    postContributionTotalKrw: currentPortfolioTotalKrw + cashAmountKrw - (totalTrimProceedsKrw - netSaleProceedsKrw),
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
    initialNewBudgetKrw, newBudgetKrw, budgetReference, buyBudgetKrw, netSaleProceedsKrw,
    remainingNewBudgetKrw: cashAmountKrw - newBudgetKrw,
    reconciliationLimited: plan.reconciliationLimited,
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
      buyHold: !!row.buyHold,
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
    if (typeof row.allocationKey !== "string" || !row.allocationKey || keys.has(row.allocationKey)) blockers.add("duplicate_allocation_key");
    keys.add(row.allocationKey);
    if (!validMoney(row.currentValueKrw)) blockers.add("invalid_current_value");
    else try { Decimal.from(row.currentValueKrw); } catch { blockers.add("invalid_current_value"); }
    if (row.costBasisKrw !== null && !validMoney(row.costBasisKrw)) blockers.add("invalid_cost_basis");
    if (row.hasExactGain !== undefined && (typeof row.hasExactGain !== "boolean" || (row.hasExactGain && row.hasExactLoss))) blockers.add("invalid_cost_basis");
    if (row.hasExactLoss !== undefined && typeof row.hasExactLoss !== "boolean") blockers.add("invalid_cost_basis");
    if (row.targetExplicit === false && row.targetWeightBps > 0) blockers.add('target_policy_incomplete');
    if (row.trimDriftThresholdPct !== undefined && !validPercent(row.trimDriftThresholdPct)) blockers.add('invalid_policy_parameter');
    if (row.buyLimitKrw !== undefined && (!Number.isSafeInteger(row.buyLimitKrw) || row.buyLimitKrw < 0)) blockers.add("invalid_policy_parameter");
    if (!Number.isSafeInteger(row.targetWeightBps) || row.targetWeightBps < 0 || row.targetWeightBps > 10_000) blockers.add("invalid_target_weight");
  }
  const allExplicitExits = rows.some(row => row.targetExplicit && row.targetWeightBps === 0) &&
    rows.every(row => row.targetWeightBps === 0 && (row.currentValueKrw === 0 || row.targetExplicit));
  if (rows.length > 0 && !allExplicitExits && sum(rows, (row) => row.targetWeightBps) !== 10_000) blockers.add("target_policy_incomplete");
  return blockers;
}

function targetValue(total:number, bps:number) {
  return Decimal.from(total).mul(bps).div(10_000).toNumber();
}

function nextTargetCap<T>(rows: WorkingRow<T>[], purchases: ReadonlyMap<string,number>, upper: number) {
  // If all target assets buy, their caps sum to 100%: all must land exactly on target.
  // An alternative with a purchase omitted can only work once an unchanged holding
  // reaches its target. Jump to the larger feasible bound instead of losing a few won per pass.
  if (rows.some(row => row.targetWeightBps > 0 ? !purchases.get(row.allocationKey) : row.postTrimValueKrw > 0)) return upper;
  const targets = rows.filter(row => row.targetWeightBps > 0);
  const holdings = rows.reduce((total,row) => total.add(row.currentValueKrw).sub(row.trimAmountKrw), Decimal.from(0));
  const unchangedBoundary = targets.reduce((maximum,row) =>
    Math.max(maximum, Decimal.from(row.currentValueKrw).mul(10_000).div(row.targetWeightBps).toNumber()), 0);
  let period = 1, residue = 0;
  for (const row of targets) {
    // t * totalBuy ≡ 10,000 * holdingValue − t * startingPortfolio (mod 10,000).
    const right = Decimal.from(row.currentValueKrw).mul(10_000).sub(holdings.mul(row.targetWeightBps));
    if (right.d !== BigInt(1)) return Math.min(upper, unchangedBoundary);
    const modulo = Number((right.n % BigInt(10_000) + BigInt(10_000)) % BigInt(10_000));
    let divisor = 10_000, factor = row.targetWeightBps * period;
    while (factor) [divisor, factor] = [factor, divisor % factor];
    const nextPeriod = period * (10_000 / divisor);
    while (residue < nextPeriod && row.targetWeightBps * residue % 10_000 !== modulo) residue += period;
    if (residue >= nextPeriod) return Math.min(upper, unchangedBoundary);
    period = nextPeriod;
  }
  // The combined period always divides 10,000, independent of the account or budget size.
  const maxBuy = Number(Decimal.from(upper).sub(holdings).minor("KRW","floor"));
  const exactBuy = residue + Math.floor((maxBuy - residue) / period) * period;
  return Math.min(upper, Math.max(holdings.add(exactBuy).toNumber(), unchangedBoundary));
}

function resolveTrim(currentValueKrw:number, total:number, targetWeightBps:number, limitPct:number) {
  if (targetWeightBps === 0 && currentValueKrw > 0) {
    return trimResult(Math.floor(currentValueKrw), "eligible_zero_target_exit");
  }
  const target = Decimal.from(total).mul(targetWeightBps).div(10_000);
  if (!targetWeightBps || Decimal.from(currentValueKrw).mul(100).compare(target.mul(100 + limitPct)) <= 0) {
    return trimResult(0, "not_overweight");
  }
  const sale = Decimal.from(currentValueKrw).sub(target.mul(ADDITIONAL_CONTRIBUTION_REBALANCE_POLICY.trimLandingTargetMultiplier));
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
    const distance = row.ma120Evidence.distanceFromMaPct;
    const known = distance !== null && Number.isFinite(distance) &&
      ((row.ma120Evidence.status === "above_ma" && distance >= 0) ||
       (row.ma120Evidence.status === "at_ma" && distance === 0));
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

function allocatePurchases<T>(rows: WorkingRow<T>[], available: number, minimumTarget: number, modifiers: ContributionModifiers | undefined, sameCurrencyFunding: Readonly<Record<string,number>> | undefined, saleFunding: ReadonlyMap<string,number>, newFunding: Readonly<Record<string,number>> | undefined, newBudget: number) {
  const base = allocateWithCaps(available, rows.map(row => ({
    key:row.allocationKey, needKrw:isBuyCandidate(row) ? row.baseNeedKrw : 0,
  })));
  const raw = new Map<string,number>();
  const evidence = modifiers ?? unavailableContributionModifiers();
  // Start from the same unadjusted allocation for every row. Distribute only the proceeds
  // available in that row's own account and currency, before ranking FX preferences.
  const gapsByFundingGroup = new Map<string, {key:string; needKrw:number}[]>();
  for (const [index, row] of rows.entries()) {
    row.strategicAllocationKrw = base[index].amountKrw;
    const amount = Number(Decimal.from(row.strategicAllocationKrw).mul(row.maEffectiveMultiplier).minor("KRW", "nearest"));
    raw.set(row.allocationKey, amount);
    if (!row.fundingGroup || amount === 0) continue;
    const gaps = gapsByFundingGroup.get(row.fundingGroup) ?? [];
    gaps.push({key: row.allocationKey, needKrw: amount});
    gapsByFundingGroup.set(row.fundingGroup, gaps);
  }
  const matchingFunding = new Map<string,number>();
  const krwGroups = new Set(rows.filter(row => row.settlementCurrency === 'KRW').map(row => row.fundingGroup));
  const newByGroup = allocateWithCaps(newBudget, [...gapsByFundingGroup].map(([key, needs]) => {
    const remainingNeed = Math.max(0, sum(needs, item => item.needKrw) - (saleFunding.get(key) ?? 0));
    const originLimit = newFunding ? newFunding[key] ?? 0 : krwGroups.has(key) ? newBudget : 0;
    return {key, needKrw:Math.min(remainingNeed,originLimit)};
  }));
  const localNew = new Map(newByGroup.map(grant => [grant.key,grant.amountKrw]));
  for (const [group, needs] of gapsByFundingGroup) {
    const localFunds = (saleFunding.get(group) ?? 0) + (localNew.get(group) ?? 0);
    for (const grant of allocateWithCaps(localFunds, needs)) matchingFunding.set(grant.key, grant.amountKrw);
  }
  const working = rows.map(row => {
    const rawAmount = raw.get(row.allocationKey)!;
    const covered = Math.min(rawAmount,sameCurrencyFunding?.[row.allocationKey] ?? matchingFunding.get(row.allocationKey) ?? 0);
    const knownOrigin = row.fundingGroup || sameCurrencyFunding?.[row.allocationKey] !== undefined;
    const multipliers = resolveContributionMultipliers({
      modifiers: evidence, exposure: row.fxExposureType,
      funding: row.settlementCurrency && rawAmount > 0 && knownOrigin
        ? {currency:row.settlementCurrency, sameCurrencyFraction:covered / rawAmount, phase:'final'} : undefined,
      riskContribution: modifiers ? row.riskContribution : undefined,
      targetFraction: row.targetWeightBps / 10_000,
    });
    if (!knownOrigin && row.settlementCurrency === "KRW" && !newFunding && saleFunding.size === 0) {
      multipliers.fx = {value: 1, status: "not_applicable", reason: "no_new_conversion_required"};
      multipliers.penaltyMult = multipliers.rc.value;
    }
    const penalizedAllocationKrw = Math.min(Math.floor(row.baseNeedKrw), Math.round(rawAmount * multipliers.penaltyMult));
    const missing = row.maAdjustmentReason === "evidence_unavailable" || (!!modifiers && multipliers.fx.status === "unavailable") ||
      (!!modifiers && multipliers.rc.status === "unavailable");
    const room = Math.max(0, Math.floor(row.baseNeedKrw) - penalizedAllocationKrw);
    const topupBlockers: TopupBlocker[] = [];
    if (!isBuyCandidate(row)) topupBlockers.push('no_buy_allocation');
    if (room === 0) topupBlockers.push('target_gap_filled');
    const topupEligible = topupBlockers.length === 0;
    return {
      key: row.allocationKey, rawAmount, multipliers, penalizedAllocationKrw,
      topupEligible, missing, topupScore: topupEligible ? 100 * row.maEffectiveMultiplier * multipliers.penaltyMult : 0,
      topupBlockers, topupCapacityKrw: topupEligible ? room : 0, topupAllocationKrw: 0,
    };
  });
  const penalizedTotal = sum(working, row => row.penalizedAllocationKrw);
  const minimumTopupCapacityKrw = Math.min(available - penalizedTotal, sum(working, row => row.topupCapacityKrw));
  let remaining = Math.max(0, minimumTarget - penalizedTotal);
  const groups = new Map<number, typeof working>();
  for (const row of working) {
    if (!row.topupEligible) continue;
    // Missing observations never outrank measured preferences. Known reductions still order peers.
    const priority = row.topupScore - (row.missing ? 101 : 0);
    const group = groups.get(priority) ?? [];
    group.push(row);
    groups.set(priority,group);
  }
  for (const [,group] of [...groups].sort(([a],[b]) => b-a)) {
    if (remaining <= 0) break;
    const grants = allocateWithCaps(remaining, group.map(row => ({key:row.key,needKrw:row.topupCapacityKrw})));
    for (const [index, grant] of grants.entries()) {
      group[index].topupAllocationKrw = grant.amountKrw;
      remaining -= grant.amountKrw;
    }
  }
  return {
    raw,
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
    (row.postTradeWeightPct !== null && !Number.isFinite(row.postTradeWeightPct)) ||
    (row.unrealizedReturnPct !== null && !Number.isFinite(row.unrealizedReturnPct)) ||
    (row.trimAmountKrw > 0 && (row.allocationKrw > 0 || row.strategicAllocationKrw > 0)) ||
    (!row.buyable && (row.allocationKrw > 0 || row.strategicAllocationKrw > 0))
  )) return false;
  if (sum(rows, row => row.priorityBuyKrw) > totalAvailableFundsKrw ||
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
