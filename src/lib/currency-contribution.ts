import { calculateExplainableAdditionalContribution, type AdditionalContributionPolicyRow } from "./additional-contribution-policy-engine.ts";
import { convertMoney, costInReportingCurrency, costLotsInReportingCurrency, type FxEvidence } from "./currency-valuation.ts";
import type { NativeCostLot } from "./native-portfolio-ledger.ts";
import { Decimal, MINOR_DIGITS, moneyFromMinor, type Currency } from "./money.ts";
import type { ContributionModifiers } from './additional-contribution-modifiers.ts';

export const CURRENCY_CONTRIBUTION_VERSION = "explainable_contribution_currency_v4";
export type ContributionMoneyEvidence = { amount: string; currency: Currency; at: string; source: string; kind?: "new_money" | "native_cash"; accountId?: string };
type MoneyEvidence = ContributionMoneyEvidence;
export type CurrencyContributionInput = {
  excludedSellKeys?: readonly string[];
  reportingCurrency: Currency; asOf: string; fx: readonly FxEvidence[]; maxFxAgeMs: number;
  funds: readonly MoneyEvidence[]; trimDriftThresholdPct: number; minimumExecutionRatioPct: number;
  modifiers?:ContributionModifiers;
  rows: (Omit<AdditionalContributionPolicyRow<unknown>, "currentValueKrw" | "costBasisKrw" | "hasExactLoss" | "hasExactGain"> & {
    value: MoneyEvidence; cost: MoneyEvidence | null; costLots?: readonly NativeCostLot[] | null;
    maBasis?: { priceCurrency: Currency; averageCurrency: Currency; priceBasis: string; averageBasis: string };
  })[];
};

/** Adapt existing policy to minimum currency units. No new allocation or MA policy. */
export function calculateCurrencyContribution(input: CurrencyContributionInput) {
  try {
    return calculateCurrencyContributionChecked(input);
  } catch (error) {
    return { status: "blocked" as const, reason: error instanceof Error && ["money_overflow", "decimal_overflow"].includes(error.message) ? "money_overflow" : "invalid_decimal_evidence" };
  }
}

