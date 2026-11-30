import { calculateExplainableAdditionalContribution } from "../additional-contribution-policy-engine.ts";
import { sizeAdditionalContributionOrders, type OrderSizingAsset } from "../additional-contribution-order-sizing.ts";
import { Decimal, isCurrency, MINOR_DIGITS, moneyMinor, type Currency } from "../money.ts";
import { portfolioStructureHoldingIdentityKey } from "../portfolio-structure-target-policy.ts";
import { isKrxGoldManualAssetCandidate } from "../market-data/manual-asset-price.ts";
import type { ReadyContribution, TargetModel } from "./planning-contract";

export type ContributionOrderKind = "whole" | "fractional-shares" | "fractional-amount";
export const fractionalShareStep = "0.000001";
export type ContributionOrderRule = Readonly<{
  kind: ContributionOrderKind;
  step: string;
  minimum: string;
  fee: string;
  feePct: string;
  minimumFee: string;
  capKrw: string;
}>;
export type ContributionOrderOption = Readonly<{
  key: string;
  label: string;
  accountName: string;
  walletKey: string;
  ticker: string | null;
  market: string | null;
  currency: Currency | null;
  unit: "share" | "gram" | null;
  canBuy: boolean;
  canSell: boolean;
}>;
type BasisRow = Readonly<{
  key: string;
  walletKey: string;
  accountName: string;
  name: string;
  ticker: string | null;
  market: string | null;
  currency: Currency;
  unit: "share" | "gram";
  targetKrw: number;
  maxBuyKrw: number;
  trimKrw: number;
  priorityBuyKrw?: number;
  prioritySale?: boolean;
  fullExit?: boolean;
  quantity: number | null;
  price: number;
}>;

export type ContributionOrderBasis = Readonly<{
  executionPolicy?: Parameters<typeof calculateExplainableAdditionalContribution<null>>[0];
  plannedSales?: Readonly<Record<string, number>>;
  budgetKrw: number;
  usdKrw: number | null;
  rows: readonly BasisRow[];
  unavailable: readonly string[];
}>;

export type ContributionOrderSettings = Readonly<{
  useCashLimits: boolean;
  cashByWallet: Readonly<Record<string, string>>;
  rules: Readonly<Record<string, ContributionOrderRule>>;
}>;

export const defaultContributionOrderRule: ContributionOrderRule = {
  kind: "whole", step: "", minimum: "", fee: "", feePct: "", minimumFee: "", capKrw: "",
};
export const defaultContributionOrderSettings: ContributionOrderSettings = {
  useCashLimits: false, cashByWallet: {}, rules: {},
};

export function canUseFractionalOrders(option: ContributionOrderOption) {
  return option.unit === "share" && option.currency !== null && (option.canBuy || option.canSell);
}

export function withFractionalOrders(rule: ContributionOrderRule, enabled: boolean): ContributionOrderRule {
  if (enabled === (rule.kind !== "whole")) return rule;
  return enabled
    ? {...rule, kind: "fractional-shares", step: fractionalShareStep, minimum: "0"}
    : {...rule, kind: "whole", step: "", minimum: ""};
}

function orderUnit(row: Parameters<typeof isKrxGoldManualAssetCandidate>[0]): "share" | "gram" | null {
  if (isKrxGoldManualAssetCandidate(row)) return "gram";
  return row.assetType === "stock" || row.assetType === "etf" ? "share" : null;
}

export function buildContributionOrderOptions(model: TargetModel): ContributionOrderOption[] {
  return model.rows.map(row => ({
    key: row.accountId + ":" + row.assetId, label: row.assetName, accountName: row.accountName,
    ticker: row.ticker, market: row.market, currency: isCurrency(row.currency) ? row.currency : null,
    walletKey: row.accountCode + ":" + row.currency,
    unit: orderUnit({...row, name: row.assetName}), canBuy: row.buyability === "buyable",
    canSell: (row.currentValueKrw ?? 0) > 0,
  }));
}

