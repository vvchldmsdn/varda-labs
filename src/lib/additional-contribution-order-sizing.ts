import { Decimal, isCurrency, MINOR_DIGITS, type Currency } from "./money.ts";

type OrderSize =
  | { kind: "whole"; unitPrice: number | string; allowOmit?: boolean; allowLower?: boolean; upToGap?: boolean }
  | { kind: "fractional-shares"; unitPrice: number | string; quantityStep: number | string }
  | { kind: "fractional-amount"; amountStepMinor: number };

export type OrderSizingAsset = {
  key: string;
  targetKrw: number;
  maxPrincipalKrw: number;
  walletKey: string;
  currency: Currency;
  krwPerCurrency?: number | string;
  fee: { fixedMinor: number; rateBps?: number; minimumMinor?: number };
  minPrincipalMinor?: number;
  maxPrincipalMinor?: number;
  order: OrderSize;
};

export type SizedContributionOrder = {
  key: string;
  walletKey: string;
  currency: Currency;
  quantity: string | null;
  principalMinor: number;
  feeMinor: number;
  spentMinor: number;
  principalKrw: number;
  feeKrw: number;
  spentKrw: number;
  nextWholeOverCap?: { quantity: string; principalKrw: number; maxPrincipalKrw: number };
};

type SizingInput = {
  budgetKrw: number;
  /** The floor and desired total apply to principal. Fees still consume cash. */
  objective?: { minimumPrincipalKrw: number; desiredPrincipalKrw: number };
  /** Available funds by independent settlement wallet, in its own minor units. */
  wallets: Readonly<Record<string, number>>;
  assets: readonly OrderSizingAsset[];
  /** Common-value funding limits for one account across both currency wallets. */
  funding?: {
    priority: bigint;
    ordinary: bigint;
    preferMinimalSupplement?: boolean;
    /** A joint account uses exact shared value for feasibility across both native wallets. */
    unitsPerKrw: bigint;
    byKey: ReadonlyMap<string, { priority: boolean; ordinaryLimit: bigint; unitsPerMinor: bigint }>;
    debitKey?: (costKrw: number, costCents: number, spentUnits: bigint, requiredB: bigint) => string;
  };
};

type SizingSummary = {
  orders: SizedContributionOrder[];
  principalKrw: number;
  feesKrw: number;
  spentKrw: number;
  remainingKrw: number;
  allocationErrorKrw: number;
};

export type OrderSizingResult =
  | ({ status: "exact" } & SizingSummary)
  | ({ status: "approximate"; reason: "search_limit" } & SizingSummary)
  | { status: "unavailable"; reason: "invalid_input" | "no_feasible_combination" };

type Quote = Omit<SizedContributionOrder, "quantity" | "key" | "walletKey" | "currency"> & { lots: bigint };
type PreparedAsset = {
  asset: OrderSizingAsset;
  wallet: number;
  funding?: { priority: boolean; ordinaryLimit: bigint; unitsPerMinor: bigint; targetUnits:bigint; source: NonNullable<SizingInput["funding"]> };
  quantityStep: Decimal | null;
  lotMinor: Decimal;
  wholeOptions: Quote[] | null;
  minLots: bigint;
  maxLots: bigint;
  quote: (lots: bigint) => Quote;
};
type Selection = { before: Selection | null; index: number; quote: Quote };
type State = {
  goal: { minimumUnits: bigint; desiredUnits: Decimal } | null;
  used: number[];
  spentUnits: bigint;
  requiredA: bigint;
  requiredB: bigint;
  spent: number;
  principal: number;
  error: number;
  priorityPrincipal: bigint;
  priorityLimit: bigint;
  principalUnits: bigint;
  errorUnits: bigint;
  preferMinimalSupplement: boolean;
  selected: Selection | null;
};

const MAX_INPUT = 100_000_000_000;
const MAX_ASSETS = 100;
const MAX_STATES = 8_000;
const MAX_TRANSITIONS = 90_000;
const ZERO = BigInt(0);
const ONE = BigInt(1);
const BPS = BigInt(10_000);
const ceil = (n: bigint, d: bigint) => (n + d - ONE) / d;
const minimum = (a: bigint, b: bigint) => a < b ? a : b;
const absolute = (a:bigint) => a < ZERO ? -a : a;
const money = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= MAX_INPUT;

