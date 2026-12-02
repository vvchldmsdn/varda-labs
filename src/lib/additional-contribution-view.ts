import type { calculateExplainableAdditionalContribution, AllocationRuleStep, ContributionPnlSign } from './additional-contribution-policy-engine';
import type { ContributionModifiers, resolveContributionMultipliers } from "./additional-contribution-modifiers";

export function formatContributionPercent(value: number | null, decimals = 2) {
  return value === null ? "—" : `${value.toFixed(decimals)}%`;
}

export type AdditionalContributionViewInput = Readonly<{
  cashAmountKrw: number;
  currentPortfolioTotalKrw: number;
  postTopupTotalKrw: number;
  totalAllocatedKrw: number;
  residualCashKrw: number;
  rows: readonly AdditionalContributionViewInputRow[];
}>;

export type AdditionalContributionViewInputRow = Readonly<{
  allocationKey?: string;
  accountCode: string;
  accountName: string;
  allocationKrw: number;
  currentValueKrw: number;
  currentWeightPct: number;
  currency: string | null;
  ma120ReductionKrw: number;
  market: string | null;
  name: string;
  postTopupValueKrw: number;
  postTopupWeightPct: number | null;
  strategicAllocationKrw: number;
  targetWeightPct: number;
  ticker: string | null;
}>;

export type AdditionalContributionMa120EvidenceView = Readonly<{
  status:
    | "above_ma"
    | "at_ma"
    | "below_ma"
    | "insufficient_history"
    | "invalid_history"
    | "unavailable";
  priceBasis: "provider_adjusted_close" | "private_kis_raw_close" | null;
  availableObservationCount: number;
  latestWindowPriceDate: string | null;
  ma120: number | null;
  distanceFromMaPct: number | null;
  unavailableReason?: string | null;
  blockers?: readonly string[];
  comparisonPriceAsOf?: string | null;
  evaluatedAt?: string | null;
  comparisonPriceAgeHours?: number | null;
  historyAgeCalendarDays?: number | null;
}>;

export type AdditionalContributionResultRow = AdditionalContributionViewInputRow &
  Readonly<{
    action: "buy" | "hold" | "trim";
    baseNeedKrw: number;
    rawAllocationKrw?: number;
    ruleSteps?: readonly AllocationRuleStep[];
    requestedTrimKrw?: number;
    buyExcluded?: boolean;
    buyHold?: boolean;
    manualPnlSign?: ContributionPnlSign;
    saleBucket?: "A" | "B" | null;
    modifierBreakdown?: Readonly<{
      multipliers: ReturnType<typeof resolveContributionMultipliers>;
      penalizedAllocationKrw: number;
      topupEligible: boolean;
      topupScore: number;
      topupAllocationKrw: number;
    }> | null;
    costBasisKrw: number | null;
    driftRatioPct: number | null;
    effectiveTargetWeightPct: number;
    maAdjustmentReason:
      | "above_or_at_ma120"
      | "below_ma120_buffer"
      | "below_ma120_full_adjustment"
      | "asset_class_exempt"
      | "asset_rule_disabled"
      | "evidence_unavailable";
    maEffectiveMultiplier: number;
    ma120Evidence: AdditionalContributionMa120EvidenceView;
    postTrimValueKrw: number;
    priorityBuyKrw?: number;
    trimAmountKrw: number;
    trimReason:
      | "target_unset"
      | "eligible_overweight"
      | "eligible_zero_target_exit"
      | "not_overweight"
      | "loss_position"
      | "cost_basis_unavailable"
      | "target_zero_but_loss"
      | "target_zero_cost_basis_unavailable"
      | "user_sale_excluded";
    unrealizedReturnPct: number | null;
  }>;

export type AdditionalContributionResultPreview = Omit<
  AdditionalContributionViewInput,
  "rows"
> &
  Readonly<{
    status: "ready";
    effectiveServiceDate: string | null;
    policyLabel: string;
    serviceDate: string;
    totalAvailableFundsKrw: number;
    totalBaseNeedKrw: number;
    totalTrimProceedsKrw: number;
    priorityProceedsKrw?: number;
    initialNewBudgetKrw?: number;
    newBudgetKrw?: number;
    buyBudgetKrw?: number;
    netSaleProceedsKrw?: number;
    generalProceedsKrw?: number;
    minimumExecutionTargetKrw: number;
    minimumExecutionSatisfied: boolean;
    modifierEvidence?: ContributionModifiers | null;
    minimumExecutionEvidenceAvailable?: boolean;
    totalBuyCapacityKrw?: number;
    effectiveMinimumRatioPct?: number;
    minimumTopupCapacityKrw?: number;
    calculationParameters: Readonly<{
      minimumExecutionRatioPct: number;
      trimDriftThresholdPct: number;
    }>;
    calculationPolicy: Readonly<{
      version: string;
      trimLandingTargetMultiplier: number;
      unsupportedDynamicModifiers: readonly string[];
    }>;
    ma120Evidence: Readonly<{
      mode: "off" | "enabled";
      status: "ready" | "partial" | "unavailable" | "read_failed";
      usableCount: number;
      totalReductionKrw: number;
    }>;
    rows: readonly AdditionalContributionResultRow[];
  }>;

