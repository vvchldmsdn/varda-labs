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
const combine = (x: Balance, y: Balance): Balance => ({KRW:x.KRW+y.KRW, USD:x.USD+y.USD});
const after = (available: Balance, used: Balance): Balance =>
  ({KRW:Math.max(0,available.KRW-used.KRW), USD:Math.max(0,available.USD-used.USD)});
const nonzero = (amount: Balance) => amount.KRW > 0 || amount.USD > 0;

type SettlementFunds = {wallet: string; accountName: string; currency: Currency; aMinor: number; bMinor: number};
type ProjectedSales = ReturnType<typeof projectedSale>;
type SettledSale = ProjectedSales[number] & { feeMinor?: number };
type AccountOrders = NonNullable<ReturnType<typeof sizeSettlementAccount>>;
type AccountAsset = Parameters<typeof sizeSettlementAccount>[0]["assets"][number] & { priorityBuy: number };
type Conversion = {phase:"immediate" | "settlement"; accountKey:string; accountName:string; from:Currency; krw:number; usdMinor:number};
type FundingAccount = {
  key:string; name:string; a:Balance; b:Balance; cash:Balance; assets:AccountAsset[];
  protected:AccountOrders | null; reserve:Balance;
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
      group = {key,name:row.accountName,a:emptyBalance(),b:emptyBalance(),cash,assets:[],protected:null,reserve:emptyBalance()};
      accounts.set(key,group);
    }
    return group;
  }
  for (const asset of assets) {
    const row = rows.get(asset.key)!;
    const priorityBuy = row.priorityBuyKrw ?? 0;
    account(row).assets.push({...asset, priority:priorityBuy > 0, priorityBuy,
      ordinaryLimitKrw:Math.max(0,asset.targetKrw - priorityBuy)});
  }
  const validSales = sales.flatMap((sale): SettledSale[] => {
    const row = rows.get(sale.key)!;
    const {fee} = parseOrderTerms(settings.rules[row.key] ?? defaultContributionOrderRule, row.currency, row.unit);
    const gross = Number(Decimal.from(row.price).mul(sale.quantity).minor(row.currency, "floor"));
    const feeMinor = Math.max(fee.minimumMinor,fee.fixedMinor + Math.ceil(gross * fee.rateBps / 10000));
    const proceeds = gross - feeMinor;
    if (proceeds <= 0) return [];
    account(row)[row.prioritySale ? "a" : "b"][row.currency] += proceeds;
    return [feeMinor > 0 ? {...sale, feeMinor} : sale];
  });
  return {accounts:[...accounts.values()].sort((x,y) => x.key.localeCompare(y.key)), rows, validSales};
}

// Reserve only the settled cash actually needed to put more sale proceeds back to work.
function settlementBasket(group: FundingAccount, assets: AccountAsset[], usdKrw: number,
  ordinaryCap: number, cashCap: number, protect: boolean) {
  const solve = (cash: Balance, cap: number) => sizeSettlementAccount({
    accountKey:group.key, usdKrw, a:group.a, b:combine(group.b,cash), assets,
    ordinaryLimitKrw:Math.min(ordinaryCap,cap), preferMinimalSupplement:protect,
  });
  const bValue = wonValue(group.b,usdKrw);
  const saleOnly = solve(emptyBalance(),bValue);
  const cash = Math.min(cashCap,wonValue(group.cash,usdKrw));
  if (!cash || ordinaryCap <= bValue && saleOnly?.usedAKrw === wonValue(group.a,usdKrw)) return saleOnly;
  if (saleOnly && saleOnly.principalKrw >= wonValue(combine(group.a,group.b),usdKrw)) return saleOnly;
  const supplemented = solve(group.cash,bValue + cash);
  if (!supplemented) return saleOnly;
  const supplement = wonValue(after(supplemented.usedB,group.b),usdKrw);
  if (supplement > cash) return saleOnly;
  if (!saleOnly) return supplemented;
  if (supplemented.usedAKrw < saleOnly.usedAKrw) return saleOnly;
  return supplemented.usedAKrw > saleOnly.usedAKrw ||
    supplemented.principalKrw - supplement > saleOnly.principalKrw ? supplemented : saleOnly;
}

function conversion(phase:Conversion["phase"], group:FundingAccount, orders:AccountOrders): Conversion[] {
  const fx = orders.conversion;
  if (!fx) return [];
  const buyingUsd = fx.from === "KRW";
  return [{phase, accountKey:group.key, accountName:group.name, from:fx.from,
    krw:buyingUsd ? fx.fromMinor : fx.toMinor, usdMinor:buyingUsd ? fx.toMinor : fx.fromMinor}];
}