function positive(value: number | string | undefined) {
  if (typeof value !== "number" && typeof value !== "string") throw new Error("missing_decimal");
  const parsed = Decimal.from(value);
  if (parsed.compare(0) <= 0 || parsed.compare(MAX_INPUT) > 0) throw new Error("invalid_decimal");
  return parsed;
}

function prepare(asset: OrderSizingAsset, wallet: number, availableMinor: number, budgetKrw: number, joint: boolean): PreparedAsset {
  const validAmount = joint ? (value:number) => Number.isFinite(value) && value >= 0 && value <= MAX_INPUT : money;
  if (!validAmount(asset.targetKrw) || !validAmount(asset.maxPrincipalKrw) || !isCurrency(asset.currency) ||
    !money(asset.minPrincipalMinor ?? 0) || !money(asset.maxPrincipalMinor ?? 0) || !money(asset.fee?.fixedMinor) || !money(asset.fee.minimumMinor ?? 0) ||
    !money(asset.fee.rateBps ?? 0) || (asset.fee.rateBps ?? 0) > 10_000) throw new Error("invalid_asset");
  const rate = asset.currency === "KRW" ? Decimal.from(1) : positive(asset.krwPerCurrency);
  if (asset.currency === "KRW" && asset.krwPerCurrency !== undefined && positive(asset.krwPerCurrency).compare(1) !== 0)
    throw new Error("invalid_krw_rate");
  const factor = 10 ** MINOR_DIGITS[asset.currency];
  const krwPerMinor = rate.div(factor);
  let quantityStep: Decimal | null;
  let lotMinor: Decimal;
  switch (asset.order?.kind) {
    case "whole":
      quantityStep = Decimal.from(1);
      lotMinor = positive(asset.order.unitPrice).mul(factor);
      break;
    case "fractional-shares":
      quantityStep = positive(asset.order.quantityStep);
      if (quantityStep.compare(1) >= 0 || quantityStep.compare("0.00000001") < 0) throw new Error("invalid_quantity_step");
      lotMinor = positive(asset.order.unitPrice).mul(quantityStep).mul(factor);
      break;
    case "fractional-amount":
      if (!money(asset.order.amountStepMinor) || !asset.order.amountStepMinor) throw new Error("invalid_amount_step");
      quantityStep = null;
      lotMinor = Decimal.from(asset.order.amountStepMinor);
      break;
    default:
      throw new Error("invalid_order_kind");
  }
  const converted = (amount: bigint) => joint ? new Decimal(amount * krwPerMinor.n, krwPerMinor.d).toNumber()
    : Number(ceil(amount * krwPerMinor.n, krwPerMinor.d));
  const flat = BigInt(asset.fee.fixedMinor), minimumFee = BigInt(asset.fee.minimumMinor ?? 0);
  const rateBps = BigInt(asset.fee.rateBps ?? 0);
  function quote(lots: bigint): Quote {
    const principal = ceil(lots * lotMinor.n, lotMinor.d);
    const calculated = flat + ceil(principal * rateBps, BPS);
    const fee = lots === ZERO ? ZERO : calculated >= minimumFee ? calculated : minimumFee;
    const principalKrw = converted(principal), feeKrw = converted(fee);
    return { lots, principalMinor: Number(principal), feeMinor: Number(fee), spentMinor: Number(principal + fee),
      principalKrw, feeKrw, spentKrw: principalKrw + feeKrw };
  }
  const maxKrw = Decimal.from(Math.min(budgetKrw, asset.maxPrincipalKrw));
  const nativeLimit = minimum(BigInt(Math.min(availableMinor,asset.maxPrincipalMinor ?? availableMinor)), maxKrw.div(krwPerMinor).minor("KRW", "floor"));
  let maxLots = (nativeLimit * lotMinor.d) / lotMinor.n;
  const minNative = BigInt(Math.max(1, asset.minPrincipalMinor ?? 0));
  const minLots = ((minNative - ONE) * lotMinor.d) / lotMinor.n + ONE;
  let wholeOptions: Quote[] | null = null;
  if (asset.order.kind === "whole" && !asset.order.upToGap) {
    const lotKrw = lotMinor.mul(krwPerMinor);
    const targetLots = Decimal.from(asset.targetKrw).div(lotKrw);
    const upper = ceil(targetLots.n, targetLots.d);
    if (asset.order.allowLower) {
      // An explicit cash-limited retry can consider fewer lots from the same
      // recommendation. Its upper quantity and policy cap still apply.
      maxLots = minimum(maxLots, upper);
    } else {
      const eligible = new Set([targetLots.n / targetLots.d, upper]);
      if (asset.order.allowOmit) eligible.add(ZERO);
      wholeOptions = [...eligible].filter(lots => lots === ZERO || lots >= minLots && lots <= maxLots)
        .map(quote).sort((a, b) => a.spentMinor - b.spentMinor);
    }
  }
  return { asset, wallet, quantityStep, lotMinor, wholeOptions, minLots, maxLots, quote };
}

