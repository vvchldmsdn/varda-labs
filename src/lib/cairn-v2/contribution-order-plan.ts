import { sizeSettlementAccount } from "./contribution-settlement-sizing.ts";
import { calculateExplainableAdditionalContribution } from "../additional-contribution-policy-engine.ts";
import { sizeImmediateContributionOrders, type OrderSizingAsset, type OrderSizingResult, type SizedContributionOrder } from "../additional-contribution-order-sizing.ts";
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
  budgetKrw: number;
  minimumPrincipalKrw?: number;
  ordinaryBudgetKrw?: number;
  usdKrw: number | null;
  usdKrwObservedAt?: string | null;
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
  const usdKrw = model.structure.usdKrwObservedAt && positive(model.structure.usdKrwRate) ? model.structure.usdKrwRate : null;
  const held = new Map(model.structure.holdingRows.map(row => [portfolioStructureHoldingIdentityKey(row), row]));
  const rows: BasisRow[] = [];
  const unavailable: string[] = [];
  const replayCandidates = new Set(preview.executionPolicy?.rows.filter(row => row.buyable && !row.buyHold && row.targetExplicit !== false && typeof row.targetWeightBps === "number" && row.targetWeightBps > 0).map(row => row.allocationKey));
  for (const row of preview.rows) {
    const eligibleBuy = !row.buyExcluded && row.trimAmountKrw === 0 && row.targetWeightPct !== 0;
    // A capped or deferred sale can make a currently inactive row tradable.
    const needsReplayQuote = replayCandidates.has(row.allocationKey) || !!preview.executionPolicy &&
      (row.currentValueKrw > 0 && row.targetWeightPct != null);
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
  const ordinaryBudgetKrw = Math.max(0, Math.floor(preview.totalAllocatedKrw - (preview.priorityProceedsKrw ?? 0)));
  return {...(preview.executionPolicy ? {executionPolicy: preview.executionPolicy} : {}),
    ordinaryBudgetKrw, budgetKrw: Math.min(ordinaryBudgetKrw, Math.floor(preview.cashAmountKrw)), usdKrw, usdKrwObservedAt:model.structure.usdKrwObservedAt, rows, unavailable};
}

export function contributionWalletAccount(walletKey: string) {
  return walletKey.slice(0, walletKey.lastIndexOf(":"));
}

export function contributionCashWallets(rows: readonly {walletKey: string; accountName: string; currency: Currency | null}[], allowFx: boolean) {
  const wallets = new Map<string, {walletKey: string; accountName: string; currency: Currency}>();
  for (const row of rows) {
    if (!row.currency) continue;
    const account = contributionWalletAccount(row.walletKey);
    for (const currency of allowFx ? currencies : [row.currency]) {
      const walletKey = account + ":" + currency;
      wallets.set(walletKey, {walletKey, accountName:row.accountName, currency});
    }
  }
  return [...wallets.values()];
}

