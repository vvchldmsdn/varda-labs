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
  plannedSales?: Readonly<Record<string, number>>;
  budgetKrw: number;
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
  const ordinaryBudgetKrw = Math.max(0, Math.floor(preview.totalAllocatedKrw - (preview.priorityProceedsKrw ?? 0)));
  return {...(preview.executionPolicy ? {executionPolicy: preview.executionPolicy, plannedSales} : {}),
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

const currencies = ["KRW", "USD"] as const;
type Balance = Record<Currency, number>;
const emptyBalance = (): Balance => ({KRW:0, USD:0});
const after = (available: Balance, used: Balance): Balance =>
  ({KRW:Math.max(0,available.KRW-used.KRW), USD:Math.max(0,available.USD-used.USD)});
const nonzero = (amount: Balance) => amount.KRW > 0 || amount.USD > 0;

type SettlementFunds = {wallet: string; accountName: string; currency: Currency; aMinor: number; bMinor: number};
type ProjectedSales = ReturnType<typeof projectedSale>;
type SettledSale = ProjectedSales[number] & { feeMinor?: number };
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
    const {fee} = parseOrderTerms(settings.rules[row.key] ?? defaultContributionOrderRule, row.currency, row.unit);
    const gross = Number(Decimal.from(row.price).mul(sale.quantity).minor(row.currency, "floor"));
    const feeMinor = Math.max(fee.minimumMinor,fee.fixedMinor + Math.ceil(gross * fee.rateBps / 10000));
    const proceeds = gross - feeMinor;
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
  phase:"immediate" | "combined", preferMinimalSupplement=false) {
  return sizeSettlementAccount({accountKey:group.key, usdKrw, assets, ordinaryLimitKrw:budget,
    a:phase === "immediate" ? emptyBalance() : group.a, b:cash, immediate:phase === "immediate", preferMinimalSupplement});
}

function afterOrder(cash:Balance, order:AccountOrders) {
  const remaining = after(cash,order.usedB);
  remaining.KRW += order.change.bKrw;
  return remaining;
}

type PhasePlan = {now:AccountOrders | null; later:AccountOrders | null; timingLimited?:boolean};