function admissible(state: State, asset: PreparedAsset, quote: Quote, budgetKrw: number, limits: number[]) {
  if (state.used[asset.wallet] + quote.spentMinor > limits[asset.wallet]) return false;
  const funds = asset.funding;
  if (funds) {
    const spent = state.spentUnits + BigInt(quote.spentMinor) * funds.unitsPerMinor;
    if (spent > funds.source.priority + funds.source.ordinary ||
      state.goal && spent > BigInt(budgetKrw) * funds.source.unitsPerKrw) return false;
  } else if (state.spent + quote.spentKrw > budgetKrw) return false;
  if (!funds) return true;
  return funds.priority ? state.requiredA + requiredPriority(quote, funds) <= funds.source.priority
    : state.requiredB + BigInt(quote.spentMinor) * funds.unitsPerMinor <= funds.source.ordinary;
}

// Charge only the compulsory part of each source. The rest of a mixed order
// can use either pool once the entire wallet's lot combination is known.
function requiredPriority(quote: Quote, funds: NonNullable<PreparedAsset["funding"]>) {
  if (!funds.ordinaryLimit) return BigInt(quote.spentMinor) * funds.unitsPerMinor;
  const required = BigInt(quote.principalMinor) * funds.unitsPerMinor - funds.ordinaryLimit;
  return required > ZERO ? required : ZERO;
}

function changeUsage(state: State, asset: PreparedAsset, quote: Quote, sign: number) {
  const used = [...state.used];
  used[asset.wallet] += sign * quote.spentMinor;
  let {requiredA, requiredB} = state;
  const funds = asset.funding;
  if (funds?.priority) requiredA += BigInt(sign) * requiredPriority(quote, funds);
  else if (funds) requiredB += BigInt(sign * quote.spentMinor) * funds.unitsPerMinor;
  const principal = funds ? BigInt(quote.principalMinor) * funds.unitsPerMinor : BigInt(quote.principalKrw);
  const spent = funds ? BigInt(quote.spentMinor) * funds.unitsPerMinor : BigInt(quote.spentKrw);
  const target = funds?.targetUnits ?? BigInt(asset.asset.targetKrw);
  const direction = BigInt(sign);
  return {
    used, requiredA, requiredB,
    spentUnits: state.spentUnits + direction * spent,
    principalUnits: state.principalUnits + direction * principal,
    priorityPrincipal: state.priorityPrincipal + (funds?.priority ? direction * principal : ZERO),
    errorUnits: state.errorUnits + direction * absolute(principal - target),
  };
}

function add(state: State, asset: PreparedAsset, quote: Quote, index: number): State {
  const used = changeUsage(state, asset, quote, 1);
  return { ...used, spent: state.spent + quote.spentKrw, principal: state.principal + quote.principalKrw,
    priorityLimit: state.priorityLimit, preferMinimalSupplement: state.preferMinimalSupplement, goal: state.goal,
    error: state.error + Math.abs(quote.principalKrw - asset.asset.targetKrw),
    selected: { before: state.selected, index, quote } };
}

/** A stated floor and desired amount apply to the basket across all orders. */
function better(a: State, b: State) {
  if (a.goal) {
    const { minimumUnits, desiredUnits } = a.goal;
    const metA = minimum(minimumUnits, a.principalUnits), metB = minimum(minimumUnits, b.principalUnits);
    if (metA !== metB) return metA > metB;
    const distanceA = absolute(a.principalUnits * desiredUnits.d - desiredUnits.n);
    const distanceB = absolute(b.principalUnits * desiredUnits.d - desiredUnits.n);
    if (distanceA !== distanceB) return distanceA < distanceB;
    if (a.errorUnits !== b.errorUnits) return a.errorUnits < b.errorUnits;
    return a.spentUnits - a.principalUnits < b.spentUnits - b.principalUnits;
  }
  const priorityA = minimum(a.priorityLimit, a.priorityPrincipal), priorityB = minimum(b.priorityLimit, b.priorityPrincipal);
  if (priorityA !== priorityB) return priorityA > priorityB;
  if (a.principalUnits || b.principalUnits) {
    if (a.preferMinimalSupplement && a.spentUnits !== b.spentUnits) return a.spentUnits < b.spentUnits;
    return a.principalUnits > b.principalUnits || a.principalUnits === b.principalUnits &&
      (a.errorUnits < b.errorUnits || a.errorUnits === b.errorUnits && a.spentUnits < b.spentUnits);
  }
  return a.principal > b.principal || a.principal === b.principal &&
    (a.error < b.error || a.error === b.error && a.spent < b.spent);
}

