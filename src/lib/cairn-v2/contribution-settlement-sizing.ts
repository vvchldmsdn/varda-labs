import { sizeAdditionalContributionOrders, sizeImmediateContributionOrders, type OrderSizingAsset } from "../additional-contribution-order-sizing.ts";
import { Decimal, MINOR_DIGITS, type Currency } from "../money.ts";

type SettlementAsset = OrderSizingAsset & { priority: boolean; ordinaryLimitKrw: number };
const wholeMoney = (amount: number) => Number.isSafeInteger(amount) && amount >= 0;

export type SettlementAmounts = {KRW:number; USD:number};
type AccountInput = {
  accountKey:string;
  usdKrw:number;
  /** Loss-sale proceeds available only after settlement. */
  a:SettlementAmounts;
  /** Approved new cash available in this account at this phase. A profitable
   * sale is a withdrawal and never enters either solver wallet. */
  b:SettlementAmounts;
  ordinaryLimitKrw:number;
  assets:readonly SettlementAsset[];
  objective?: {minimumPrincipalKrw:number; desiredPrincipalKrw:number};
  preferMinimalSupplement?:boolean;
  immediate?:boolean;
};

const zero = BigInt(0);
const one = BigInt(1);
const min = (a:bigint, b:bigint) => a < b ? a : b;
const max = (a:bigint, b:bigint) => a > b ? a : b;
const ceil = (n:bigint, d:bigint) => n <= zero ? zero : (n+d-one)/d;
const clamp = (n:bigint, lower:bigint, upper:bigint) => max(lower,min(n,upper));

/** Settle the combined basket once per account. Determine how many cents
 * each source can supply at its share of the basket, then use held
 * dollars first and convert the single net shortfall. Reverse FX yields whole
 * won and may leave small change when an entire cent has to be exchanged. */
function accountDebits(input:AccountInput, rate:Decimal, cost:SettlementAmounts, aValue:bigint, bValue:bigint) {
  function range(balance:SettlementAmounts, value:bigint) {
    const low = ceil(value - BigInt(balance.KRW)*rate.d, rate.n);
    const high = min(BigInt(balance.USD),max(low,value/rate.n));
    return {low,high,value};
  }
  const a = range(input.a,aValue), b = range(input.b,bValue);
  const usd = clamp(BigInt(cost.USD), a.low+b.low, a.high+b.high);
  const usdA = clamp(usd-b.low,a.low,a.high);
  function debit(cents:bigint, value:bigint):SettlementAmounts {
    return {KRW:Number(ceil(value-cents*rate.n,rate.d)),USD:Number(cents)};
  }
  const usedA = debit(usdA,aValue), usedB = debit(usd-usdA,bValue);
  const netCents = BigInt(cost.USD) - usd;
  const conversion = netCents > zero
    ? {from:"KRW" as const,fromMinor:Number(ceil(netCents*rate.n,rate.d)),toMinor:Number(netCents)}
    : netCents < zero ? {from:"USD" as const,fromMinor:Number(-netCents),toMinor:Number(-netCents*rate.n/rate.d)} : null;
  const returnedKrw = usedA.KRW + usedB.KRW - cost.KRW + (conversion?.from === "USD" ? conversion.toMinor : -(conversion?.fromMinor ?? 0));
  const surplusB = BigInt(usedB.KRW)*rate.d + BigInt(usedB.USD)*rate.n - bValue;
  const bKrw = Math.min(returnedKrw, Number(ceil(surplusB,rate.d)));
  return {usedA, usedB, conversion, change:{aKrw:returnedKrw-bKrw,bKrw}};
}

/** One target and one search for the account, with won and cents valued at
 * the same observed rate. Row fees and minimum order units remain native. */