const projectedSale = (row: BasisRow, usdKrw: number | null, rule: ContributionOrderRule, useConfiguredSaleStep = false, valuationPerUnit?:Decimal) => {
  if (!(row.trimKrw > 0) || !positive(row.quantity)) return [];
  if (row.unit === "gram" && rule.kind !== "whole") throw Error("invalid_gold_order_unit");
  const priceKrw = Decimal.from(row.price).mul(row.currency === "USD" ? usdKrw! : 1);
  const step = Decimal.from(rule.kind === "whole" ? 1 : useConfiguredSaleStep && rule.kind === "fractional-shares" ? rule.step.trim().replace(/^\./,"0.") : fractionalShareStep);
  const heldLots = Decimal.from(row.quantity).div(step).minor("KRW", "floor");
  const plannedLots = row.fullExit ? heldLots : Decimal.from(row.trimKrw).div((valuationPerUnit ?? priceKrw).mul(step)).minor("KRW", "floor");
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

const currencies = ["KRW", "USD"] as const;
type Balance = Record<Currency, number>;
const emptyBalance = (): Balance => ({KRW:0, USD:0});
const after = (available: Balance, used: Balance): Balance =>
  ({KRW:Math.max(0,available.KRW-used.KRW), USD:Math.max(0,available.USD-used.USD)});
const nonzero = (amount: Balance) => amount.KRW > 0 || amount.USD > 0;

type SettlementFunds = {wallet: string; accountName: string; currency: Currency; aMinor: number; bMinor: number};
type ProjectedSales = ReturnType<typeof projectedSale>;
type SettledSale = ProjectedSales[number] & { feeMinor?: number };
type PrincipalObjective = NonNullable<Parameters<typeof sizeSettlementAccount>[0]["objective"]>;
type AccountOrders = NonNullable<ReturnType<typeof sizeSettlementAccount>>;
type AccountAsset = Parameters<typeof sizeSettlementAccount>[0]["assets"][number];
type Conversion = {phase:"immediate" | "settlement"; accountKey:string; accountName:string; from:Currency; krw:number; usdMinor:number};
type FundingAccount = {
  key:string; name:string; a:Balance; withdrawal:Balance; cash:Balance; assets:AccountAsset[];
};

function wonValue(balance: Balance, usdKrw: number) {
  const amount = Decimal.from(usdKrw).mul(balance.USD).div(100);
  return balance.KRW + Number((amount.n + amount.d - BigInt(1)) / amount.d);
}

function saleCash(row: BasisRow, quantity: number, rule: ContributionOrderRule) {
  const {fee} = parseOrderTerms(rule, row.currency, row.unit);
  const gross = Number(Decimal.from(row.price).mul(quantity).minor(row.currency, "floor"));
  const feeMinor = Math.max(fee.minimumMinor, fee.fixedMinor + Math.ceil(gross * fee.rateBps / 10000));
  return {feeMinor, proceeds: gross - feeMinor};
}

function accountsForOrders(basis: ContributionOrderBasis, settings: ContributionOrderSettings, sales: ProjectedSales, assets: OrderSizingAsset[]) {
  const rows = new Map(basis.rows.map(row => [row.key,row]));
  const accounts = new Map<string, FundingAccount>();
  function account(row: BasisRow) {
    const key = contributionWalletAccount(row.walletKey);
    let group = accounts.get(key);
    if (!group) {
      const cash = settings.useCashLimits
        ? {KRW:nativeMinor(settings.cashByWallet[key + ":KRW"], "KRW"),
          USD:basis.usdKrw ? nativeMinor(settings.cashByWallet[key + ":USD"], "USD") : 0}
        : {KRW:basis.budgetKrw, USD:0};
      group = {key,name:row.accountName,a:emptyBalance(),withdrawal:emptyBalance(),cash,assets:[]};
      accounts.set(key,group);
    }
    return group;
  }
  for (const asset of assets) {
    const row = rows.get(asset.key)!;
    account(row).assets.push({...asset, priority:true, ordinaryLimitKrw:asset.maxPrincipalKrw});
  }
  const validSales = sales.flatMap((sale): SettledSale[] => {
    const row = rows.get(sale.key)!;
    const {feeMinor,proceeds} = saleCash(row, sale.quantity, settings.rules[row.key] ?? defaultContributionOrderRule);
    if (proceeds <= 0) return [];
    account(row)[row.prioritySale ? "a" : "withdrawal"][row.currency] += proceeds;
    return [feeMinor > 0 ? {...sale, feeMinor} : sale];
  });
  return {accounts:[...accounts.values()].sort((x,y) => x.key.localeCompare(y.key)), rows, validSales};
}

function conversion(phase:Conversion["phase"], group:FundingAccount, orders:AccountOrders): Conversion[] {
  const fx = orders.conversion;
  if (!fx) return [];
  const buyingUsd = fx.from === "KRW";
  return [{phase, accountKey:group.key, accountName:group.name, from:fx.from,
    krw:buyingUsd ? fx.fromMinor : fx.toMinor, usdMinor:buyingUsd ? fx.toMinor : fx.fromMinor}];
}

function ordinaryOrderBudget(basis: ContributionOrderBasis) {
  return Math.min(basis.budgetKrw,basis.ordinaryBudgetKrw ?? basis.budgetKrw);
}

function accountBasket(group:FundingAccount, assets:AccountAsset[], cash:Balance, budget:number, usdKrw:number,
  phase:"immediate" | "combined", preferMinimalSupplement=false, objective?: PrincipalObjective) {
  return sizeSettlementAccount({accountKey:group.key, usdKrw, assets, ordinaryLimitKrw:budget, objective,
    a:phase === "immediate" ? emptyBalance() : group.a, b:cash, immediate:phase === "immediate", preferMinimalSupplement});
}

function afterOrder(cash:Balance, order:AccountOrders) {
  const remaining = after(cash,order.usedB);
  remaining.KRW += order.change.bKrw;
  return remaining;
}

type PhasePlan = {now:AccountOrders | null; later:AccountOrders | null; timingLimited?:boolean};

function phaseScore(plan:PhasePlan, assets:AccountAsset[], usdKrw:number, includeConversionCosts=false) {
  const principal = new Map<string,number>();
  const money = (minor:number, currency:Currency) => currency === "USD" ? Decimal.from(usdKrw).mul(minor).div(100) : Decimal.from(minor);
  let fees = Decimal.from(0), total = Decimal.from(0), immediate = Decimal.from(0);
  for (const basket of [plan.now,plan.later]) for (const row of basket?.orders ?? []) {
    principal.set(row.key,(principal.get(row.key) ?? 0)+row.principalMinor);
    total = total.add(money(row.principalMinor,row.currency));
    fees = fees.add(money(row.feeMinor,row.currency));
    if (basket === plan.now) immediate = immediate.add(money(row.principalMinor,row.currency));
  }
  if (includeConversionCosts) for (const basket of [plan.now,plan.later]) {
    const fx = basket?.conversion;
    if (fx) fees = fees.add(fx.from === "KRW" ? money(fx.fromMinor,"KRW").sub(money(fx.toMinor,"USD"))
      : money(fx.fromMinor,"USD").sub(money(fx.toMinor,"KRW")));
  }
  const later = plan.later;
  const usedA = later ? money(later.usedA.USD,"USD").add(later.usedA.KRW-later.change.aKrw) : Decimal.from(0);
  const laterPrincipal = total.sub(immediate);
  const coverage = usedA.compare(laterPrincipal) > 0 ? laterPrincipal : usedA;
  let error = Decimal.from(0);
  for (const asset of assets) {
    const delta = money(principal.get(asset.key) ?? 0,asset.currency).sub(asset.targetKrw);
    error = error.add(delta.n < BigInt(0) ? delta.mul(-1) : delta);
  }
  return {coverage,total,error,fees,immediate};
}

function betterPhase(candidate:ReturnType<typeof phaseScore>, best:ReturnType<typeof phaseScore>) {
  const rank = candidate.coverage.compare(best.coverage) || candidate.total.compare(best.total) ||
    best.error.compare(candidate.error) || best.fees.compare(candidate.fees) || candidate.immediate.compare(best.immediate);
  return rank > 0;
}

function sourceDebits({now,later}:PhasePlan) {
  return [later ? later.usedA.KRW-later.change.aKrw : 0,later?.usedA.USD ?? 0,
    (now ? now.usedB.KRW-now.change.bKrw : 0)+(later ? later.usedB.KRW-later.change.bKrw : 0),
    (now?.usedB.USD ?? 0)+(later?.usedB.USD ?? 0)];
}

function sameOrders(combined: SizedContributionOrder[], split: SizedContributionOrder[]) {
  const unmet = new Map(combined.map(order => [order.key, {amount:order.principalMinor, quantity:Decimal.from(order.quantity ?? 0)}]));
  for (const order of split) {
    const rest = unmet.get(order.key);
    if (!rest) return false;
    rest.amount -= order.principalMinor;
    rest.quantity = rest.quantity.sub(order.quantity ?? 0);
  }
  return [...unmet.values()].every(rest => rest.amount === 0 && rest.quantity.compare(0) === 0);
}

/** Establish the final basket before assigning a single unit to either phase.
 * A split must still buy the same native principal and cover the same loss
 * proceeds. A fresh settlement check catches fixed fees and FX rounding. */
function phaseOrders(group:FundingAccount, budget:number, usdKrw:number, objective?:PrincipalObjective):PhasePlan {
  if (!nonzero(group.a)) {
    return {now:accountBasket(group,group.assets,group.cash,budget,usdKrw,"immediate",false,objective), later:null};
  }
  const combined = accountBasket(group,group.assets,group.cash,budget,usdKrw,"combined",false,objective);
  if (!combined || !nonzero(combined.usedA)) {
    return {now:accountBasket(group,group.assets,group.cash,budget,usdKrw,"immediate",false,objective), later:null};
  }
  let best:PhasePlan = {now:null,later:combined};
  const newMoney = combined.usedBKrw;
  if (!newMoney) return best;
  const jointScore = phaseScore(best,group.assets,usdKrw,!!objective);
  const jointDebits = sourceDebits(best);
  let bestScore = jointScore;
  function tryNow(now:AccountOrders) {
    const bought = new Map(now.orders.map(row=>[row.key,row]));
    const pending = (objective ? selected : group.assets).flatMap(asset => {
      const order = bought.get(asset.key);
      if (!order) return [asset];
      const rate = asset.currency === "USD" ? Decimal.from(usdKrw).div(100) : Decimal.from(1);
      const cap = (asset.maxPrincipalMinor ?? Number(Decimal.from(asset.maxPrincipalKrw).div(rate).minor("KRW","floor"))) - order.principalMinor;
      return cap > 0 ? [{...asset,maxPrincipalMinor:cap,
        targetKrw:Math.max(0,Decimal.from(asset.targetKrw).sub(rate.mul(order.principalMinor)).toNumber())}] : [];
    });
    const later = accountBasket(group,pending,afterOrder(group.cash,now),budget-now.spentKrw,usdKrw,"combined");
    if (!later || !nonzero(later.usedA)) return;
    if (objective && !sameOrders(combined!.orders, [...now.orders, ...later.orders])) return;
    const next = {now,later};
    const score = phaseScore(next,group.assets,usdKrw,!!objective);
    if (objective && score.fees.compare(jointScore.fees) > 0) return;
    // Match the combined solver's settled-cash tie policy. Keep its chosen
    // reference fixed when comparing baskets from different phase splits.
    const subWon = (left:Decimal,right:Decimal) => {
      const delta = left.sub(right);
      return delta.compare(-1) > 0 && delta.compare(1) < 0;
    };
    if (score.fees.compare(jointScore.fees) === 0 && sourceDebits(next).every((value,index) => value === jointDebits[index]) &&
      subWon(score.coverage,jointScore.coverage) && subWon(score.total,jointScore.total)) {
      score.coverage = jointScore.coverage;
      score.total = jointScore.total;
    }
    if (betterPhase(score,bestScore)) {best=next; bestScore=score;}
  }
  const targetOrders = new Map(combined.orders.map(order => [order.key,order]));
  const selected = group.assets.flatMap(asset => {
    const order = targetOrders.get(asset.key);
    return order ? [{...asset,maxPrincipalMinor:order.principalMinor}] : [];
  });
  // A whole-ticket alternative can move intact orders forward even when
  // splitting one security would incur a second commission or minimum.
  for (const intact of [false,true]) {
    const choices = intact ? selected.map(asset => ({...asset,order:{kind:"fractional-amount" as const,amountStepMinor:asset.maxPrincipalMinor}})) : selected;
    const now = accountBasket(group,choices,group.cash,newMoney,usdKrw,"immediate");
    if (!now || now.principalKrw <= (best.now?.principalKrw ?? 0)) continue;
    if (intact) now.orders = now.orders.map(order => ({...order,quantity:targetOrders.get(order.key)!.quantity}));
    tryNow(now);
    if (bestScore.immediate.compare(newMoney) >= 0) return best;
  }
  // Target-equivalent baskets can differ in how early their lots fit. Try the
  // unrestricted cash-first solution, then inspect small whole-lot domains.
  const first = accountBasket(group,group.assets,group.cash,newMoney,usdKrw,"immediate");
  if (!first) return best;
  tryNow(first);
  if (bestScore.immediate.compare(newMoney) >= 0) return best;
  const settlementLimit = wonValue(group.a,usdKrw) + budget;
  const limits = group.assets.map(asset => {
    if (asset.order.kind !== "whole") return null;
    const rate = asset.currency === "USD" ? Decimal.from(usdKrw).div(100) : Decimal.from(1);
    const unit = Decimal.from(asset.order.unitPrice).mul(asset.currency === "USD" ? 100 : 1);
    const max = Number(Decimal.from(Math.min(newMoney,asset.maxPrincipalKrw)).div(rate).div(unit).minor("KRW","floor"));
    const both = Number(Decimal.from(Math.min(settlementLimit,asset.maxPrincipalKrw)).div(rate).div(unit).minor("KRW","floor"));
    return {asset,unit,max,both};
  });
  const combinations = limits.reduce((count,row) => row ? count*(row.max+1) : Infinity,1);
  // The native solver handles its largest whole position without enumerating
  // every unit. Bound the work across all remaining settlement checks as well.
  const ranges = limits.map(row => row ? row.both + 1 : Infinity).sort((a,b)=>b-a);
  const settlementWork = ranges.slice(1).reduce((count,range)=>count*range,1);
  if (combined.approximate || combinations > 128 || combinations*settlementWork > 8192) return {...best,timingLimited:true};
  const choices:AccountAsset[] = [];
  function visit(index:number) {
    if (bestScore.immediate.compare(newMoney) >= 0) return;
    if (index === limits.length) {
      if (!choices.length) return;
      const now = accountBasket(group,choices,group.cash,newMoney,usdKrw,"immediate");
      if (now && now.principalKrw >= (best.now?.principalKrw ?? 0)) tryNow(now);
      return;
    }
    const {asset,unit,max} = limits[index]!;
    for (let lots=max; lots>0; lots--) {
      const amount = unit.mul(lots);
      choices.push({...asset,maxPrincipalMinor:Number((amount.n+amount.d-BigInt(1))/amount.d)});
      visit(index+1);
      choices.pop();
    }
    visit(index+1);
  }
  visit(0);
  return best;
}

function newCashDebit(basket:AccountOrders, usdKrw:number) {
  return Decimal.from(usdKrw).mul(basket.usedB.USD).div(100).add(basket.usedB.KRW-basket.change.bKrw);
}

/** New cash has a common ceiling. First choose lots across accounts, then
 * settle those exact lots against each account's own cash and FX rounding.
 * A two-currency wallet bound alone cannot certify the combined account debit. */
function sharedCashOrders(groups:FundingAccount[], budget:number, usdKrw:number, objective:PrincipalObjective) {
  const cent = Decimal.from(usdKrw).div(100);
  const wallets:Record<string,number> = {};
  const byKey = new Map<string,{priority:boolean;ordinaryLimit:bigint;unitsPerMinor:bigint}>();
  const assets = groups.flatMap(group => {
    const walletValue = BigInt(group.cash.KRW)*cent.d + BigInt(group.cash.USD)*cent.n;
    const limit = BigInt(budget)*cent.d;
    const available = walletValue < limit ? walletValue : limit;
    for (const asset of group.assets) {
      const scale = asset.currency === "USD" ? cent.n : cent.d;
      wallets[asset.walletKey] = Number(available/scale);
      byKey.set(asset.key,{priority:false,ordinaryLimit:available,unitsPerMinor:scale});
    }
    return group.assets;
  });
  const { result } = sizeImmediateContributionOrders({budgetKrw:budget,assets,wallets,objective,
    funding:{priority:BigInt(0),ordinary:BigInt(budget)*cent.d,unitsPerKrw:cent.d,byKey}});
  if (result.status === "unavailable") return null;
  const selected = new Map(result.orders.filter(row=>row.principalMinor > 0).map(row=>[row.key,row]));
  const byAccount = new Map<string,AccountOrders>();
  let debited = Decimal.from(0), reportedSpent = 0, limited = result.status === "approximate";
  for (const group of groups) {
    const locked = group.assets.flatMap(asset => {
      const row = selected.get(asset.key);
      return row ? [{...asset, minPrincipalMinor:row.principalMinor, maxPrincipalMinor:row.principalMinor}] : [];
    });
    if (!locked.length) continue;
    const basket = accountBasket(group,locked,group.cash,budget,usdKrw,"immediate");
    if (!basket || !sameOrders(locked.map(asset=>selected.get(asset.key)!),basket.orders) ||
      basket.usedB.KRW > group.cash.KRW || basket.usedB.USD > group.cash.USD) return null;
    const debit = newCashDebit(basket,usdKrw);
    debited = debited.add(debit);
    reportedSpent += basket.spentKrw;
    const nativeCost = basket.orders.reduce((sum, row) => sum.add(row.currency === "USD" ? cent.mul(row.spentMinor) : row.spentMinor), Decimal.from(0));
    // The search charges native fees exactly. If settling adds an FX-rounding
    // charge, a tied global candidate might settle for a lower total charge.
    limited ||= debit.compare(nativeCost) !== 0;
    byAccount.set(group.key,basket);
  }
  if (debited.compare(budget)>0 || reportedSpent>budget) return null;
  return {byAccount,limited};
}

function settlementOrders(basis: ContributionOrderBasis, settings: ContributionOrderSettings, sales: ProjectedSales, assets: OrderSizingAsset[]) {
  const {accounts,rows,validSales} = accountsForOrders(basis,settings,sales,assets);
  if (basis.executionPolicy) for (const group of accounts) group.assets.sort((a,b)=>a.key.localeCompare(b.key));
  const usdKrw = basis.usdKrw ?? 1;
  const budget = ordinaryOrderBudget(basis);
  const active = accounts.filter(group => group.assets.length && nonzero(group.cash));
  const competing = active.length > 1 && active.reduce((sum,group) => sum+wonValue(group.cash,usdKrw),0) > budget && budget > 0;
  const jointObjective = basis.minimumPrincipalKrw !== undefined && accounts.length > 1 ? {
    minimumPrincipalKrw:basis.minimumPrincipalKrw,
    desiredPrincipalKrw:Math.max(basis.minimumPrincipalKrw,assets.reduce((sum,asset)=>sum+asset.targetKrw,0)),
  } : null;
  const cashObjective = !validSales.length ? jointObjective : null;
  const shared = cashObjective ? sharedCashOrders(active,budget,usdKrw,cashObjective) : null;
  const earmarked = new Map<string,number>();
  const proposed = new Map<string,number>();
  let protectedNew = 0;
  if (competing && !shared) {
    // Shared new cash can supplement loss-sale lots in more than one account.
    // Protect their cheapest executable supplements before proposing other buys.
    for (const group of active) {
      if (!nonzero(group.a) || protectedNew >= budget) continue;
      const premium = accountBasket(group,group.assets,group.cash,budget-protectedNew,usdKrw,"combined",true)?.usedBKrw ?? 0;
      earmarked.set(group.key,premium);
      protectedNew += premium;
    }
    const available = budget-protectedNew;
    const draftAssets = active.flatMap(group => group.assets);
    const wallets:Record<string,number> = {};
    for (const group of active) {
      const cap = Math.min(available,Math.max(0,wonValue(group.cash,usdKrw)-(earmarked.get(group.key) ?? 0)));
      wallets[group.key+":KRW"] = cap;
      wallets[group.key+":USD"] = Number(Decimal.from(cap).div(usdKrw).minor("USD","floor"));
    }
    const draft = sizeImmediateContributionOrders({budgetKrw:available,wallets,assets:draftAssets,objective:cashObjective ?? undefined}).result;
    if (draft.status !== "unavailable") for (const order of draft.orders) {
      const key = contributionWalletAccount(order.walletKey);
      proposed.set(key,(proposed.get(key) ?? 0) + order.spentKrw);
    }
  }

  let future = protectedNew + [...proposed.values()].reduce((sum,amount) => sum+amount,0);
  let spent = 0, principal = 0, reservedKrw = 0, approximate = shared?.limited ?? (competing || !!jointObjective), relaxed = false;
  let newFundingUsed = Decimal.from(0);
  const orders:SizedContributionOrder[] = [], conditionalBuys:SizedContributionOrder[] = [];
  const conversions:Conversion[] = [], settlementWallets:SettlementFunds[] = [];
  const accepted = new Set<string>();
  let remainingMinimum = basis.minimumPrincipalKrw;
  let fallbackCashLeft = Decimal.from(budget);
  let remainingPreference = assets.reduce((sum, asset) => sum + asset.targetKrw, 0);
  for (const group of accounts) {
    future -= (earmarked.get(group.key) ?? 0) + (proposed.get(group.key) ?? 0);
    const limit = Math.min(Math.max(0,budget-spent-reservedKrw-future),wonValue(group.cash,usdKrw),
      Number(fallbackCashLeft.minor("KRW","floor")));
    const preference = group.assets.reduce((sum, asset) => sum + asset.targetKrw, 0);
    remainingPreference -= preference;
    const minimum = Math.max(0, (remainingMinimum ?? 0) - remainingPreference);
    const objective = remainingMinimum === undefined ? undefined : {
      minimumPrincipalKrw:minimum, desiredPrincipalKrw:Math.max(minimum, preference),
    };
    let phase = shared ? {now:shared.byAccount.get(group.key) ?? null,later:null,timingLimited:false}
      : phaseOrders(group,limit,usdKrw,objective);
    if (cashObjective && !shared && phase.now) {
      // Exchanging the net shortfall settles to whole won. Reserve that cash
      // before the next account and resize when rounding breaks today's limit.
      if (newCashDebit(phase.now,usdKrw).compare(limit)>0) {
        phase = phaseOrders(group,Math.max(0,limit-1),usdKrw,objective);
      }
      if (phase.now) fallbackCashLeft = fallbackCashLeft.sub(newCashDebit(phase.now,usdKrw));
    }
    const {now,later,timingLimited} = phase;
    if (remainingMinimum !== undefined) remainingMinimum -= (now?.principalKrw ?? 0) + (later?.principalKrw ?? 0);
    approximate ||= !!timingLimited;
    if (now) {
      newFundingUsed = newFundingUsed.add(newCashDebit(now,usdKrw));
      orders.push(...now.orders);
      conversions.push(...conversion("immediate",group,now));
      spent += now.spentKrw;
      principal += now.principalKrw;
      approximate ||= now.approximate;
      relaxed ||= now.relaxed;
    }
    const remainder = basis.executionPolicy ? {...group.a} : emptyBalance();
    if (later) {
      newFundingUsed = newFundingUsed.add(newCashDebit(later,usdKrw));
      accepted.add(group.key);
      conditionalBuys.push(...later.orders);
      conversions.push(...conversion("settlement",group,later));
      reservedKrw += later.usedBKrw;
      approximate ||= later.approximate;
      Object.assign(remainder,after(group.a,later.usedA));
      remainder.KRW += later.change.aKrw;
    }
    for (const currency of currencies) {
      if (!group.withdrawal[currency] && !remainder[currency] && !(later && group.a[currency])) continue;
      settlementWallets.push({wallet:group.key+":"+currency,accountName:group.name,currency,
        aMinor:remainder[currency],bMinor:group.withdrawal[currency]});
    }
  }
  const allBuys = new Map<string,number>();
  for (const order of [...orders,...conditionalBuys]) allBuys.set(order.key,(allBuys.get(order.key) ?? 0) + order.principalKrw);
  const summary = {orders,principalKrw:principal,spentKrw:spent,feesKrw:spent-principal,remainingKrw:basis.budgetKrw-spent,
    allocationErrorKrw:assets.reduce((sum,asset) => sum+Math.abs(asset.targetKrw-(allBuys.get(asset.key) ?? 0)),0)};
  const result:OrderSizingResult = approximate ? {...summary,status:"approximate",reason:"search_limit"} : {...summary,status:"exact"};
  return {result, relaxed, conversions, sales:validSales.filter(sale => {
    const row = rows.get(sale.key)!;
    return !!basis.executionPolicy || !row.prioritySale || accepted.has(contributionWalletAccount(row.walletKey));
  }), conditionalBuys, settlementWallets, reinvestmentRemainders:settlementWallets.filter(wallet => wallet.aMinor > 0)
    .map(({wallet,accountName,currency,aMinor}) => ({wallet,accountName,currency,minor:aMinor})),
    reservedKrw, newFundingUsedKrw:newFundingUsed.toNumber(), approximateReinvestment:approximate, immediateOrderBudgetKrw:budget-reservedKrw};
}

function invalidOrderPlan() {
  return {status:"invalid" as const, result:null, sales:[] as SettledSale[], conditionalBuys:[] as SizedContributionOrder[],
    settlementWallets:[] as SettlementFunds[], reinvestmentRemainders:[], conversions:[] as Conversion[],
    immediateOrderBudgetKrw:0, approximateReinvestment:false, reservedKrw:0, newFundingUsedKrw:null, relaxed:false};
}

function sizePlan(basis: ContributionOrderBasis, settings: ContributionOrderSettings, previousSales?: ProjectedSales) {
  let sales: ReturnType<typeof projectedSale> = [];
  const buyRows = basis.rows.filter(row => (row.targetKrw > 0 || (!!basis.executionPolicy && row.maxBuyKrw > 0)) && !(row.trimKrw > 0) && (row.currency === "KRW" || positive(basis.usdKrw)));
  const assets: OrderSizingAsset[] = [];

  try {
    if (![basis.budgetKrw, ordinaryOrderBudget(basis)].every(amount => Number.isSafeInteger(amount) && amount >= 0)) throw Error("invalid_order_budget");
    sales = basis.rows.filter(row => row.currency === "KRW" || positive(basis.usdKrw)).flatMap(row => {
      // A native lot can have a sub-won KRW value. Keep the verified lot on replay
      // when its whole-won funding cap is unchanged.
      const previous = previousSales?.find(sale => sale.key === row.key);
      if (previous && row.trimKrw > 0 && row.trimKrw === Math.max(1, Math.floor(previous.principalKrw))) return [previous];
      return projectedSale(row, basis.usdKrw, settings.rules[row.key] ?? defaultContributionOrderRule, !!basis.executionPolicy);
    });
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

    return {status:"ready" as const, ...settlementOrders(basis, settings, sales, assets)};
  } catch {
    return invalidOrderPlan();
  }
}

type PolicyInput = NonNullable<ContributionOrderBasis["executionPolicy"]>;
type AmountPlan = Extract<ReturnType<typeof calculateExplainableAdditionalContribution<null>>, {status:"ready"}>;
type SizedPlan = Extract<ReturnType<typeof sizePlan>, {status:"ready"}>;
type Constraint = "missing_order_data" | "buy_hold" | "sale_excluded" | "lot_or_target_cap" |
  "partial_sale_deferred" | "quantity_search_limit" | "net_proceeds_unallocated" | "minimum_new_budget_unmet" | "purchase_cap" | "plan_headroom" | "soft_preference" | "account_funding" | "order_costs" | "order_increments";

function orderMetadata() {
  return {
    actualHoldingsKrw:null as number|null, actualWeights:null as Record<string,number>|null,
    minimumShortfallKrw:null as number|null, unusedAmountKrw:null as number|null, projectedNewBudgetKrw:null as number|null,
    netSaleProceedsKrw:null as number|null, estimatedFeesKrw:null as number|null,
    constraints:[] as Constraint[], amountPlan:null as AmountPlan|null,
  };
}

function wonPerMinor(row: BasisRow, usdKrw:number|null) {
  return Decimal.from(row.currency === "USD" ? usdKrw! : 1).div(10 ** MINOR_DIGITS[row.currency]);
}

function saleRows(basis:ContributionOrderBasis, amounts:AmountPlan, settings:ContributionOrderSettings) {
  const byKey = new Map(amounts.rows.map(row => [row.allocationKey,row]));
  return basis.rows.flatMap(row => {
    const amount = byKey.get(row.key)!;
    const fullExit = amount.trimReason === "eligible_zero_target_exit";
    const rule = settings.rules[row.key] ?? defaultContributionOrderRule;
    if (!row.quantity || !amount.trimAmountKrw && !(fullExit && row.quantity > 0)) return [];
    const trimKrw = fullExit ? Math.max(1,amount.trimAmountKrw) : amount.trimAmountKrw;
    const bookPrice=Decimal.from(amount.currentValueKrw).div(row.quantity);
    return projectedSale({...row,trimKrw,fullExit},basis.usdKrw,rule,true,bookPrice).flatMap(sale => {
      const {proceeds,feeMinor} = saleCash(row,sale.quantity,rule);
      if (proceeds <= 0) return [];
      const rate = wonPerMinor(row,basis.usdKrw);
      return [{row,sale,fullExit,book:bookPrice.mul(sale.quantity),proceeds,net:rate.mul(proceeds),fee:rate.mul(feeMinor)}];
    });
  });
}

type SaleRows = ReturnType<typeof saleRows>;
/** Value only the quantities that will remain, at the original valuation
 * snapshot. A rounded debit (or its fee) is not an asset valuation. */
function positions(input:PolicyInput, basis:ContributionOrderBasis, sales:SaleRows, plan:SizedPlan, planTotalKrw:number) {
  const quotes = new Map(basis.rows.map(row => [row.key,row]));
  const values = new Map(input.rows.map(row => [row.allocationKey,Decimal.from(row.currentValueKrw)]));
  function valuePerShare(row:BasisRow) {
    const opening = input.rows.find(holding=>holding.allocationKey===row.key)!;
    return row.quantity && opening.currentValueKrw > 0 ? Decimal.from(opening.currentValueKrw).div(row.quantity)
      : Decimal.from(row.price).mul(row.currency === "USD" ? basis.usdKrw! : 1);
  }
  for (const {row,sale} of sales) values.set(row.key,values.get(row.key)!.sub(valuePerShare(row).mul(sale.quantity)));
  const afterSales = new Map(values);
  const bought = new Set<string>();
  for (const order of [...plan.result.orders,...plan.conditionalBuys]) {
    if (!order.principalMinor) continue;
    const row = quotes.get(order.key)!;
    const quantity = order.quantity !== null ? Decimal.from(order.quantity) :
      Decimal.from(order.principalMinor).div(10**MINOR_DIGITS[row.currency]).div(row.price);
    values.set(row.key,values.get(row.key)!.add(valuePerShare(row).mul(quantity)));
    bought.add(row.key);
  }
  const total = [...values.values()].reduce((sum,v)=>sum.add(v),Decimal.from(0));
  const capTotal = Decimal.from(planTotalKrw);
  const violations = input.rows.filter(row => bought.has(row.allocationKey) &&
    values.get(row.allocationKey)!.mul(10000).compare(capTotal.mul(row.targetWeightBps ?? 0)) > 0);
  return {values,total,afterSales,violations,valuePerShare,capTotal};
}

function checkedBasket(input:PolicyInput, original:ContributionOrderBasis, amounts:AmountPlan,
  settings:ContributionOrderSettings, sales:SaleRows, constraints:Set<Constraint>) {
  const byKey = new Map(amounts.rows.map(row => [row.allocationKey,row]));
  const saleByKey = new Map(sales.map(item=>[item.row.key,item]));
  const eligible = new Set(input.rows.filter(row => row.buyable).map(row => row.allocationKey));
  let current:ContributionOrderBasis = {...original, budgetKrw:amounts.cashAmountKrw, ordinaryBudgetKrw:amounts.cashAmountKrw,
    minimumPrincipalKrw:sales.reduce((sum, item) => sum.add(item.net),
      Decimal.from(amounts.minimumExecutionTargetKrw - amounts.netSaleProceedsKrw)).toNumber(),
    rows:original.rows.map(row => {
      const amount = byKey.get(row.key)!;
      const sale = saleByKey.get(row.key);
      return {...row,trimKrw:sale ? Math.max(1,Math.floor(sale.sale.principalKrw)) : 0,prioritySale:true,
        fullExit:sale?.fullExit ?? false, targetKrw:amount.buyExcluded || sale ? 0 : amount.allocationKrw,
        maxBuyKrw:!eligible.has(row.key) || amount.buyExcluded || sale ? 0 : Math.floor(amount.baseNeedKrw)};
    })};
  // Cap repairs only tighten real buy headroom; each retry jointly sizes both
  // order phases from the original cash, fees and quantities.
  const attempts = 2*current.rows.length+4;
  for (let attempt=0; attempt<=attempts; attempt++) {
    if (attempt===attempts) {
      constraints.add("quantity_search_limit");
      current={...current,rows:current.rows.map(row=>({...row,targetKrw:0,maxBuyKrw:0}))};
    }
    const projected = sizePlan(current,settings,sales.map(item=>item.sale));
    if (projected.status !== "ready") throw Error("invalid_order_terms");
    const actual = positions(input,current,sales,projected,amounts.planTotalKrw);
    if (!actual.violations.length) return {plan:projected,actual};
    constraints.add("lot_or_target_cap");
    const caps = new Map(actual.violations.map(row => {
      // Order and valuation quotes can differ. Translate the fixed marked-value room to execution principal.
      const opening=actual.afterSales.get(row.allocationKey)!;
      const headroom=actual.capTotal.mul(Number(row.targetWeightBps)).div(10000).sub(opening);
      const quote = current.rows.find(r=>r.key===row.allocationKey)!;
      const priceKrw = Decimal.from(quote.price).mul(quote.currency === "USD" ? current.usdKrw! : 1);
      return [row.allocationKey,Math.max(0,Number(headroom.mul(priceKrw).div(actual.valuePerShare(quote)).minor("KRW","floor")))];
    }));
    current={...current,rows:current.rows.map(row=>caps.has(row.key)
      ? {...row,maxBuyKrw:Math.min(row.maxBuyKrw-1,caps.get(row.key)!),targetKrw:Math.min(row.targetKrw,caps.get(row.key)!)} : row)};
  }
  throw Error("unvalidated_order_basket");
}

function sizePolicyCandidate(basis:ContributionOrderBasis, input:PolicyInput, settings:ContributionOrderSettings, ordinaryCaps:Record<string,number>) {
  const constraints=new Set<Constraint>();
  if (basis.unavailable.length) constraints.add("missing_order_data");
  const iterations = input.rows.length+3;
  for(let pass=0;pass<=iterations;pass++) {
    const preliminary=calculateExplainableAdditionalContribution({...input,saleCapsKrw:ordinaryCaps});
    if(preliminary.status!=="ready") throw Error("invalid_amount_plan");
    const sales=saleRows(basis,preliminary,settings);
    const caps:Record<string,number>={};
    const net:Record<string,number>={};
    for(const row of preliminary.rows) caps[row.allocationKey]=0;
    for(const item of sales) {
      caps[item.row.key]=Math.max(1,Number(item.book.minor("KRW","floor")));
      net[item.row.key]=Number(item.net.minor("KRW","floor"));
    }
    if(preliminary.rows.some(row=>row.requestedTrimKrw>0&&!basis.rows.some(quote=>quote.key===row.allocationKey && quote.quantity!=null))) {
      constraints.add("missing_order_data");
    }
    const amounts=calculateExplainableAdditionalContribution({...input,saleCapsKrw:caps,saleNetKrw:net});
    if(amounts.status!=="ready") throw Error("invalid_executed_allocation");
    const {actual,plan}=checkedBasket(input,basis,amounts,settings,sales,constraints);
    const spentByAccount=new Map<string,Decimal>();
    const principalByAccount=new Map<string,Decimal>();
    let fees=sales.reduce((sum,item)=>sum.add(item.fee),Decimal.from(0));
    for(const order of [...plan.result.orders,...plan.conditionalBuys]) {
      const row=basis.rows.find(row=>row.key===order.key)!;
      const rate=wonPerMinor(row,basis.usdKrw);
      const account=contributionWalletAccount(row.walletKey);
      spentByAccount.set(account,(spentByAccount.get(account) ?? Decimal.from(0)).add(rate.mul(order.spentMinor)));
      principalByAccount.set(account,(principalByAccount.get(account) ?? Decimal.from(0)).add(rate.mul(order.principalMinor)));
      fees=fees.add(rate.mul(order.feeMinor));
    }
    for (const conversion of plan.conversions) {
      const foreignValue=Decimal.from(basis.usdKrw!).mul(conversion.usdMinor).div(100);
      const cost=conversion.from==="KRW" ? Decimal.from(conversion.krw).sub(foreignValue) : foreignValue.sub(conversion.krw);
      if (cost.compare(0)<0) throw Error("invalid_fx_rounding");
      spentByAccount.set(conversion.accountKey,(spentByAccount.get(conversion.accountKey) ?? Decimal.from(0)).add(cost));
      fees=fees.add(cost);
    }
    // Prioritize liquidation and the chosen new budget. Partial sales may only
    // fill incremental purchases in the *same* account.
    const exits=new Map<string,Decimal>();
    for(const {row,net,fullExit} of sales) if(fullExit) {
      const account=contributionWalletAccount(row.walletKey);
      exits.set(account,(exits.get(account) ?? Decimal.from(0)).add(net));
    }
    const room=new Map([...spentByAccount].map(([key,value])=>[key,value.sub(exits.get(key) ?? 0)]));
    const partial=sales.filter(item=>!item.fullExit);
    let resized=false;
    for(const item of partial.sort((a,b)=>a.row.key.localeCompare(b.row.key))) {
      const account=contributionWalletAccount(item.row.walletKey);
      const capacity=room.get(account) ?? Decimal.from(0);
      if(item.net.compare(capacity)<=0 && pass<iterations-1) {room.set(account,capacity.sub(item.net)); continue;}
      const fundedBook = capacity.compare(0)<=0 || pass>=iterations-1 ? 0
        : Number(capacity.add(item.fee).mul(item.book).div(item.sale.principalKrw).minor("KRW","floor"));
      ordinaryCaps[item.row.key]=Math.max(0,Math.min(fundedBook,Number(item.book.minor("KRW","floor")),caps[item.row.key]-1));
      room.set(account,Decimal.from(0));
      constraints.add("partial_sale_deferred");
      resized=true;
    }
    if(resized) continue;
    const totalSpent=[...spentByAccount.values()].reduce((sum,n)=>sum.add(n),Decimal.from(0));
    const saleNet=sales.reduce((sum,sale)=>sum.add(sale.net),Decimal.from(0));
    const unused=saleNet.add(input.cashAmountKrw).sub(totalSpent);
    if(unused.compare(0)<0) throw Error("insufficient_budget");
    if(plan.approximateReinvestment) constraints.add("quantity_search_limit");
    if(plan.reinvestmentRemainders.length) constraints.add("net_proceeds_unallocated");
    if(input.rows.some(row=>row.buyHold)) constraints.add("buy_hold");
    if (amounts.rows.some(row => !row.buyExcluded && row.strategicNeedKrw > row.baseNeedKrw)) constraints.add("purchase_cap");
    if(input.rows.some(row=>row.targetExplicit!==false&&row.targetWeightBps===0&&input.excludedSellKeys?.includes(row.allocationKey))) constraints.add("sale_excluded");
    if (amounts.totalAllocatedKrw < amounts.buyBudgetKrw && amounts.totalBuyCapacityKrw >= amounts.minimumExecutionTargetKrw &&
        amounts.rows.some(row=>row.ruleSteps.some(step=>step.deltaKrw < 0))) constraints.add("soft_preference");
    if (amounts.totalBuyCapacityKrw < amounts.minimumExecutionTargetKrw) constraints.add("plan_headroom");
    if (plan.reinvestmentRemainders.length) constraints.add("account_funding");
    if (totalSpent.compare(amounts.minimumExecutionTargetKrw) < 0 && amounts.rows.some(row => {
      const quote = basis.rows.find(item => item.key === row.allocationKey);
      if (!quote || row.buyExcluded || !row.baseNeedKrw || !input.rows.find(item => item.allocationKey === row.allocationKey)?.buyable) return false;
      const rule = settings.rules[row.allocationKey] ?? defaultContributionOrderRule;
      const orderValue = actual.values.get(row.allocationKey)!.sub(actual.afterSales.get(row.allocationKey)!);
      return rule.kind === "whole" && orderValue.compare(row.baseNeedKrw) < 0;
    })) constraints.add("order_increments");
    const principal = [...principalByAccount.values()].reduce((sum,value)=>sum.add(value),Decimal.from(0));
    const principalTarget = saleNet.add(amounts.minimumExecutionTargetKrw - amounts.netSaleProceedsKrw);
    const minimumShortfallKrw = Math.max(0, principalTarget.sub(principal).toNumber());
    if (minimumShortfallKrw > 0) constraints.add("minimum_new_budget_unmet");
    if ((minimumShortfallKrw > 0 || unused.compare(0) > 0) && fees.compare(0) > 0) constraints.add("order_costs");
    const result = {...plan,orderBudgetKrw:input.cashAmountKrw, actualHoldingsKrw:actual.total.toNumber(),
      actualWeights:actual.total.compare(0)>0 ? Object.fromEntries([...actual.values].map(([k,v])=>[k,v.mul(100).div(actual.total).toNumber()])) : null,
      minimumShortfallKrw, unusedAmountKrw:unused.toNumber(),projectedNewBudgetKrw:input.cashAmountKrw,netSaleProceedsKrw:saleNet.toNumber(),
      estimatedFeesKrw:fees.toNumber(),constraints:[...constraints],amountPlan:amounts};
    return {result, principal, principalByAccount, sales};
  }
  throw Error("no_validated_candidate");
}

function projectedPolicyPlan(basis:ContributionOrderBasis, input:PolicyInput, settings:ContributionOrderSettings) {
  const baseline = sizePolicyCandidate(basis,input,settings,{});
  const freshFloor = baseline.result.amountPlan.minimumExecutionTargetKrw - baseline.result.amountPlan.netSaleProceedsKrw;
  const partial = baseline.sales.filter(sale => !sale.fullExit);
  if (!freshFloor || !partial.length || baseline.result.minimumShortfallKrw === 0) return baseline.result;

  // Only positive principal left after an account's own sales can represent fresh money.
  // A stranded liquidation in one account cannot displace fresh investment in another.
  const freshByAccount = (candidate:typeof baseline) => {
    const balance = new Map(candidate.principalByAccount);
    for (const item of candidate.sales) {
      const account = contributionWalletAccount(item.row.walletKey);
      balance.set(account,(balance.get(account) ?? Decimal.from(0)).sub(item.net));
    }
    return balance;
  };
  const freshPrincipal = (balance:Map<string,Decimal>) =>
    [...balance.values()].reduce((sum,amount) => amount.compare(0) > 0 ? sum.add(amount) : sum, Decimal.from(0));
  const balances = freshByAccount(baseline);
  const fresh = freshPrincipal(balances);
  let missing = Decimal.from(freshFloor).sub(fresh);
  if (missing.compare(0) <= 0) return baseline.result;

  // Try replacing only the ordinary proceeds needed for the unmet fresh floor.
  // Rounding a smaller sale to its own lot can undo an otherwise affordable buy.
  const caps:Record<string,number> = {};
  for (const row of baseline.result.amountPlan.rows) if (row.trimReason === "eligible_overweight") caps[row.allocationKey]=0;
  for (const item of partial) caps[item.row.key] = Math.max(1,Number(item.book.minor("KRW","floor")));
  for (const item of partial.toSorted((a,b)=>a.row.key.localeCompare(b.row.key))) {
    if (missing.compare(0) <= 0) break;
    const account = contributionWalletAccount(item.row.walletKey);
    const balance = balances.get(account)!;
    const needed = balance.compare(0) < 0 ? missing.sub(balance) : missing;
    const cut = needed.compare(item.net) < 0 ? needed : item.net;
    const keep = item.net.sub(cut);
    const bookCap = keep.compare(0) > 0 ? item.book.mul(keep.add(item.fee)).div(item.net.add(item.fee)) : Decimal.from(0);
    caps[item.row.key] = Math.min(caps[item.row.key],Number(bookCap.minor("KRW","floor")));
    const after = balance.add(cut);
    balances.set(account,after);
    if (after.compare(0) > 0) missing = missing.sub(balance.compare(0) < 0 ? after : cut);
  }
  try {
    const trial = sizePolicyCandidate(basis,input,settings,caps);
    const exitQuantities = new Map(trial.sales.filter(item=>item.fullExit).map(item=>[item.row.key,item.sale.quantity]));
    if (trial.principal.compare(baseline.principal) < 0 || trial.result.minimumShortfallKrw >= baseline.result.minimumShortfallKrw ||
        freshPrincipal(freshByAccount(trial)).compare(fresh) <= 0 ||
        baseline.sales.some(item => item.fullExit && exitQuantities.get(item.row.key) !== item.sale.quantity)) return baseline.result;
    if (!trial.result.constraints.includes("partial_sale_deferred")) trial.result.constraints.push("partial_sale_deferred");
    return trial.result;
  } catch {
    return baseline.result;
  }
}

export function projectContributionOrderPlan(basis:ContributionOrderBasis, settings:ContributionOrderSettings) {
  const source=basis.executionPolicy;
  if(!source) return {...sizePlan(basis,settings),orderBudgetKrw:basis.budgetKrw,...orderMetadata()};
  try {
    const quotes=new Map(basis.rows.map(row=>[row.key,row]));
    const input = {...source, rows: source.rows.map(row => {
      const quote = quotes.get(row.allocationKey);
      const cap = settings.rules[row.allocationKey]?.capKrw.trim();
      return {...row, buyable: row.buyable && !!quote, fundingGroup: quote?.walletKey,
        settlementCurrency: quote?.currency ?? row.settlementCurrency,
        ...(cap ? {buyLimitKrw: Math.min(row.buyLimitKrw ?? Infinity, nativeMinor(cap, "KRW"))} : {})};
    })};
    return projectedPolicyPlan(basis, input, settings);
  } catch {
    return {...invalidOrderPlan(),orderBudgetKrw:0,...orderMetadata()};
  }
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