type CalculatedContribution = Extract<ReturnType<typeof calculateExplainableAdditionalContribution>, { status: "ready" }>;

export function contributionPreviewAmounts(result: CalculatedContribution) {
  return {
    initialNewBudgetKrw: result.initialNewBudgetKrw, newBudgetKrw: result.newBudgetKrw,
    buyBudgetKrw: result.buyBudgetKrw, netSaleProceedsKrw: result.netSaleProceedsKrw,
    cashAmountKrw: result.cashAmountKrw,
    currentPortfolioTotalKrw: result.currentPortfolioTotalKrw,
    postTopupTotalKrw: result.postContributionTotalKrw,
    totalAllocatedKrw: result.totalAllocatedKrw,
    residualCashKrw: result.residualCashKrw,
    totalTrimProceedsKrw: result.totalTrimProceedsKrw,
    priorityProceedsKrw: result.priorityProceedsKrw, generalProceedsKrw: result.generalProceedsKrw,
    totalAvailableFundsKrw: result.totalAvailableFundsKrw, totalBaseNeedKrw: result.totalBaseNeedKrw,
    totalBuyCapacityKrw: result.totalBuyCapacityKrw,
    minimumExecutionTargetKrw: result.minimumExecutionTargetKrw,
    minimumExecutionSatisfied: result.minimumExecutionSatisfied,
    minimumExecutionEvidenceAvailable: result.minimumExecutionEvidenceAvailable,
    effectiveMinimumRatioPct: result.effectiveMinimumRatioPct, minimumTopupCapacityKrw: result.minimumTopupCapacityKrw,
    modifierEvidence: result.modifierEvidence, calculationParameters: result.parameters, calculationPolicy: result.policy,
  };
}

export function contributionPreviewRow(row: CalculatedContribution["rows"][number]) {
  return {
    allocationKey: row.allocationKey, action: row.action, allocationKrw: row.allocationKrw,
    rawAllocationKrw: row.rawAllocationKrw, ruleSteps: row.ruleSteps, modifierBreakdown: row.modifierBreakdown,
    baseNeedKrw: row.baseNeedKrw, costBasisKrw: row.costBasisKrw, currentValueKrw: row.currentValueKrw,
    currentWeightPct: row.currentWeightPct, driftRatioPct: row.driftRatioPct,
    effectiveTargetWeightPct: row.effectiveTargetWeightBps / 100,
    ma120ReductionKrw: Math.max(0, row.strategicAllocationKrw - row.rawAllocationKrw),
    maAdjustmentReason: row.maAdjustmentReason, maEffectiveMultiplier: row.maEffectiveMultiplier,
    postTopupValueKrw: row.postTradeValueKrw, postTopupWeightPct: row.postTradeWeightPct,
    postTrimValueKrw: row.postTrimValueKrw, strategicAllocationKrw: row.strategicAllocationKrw,
    targetWeightPct: row.targetWeightBps / 100, trimAmountKrw: row.trimAmountKrw, trimReason: row.trimReason,
    buyHold: row.buyHold ?? false, buyExcluded: row.buyExcluded, priorityBuyKrw: row.priorityBuyKrw, requestedTrimKrw: row.requestedTrimKrw,
    manualPnlSign: row.manualPnlSign, saleBucket: row.saleBucket, unrealizedReturnPct: row.unrealizedReturnPct,
  };
}

export type AdditionalContributionFlowRow = Readonly<{
  id: string;
  name: string;
  ticker: string | null;
  accountName: string;
  allocationKrw: number;
  strategicAllocationKrw: number;
  reductionKrw: number;
  targetWeightPct: number;
  postTopupWeightPct: number | null;
  aggregatedHoldingCount: number;
  kind: "holding" | "other" | "cash";
}>;

export type AdditionalContributionView = Readonly<{
  allocatedPct: number;
  recipientCount: number;
  reducedHoldingCount: number;
  totalReductionKrw: number;
  targetDistanceBeforePct: number | null;
  targetDistanceAfterPct: number | null;
  targetDistanceImprovementPct: number | null;
  flowRows: readonly AdditionalContributionFlowRow[];
}>;

const MAX_NAMED_FLOW_ROWS = 9;