/** Lock in the winning funding outcome first. Comparing with a pairwise
 * sub-won tolerance would make selection depend on enumeration order. */
function closestSettledBasket(assets: PreparedAsset[], winner: State, candidates: Iterable<State>) {
  const funding = assets[0]?.funding?.source;
  if (winner.goal || !funding?.debitKey || funding.unitsPerKrw === ONE) return winner;
  const debitKey = funding.debitKey;
  const wonWallet = assets.find(asset => asset.asset.currency === "KRW")?.wallet;
  const centWallet = assets.find(asset => asset.asset.currency === "USD")?.wallet;
  const debits = (state: State) => debitKey(
    wonWallet === undefined ? 0 : state.used[wonWallet], centWallet === undefined ? 0 : state.used[centWallet],
    state.spentUnits, state.requiredB,
  );
  const winnerKey = debits(winner);
  const covered = (state: State) => minimum(state.priorityLimit, state.priorityPrincipal);
  const fees = winner.spentUnits - winner.principalUnits;
  let closest = winner;
  for (const candidate of candidates) {
    if (candidate.errorUnits > closest.errorUnits || (candidate.errorUnits === closest.errorUnits && !better(candidate,closest)) ||
      candidate.spentUnits - candidate.principalUnits !== fees ||
      absolute(candidate.principalUnits - winner.principalUnits) >= funding.unitsPerKrw ||
      absolute(covered(candidate) - covered(winner)) >= funding.unitsPerKrw) continue;
    if (debits(candidate) === winnerKey) closest = candidate;
  }
  return closest;
}

function highestAffordable(state: State, asset: PreparedAsset, budgetKrw: number, limits: number[], principalLimit = Infinity): Quote {
  let lower = asset.minLots, upper = asset.maxLots;
  let best = asset.quote(ZERO);
  while (lower <= upper) {
    const middle = (lower + upper) / BigInt(2);
    const guess = asset.quote(middle);
    if (guess.principalKrw <= principalLimit && admissible(state, asset, guess, budgetKrw, limits)) {
      best = guess;
      lower = middle + ONE;
    } else {
      upper = middle - ONE;
    }
  }
  // A supplement completes the cheapest lot combination that reaches A.
  // Other plans maximize principal. Equivalent rounded lots use the cheapest quantity.
  const scale = asset.funding?.unitsPerMinor;
  const goal = !state.goal && state.preferMinimalSupplement && scale
    ? minimum(BigInt(best.principalMinor),ceil(state.priorityLimit - minimum(state.priorityLimit,state.priorityPrincipal),scale))
    : null;
  if (goal === ZERO || !best.principalMinor) return asset.quote(ZERO);
  const goalMinor = goal ?? (asset.funding ? BigInt(best.principalMinor) : null);
  const sufficient = (q: Quote) => goalMinor !== null ? BigInt(q.principalMinor) >= goalMinor : q.principalKrw >= best.principalKrw;
  if (best.lots > asset.minLots && sufficient(asset.quote(best.lots - ONE))) {
    lower = asset.minLots;
    upper = best.lots - ONE;
    while (lower <= upper) {
      const middle = (lower + upper) / BigInt(2);
      const guess = asset.quote(middle);
      if (sufficient(guess)) {
        best = guess;
        upper = middle - ONE;
      } else {
        lower = middle + ONE;
      }
    }
  }
  return best;
}

function* candidates(asset: PreparedAsset): Generator<Quote> {
  if (asset.wholeOptions) {
    yield* asset.wholeOptions;
    return;
  }
  yield asset.quote(ZERO);
  for (let lots = asset.minLots; lots <= asset.maxLots; lots += ONE) yield asset.quote(lots);
}

/** For a fixed prefix, only the lot totals immediately below and above the
 * desired total can win. If the lower one misses the floor, the upper wins.
 * A minimum order size leaves zero as another valid choice. */