export function sizeSettlementAccount(input:AccountInput) {
  const {assets, usdKrw, ordinaryLimitKrw} = input;
  if (!Number.isFinite(usdKrw) || usdKrw <= 0 || !wholeMoney(ordinaryLimitKrw) ||
    ![input.a.KRW,input.a.USD,input.b.KRW,input.b.USD].every(wholeMoney) ||
    assets.some(asset => asset.walletKey !== input.accountKey + ":" + asset.currency ||
      !Number.isFinite(asset.ordinaryLimitKrw) || asset.ordinaryLimitKrw < 0)) return null;
  let rate: Decimal;
  try { rate = Decimal.from(usdKrw).div(10 ** MINOR_DIGITS.USD); }
  catch { return null; }
  const value = (cash:SettlementAmounts) => BigInt(cash.KRW)*rate.d + BigInt(cash.USD)*rate.n;
  const a = value(input.a), b = min(value(input.b),BigInt(ordinaryLimitKrw)*rate.d);
  const total = a+b;
  if (total === zero) return null;
  const budgetKrw = Number(ceil(total,rate.d));
  const units = (currency: Currency) => currency === "USD" ? rate.n : rate.d;
  const byKey = new Map<string, {priority:boolean;ordinaryLimit:bigint;unitsPerMinor:bigint}>();
  const wallets:Record<string,number> = {};
  const candidates = assets.flatMap(asset => {
    const priority = asset.priority && a>zero;
    const ordinaryLimit = Decimal.from(asset.ordinaryLimitKrw).mul(new Decimal(rate.d)).minor("KRW","floor");
    if (!priority && (b === zero || ordinaryLimit <= zero || input.preferMinimalSupplement)) return [];
    const cap = priority ? asset.maxPrincipalKrw : Math.min(asset.maxPrincipalKrw,asset.ordinaryLimitKrw);
    if (cap <= 0) return [];
    const scale = units(asset.currency);
    wallets[asset.walletKey] = Number(total/scale);
    byKey.set(asset.key,{priority,ordinaryLimit,unitsPerMinor:scale});
    return [{...asset, krwPerCurrency:asset.currency === "USD" ? usdKrw : 1, maxPrincipalKrw:cap,
      order:asset.order.kind === "whole" && !input.immediate ? {...asset.order,upToGap:true} : asset.order}];
  });
  if (!candidates.length) return null;
  function debits(cost:SettlementAmounts, spent:bigint, mandatoryB:bigint) {
    const bValue = max(mandatoryB, spent-a);
    return {bValue, ...accountDebits(input,rate,cost,spent-bValue,bValue)};
  }
  const solverInput = {budgetKrw,wallets,assets:candidates,objective:input.objective,funding:{
    priority:a,ordinary:b,unitsPerKrw:rate.d,byKey,preferMinimalSupplement:input.preferMinimalSupplement,
    debitKey(krw:number, cents:number, spent:bigint, mandatoryB:bigint) {
      const {usedA,usedB,change} = debits({KRW:krw,USD:cents},spent,mandatoryB);
      return [usedA.KRW-change.aKrw,usedA.USD,usedB.KRW-change.bKrw,usedB.USD].join(",");
    },
  }};
  const {result:sized, relaxed} = input.immediate ? sizeImmediateContributionOrders(solverInput)
    : {result:sizeAdditionalContributionOrders(solverInput), relaxed:false};
  if (sized.status === "unavailable") return null;
  const positive = sized.orders.filter(order => order.principalMinor > 0);
  if (!positive.length) return null;
  const cost = {KRW:0,USD:0};
  let mandatoryB = zero;
  for (const order of positive) {
    cost[order.currency] += order.spentMinor;
    if (!byKey.get(order.key)!.priority) {
      mandatoryB += BigInt(order.spentMinor)*units(order.currency);
    }
  }
  const spent = value(cost);
  const {bValue, ...settlement} = debits(cost,spent,mandatoryB);
  // Apportion the single translated basket value over its rows, including fees.
  let cumulative = zero;
  function display(value:bigint) {
    const previous = ceil(cumulative,rate.d);
    cumulative += value;
    return Number(ceil(cumulative,rate.d)-previous);
  }
  const orders = positive.map(order => {
    const scale = units(order.currency);
    const principalKrw = display(BigInt(order.principalMinor)*scale), feeKrw = display(BigInt(order.feeMinor)*scale);
    const next = order.nextWholeOverCap;
    return {...order, principalKrw, feeKrw, spentKrw:principalKrw+feeKrw,
      nextWholeOverCap:next && {...next,principalKrw:Math.ceil(next.principalKrw)}};
  });
  const spentKrw = Number(ceil(spent,rate.d));
  const usedBKrw = Number(ceil(bValue,rate.d));
  return {orders,approximate:sized.status === "approximate", relaxed, spentKrw,
    principalKrw:orders.reduce((sum,row) => sum+row.principalKrw,0),
    usedAKrw:spentKrw-usedBKrw, usedBKrw,
    ...settlement};
}