export function buildAdditionalContributionView(
  input: AdditionalContributionViewInput,
): AdditionalContributionView {
  const recipientRows = input.rows
    .filter(
      (row) => row.allocationKrw > 0 || row.strategicAllocationKrw > 0,
    )
    .toSorted(
      (left, right) =>
        Math.max(right.allocationKrw, right.strategicAllocationKrw) -
          Math.max(left.allocationKrw, left.strategicAllocationKrw) ||
        stableRowId(left).localeCompare(stableRowId(right)),
    );
  const namedRows = recipientRows.slice(0, MAX_NAMED_FLOW_ROWS);
  const overflowRows = recipientRows.slice(MAX_NAMED_FLOW_ROWS);
  const flowRows: AdditionalContributionFlowRow[] = namedRows.map((row) =>
    Object.freeze({
      id: stableRowId(row),
      name: row.name,
      ticker: row.ticker,
      accountName: row.accountName,
      allocationKrw: row.allocationKrw,
      strategicAllocationKrw: row.strategicAllocationKrw,
      reductionKrw: row.ma120ReductionKrw,
      targetWeightPct: row.targetWeightPct,
      postTopupWeightPct: row.postTopupWeightPct,
      aggregatedHoldingCount: 1,
      kind: "holding" as const,
    }),
  );

  if (overflowRows.length > 0) {
    flowRows.push(
      Object.freeze({
        id: "other-holdings",
        name: `기타 ${overflowRows.length}종목`,
        ticker: null,
        accountName: "여러 계좌",
        allocationKrw: sum(overflowRows, (row) => row.allocationKrw),
        strategicAllocationKrw: sum(
          overflowRows,
          (row) => row.strategicAllocationKrw,
        ),
        reductionKrw: sum(overflowRows, (row) => row.ma120ReductionKrw),
        targetWeightPct: sum(overflowRows, (row) => row.targetWeightPct),
        postTopupWeightPct: overflowRows.some(row => row.postTopupWeightPct === null) ? null :
          sum(overflowRows, row => row.postTopupWeightPct ?? 0),
        aggregatedHoldingCount: overflowRows.length,
        kind: "other" as const,
      }),
    );
  }

  const strategicAllocatedKrw = sum(
    input.rows,
    (row) => row.strategicAllocationKrw,
  );
  const strategicResidualCashKrw = Math.max(
    0,
    input.cashAmountKrw - strategicAllocatedKrw,
  );
  if (input.residualCashKrw > 0 || strategicResidualCashKrw > 0) {
    flowRows.push(
      Object.freeze({
        id: "residual-cash",
        name: "현금 보류",
        ticker: null,
        accountName: "미배분",
        allocationKrw: input.residualCashKrw,
        strategicAllocationKrw: strategicResidualCashKrw,
        reductionKrw: Math.max(
          0,
          input.residualCashKrw - strategicResidualCashKrw,
        ),
        targetWeightPct: 0,
        postTopupWeightPct: null,
        aggregatedHoldingCount: 0,
        kind: "cash" as const,
      }),
    );
  }

  const targetDistanceBeforePct = input.currentPortfolioTotalKrw === 0 ? null : totalVariationDistance(
    input.rows.map((row) => ({
      actualPct: row.currentWeightPct,
      targetPct: row.targetWeightPct,
    })),
  );
  const targetDistanceAfterPct = input.rows.every(row => row.postTopupValueKrw === 0) ? null : totalVariationDistance(
    input.rows.map(row => ({actualPct: row.postTopupWeightPct, targetPct: row.targetWeightPct})),
  );

  return Object.freeze({
    allocatedPct:
      input.cashAmountKrw > 0
        ? (input.totalAllocatedKrw / input.cashAmountKrw) * 100
        : 0,
    recipientCount: input.rows.filter((row) => row.allocationKrw > 0).length,
    reducedHoldingCount: input.rows.filter(
      (row) => row.ma120ReductionKrw > 0,
    ).length,
    totalReductionKrw: sum(input.rows, (row) => row.ma120ReductionKrw),
    targetDistanceBeforePct,
    targetDistanceAfterPct,
    targetDistanceImprovementPct: targetDistanceAfterPct === null || targetDistanceBeforePct === null ? null :
      targetDistanceBeforePct - targetDistanceAfterPct,
    flowRows: Object.freeze(flowRows),
  });
}

function totalVariationDistance(
  rows: readonly Readonly<{ actualPct: number | null; targetPct: number }>[],
) {
  if (!rows.some(row => row.targetPct > 0)) return null;
  let total = 0;
  for (const {actualPct, targetPct} of rows) {
    if (actualPct === null) return null;
    total += Math.abs(actualPct - targetPct);
  }
  return total / 2;
}

function stableRowId(row: AdditionalContributionViewInputRow) {
  if (row.allocationKey) return row.allocationKey;
  return [
    row.accountCode,
    row.market ?? "unknown",
    row.currency ?? "unknown",
    row.ticker ?? row.name,
  ].join(":");
}

function sum<T>(rows: readonly T[], select: (row: T) => number) {
  return rows.reduce((total, row) => total + select(row), 0);
}