/** Only the before/after-checked allocation and its admitted price observations enter sizing. */
export function buildContributionOrderBasis(preview: ReadyContribution, model: TargetModel): ContributionOrderBasis {
  const usdKrw = positive(model.structure.usdKrwRate) ? model.structure.usdKrwRate : null;
  const held = new Map(model.structure.holdingRows.map(row => [portfolioStructureHoldingIdentityKey(row), row]));
  const rows: BasisRow[] = [];
  const unavailable: string[] = [];
  const replayCandidates = new Set(preview.executionPolicy?.rows.filter(row => row.buyable && row.targetExplicit !== false && (row.targetWeightBps ?? 0) > 0).map(row => row.allocationKey));
  for (const row of preview.rows) {
    const eligibleBuy = !row.buyExcluded && row.trimAmountKrw === 0 && row.targetWeightPct !== 0;
    const needsReplayQuote = replayCandidates.has(row.allocationKey) && row.baseNeedKrw > 0;
    if (!needsReplayQuote && !(eligibleBuy && row.allocationKrw > 0) && !(row.trimAmountKrw > 0)) continue;
    const identity = portfolioStructureHoldingIdentityKey({ ...row, market: row.market ?? "", currency: row.currency ?? "" });
    const holding = held.get(identity);
    const prices = model.plannedMaRows?.filter(mark => row.ticker !== null && mark.ticker === row.ticker &&
      mark.market === row.market && mark.currency === row.currency &&
      (!mark.accountId || row.allocationKey === mark.accountId + ":" + mark.assetId));
    const price = holding?.currentPrice ?? (prices?.length === 1 ? prices[0].currentPrice : null);
    const unit = orderUnit(row);
    if (!positive(price) || !isCurrency(row.currency) || (row.currency === "USD" && usdKrw === null) ||
      !unit || !row.allocationKey) {
      if (row.allocationKrw > 0 || row.trimAmountKrw > 0) unavailable.push(row.name);
      continue;
    }
    rows.push({ key: row.allocationKey, walletKey: row.accountCode + ":" + row.currency, accountName: row.accountName,
      name: row.name, ticker: row.ticker, market: row.market, currency: row.currency, unit,
      targetKrw: eligibleBuy ? Math.floor(row.allocationKrw) : 0,
      priorityBuyKrw: eligibleBuy ? row.priorityBuyKrw ?? 0 : 0, prioritySale: row.saleBucket === 'A',
      fullExit: row.trimReason === 'eligible_zero_target_exit' && row.trimAmountKrw === row.requestedTrimKrw, maxBuyKrw: Math.floor(row.baseNeedKrw),
      trimKrw: row.trimAmountKrw, quantity: holding?.quantity ?? null, price });
  }
  // The strategy can include modelled sales in its funding. Estimated sales
  // must never raise the spend cap for this order projection.
  const plannedSales = Object.fromEntries(preview.rows.filter(row => row.trimAmountKrw > 0).map(row => [row.allocationKey, row.trimAmountKrw]));
  return {...(preview.executionPolicy ? {executionPolicy: preview.executionPolicy, plannedSales} : {}),
    budgetKrw: Math.floor(Math.min(preview.totalAllocatedKrw - (preview.priorityProceedsKrw ?? 0), preview.cashAmountKrw)), usdKrw, rows, unavailable};
}

export function getContributionWallets(basis: ContributionOrderBasis) {
  return [...new Map(basis.rows.filter(row => row.targetKrw > 0 || (basis.executionPolicy && row.maxBuyKrw > 0 && row.trimKrw === 0)).map(row => [row.walletKey, row])).values()];
}