function calculateCurrencyContributionChecked(input: CurrencyContributionInput) {
  const scale = 10 ** MINOR_DIGITS[input.reportingCurrency];
  if (!Number.isFinite(scale) || !Number.isFinite(Date.parse(input.asOf)) || !Number.isFinite(input.maxFxAgeMs) || input.maxFxAgeMs < 0 || input.funds.length === 0) return { status: "blocked" as const, reason: "invalid_context" };
  const rowAccounts = input.rows.map(row => row.value.accountId ?? (row.metadata as {accountId?: string} | null)?.accountId);
  const knownAccounts = new Set([...rowAccounts, ...input.funds.map(fund => fund.accountId)].filter(Boolean));
  if (knownAccounts.size > 1 || (knownAccounts.size === 1 && rowAccounts.some(id => !id))) {
    return {status: "blocked" as const, reason: "choose_account_for_funding"};
  }
  let funds = Decimal.from(0);
  const fundsByCurrency = new Map<Currency,Decimal>();
  const scopeAccount = [...knownAccounts][0] ?? null;
  const fundingGroup = (currency: Currency) => JSON.stringify([scopeAccount, currency]);
  for (const fund of input.funds) {
    if (fund.kind === "native_cash") return { status: "blocked" as const, reason: "use_input_budget_only" };
    if (!fund.source || !Number.isFinite(Date.parse(fund.at)) || Date.parse(fund.at) > Date.parse(input.asOf)) return { status: "blocked" as const, reason: "invalid_fund_evidence" };
    const converted = convertMoney(fund.amount, fund.currency, input.reportingCurrency, input.asOf, input.fx, input.maxFxAgeMs);
    if (!converted.ok) return { status: "blocked" as const, reason: converted.reason };
    if (converted.value.compare(0) < 0) return { status: "blocked" as const, reason: "invalid_funds" };
    funds = funds.add(converted.value);
    fundsByCurrency.set(fund.currency,(fundsByCurrency.get(fund.currency) ?? Decimal.from(0)).add(converted.value));
  }
  const units = funds.minor(input.reportingCurrency, "floor");
  if (units > BigInt(Number.MAX_SAFE_INTEGER)) return { status: "blocked" as const, reason: "money_overflow" };
  const nativeFunding = [...fundsByCurrency].map(([currency,value]) => {
    const minor = value.mul(scale), floor = minor.minor('KRW','floor');
    return {currency, units:Number(floor), fraction:minor.sub(floor.toString())};
  }).sort((a,b) => b.fraction.compare(a.fraction) || a.currency.localeCompare(b.currency));
  const remainder = Number(units) - nativeFunding.reduce((total, item) => total + item.units, 0);
  const newFundingByGroup = Object.fromEntries(nativeFunding.map((item,i) => [fundingGroup(item.currency),item.units + Number(i < remainder)]));
  const rows: AdditionalContributionPolicyRow<unknown>[] = [];
  for (const row of input.rows) {
    if (!row.value.source || row.value.at !== input.asOf) return { status: "blocked" as const, reason: "valuation_time_mismatch" };
    const value = convertMoney(row.value.amount, row.value.currency, input.reportingCurrency, input.asOf, input.fx, input.maxFxAgeMs);
    if (!value.ok) return { status: "blocked" as const, reason: value.reason };
    const scaledValue = value.value.mul(scale);
    if (scaledValue.compare(0) < 0 || scaledValue.compare(Number.MAX_SAFE_INTEGER) > 0) return { status: "blocked" as const, reason: "money_overflow" };
    const cost = row.costLots !== undefined ? costLotsInReportingCurrency(row.costLots, input.reportingCurrency, input.fx, input.maxFxAgeMs, input.asOf) : row.cost && Date.parse(row.cost.at) <= Date.parse(input.asOf)
      ? costInReportingCurrency(row.cost, input.reportingCurrency, input.fx, input.maxFxAgeMs) : null;
    if (cost?.ok && (cost.value.compare(0) < 0 || cost.value.mul(scale).compare(Number.MAX_SAFE_INTEGER) > 0)) return { status: "blocked" as const, reason: "invalid_cost_basis" };
    const validMa = row.maBasis && row.maBasis.priceCurrency === row.maBasis.averageCurrency && row.maBasis.priceBasis === row.maBasis.averageBasis;
    rows.push({ ...row, settlementCurrency: row.value.currency, fundingGroup: fundingGroup(row.value.currency), currentValueKrw: scaledValue.toNumber(), costBasisKrw: cost?.ok ? cost.value.mul(scale).toNumber() : null,
      hasExactLoss: cost?.ok && value.value.compare(cost.value) < 0,
      hasExactGain: cost?.ok && cost.value.compare(0) > 0 && value.value.compare(cost.value) > 0,
      ma120Evidence: validMa ? row.ma120Evidence : { status: "unavailable", distanceFromMaPct: null } });
  }
  const policyInput = { ...(input.excludedSellKeys?.length ? {excludedSellKeys:input.excludedSellKeys} : {}), rows, cashAmountKrw: Number(units), trimDriftThresholdPct: input.trimDriftThresholdPct, minimumExecutionRatioPct: input.minimumExecutionRatioPct };
  const currencies = [...fundsByCurrency].filter(([,value]) => value.compare(0) > 0);
  const fundingBasis = currencies.length > 1 ? 'mixed' : currencies[0]?.[0] ?? input.funds[0].currency;
  const result = calculateExplainableAdditionalContribution({ ...policyInput, newFundingByGroup,
    ...(input.modifiers ? {modifiers: {...input.modifiers, fundingBasis}} : {}),
  });
  if (result.status !== "ready") return { status: "blocked" as const, reason: result.blockers.join(",") };
  const amount = (n: number) => moneyFromMinor(n, input.reportingCurrency);
  const hasInvestments = result.rows.some(row => row.postTradeValueKrw > 0);
  return {
    status: "ready" as const,
    context: { version: CURRENCY_CONTRIBUTION_VERSION, policyVersion: result.policy.version, trimDriftThresholdPct:result.parameters.trimDriftThresholdPct, reportingCurrency: input.reportingCurrency,
      profitCurrency: input.reportingCurrency, asOf: input.asOf, fx: input.fx, originalFunds: input.funds,
      originalCosts: input.rows.map(row => ({ key: row.allocationKey, cost: row.cost, ...(row.costLots !== undefined ? { costLots: row.costLots } : {}) })),
      plannedSaleProceeds: result.rows.filter(row => row.trimAmountKrw > 0).map(row => {
        const original = input.rows.find(item => item.allocationKey === row.allocationKey)!;
        const native = convertMoney(String(amount(row.trimAmountKrw)), input.reportingCurrency, original.value.currency, input.asOf, input.fx, input.maxFxAgeMs);
        return { key: row.allocationKey, amount: native.ok ? String(moneyFromMinor(native.value.minor(original.value.currency, "floor"), original.value.currency)) : null,
          exactAmount: native.ok ? { n: native.value.n.toString(), d: native.value.d.toString() } : null,
          currency: original.value.currency, at: input.asOf, source: "hypothetical_rebalance_sale", rounding: "floor_native_minor_unit", reportingAmount: amount(row.trimAmountKrw) };
      }),
      conversion: "reference_conversion_without_spread_or_fees" as const, orders: "none" as const },
    modifierEvidence:result.modifierEvidence,
    minimumExecutionEvidenceAvailable:result.minimumExecutionEvidenceAvailable,
    minimumExecutionTarget:amount(result.minimumExecutionTargetKrw),
    priorityProceeds: amount(result.priorityProceedsKrw), generalProceeds: amount(result.generalProceedsKrw),
    available: amount(result.totalAvailableFundsKrw), buys: amount(result.totalAllocatedKrw), sales: amount(result.totalTrimProceedsKrw),
    remainingCash: amount(result.residualCashKrw), costs: 0, costBasis: "excluded_from_amount_estimate" as const,
    conversionRemainder: funds.sub(moneyFromMinor(units, input.reportingCurrency)).toNumber(),
    rows: result.rows.map(row => ({ key: row.allocationKey, priorityBuy: amount(row.priorityBuyKrw), saleBucket: row.saleBucket, buy: amount(row.allocationKrw), sell: amount(row.trimAmountKrw),
      beforePct: row.currentWeightPct, afterPct: hasInvestments ? row.postTradeWeightPct : null, targetPct: row.targetWeightBps / 100,
      trimReason: row.trimReason, maMultiplier: row.maEffectiveMultiplier, maReason: row.maAdjustmentReason, profitPct: row.unrealizedReturnPct,
      rawAllocation:amount(row.rawAllocationKrw), baseNeed:row.baseNeedKrw/scale,
      modifierBreakdown:row.modifierBreakdown?{...row.modifierBreakdown,rawAmount:amount(row.modifierBreakdown.rawAmount),penalizedAllocationKrw:amount(row.modifierBreakdown.penalizedAllocationKrw),topupCapacityKrw:amount(row.modifierBreakdown.topupCapacityKrw),topupAllocationKrw:amount(row.modifierBreakdown.topupAllocationKrw)}:null })),
  };
}