function nearestLots(state: State, first: bigint, last: bigint, units: (lots: bigint) => bigint): bigint[] {
  if (last < first) return [ZERO];
  const desired = state.goal!.desiredUnits;
  const need = desired.n - state.principalUnits * desired.d;
  function firstAtLeast(numerator: bigint, denominator: bigint) {
    let low = first, high = last + ONE;
    while (low < high) {
      const middle = (low + high) / BigInt(2);
      if (units(middle) * denominator >= numerator) high = middle;
      else low = middle + ONE;
    }
    return low;
  }
  const upper = firstAtLeast(need, desired.d);
  const lots = [ZERO];
  if (upper > first) {
    const lower = upper - ONE;
    // Several lot counts may round to the same principal. The first incurs
    // the lowest possible fee and consumes the least native cash.
    lots.push(lower > first && units(lower - ONE) === units(lower) ? firstAtLeast(units(lower), ONE) : lower);
  }
  if (upper <= last) lots.push(upper);
  return lots;
}

function bestRangedQuote(state: State, asset: PreparedAsset, index: number, budgetKrw: number,
  limits: number[], principalLimit = Infinity): Quote {
  const max = highestAffordable(state, asset, budgetKrw, limits, principalLimit);
  if (!state.goal || !max.lots) return max;
  const units = (lots: bigint) => {
    const quote = asset.quote(lots);
    return asset.funding ? BigInt(quote.principalMinor) * asset.funding.unitsPerMinor : BigInt(quote.principalKrw);
  };
  const options = nearestLots(state, asset.minLots, max.lots, units);
  return options.map(lots => add(state, asset, asset.quote(lots), index))
    .reduce((best, row) => better(row, best) ? row : best).selected!.quote;
}

/** Fallback starts with the cost-minimal valid combination, then spends only verified residual cash. */
function fallback(assets: PreparedAsset[], start: State, budgetKrw: number, limits: number[]) {
  const selected: Quote[] = [];
  let totals = start;
  for (const [index, asset] of assets.entries()) {
    const quote = asset.wholeOptions ? asset.wholeOptions[0] : asset.quote(ZERO);
    if (!quote || !admissible(totals, asset, quote, budgetKrw, limits)) return null;
    selected.push(quote);
    totals = add(totals, asset, quote, index);
  }
  const ranked = assets.map((asset, index) => ({ asset, index }))
    .sort((a, b) => Number(!!b.asset.funding?.priority) - Number(!!a.asset.funding?.priority) ||
      b.asset.asset.targetKrw - a.asset.asset.targetKrw);
  function fill(targetFirst: boolean) {
    const choices = [...selected];
    let state = totals;
    function advance(upToTarget: boolean) {
      for (const { asset, index } of ranked) {
        const old = choices[index];
        const used = changeUsage(state, asset, old, -1);
        const without = {
          spent: state.spent - old.spentKrw, ...used, selected: null, principal: state.principal - old.principalKrw,
          priorityLimit: state.priorityLimit, preferMinimalSupplement: state.preferMinimalSupplement, goal: state.goal,
          error: state.error - Math.abs(old.principalKrw - asset.asset.targetKrw),
        };
        const ceiling = upToTarget ? asset.asset.targetKrw : Infinity;
        let quote: Quote | undefined;
        if (asset.wholeOptions) {
          const options = asset.wholeOptions.filter(q => q.principalKrw <= ceiling && admissible(without, asset, q, budgetKrw, limits));
          if (options.length) quote = state.goal
            ? options.map(q => add(without, asset, q, index)).reduce((a, b) => better(b, a) ? b : a).selected!.quote
            : options.at(-1);
        } else {
          quote = bestRangedQuote(without, asset, index, budgetKrw, limits, ceiling);
        }
        if (!quote || !state.goal && quote.principalKrw < old.principalKrw) continue;
        const improved = add(without, asset, quote, index);
        if ((state.goal || state.preferMinimalSupplement) && !better(improved, state)) continue;
        choices[index] = quote;
        state = improved;
      }
    }
    if (targetFirst) advance(true);
    advance(false);
    return choices.reduce((total, quote, index) => add(total, assets[index], quote, index), start);
  }
  // Two fine share increments can generate millions of combinations. Keep a
  // target-aligned candidate as well as the cash-first one, under the exact
  // same principal, allocation error, and fee ordering as exhaustive search.
  const targetAligned = fill(true);
  const cashFirst = fill(false);
  const choices = [cashFirst, targetAligned];
  return closestSettledBasket(assets, better(cashFirst, targetAligned) ? cashFirst : targetAligned, choices);
}