const projectedSale = (row: BasisRow, usdKrw: number | null, rule: ContributionOrderRule) => {
  if (!(row.trimKrw > 0) || !positive(row.quantity)) return [];
  if (row.unit === "gram" && rule.kind !== "whole") throw Error("invalid_gold_order_unit");
  const priceKrw = Decimal.from(row.price).mul(row.currency === "USD" ? usdKrw! : 1);
  const step = Decimal.from(rule.kind === "whole" ? 1 : fractionalShareStep);
  const heldLots = Decimal.from(row.quantity).div(step).minor("KRW", "floor");
  const plannedLots = row.fullExit ? heldLots : Decimal.from(row.trimKrw).div(priceKrw.mul(step)).minor("KRW", "floor");
  const lots = heldLots < plannedLots ? heldLots : plannedLots;
  const quantity = step.mul(new Decimal(lots));
  return lots > BigInt(0) ? [{key: row.key, quantity: quantity.toNumber(), principalKrw: priceKrw.mul(quantity).toNumber()}] : [];
};

function parseOrderTerms(rule: ContributionOrderRule, currency: Currency, unit: BasisRow["unit"]) {
  if (unit === "gram" && rule.kind !== "whole") throw Error("invalid_gold_order_unit");
  const minPrincipalMinor = nativeMinor(rule.minimum, currency);
  const fee = {fixedMinor: nativeMinor(rule.fee, currency), rateBps: nativeMinor(rule.feePct, "USD"),
    minimumMinor: nativeMinor(rule.minimumFee, currency)};
  if (fee.rateBps > 10000) throw Error("invalid_rate");
  const capKrw = rule.capKrw.trim() ? nativeMinor(rule.capKrw, "KRW") : null;
  const terms = {minPrincipalMinor, fee, capKrw};
  if (rule.kind === "whole") return {...terms, kind: rule.kind};
  if (!rule.minimum.trim()) throw Error("invalid_fractional_rule");
  const step = rule.step.trim().replace(/^\./, "0.");
  if (rule.kind === "fractional-shares") {
    if (!/^\d+(?:\.\d{1,8})?$/.test(step) || Decimal.from(step).compare(0) <= 0 || Decimal.from(step).compare(1) >= 0) {
      throw Error("invalid_fractional_rule");
    }
    return {...terms, kind: rule.kind, quantityStep: step};
  }
  if (rule.kind !== "fractional-amount") throw Error("invalid_order_kind");
  const amountStepMinor = nativeMinor(step, currency);
  if (amountStepMinor <= 0) throw Error("invalid_fractional_rule");
  return {...terms, kind: rule.kind, amountStepMinor};
}

export function validContributionOrderRule(rule: ContributionOrderRule, currency: Currency | null, unit: BasisRow["unit"] | null) {
  if (!currency || !unit) return rule.kind === "whole" &&
    ![rule.step, rule.minimum, rule.fee, rule.feePct, rule.minimumFee, rule.capKrw].some(Boolean);
  try {
    parseOrderTerms(rule, currency, unit);
    return true;
  } catch { return false; }
}

// Use the same order-size optimizer for settled cash and for the conditional
// reinvestment check. Only settled-cash orders enter the current buy list.
function sizeOrders(budgetKrw: number, wallets: Record<string, number>, assets: OrderSizingAsset[]) {
  const result = sizeAdditionalContributionOrders({budgetKrw, wallets, assets});
  if (result.status !== "unavailable" || result.reason !== "no_feasible_combination") return {result, relaxed:false};
  const optional = assets.map(asset => asset.order.kind === "whole" ? {...asset, order:{...asset.order, allowLower:true}} : asset);
  return {result:sizeAdditionalContributionOrders({budgetKrw, wallets, assets:optional}), relaxed:true};
}