function phaseScore(plan:PhasePlan, assets:AccountAsset[], usdKrw:number) {
  const principal = new Map<string,number>();
  const money = (minor:number, currency:Currency) => currency === "USD" ? Decimal.from(usdKrw).mul(minor).div(100) : Decimal.from(minor);
  let fees = Decimal.from(0), total = Decimal.from(0), immediate = Decimal.from(0);
  for (const basket of [plan.now,plan.later]) for (const row of basket?.orders ?? []) {
    principal.set(row.key,(principal.get(row.key) ?? 0)+row.principalMinor);
    total = total.add(money(row.principalMinor,row.currency));
    fees = fees.add(money(row.feeMinor,row.currency));
    if (basket === plan.now) immediate = immediate.add(money(row.principalMinor,row.currency));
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

/** Establish the final basket before assigning a single unit to either phase.
 * A split must still buy the same native principal and cover the same loss
 * proceeds. A fresh settlement check catches fixed fees and FX rounding. */
function phaseOrders(group:FundingAccount, budget:number, usdKrw:number):PhasePlan {
  if (!nonzero(group.a)) {
    return {now:accountBasket(group,group.assets,group.cash,budget,usdKrw,"immediate"), later:null};
  }
  const combined = accountBasket(group,group.assets,group.cash,budget,usdKrw,"combined");
  if (!combined || !nonzero(combined.usedA)) {
    return {now:accountBasket(group,group.assets,group.cash,budget,usdKrw,"immediate"), later:null};
  }
  let best:PhasePlan = {now:null,later:combined};
  const newMoney = combined.usedBKrw;
  if (!newMoney) return best;
  const jointScore = phaseScore(best,group.assets,usdKrw);
  const jointDebits = sourceDebits(best);
  let bestScore = jointScore;
  function tryNow(now:AccountOrders) {
    const bought = new Map(now.orders.map(row=>[row.key,row]));
    const pending = group.assets.flatMap(asset => {
      const order = bought.get(asset.key);
      if (!order) return [asset];
      const rate = asset.currency === "USD" ? Decimal.from(usdKrw).div(100) : Decimal.from(1);
      const cap = Number(Decimal.from(asset.maxPrincipalKrw).div(rate).minor("KRW","floor")) - order.principalMinor;
      return cap > 0 ? [{...asset,maxPrincipalMinor:cap,
        targetKrw:Math.max(0,Decimal.from(asset.targetKrw).sub(rate.mul(order.principalMinor)).toNumber())}] : [];
    });
    const later = accountBasket(group,pending,afterOrder(group.cash,now),budget-now.spentKrw,usdKrw,"combined");
    if (!later || !nonzero(later.usedA)) return;
    const next = {now,later};
    const score = phaseScore(next,group.assets,usdKrw);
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

function settlementOrders(basis: ContributionOrderBasis, settings: ContributionOrderSettings, sales: ProjectedSales, assets: OrderSizingAsset[]) {
  const {accounts,rows,validSales} = accountsForOrders(basis,settings,sales,assets);
  const usdKrw = basis.usdKrw ?? 1;
  const budget = ordinaryOrderBudget(basis);
  const active = accounts.filter(group => group.assets.length && nonzero(group.cash));
  const competing = active.length > 1 && active.reduce((sum,group) => sum+wonValue(group.cash,usdKrw),0) > budget && budget > 0;
  const earmarked = new Map<string,number>();
  const proposed = new Map<string,number>();
  let protectedNew = 0;
  if (competing) {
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
    const draft = sizeImmediateContributionOrders({budgetKrw:available,wallets,assets:draftAssets}).result;
    if (draft.status !== "unavailable") for (const order of draft.orders) {
      const key = contributionWalletAccount(order.walletKey);
      proposed.set(key,(proposed.get(key) ?? 0) + order.spentKrw);
    }
  }

  let future = protectedNew + [...proposed.values()].reduce((sum,amount) => sum+amount,0);
  let spent = 0, principal = 0, reservedKrw = 0, approximate = competing, relaxed = false;
  const orders:SizedContributionOrder[] = [], conditionalBuys:SizedContributionOrder[] = [];
  const conversions:Conversion[] = [], settlementWallets:SettlementFunds[] = [];
  const accepted = new Set<string>();
  for (const group of accounts) {
    future -= (earmarked.get(group.key) ?? 0) + (proposed.get(group.key) ?? 0);
    const limit = Math.min(Math.max(0,budget-spent-reservedKrw-future),wonValue(group.cash,usdKrw));
    const {now,later,timingLimited} = phaseOrders(group,limit,usdKrw);
    approximate ||= !!timingLimited;
    if (now) {
      orders.push(...now.orders);
      conversions.push(...conversion("immediate",group,now));
      spent += now.spentKrw;
      principal += now.principalKrw;
      approximate ||= now.approximate;
      relaxed ||= now.relaxed;
    }
    const remainder = emptyBalance();
    if (later) {
      accepted.add(group.key);
      conditionalBuys.push(...later.orders);
      conversions.push(...conversion("settlement",group,later));
      reservedKrw += later.usedBKrw;
      approximate ||= later.approximate;
      Object.assign(remainder,after(group.a,later.usedA));
      remainder.KRW += later.change.aKrw;
    }
    for (const currency of currencies) {
      if (!group.withdrawal[currency] && !(later && (group.a[currency] || remainder[currency]))) continue;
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
    return !row.prioritySale || accepted.has(contributionWalletAccount(row.walletKey));
  }), conditionalBuys, settlementWallets, reinvestmentRemainders:settlementWallets.filter(wallet => wallet.aMinor > 0)
    .map(({wallet,accountName,currency,aMinor}) => ({wallet,accountName,currency,minor:aMinor})),
    reservedKrw, approximateReinvestment:approximate, immediateOrderBudgetKrw:budget-reservedKrw};
}

function invalidOrderPlan() {
  return {status:"invalid" as const, result:null, sales:[] as SettledSale[], conditionalBuys:[] as SizedContributionOrder[],
    settlementWallets:[] as SettlementFunds[], reinvestmentRemainders:[], conversions:[] as Conversion[],
    immediateOrderBudgetKrw:0, approximateReinvestment:false, reservedKrw:0, relaxed:false};
}

function sizePlan(basis: ContributionOrderBasis, settings: ContributionOrderSettings, previousSales?: ProjectedSales) {
  let sales: ReturnType<typeof projectedSale> = [];
  const buyRows = basis.rows.filter(row => row.targetKrw > 0 && !(row.trimKrw > 0) && (row.currency === "KRW" || positive(basis.usdKrw)));
  const assets: OrderSizingAsset[] = [];

  try {
    if (![basis.budgetKrw, ordinaryOrderBudget(basis)].every(amount => Number.isSafeInteger(amount) && amount >= 0)) throw Error("invalid_order_budget");
    sales = basis.rows.filter(row => row.currency === "KRW" || positive(basis.usdKrw)).flatMap(row => {
      // A native lot can have a sub-won KRW value. Keep the verified lot on replay
      // when its whole-won funding cap is unchanged.
      const previous = previousSales?.find(sale => sale.key === row.key);
      if (previous && row.trimKrw > 0 && row.trimKrw === Math.floor(previous.principalKrw)) return [previous];
      return projectedSale(row, basis.usdKrw, settings.rules[row.key] ?? defaultContributionOrderRule);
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
      return {...invalidOrderPlan(), orderBudgetKrw:0};
    }
    const amounts = new Map(replay.rows.map(row => [row.allocationKey, row]));
    current = {...basis,
      ordinaryBudgetKrw: replay.totalAllocatedKrw - replay.priorityProceedsKrw,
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
  return {...plan, orderBudgetKrw:current.budgetKrw};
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