function uniformAmountGroup(assets: PreparedAsset[], fractional: number[]) {
  if (fractional.length < 2) return null;
  const base = assets[fractional[0]];
  const order = base.asset.order;
  if (order.kind !== "fractional-amount" || base.asset.currency !== "KRW") return null;
  const step = order.amountStepMinor;
  const admitted = fractional.every(index => {
    const { asset, wallet, funding, maxLots } = assets[index];
    if (funding && ((funding.source.ordinary === ZERO && !funding.priority) ||
      (funding.source.priority === ZERO && funding.priority && funding.ordinaryLimit < maxLots * BigInt(step) * funding.unitsPerMinor)))
      return false;
    return asset.currency === "KRW" && wallet === base.wallet && asset.order.kind === "fractional-amount" &&
      asset.order.amountStepMinor === step && (asset.minPrincipalMinor ?? 0) <= step &&
      !asset.fee.fixedMinor && !asset.fee.rateBps && !asset.fee.minimumMinor;
  });
  if (!admitted) return null;
  const members = fractional.map(index => {
    const { asset, maxLots } = assets[index];
    const target = Math.floor(asset.targetKrw / step);
    return {
      index, capacity: Number(maxLots), underTarget: Math.min(Number(maxLots), target),
      remainder: asset.targetKrw % step,
    };
  });
  const crossing = members.filter(item => item.remainder > 0 && item.capacity > item.underTarget)
    .sort((a, b) => b.remainder - a.remainder);
  return { members, crossing, step, wallet: base.wallet };
}

function fillUniformAmounts(group: NonNullable<ReturnType<typeof uniformAmountGroup>>, assets: PreparedAsset[],
  state: State, budgetKrw: number, limits: number[]) {
  const funded = assets[group.members[0].index].funding;
  const budgetLeft = funded ? Number((minimum(funded.source.priority + funded.source.ordinary,
    BigInt(budgetKrw) * funded.source.unitsPerKrw) - state.spentUnits) / funded.unitsPerMinor)
    : budgetKrw - state.spent;
  const available = Math.floor(Math.min(budgetLeft, limits[group.wallet] - state.used[group.wallet]) / group.step);
  if (!state.goal) return distributeUniformAmounts(group, assets, state, available);
  const capacity = group.members.reduce((total, member) => total + member.capacity, 0);
  const unit = BigInt(group.step) * (funded?.unitsPerMinor ?? ONE);
  return nearestLots(state, ONE, BigInt(Math.min(available, capacity)), lots => lots * unit)
    .map(lots => distributeUniformAmounts(group, assets, state, Number(lots)))
    .reduce((best, row) => better(row, best) ? row : best);
}

function distributeUniformAmounts(group: NonNullable<ReturnType<typeof uniformAmountGroup>>, assets: PreparedAsset[],
  state: State, left: number) {
  const units = new Map<number, number>();
  for (const item of group.members) {
    const amount = Math.min(left, item.underTarget);
    units.set(item.index, amount);
    left -= amount;
  }
  // Equal-size increments have the same budget cost. The benefit for the
  // first step crossing a target depends on its remainder; later steps tie.
  for (const item of group.crossing) {
    if (!left) break;
    units.set(item.index, item.underTarget + 1);
    left--;
  }
  for (const item of group.members) {
    const already = units.get(item.index)!;
    const extra = Math.min(left, item.capacity - already);
    units.set(item.index, already + extra);
    left -= extra;
  }
  return group.members.reduce((row, { index }) => add(row, assets[index], assets[index].quote(BigInt(units.get(index)!)), index), state);
}