function checkPrioritySales(basis: ContributionOrderBasis, settings: ContributionOrderSettings,
  sales: ReturnType<typeof projectedSale>, assets: OrderSizingAsset[], wallets: Record<string, number>) {
  const byKey = new Map(basis.rows.map(row => [row.key, row]));
  const proceeds = new Map<string, number>();
  const approved = new Set<string>();
  const validPrioritySale = new Set<string>();
  for (const sale of sales) {
    const row = byKey.get(sale.key)!;
    const terms = parseOrderTerms(settings.rules[row.key] ?? defaultContributionOrderRule, row.currency, row.unit);
    const gross = Number(Decimal.from(row.price).mul(sale.quantity).minor(row.currency, "floor"));
    const fee = Math.max(terms.fee.minimumMinor, terms.fee.fixedMinor + Math.ceil(gross * terms.fee.rateBps / 10000));
    if (gross <= fee) continue;
    if (!row.prioritySale) { approved.add(row.key); continue; }
    validPrioritySale.add(row.key);
    proceeds.set(row.walletKey, (proceeds.get(row.walletKey) ?? 0) + gross - fee);
  }
  const approvedWallets = new Set<string>();
  const conditionalBuys = [];
  const reservedMinor: Record<string, number> = {};
  const reinvestmentRemainders: {wallet: string; accountName: string; currency: Currency; minor: number}[] = [];
  let approximateReinvestment = false;
  let freeKrw = basis.budgetKrw;
  for (const [wallet, net] of [...proceeds].sort(([a],[b]) => a.localeCompare(b))) {
    const buys = assets.filter(asset => asset.walletKey === wallet && (byKey.get(asset.key)?.priorityBuyKrw ?? 0) > 0);
    if (!buys.length) continue;
    const first = buys[0];
    const rate = Decimal.from(first.krwPerCurrency ?? 1);
    const freeMinor = Math.min(wallets[wallet], Number(Decimal.from(freeKrw).div(rate).minor(first.currency, "floor")));
    const toKrw = (minor: number) => Decimal.from(minor).mul(rate).div(10 ** MINOR_DIGITS[first.currency]).toNumber();
    const pending = buys.map(asset => ({
      ...asset,
      targetKrw: byKey.get(asset.key)!.priorityBuyKrw!,
      order: asset.order.kind === "whole" ? {...asset.order, upToGap: true} : asset.order,
    }));
    // Within one wallet search in its native minor unit so per-order KRW
    // rounding cannot change the ranking of competing USD combinations.
    const factor = 10 ** MINOR_DIGITS[first.currency];
    const nativeAssets = pending.map(asset => ({
      ...asset, currency: "KRW" as const, krwPerCurrency: 1,
      targetKrw: Number(Decimal.from(asset.targetKrw).div(rate).minor(first.currency, "nearest")),
      maxPrincipalKrw: Number(Decimal.from(asset.maxPrincipalKrw).div(rate).minor(first.currency, "floor")),
      order: asset.order.kind === "fractional-amount" ? asset.order :
        {...asset.order, unitPrice: Decimal.from(asset.order.unitPrice).mul(factor).toExactString()},
    }));
    function candidate(supplement: number) {
      const limit = net + supplement;
      const result = sizeAdditionalContributionOrders({
        budgetKrw: limit, wallets: {[wallet]: limit}, assets: nativeAssets,
      });
      if (result.status === "unavailable" || !result.principalKrw) return null;
      const principal = result.orders.reduce((sum, order) => sum + order.principalMinor, 0);
      const spent = result.orders.reduce((sum, order) => sum + order.spentMinor, 0);
      return {result, invested: Math.min(net, principal), spent};
    }

    let best = candidate(0);
    // Ordinary funds may complete a lot only within their approved local allocation.
    const ordinaryKrw = buys.reduce((sum, asset, i) => sum + Math.max(0, asset.targetKrw - pending[i].targetKrw), 0);
    const extra = Math.min(freeMinor, Number(Decimal.from(ordinaryKrw).div(rate).minor(first.currency, "floor")));
    if (extra > 0 && (!best || best.spent < net)) {
      const combined = candidate(extra);
      if (combined && combined.invested > (best?.invested ?? 0)) {
        best = combined;
        // Find a smaller cash supplement that achieves the same A investment.
        let low = 0, high = Math.max(0, combined.spent - net);
        while (high - low > 1) {
          const mid = low + Math.floor((high - low) / 2);
          const trial = candidate(mid);
          if (trial && trial.invested >= combined.invested) {
            high = mid;
            best = trial;
          } else low = mid;
        }
      }
    }
    if (!best) continue;
    approvedWallets.add(wallet);
    for (const order of best.result.orders.filter(order => order.principalMinor > 0)) {
      const principalKrw = Math.ceil(toKrw(order.principalMinor));
      const feeKrw = Math.ceil(toKrw(order.feeMinor));
      conditionalBuys.push({...order, currency: first.currency, principalKrw, feeKrw, spentKrw: principalKrw + feeKrw,
        nextWholeOverCap: undefined});
    }
    approximateReinvestment ||= best.result.status === "approximate";
    reinvestmentRemainders.push({wallet, accountName: byKey.get(first.key)!.accountName, currency: first.currency, minor: Math.max(0, net - best.spent)});
    reservedMinor[wallet] = Math.max(0, best.spent - net);
    freeKrw -= Math.ceil(toKrw(reservedMinor[wallet]));
  }
  return {conditionalBuys, reinvestmentRemainders, approximateReinvestment, reservedMinor, reservedKrw:basis.budgetKrw - freeKrw, sales: sales.filter(sale => approved.has(sale.key) ||
    (validPrioritySale.has(sale.key) && approvedWallets.has(byKey.get(sale.key)!.walletKey)))};
}