function ordinaryOrderBudget(basis: ContributionOrderBasis) {
  return basis.ordinaryBudgetKrw ?? basis.rows.reduce((sum, row) => row.trimKrw > 0 ? sum :
    sum + Math.max(0, row.targetKrw - (row.priorityBuyKrw ?? 0)), 0);
}

function remainingCap(cap: number, usedMinor: number, currency: Currency, usdKrw: number) {
  const pricePerMinor = currency === "USD" ? Decimal.from(usdKrw).div(100) : Decimal.from(1);
  return Math.max(0,Decimal.from(cap).sub(pricePerMinor.mul(usedMinor)).toNumber());
}

// A contribution can be distributed across accounts. Give competing accounts the
// common optimizer's proposed amounts, then size each against its own native cash.
function immediateOrders(accounts: FundingAccount[], budget: number, usdKrw: number) {
  const groups = accounts.map(group => {
    const protectedByKey = new Map(group.protected?.orders.map(order => [order.key,order.principalMinor]));
    const assets = group.assets.flatMap(asset => {
      const protectedMinor = protectedByKey.get(asset.key) ?? 0;
      const maxPrincipalKrw = remainingCap(asset.maxPrincipalKrw, protectedMinor, asset.currency, usdKrw);
      const targetKrw = Math.min(asset.ordinaryLimitKrw, remainingCap(asset.targetKrw, protectedMinor, asset.currency, usdKrw));
      return targetKrw > 0 && maxPrincipalKrw > 0 ? [{...asset, priority:false, targetKrw,
        maxPrincipalKrw, ordinaryLimitKrw:maxPrincipalKrw}] : [];
    });
    return {group,assets,cash:after(group.cash,group.reserve)};
  }).filter(item => item.assets.length && nonzero(item.cash));
  const proposed = new Map<string,number>();
  const competing = groups.length > 1 && groups.reduce((sum,item) => sum+wonValue(item.cash,usdKrw),0) > budget;
  if (competing && budget > 0) {
    const wallets: Record<string,number> = {};
    for (const {group,cash} of groups) {
      const cap = Math.min(budget,wonValue(cash,usdKrw));
      wallets[group.key + ":KRW"] = cap;
      wallets[group.key + ":USD"] = Number(Decimal.from(cap).div(usdKrw).minor("USD","floor"));
    }
    const draft = sizeImmediateContributionOrders({budgetKrw:budget, wallets,
      assets:groups.flatMap(item => item.assets)}).result;
    if (draft.status !== "unavailable") for (const order of draft.orders) {
      const key = contributionWalletAccount(order.walletKey);
      proposed.set(key,(proposed.get(key) ?? 0) + order.spentKrw);
    }
  }
  let future = [...proposed.values()].reduce((sum,amount) => sum + amount,0);
  let spending = 0, principal = 0, relaxed = false, approximate = competing && budget > 0;
  const orders: SizedContributionOrder[] = [];
  const conversions: Conversion[] = [];
  for (const {group,assets,cash} of groups) {
    future -= proposed.get(group.key) ?? 0;
    const limit = Math.min(budget - spending - future,wonValue(cash,usdKrw));
    if (limit <= 0) continue;
    const result = sizeSettlementAccount({accountKey:group.key, usdKrw, a:emptyBalance(), b:cash, assets,
      ordinaryLimitKrw:limit, immediate:true});
    if (!result) continue;
    spending += result.spentKrw;
    principal += result.principalKrw;
    group.cash = after(group.cash,result.usedB);
    group.cash.KRW += result.change.bKrw;
    orders.push(...result.orders);
    conversions.push(...conversion("immediate",group,result));
    relaxed ||= result.relaxed;
    approximate ||= result.approximate;
  }
  const bought = new Map(orders.map(order => [order.key,order.principalKrw]));
  const allocationErrorKrw = groups.reduce((sum,{assets}) => sum+assets.reduce((total,asset) =>
    total+Math.abs(asset.targetKrw-(bought.get(asset.key) ?? 0)),0),0);
  const summary = {orders,principalKrw:principal,spentKrw:spending,feesKrw:spending-principal,
    remainingKrw:budget-spending,allocationErrorKrw};
  const result:OrderSizingResult = approximate ? {...summary,status:"approximate",reason:"search_limit"} : {...summary,status:"exact"};
  return {result,relaxed,conversions};
}