function optimize(assets: PreparedAsset[], start: State, budgetKrw: number, limits: number[]) {
  // With other orders fixed, a ranged final order has a monotonic principal.
  // Its optimal amount can be found without enumerating every lot.
  const sequence = assets.map((_, index) => index);
  const ranged = sequence.filter(index => assets[index].wholeOptions === null);
  const funding = assets[0]?.funding?.source;
  const splitSources = funding && funding.priority > ZERO && funding.ordinary > ZERO;
  const group = splitSources ? null : uniformAmountGroup(assets, ranged);
  // One native increment worth less than a won can itself tie on settled
  // cash. Enumerate it under the ordinary search bounds instead of skipping it.
  const directCandidates = !start.goal && funding?.debitKey
    ? ranged.filter(index => assets[index].funding!.unitsPerMinor >= funding.unitsPerKrw)
    : ranged;
  const last = directCandidates.reduce((best, index) => best < 0 || assets[index].maxLots > assets[best].maxLots ? index : best, -1);
  const direct = new Set(group ? ranged : [last]);
  let transitions = 0;
  let frontier = [start];
  for (const index of sequence.filter(index => !direct.has(index))) {
    const asset = assets[index];
    if (!asset.wholeOptions && asset.maxLots >= asset.minLots) {
      const candidatesCount = asset.maxLots - asset.minLots + BigInt(2);
      if (candidatesCount * BigInt(frontier.length) > BigInt(MAX_TRANSITIONS - transitions)) return { limited: true, state: null };
    }
    const merged = new Map<string, State>();
    for (const quote of candidates(asset)) {
      for (const state of frontier) {
        if (++transitions > MAX_TRANSITIONS) return { limited: true, state: null };
        if (!admissible(state, asset, quote, budgetKrw, limits)) continue;
        const attainable = add(state, asset, quote, index);
        // Equal KRW spend alone cannot represent independent settlement cash.
        const key = [asset.funding ? attainable.spentUnits : attainable.spent, ...attainable.used, attainable.requiredA, attainable.requiredB,
          start.goal ? attainable.principalUnits : minimum(attainable.priorityLimit, attainable.priorityPrincipal)].join(",");
        const previous = merged.get(key);
        if (!previous || better(attainable, previous)) merged.set(key, attainable);
        if (merged.size > MAX_STATES) return { limited: true, state: null };
      }
    }
    frontier = [...merged.values()];
    if (!frontier.length) return { limited: false, state: null };
  }
  const finalists = frontier.map(state => group ? fillUniformAmounts(group, assets, state, budgetKrw, limits)
    : last < 0 ? state : add(state, assets[last], bestRangedQuote(state, assets[last], last, budgetKrw, limits), last));
  const best = finalists.reduce((winner, row) => better(row, winner) ? row : winner);
  function* settledCandidates() {
    yield* finalists;
    if (group || last < 0 || !funding || !splitSources) return;
    // When priority and ordinary funds compete, the highest affordable last
    // order on a different prefix can exceed the winning principal. Inspect
    // only the at-most-two native amounts in its sub-won equivalence band.
    const asset = assets[last], scale = asset.funding!.unitsPerMinor;
    const tolerance = funding.unitsPerKrw - ONE;
    for (const state of frontier) {
      const remaining = best.principalUnits - state.principalUnits;
      const lower = remaining > tolerance ? ceil(remaining - tolerance, scale) : ZERO;
      const upper = (remaining + tolerance) / scale;
      if (remaining + tolerance < ZERO) continue;
      for (let amount = lower; amount <= upper; amount += ONE) {
        const lots = amount ? (amount - ONE) * asset.lotMinor.d / asset.lotMinor.n + ONE : ZERO;
        if (lots > asset.maxLots || (lots > ZERO && lots < asset.minLots)) continue;
        const quote = asset.quote(lots);
        if (BigInt(quote.principalMinor) === amount && admissible(state, asset, quote, budgetKrw, limits))
          yield add(state, asset, quote, last);
      }
    }
  }
  return { limited: false, state: closestSettledBasket(assets, best, settledCandidates()) };
}