type ProjectedSales = ReturnType<typeof projectedSale>;

function sizePlan(basis: ContributionOrderBasis, settings: ContributionOrderSettings, previousSales?: ProjectedSales) {
  let sales: ReturnType<typeof projectedSale> = [];
  const buyRows = basis.rows.filter(row => row.targetKrw > 0 && !(row.trimKrw > 0));
  const wallets: Record<string, number> = {};
  const assets: OrderSizingAsset[] = [];

  try {
    sales = basis.rows.flatMap(row => {
      // A native lot can have a sub-won KRW value. Keep the verified lot on replay
      // when its whole-won funding cap is unchanged.
      const previous = previousSales?.find(sale => sale.key === row.key);
      if (previous && row.trimKrw > 0 && row.trimKrw === Math.floor(previous.principalKrw)) return [previous];
      return projectedSale(row, basis.usdKrw, settings.rules[row.key] ?? defaultContributionOrderRule);
    });
    for (const row of getContributionWallets(basis)) {
      wallets[row.walletKey] = settings.useCashLimits
        ? nativeMinor(settings.cashByWallet[row.walletKey], row.currency)
        : Number(Decimal.from(basis.budgetKrw).div(row.currency === "USD" ? basis.usdKrw! : 1).minor(row.currency, "floor"));
    }
    for (const row of buyRows) {
      const rule = settings.rules[row.key] ?? defaultContributionOrderRule;
      const terms = parseOrderTerms(rule, row.currency, row.unit);
      let order: OrderSizingAsset["order"];
      switch (terms.kind) {
        case "whole":
          order = {kind: terms.kind, unitPrice: row.price};
          break;
        case "fractional-shares":
          order = {kind: terms.kind, unitPrice: row.price, quantityStep: terms.quantityStep};
          break;
        case "fractional-amount":
          order = {kind: terms.kind, amountStepMinor: terms.amountStepMinor};
          break;
      }
      assets.push({key: row.key, currency: row.currency, walletKey: row.walletKey, targetKrw: row.targetKrw,
        krwPerCurrency: row.currency === "USD" ? basis.usdKrw! : 1, maxPrincipalKrw: Math.min(row.maxBuyKrw, terms.capKrw ?? row.maxBuyKrw),
        fee: terms.fee, minPrincipalMinor: terms.minPrincipalMinor, order});
    }

    const contingent = checkPrioritySales(basis, settings, sales, assets, wallets);
    const cashBudget = basis.budgetKrw - contingent.reservedKrw;
    const conditionalAmounts = new Map(contingent.conditionalBuys.map(order => [order.key, order.principalKrw]));
    for (const [wallet, reserved] of Object.entries(contingent.reservedMinor)) wallets[wallet] -= reserved;
    const cashOrders = assets.flatMap(asset => {
      const allocatedA = buyRows.find(row => row.key === asset.key)?.priorityBuyKrw ?? 0;
      const conditional = conditionalAmounts.get(asset.key) ?? 0;
      const targetKrw = asset.targetKrw - Math.max(allocatedA, conditional);
      return targetKrw > 0 ? [{...asset, targetKrw,
        maxPrincipalKrw: Math.min(cashBudget, Math.max(0, asset.maxPrincipalKrw - conditional))}] : [];
    });
    const sized = sizeOrders(cashBudget, wallets, cashOrders);
    const result = sized.result.status === "unavailable" ? sized.result :
      {...sized.result, remainingKrw: sized.result.remainingKrw + contingent.reservedKrw};
    return {status:"ready" as const, ...sized, result, ...contingent};
  } catch {
    return {status:"invalid" as const, result:null, sales:[] as typeof sales, conditionalBuys:[], reinvestmentRemainders:[], approximateReinvestment:false, reservedKrw:0, relaxed:false};
  }
}

