import type { SizedContributionOrder } from "../additional-contribution-order-sizing";
import { contributionWalletAccount, type ContributionOrderBasis, type projectContributionOrderPlan } from "./contribution-order-plan.ts";
import type { ReadyContribution } from "./planning-contract";

type Projection = ReturnType<typeof projectContributionOrderPlan>;
export type ContributionOrderRow = {
  row: ReadyContribution["rows"][number];
  quote?: ContributionOrderBasis["rows"][number];
  order?: SizedContributionOrder;
  conditional?: SizedContributionOrder;
  plannedPrincipalKrw: number | null;
  issue: "no_matching_sale_account" | "no_sized_buy" | "basis_unavailable" | "quote_unavailable" | "check_terms" | null;
};

// Join once by the account-specific allocation key. The amount plan remains
// available on row; executable principal and quantity come from the same order.
export function buildContributionOrderResult(strategy: ReadyContribution, basis: ContributionOrderBasis | undefined, projection: Projection | null, useCashLimits: boolean) {
  const outcome = projection?.result;
  const hasTargets = strategy.rows.some(row => row.allocationKrw > 0);
  const settlementRemainders = (projection?.settlementWallets ?? []).filter(wallet => wallet.aMinor > 0 || wallet.bMinor > 0);
  const sizing = outcome && (!hasTargets || outcome.orders.length > 0 || basis?.rows.some(row => row.targetKrw > 0)) ? outcome : null;
  const conditionalBuys = projection?.conditionalBuys ?? [];
  const afterSale = new Map(conditionalBuys.map(order => [order.key, order]));
  const quotes = new Map(basis?.rows.map(row => [row.key, row]));
  const saleAccounts = new Set(projection?.sales.flatMap(sale => {
    const seller = quotes.get(sale.key);
    return seller?.prioritySale ? [contributionWalletAccount(seller.walletKey)] : [];
  }));
  const reservedKrw = projection?.reservedKrw ?? 0;
  const orderBudgetKrw = sizing ? projection?.immediateOrderBudgetKrw ?? null : null;
  const remainingOrderBudgetKrw = sizing && orderBudgetKrw !== null ? orderBudgetKrw - sizing.spentKrw : null;
  const orders = new Map(sizing?.orders.map(order => [order.key, order]));
  const rows = strategy.rows.map((row): ContributionOrderRow => {
    const quote = quotes.get(row.allocationKey);
    const order = orders.get(row.allocationKey);
    let issue: ContributionOrderRow["issue"] = null;
    const conditional = afterSale.get(row.allocationKey);
    const plannedPrincipalKrw = sizing && quote ? (order?.principalKrw ?? 0) + (conditional?.principalKrw ?? 0) : null;
    if (row.allocationKrw > 0 && !order?.principalMinor && !conditional?.principalMinor) {
      if (!basis) issue = "basis_unavailable";
      else if (!quote) issue = "quote_unavailable";
      else if (orderBudgetKrw === 0 && saleAccounts.size && !saleAccounts.has(contributionWalletAccount(quote.walletKey))) issue = "no_matching_sale_account";
      else if (sizing) issue = "no_sized_buy";
      else issue = "check_terms";
    }
    return {row, quote, order, conditional, plannedPrincipalKrw, issue};
  }).sort((a, b) =>
    (b.plannedPrincipalKrw ?? -1) - (a.plannedPrincipalKrw ?? -1) ||
    b.row.allocationKrw - a.row.allocationKrw ||
    b.row.strategicAllocationKrw - a.row.strategicAllocationKrw ||
    (a.row.allocationKey ?? "").localeCompare(b.row.allocationKey ?? "")
  );
  const settlementPrincipalKrw = conditionalBuys.reduce((sum, order) => sum + order.principalKrw, 0);
  const settlementFeesKrw = conditionalBuys.reduce((sum, order) => sum + order.feeKrw, 0);
  const saleFees = {KRW:0, USD:0};
  const salesByKey = new Map(projection?.sales.map(sale => [sale.key, sale]));
  const deferredSales = projection?.status === "ready" ? strategy.rows.flatMap(row => {
    if (!row.saleBucket) return [];
    const remainingKrw = row.requestedTrimKrw - (salesByKey.get(row.allocationKey)?.principalKrw ?? 0);
    return remainingKrw > 0.01 ? [{row, remainingKrw}] : [];
  }) : [];
  for (const sale of projection?.sales ?? []) {
    const seller = quotes.get(sale.key);
    if (seller) saleFees[seller.currency] += sale.feeMinor ?? 0;
  }
  const plannedPrincipalKrw = sizing ? sizing.principalKrw + settlementPrincipalKrw : null;
  const completeSizing = !!sizing && rows.every(({row, quote, plannedPrincipalKrw}) =>
    (!row.allocationKrw || plannedPrincipalKrw !== null) && (!row.trimAmountKrw || quote?.quantity != null));
  const minimumShortfallKrw = completeSizing && plannedPrincipalKrw !== null && Number.isFinite(strategy.minimumExecutionTargetKrw)
    ? Math.max(0, strategy.minimumExecutionTargetKrw - plannedPrincipalKrw) : null;
  // Value only holdings after both order phases. Cash, fees and withdrawals do not hold a portfolio weight.
  const postOrderValues = completeSizing && rows.every(({row}) => Number.isFinite(row.currentValueKrw))
    ? rows.map(({row, quote, plannedPrincipalKrw}) => {
      const sale = salesByKey.get(row.allocationKey);
      const remaining = sale && sale.quantity === quote?.quantity ? 0 : Math.max(0, row.currentValueKrw - (sale?.principalKrw ?? 0));
      return [row.allocationKey, remaining + (plannedPrincipalKrw ?? 0)] as const;
    }) : [];
  const investedAfterOrdersKrw = postOrderValues.length ? postOrderValues.reduce((sum, [, value]) => sum + value, 0) : null;
  const postOrderWeights = investedAfterOrdersKrw && investedAfterOrdersKrw > 0
    ? new Map(postOrderValues.map(([key, value]) => [key, value / investedAfterOrdersKrw * 100])) : null;
  return {
    rows, sizing, orderBudgetKrw, remainingOrderBudgetKrw, plannedPrincipalKrw,
    settlementPrincipalKrw, settlementFeesKrw, saleFees, deferredSales, useCashLimits,
    minimumShortfallKrw, investedAfterOrdersKrw, postOrderWeights,
    conversions: projection?.conversions ?? [],
    settlementRemainders,
    approximateReinvestment: projection?.approximateReinvestment ?? false,
    reservedKrw, conditionalBuys, sales: projection?.sales ?? [], relaxed: projection?.relaxed ?? false,
    heldBackKrw: orderBudgetKrw === null ? null : strategy.cashAmountKrw - orderBudgetKrw - reservedKrw,
  };
}