function settlementOrders(basis: ContributionOrderBasis, settings: ContributionOrderSettings, sales: ProjectedSales, assets: OrderSizingAsset[]) {
  const {accounts,rows,validSales} = accountsForOrders(basis,settings,sales,assets);
  // Missing-rate USD rows are removed before sizing. A local KRW unit is always one won.
  const usdKrw = basis.usdKrw ?? 1;
  let cash = basis.budgetKrw, ordinary = ordinaryOrderBudget(basis);
  for (const group of accounts) {
    if (!nonzero(group.a) || !cash) continue;
    const candidates = group.assets.filter(asset => asset.priority).map(asset => ({...asset,targetKrw:asset.priorityBuy}));
    group.protected = settlementBasket(group,candidates,usdKrw,ordinary,cash,true);
    if (group.protected) {
      group.reserve = after(group.protected.usedB,group.b);
      ordinary -= group.protected.usedBKrw;
      cash -= wonValue(group.reserve,usdKrw);
    }
  }
  const immediateBudget = Math.min(cash,ordinary);
  const {result,relaxed,conversions} = immediateOrders(accounts,immediateBudget,usdKrw);
  cash -= result.spentKrw;
  ordinary -= result.spentKrw;
  const bought = new Map(result.orders.map(order => [order.key,order.principalMinor]));
  const accepted = new Set<string>();
  const conditionalBuys: SizedContributionOrder[] = [];
  const settlementWallets: SettlementFunds[] = [];
  const funded = accounts.filter(group => nonzero(group.a) || nonzero(group.b));
  const eligibleFunding = funded.filter(group => group.assets.some(asset => asset.ordinaryLimitKrw > 0));
  const provisionalCash = (group:FundingAccount) => Math.min(basis.budgetKrw,wonValue(group.cash,usdKrw));
  let approximateReinvestment = eligibleFunding.length > 1 && (
    eligibleFunding.reduce((sum,group) => sum + provisionalCash(group),0) > basis.budgetKrw ||
    eligibleFunding.reduce((sum,group) => sum + provisionalCash(group) + wonValue(group.b,usdKrw),0) > ordinaryOrderBudget(basis));
  let reservedKrw = 0;
  for (const group of funded) {
    const protectedOrders = group.protected;
    ordinary += protectedOrders?.usedBKrw ?? 0;
    cash += wonValue(group.reserve,usdKrw);
    let completed = protectedOrders;
    if (!completed || nonzero(group.b) && ordinary > 0) {
      const pending = group.assets.map(asset => {
        const remain = (cap:number) => remainingCap(cap,bought.get(asset.key) ?? 0,asset.currency,usdKrw);
        return {...asset, targetKrw:remain(nonzero(group.b) ? asset.targetKrw : asset.priorityBuy),
          maxPrincipalKrw:remain(asset.maxPrincipalKrw),ordinaryLimitKrw:remain(asset.ordinaryLimitKrw)};
      });
      const candidate = settlementBasket(group,pending,usdKrw,ordinary,cash,false);
      if (candidate && (!completed || candidate.usedAKrw >= completed.usedAKrw && candidate.principalKrw >= completed.principalKrw)) completed = candidate;
    }
    const usedA = completed?.usedA ?? emptyBalance(), usedB = completed?.usedB ?? emptyBalance();
    if (nonzero(usedA)) accepted.add(group.key);
    if (completed) {
      const supplement = wonValue(after(usedB,group.b),usdKrw);
      reservedKrw += supplement;
      cash -= supplement;
      ordinary -= completed.usedBKrw;
      approximateReinvestment ||= completed.approximate;
      conditionalBuys.push(...completed.orders);
      conversions.push(...conversion("settlement",group,completed));
    }
    const aLeft = accepted.has(group.key) ? after(group.a,usedA) : emptyBalance();
    const bLeft = after(group.b,usedB);
    aLeft.KRW += completed?.change.aKrw ?? 0;
    bLeft.KRW += completed?.change.bKrw ?? 0;
    for (const currency of currencies) {
      if (!(group.b[currency] || accepted.has(group.key) && group.a[currency] || aLeft[currency] || bLeft[currency])) continue;
      settlementWallets.push({wallet:group.key+":"+currency,accountName:group.name,currency,aMinor:aLeft[currency],bMinor:bLeft[currency]});
    }
  }
  return {result:{...result,remainingKrw:basis.budgetKrw-result.spentKrw}, relaxed, conversions,
    sales:validSales.filter(sale => {
      const row = rows.get(sale.key)!;
      return !row.prioritySale || accepted.has(contributionWalletAccount(row.walletKey));
    }),
    conditionalBuys, settlementWallets, reinvestmentRemainders:settlementWallets.map(({wallet,accountName,currency,aMinor,bMinor}) =>
      ({wallet, accountName, currency, minor:aMinor + bMinor})), reservedKrw, approximateReinvestment,
    immediateOrderBudgetKrw:Math.min(immediateBudget,basis.budgetKrw - reservedKrw)};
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