export function projectContributionOrderPlan(basis: ContributionOrderBasis, settings: ContributionOrderSettings) {
  let current = basis;
  let plan = sizePlan(current, settings);
  // A pending sale whose wallet, lot or price prevents execution cannot occupy a
  // target gap or fund general purchases. Replay the original policy with that cap.
  const input = basis.executionPolicy;
  let sales = basis.plannedSales;
  // Normally one replay resolves lot rounding; an entire wallet can also lose
  // its reinvestment witness. Bound solver passes by the number of sellers.
  let checksRemaining = sales ? Object.keys(sales).length + 1 : 0;
  while (input && sales && plan.status === "ready") {
    const executable = new Map(plan.sales.map(row => [row.key, Math.floor(row.principalKrw)]));
    const caps = Object.fromEntries(Object.entries(sales).map(([key, planned]) =>
      [key, Math.min(planned, executable.get(key) ?? 0)]));
    if (Object.entries(sales).every(([key, amount]) => caps[key] === amount)) break;
    if (checksRemaining-- === 0) {
      for (const key of Object.keys(caps)) caps[key] = 0;
    }
    const replay = calculateExplainableAdditionalContribution({...input, saleCapsKrw: caps});
    if (replay.status !== "ready") {
      // A blocked allocation cannot supply an executable order.
      return {status: "invalid" as const, result: null, sales: [], conditionalBuys: [], reinvestmentRemainders: [], approximateReinvestment:false, reservedKrw: 0, relaxed: false, orderBudgetKrw: 0};
    }
    const amounts = new Map(replay.rows.map(row => [row.allocationKey, row]));
    current = {...basis,
      budgetKrw: Math.min(replay.cashAmountKrw, replay.totalAllocatedKrw - replay.priorityProceedsKrw),
      rows: basis.rows.map(row => {
        const amount = amounts.get(row.key)!;
        return {...row, targetKrw: amount.allocationKrw, priorityBuyKrw: amount.priorityBuyKrw,
          trimKrw: amount.trimAmountKrw, maxBuyKrw: Math.floor(amount.baseNeedKrw),
          fullExit: row.fullExit && amount.trimAmountKrw === amount.requestedTrimKrw};
      })};
    const priorSales = plan.sales;
    plan = sizePlan(current, settings, priorSales);
    sales = caps;
  }
  return {...plan, orderBudgetKrw: current.budgetKrw};
}

export function displayOrderNativeAmount(minor: number, currency: Currency) {
  return (minor / 10 ** MINOR_DIGITS[currency]).toLocaleString(currency === "KRW" ? "ko-KR" : "en-US", {minimumFractionDigits: MINOR_DIGITS[currency]});
}

export function validContributionWalletAmount(raw: string | undefined, currency: Currency) {
  try {
    nativeMinor(raw, currency);
    return true;
  } catch { return false; }
}

function nativeMinor(raw: string | undefined, currency: Currency) {
  if (!raw?.trim()) return 0;
  const rawNumber = raw.trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(rawNumber) || rawNumber.length > 18) throw Error("invalid_amount");
  const minor = moneyMinor(rawNumber, currency);
  if (minor > 10_000_000_000_000) throw Error("invalid_amount");
  return minor;
}

function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}