export function sizeAdditionalContributionOrders(input: SizingInput): OrderSizingResult {
  if (!money(input.budgetKrw) || !input.wallets || !Array.isArray(input.assets) || input.assets.length > MAX_ASSETS)
    return { status: "unavailable", reason: "invalid_input" };
  const wallets = new Map<string, { index: number; currency: Currency }>();
  const keys = new Set<string>();
  const limits: number[] = [];
  let assets: PreparedAsset[];
  let goal: State["goal"] = null;
  try {
    if (input.objective) {
      const { minimumPrincipalKrw, desiredPrincipalKrw } = input.objective;
      if (!(minimumPrincipalKrw >= 0 && desiredPrincipalKrw >= minimumPrincipalKrw && desiredPrincipalKrw <= MAX_INPUT))
        throw new Error("invalid_objective");
      const scale = new Decimal(input.funding?.unitsPerKrw ?? ONE);
      const floor = Decimal.from(minimumPrincipalKrw).mul(scale);
      goal = { minimumUnits: ceil(floor.n, floor.d), desiredUnits: Decimal.from(desiredPrincipalKrw).mul(scale) };
    }
    assets = input.assets.map(asset => {
      if (!asset.key?.trim() || keys.has(asset.key) || !asset.walletKey?.trim() ||
        !Object.hasOwn(input.wallets, asset.walletKey) || !money(input.wallets[asset.walletKey])) throw new Error("invalid_wallet");
      keys.add(asset.key);
      const availableMinor = input.wallets[asset.walletKey];
      const known = wallets.get(asset.walletKey);
      if (known && known.currency !== asset.currency) throw new Error("wallet_currency_mismatch");
      const index = known?.index ?? limits.length;
      if (!known) {
        wallets.set(asset.walletKey, { index, currency: asset.currency });
        limits.push(availableMinor);
      }
      return prepare(asset, index, availableMinor, input.budgetKrw, !!input.funding);
    });
    if (input.funding) {
      const { priority, ordinary, byKey, unitsPerKrw } = input.funding;
      if (priority < ZERO || ordinary < ZERO || unitsPerKrw <= ZERO) throw new Error("invalid_funding");
      for (const asset of assets) {
        const rule = byKey.get(asset.asset.key);
        if (!rule || rule.ordinaryLimit < ZERO || rule.unitsPerMinor <= ZERO) throw new Error("invalid_funding");
        asset.funding = { ...rule, targetUnits:Decimal.from(asset.asset.targetKrw).mul(new Decimal(unitsPerKrw)).minor("KRW","nearest"), source:input.funding };
      }
    }
  } catch {
    return { status: "unavailable", reason: "invalid_input" };
  }
  const start: State = { goal, used: limits.map(() => 0), spentUnits:ZERO, requiredA:ZERO, requiredB:ZERO, spent: 0, principal: 0, error: 0,
    priorityLimit: input.funding?.priority ?? ZERO, priorityPrincipal:ZERO, principalUnits:ZERO, errorUnits:ZERO,
    preferMinimalSupplement: !!input.funding?.preferMinimalSupplement, selected: null };
  const optimized = optimize(assets, start, input.budgetKrw, limits);
  const state = optimized.limited ? fallback(assets, start, input.budgetKrw, limits) : optimized.state;
  if (!state) return { status: "unavailable", reason: "no_feasible_combination" };
  const orders: SizedContributionOrder[] = [];
  for (let selection = state.selected; selection; selection = selection.before) {
    const { index, quote } = selection;
    const { asset, quantityStep } = assets[index];
    const { lots, ...cost } = quote;
    orders[index] = { ...cost, key: asset.key, currency: asset.currency, walletKey: asset.walletKey,
      quantity: quantityStep ? quantityStep.mul(new Decimal(lots)).toExactString() : null };
    if (asset.order.kind === "whole") {
      const next = assets[index].quote(lots + ONE);
      if (Number.isSafeInteger(next.principalKrw) && next.principalKrw > asset.maxPrincipalKrw) {
        orders[index].nextWholeOverCap = {quantity: next.lots.toString(), principalKrw: next.principalKrw, maxPrincipalKrw: asset.maxPrincipalKrw};
      }
    }
  }
  const summary = { orders, principalKrw: state.principal, feesKrw: state.spent - state.principal,
    spentKrw: state.spent, remainingKrw: input.budgetKrw - state.spent, allocationErrorKrw: state.error };
  return optimized.limited ? { ...summary, status: "approximate", reason: "search_limit" } : { ...summary, status: "exact" };
}


/** The allocation is a preference. The permitted gap and the available
 * native cash bound all executable lots, including those below the target. */
export function sizeImmediateContributionOrders(input: SizingInput) {
  const assets = input.assets.map(asset => asset.order.kind === "whole" ? {...asset, order:{...asset.order, upToGap:true}} : asset);
  const result = sizeAdditionalContributionOrders({...input,assets});
  const relaxed = result.status !== "unavailable" && result.orders.some((order,index) => {
    const asset = assets[index];
    if (asset.order.kind !== "whole") return false;
    const price = Decimal.from(asset.order.unitPrice).mul(asset.krwPerCurrency ?? 1);
    return Decimal.from(asset.targetKrw).div(price).minor("KRW","floor") > BigInt(order.quantity!);
  });
  return {result, relaxed};
}
