import { validIncomeEvent, type NativeIncome } from "./native-income.ts";
import { SHARE_QUANTITY } from "./share-quantity.ts";
import { Decimal, isCurrency, moneyMinor, type Currency } from "./money.ts";

export type NativeFraction = { n: string; d: string };
export type NativeDateEvidence = { precision: "date_only"; reportedDate: string; timeZone: "Asia/Seoul"; policy: "service_day_midpoint" };
export type NativeCostLot = { amount: string; currency: Currency; at: string; source: string; remaining: NativeFraction; dateEvidence?: NativeDateEvidence };
export type NativePosition = { assetId: string; currency: Currency; quantity: string; costLots: NativeCostLot[] | null };
export type NativeUnsettledTrade = { id: string; assetId: string; type: "buy" | "sell"; at: string; dateEvidence?: NativeDateEvidence };
type CashBalances = { KRW: string; USD: string };
type NativeCashState =
  | { cashTracking?: never; cash: CashBalances }
  | { cashTracking: "excluded"; cash: { KRW: null; USD: null } };
export type NativePortfolioState = NativeCashState & { version: 1; accountId: string; startedAt: string; at: string; dateEvidence?: NativeDateEvidence; sequence: number; positions: NativePosition[]; unsettledTrades?: NativeUnsettledTrade[] };
export type NativeMoney = { amount: string; currency: Currency };
type EventBase = { id: string; sequence: number; at: string; source: string; dateEvidence?: NativeDateEvidence };
export type NativeFractionalOrder = { amountKrw: string; reportedFxRate?: string };
export type NativeTradeEvidence = {
  /** Broker-confirmed gross before costs. Independent of the order and cash. */
  executionGrossKrw?: string;
  reportedFxRate?: string;
  /** Actual net debit/credit. Never implies a gross amount or FX rate. */
  netSettlementKrw?: string;
};
export type NativeTradeInput = NativeTradeEvidence & { fractionalOrder?: NativeFractionalOrder; type: "buy" | "sell"; assetId: string; quantity: string; currency: Currency; price?: string; executionTotal?: NativeMoney; memo?: string; settlement?: NativeMoney; settlementStatus?: "unconfirmed"; executionUnitPrice?: NativeMoney; orderUnitPrice?: NativeMoney; fee?: NativeMoney | null; tax?: NativeMoney | null };
export type NativeEvent = EventBase & (
  | { type: "deposit" | "withdraw" | "dividend" | "fee"; amount: string; currency: Currency; assetId?: string; cashTracking?: "excluded"; income?: NativeIncome }
  | NativeTradeInput
  | { type: "exchange"; debit: NativeMoney; credit: NativeMoney; fee?: NativeMoney }
  | { type: "transfer"; direction: "in" | "out"; amount: string; currency: Currency; transferId: string; peerAccountId: string }
  | { type: "split"; assetId: string; ratio: NativeFraction }
  | { type: "cost_basis"; assetId: string; costLots: NativeCostLot[] }
);
export type NativeCashLeg = { currency: Currency; delta: string; kind: "external" | "trade" | "income" | "fee" | "exchange" | "transfer" };
export type NativeOpening = { at: string; positions: NativePosition[] } & (
  | { cashTracking?: never; cash: CashBalances }
  | { cashTracking: "excluded"; cash?: never }
);
export type NativeOpeningInput = NativeOpening & { accountId: string };
export type NativeEventResult = { ok: true; next: NativePortfolioState; cashLegs: NativeCashLeg[]; quantityDelta: { assetId: string; quantity: string } | null; realized: { proceeds: NativeMoney; disposedCostLots: NativeCostLot[] | null } | null; execution: ReturnType<typeof resolveNativeTrade> | null } | { ok: false; reason: string };

/** Sorting/whole-day weighting only, never an asserted intraday execution time. */
export function nativeDateOnlyAt(reportedDate: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(reportedDate) || new Date(`${reportedDate}T00:00:00Z`).toISOString().slice(0, 10) !== reportedDate) fail("invalid_trade_date");
  return `${reportedDate}T10:00:00.000Z`; // midpoint of [07:00 KST, next 07:00)
}
export function validateNativeDateEvidence(at: string, evidence?: NativeDateEvidence) {
  if (!evidence) return;
  if (evidence.precision !== "date_only" || evidence.timeZone !== "Asia/Seoul" || evidence.policy !== "service_day_midpoint" || at !== nativeDateOnlyAt(evidence.reportedDate)) fail("invalid_trade_date");
}

/** A broker date represents [07:00 KST, next 07:00). Only its start has
 * to have arrived. The internal 19:00 midpoint is never an execution time. */
export function nativeTradeServiceDate(ms: number) {
  return new Date(ms + 2 * 3600000).toISOString().slice(0, 10);
}
/** The earliest instant that a reported broker date might affect. The
 * midpoint remains the display-independent weighting and ordering value. */
export function nativeTradeImpactAt(at: string, evidence?: NativeDateEvidence) {
  if (!evidence) return at;
  validateNativeDateEvidence(at,evidence);
  return new Date(Date.parse(at) - 12*3600000).toISOString();
}
export function nativeTradeTimeAllowed(at: string, evidence?: NativeDateEvidence, now = Date.now()) {
  if (!Number.isFinite(now) || !Number.isFinite(Date.parse(at))) return false;
  if (!evidence) return Date.parse(at) <= now;
  try { validateNativeDateEvidence(at, evidence); } catch { return false; }
  return evidence.reportedDate <= nativeTradeServiceDate(now);
}

/** Only the original combination of legacy settlement and nested order FX
 * can survive a correction. The server compares its own stored event. */
export function legacyFxEvidence(event: NativeTradeInput) {
  if (event.currency !== "USD" || event.settlement?.currency !== "KRW" ||
      !event.fractionalOrder?.reportedFxRate || event.reportedFxRate !== undefined ||
      event.executionGrossKrw !== undefined || event.netSettlementKrw !== undefined) return undefined;
  const amount = (value?: string) => value === undefined ? null : Decimal.from(value).toExactString();
  return JSON.stringify([amount(event.quantity), amount(event.executionUnitPrice?.amount ?? event.price),
    amount(event.executionTotal?.amount), amount(event.fractionalOrder.reportedFxRate), amount(event.settlement.amount)]);
}

/** A broker may display a gross in whole won or cents. More precise
 * reported totals must agree exactly, without rounding either input away. */
function matchesExecutionTotal(total: Decimal, computed: Decimal, currency: Currency) {
  if (total.compare(computed) === 0) return true;
  const scale = currency === "USD" ? BigInt(100) : BigInt(1);
  return scale % total.d === BigInt(0) && total.minor(currency) === computed.minor(currency, "nearest");
}

/** Validate independent evidence at its stated precision. Only an explicitly
 * documented gross or actual applied rate can translate foreign fills here. */
function confirmedKrw(event: NativeTradeInput, native: Decimal | null, priorLegacyFx?: string): { grossKrw: string | null; legacyFxConflict?: true } {
  const reported = event.reportedFxRate ?? event.fractionalOrder?.reportedFxRate;
  const gross = event.executionGrossKrw === undefined ? null : positivePrice(event.executionGrossKrw);
  const legacy = event.settlement?.currency === "KRW" ? money(event.settlement.amount, "KRW", true) : null;
  if (event.reportedFxRate !== undefined && event.fractionalOrder?.reportedFxRate !== undefined) fail("execution_evidence_conflict");
  if (reported !== undefined && event.currency !== "USD") fail("execution_currency_mismatch");
  const rate = reported === undefined ? null : positivePrice(reported);
  const computed = event.currency === "KRW" ? native : rate && native ? native.mul(rate) : null;
  const agrees = (amount: Decimal, reference: Decimal) => matchesExecutionTotal(amount, reference, "KRW");
  if ((legacy && gross && !agrees(legacy, gross)) ||
      (computed && gross && !agrees(gross, computed))) fail("execution_evidence_conflict");
  if (computed && legacy && !agrees(legacy, computed)) {
    if (!priorLegacyFx || priorLegacyFx !== legacyFxEvidence(event)) fail("execution_evidence_conflict");
    return { grossKrw: null, legacyFxConflict: true as const };
  }
  const amount = gross ?? legacy ?? computed;
  if (event.netSettlementKrw !== undefined) {
    const net = money(event.netSettlementKrw, "KRW", true);
    if (amount) {
      // Unknown charges can only increase a debit or decrease a credit.
      // Do not turn them into reported zeros or infer FX on foreign fees.
      const known = [event.fee, event.tax].flatMap(cost => {
        if (!cost) return [];
        const charge = money(cost.amount, cost.currency, false);
        return cost.currency === "KRW" || charge.compare(0) === 0 ? [charge] : [];
      });
      const costs = known.reduce((sum, charge) => sum.add(charge), Decimal.from(0));
      const bound = event.type === "buy" ? amount.add(costs) : amount.sub(costs);
      const difference = net.minor("KRW") - bound.minor("KRW", "nearest");
      if (difference !== BigInt(0) && (known.length === 2 || (event.type === "buy" ? difference < 0 : difference > 0)))
        fail("execution_evidence_conflict");
    }
  }
  return { grossKrw: amount?.toExactString() ?? null };
}

export function resolveStoredNativeTrade(event: NativeTradeInput) {
  return resolveNativeTrade(event, legacyFxEvidence(event));
}

/** Instrument currency and actual settlement are separate. Order prices never settle cash. */
export function resolveNativeTrade(event: NativeTradeInput, priorLegacyFx?: string) {
  if (!isCurrency(event.currency)) fail("invalid_currency");
  const q = quantity(event.quantity, true);
  if (event.memo !== undefined && (typeof event.memo !== "string" || event.memo.length > 300)) fail("invalid_memo");
  if (event.executionTotal && ((!event.settlement && event.settlementStatus !== "unconfirmed") || event.executionTotal.currency !== event.currency)) fail("execution_currency_mismatch");
  const unit = event.executionUnitPrice ?? (event.price !== undefined ? { amount: event.price, currency: event.currency } : undefined);
  if (event.executionUnitPrice && event.price !== undefined && (event.executionUnitPrice.currency !== event.currency || positivePrice(event.price).compare(positivePrice(event.executionUnitPrice.amount)) !== 0)) fail("execution_evidence_conflict");
  if (unit && (!isCurrency(unit.currency) || unit.currency !== event.currency)) fail("execution_currency_mismatch");
  const price = unit ? positivePrice(unit.amount) : null;
  if (event.fractionalOrder !== undefined) {
    const order = event.fractionalOrder;
    if (!order || !price || typeof order.amountKrw !== "string" || !/^\d{1,16}$/.test(order.amountKrw)) fail("invalid_fractional_order");
    if (event.settlementStatus !== "unconfirmed" && !event.settlement) fail("settlement_required");
    money(order.amountKrw, "KRW", true);
    if (order.reportedFxRate !== undefined) {
      if (event.currency !== "USD") fail("invalid_fractional_order");
      positivePrice(order.reportedFxRate);
    }
  }
  if (event.orderUnitPrice) {
    if (event.orderUnitPrice.currency !== event.currency) fail("order_currency_mismatch");
    positivePrice(event.orderUnitPrice.amount);
  }
  if (event.settlementStatus !== undefined) {
    if (event.settlementStatus !== "unconfirmed" || event.settlement !== undefined || (!price && !event.executionTotal)) fail("invalid_settlement_status");
    const total = event.executionTotal ? positivePrice(event.executionTotal.amount) : q.mul(price!);
    if (price && event.executionTotal && !matchesExecutionTotal(total, q.mul(price), event.currency)) fail("execution_evidence_conflict");
    for (const cost of [event.fee, event.tax]) if (cost) money(cost.amount, cost.currency, false);
    // Execution evidence is not a bank settlement. Preserve all price digits;
    // the product is reference consideration, never a rounded cash debit/credit.
    return { settlement: null, ...confirmedKrw(event, total), average: null, executionUnitPrice: unit ?? null, fee: event.fee ?? null, tax: event.tax ?? null,
      settlementStatus: "unconfirmed" as const, calculatedConsideration: { amount: total.toExactString(), currency: event.currency } };
  }
  if (!event.settlement && !unit) fail("settlement_required");
  const settlement = event.settlement ?? { amount: q.mul(price!).toExactString(), currency: event.currency };
  const total = money(settlement.amount, settlement.currency, true);
  const consideration = event.executionTotal ? positivePrice(event.executionTotal.amount) : price ? q.mul(price) : null;
  if (price && event.executionTotal && !matchesExecutionTotal(consideration!, q.mul(price), event.currency)) fail("execution_evidence_conflict");
  // A broker may settle the exact execution consideration in minor units.
  // Compare at that precision only for independently supplied cash evidence.
  // No computed cash leg replaces the amount the user actually reported.
  if (consideration && settlement.currency === event.currency && consideration.minor(event.currency,"nearest") !== total.minor(event.currency)) fail("execution_evidence_conflict");
  // A repeating average remains rational. Never invent a USD average for a KRW settlement.
  const average = settlement.currency === event.currency ? (consideration ?? total).div(q) : null;
  return { settlement: { amount: total.toExactString(), currency: settlement.currency },
    ...confirmedKrw(event, consideration ?? (settlement.currency === event.currency ? total : null), priorLegacyFx),
    average: average ? { n: average.n.toString(), d: average.d.toString(), currency: event.currency, source: unit ? "reported_execution" as const : "derived_execution_average" as const } : null,
    executionUnitPrice: unit ?? null, fee: event.fee ?? null, tax: event.tax ?? null,
    ...(consideration ? { calculatedConsideration: { amount: consideration.toExactString(), currency: event.currency } } : {}) };
}

export function hasUnsettledTrades(state: NativePortfolioState | null | undefined) { return Boolean(state?.unsettledTrades?.length); }

export const NATIVE_LEDGER_POLICY = Object.freeze({ version: "native_ledger_v1", disposal: "proportional_weighted_average", fees: "expense_separately", unknownCost: "retain_unknown_until_explicit_dated_basis", maxPositions: 200, maxCostLots: 2000, rationalDigits: 100 });

/** An opening balance is an observed starting point, never a fabricated deposit or purchase. */
export function createNativePortfolioState(input: NativeOpeningInput): { ok: true; state: NativePortfolioState } | { ok: false; reason: string } {
  try {
    if (input.cashTracking !== undefined && (input.cashTracking !== "excluded" || input.cash !== undefined)) fail("invalid_cash_tracking");
    const balances: NativeCashState = input.cashTracking === "excluded"
      ? { cashTracking: "excluded", cash: { KRW: null, USD: null } }
      : { cash: { ...input.cash } };
    const state: NativePortfolioState = { version: 1, accountId: input.accountId, startedAt: input.at, at: input.at, sequence: 0, ...balances, positions: structuredClone(input.positions) };
    validateState(state);
    if (!state.cashTracking) state.cash = { KRW: money(state.cash.KRW, "KRW", false).toExactString(), USD: money(state.cash.USD, "USD", false).toExactString() };
    state.positions = state.positions.map(position => ({ ...position, quantity: quantity(position.quantity).toExactString(), costLots: normalizeLots(position.costLots) }));
    return { ok: true, state };
  } catch (error) { return failure(error); }
}

/** Pure single-account reducer. The DB transaction must authorize account/asset/peer ownership,
 * serialize updates, enforce event-id uniqueness and commit both sides of a transfer together. */
export function applyNativeEvent(state: NativePortfolioState, event: NativeEvent, confirmedOrder = false, priorLegacyFx?: string): NativeEventResult {
  return reduceNativeEvent(state, event, false, confirmedOrder, priorLegacyFx);
}

/** Read projection only. Reuses the same proportional disposal and quantity
 * validation. The result is investment evidence, NEVER a cash balance or a
 * state to persist through the ledger writer. Recorded settlements are intact. */
export function projectNativeInvestmentEvent(state: NativePortfolioState, event: NativeEvent): NativeEventResult {
  return reduceNativeEvent(state, event, true);
}

function reduceNativeEvent(state: NativePortfolioState, event: NativeEvent, investmentOnly: boolean, confirmedOrder = false, priorLegacyFx?: string): NativeEventResult {
  try {
    validateState(state, investmentOnly);
    text(event.id, "event_id"); text(event.source, "source");
    if (event.dateEvidence && event.type !== "buy" && event.type !== "sell") fail("invalid_trade_date");
    timestamp(event.at, event.dateEvidence);
    if (!Number.isSafeInteger(event.sequence) || event.sequence !== state.sequence + 1) fail("event_sequence_mismatch");
    const earlier = Date.parse(event.at) < Date.parse(state.at);
    // A payment receipt records no holding or cash change. It can follow
    // today's date-only trade even before the synthetic 19:00 midpoint.
    const neutralReceipt = (event.type === "dividend" || event.type === "fee") && event.income !== undefined && event.cashTracking === "excluded";
    if (earlier && (!(confirmedOrder || investmentOnly || neutralReceipt) || !(event.dateEvidence || state.dateEvidence)
      || nativeTradeServiceDate(Date.parse(event.at)) !== nativeTradeServiceDate(Date.parse(state.at)))) fail("event_time_order_invalid");
    const next = structuredClone(state);
    const cashLegs: NativeCashLeg[] = [];
    let quantityDelta: { assetId: string; quantity: string } | null = null;
    let realized: { proceeds: NativeMoney; disposedCostLots: NativeCostLot[] | null } | null = null;
    let execution: ReturnType<typeof resolveNativeTrade> | null = null;
    const cash = (currency: Currency, delta: Decimal, kind: NativeCashLeg["kind"]) => {
      if (!isCurrency(currency)) fail("invalid_currency");
      // Validate each real settlement independently; no hidden fractional-cent rounding.
      money(delta.compare(0) < 0 ? delta.mul(-1).toExactString() : delta.toExactString(), currency, false);
      if (next.cashTracking === "excluded") {
        if (event.type === "buy" || event.type === "sell") return;
        fail("cash_tracking_excluded");
      }
      if (investmentOnly) return;
      const balance = Decimal.from(next.cash[currency]).add(delta);
      if (balance.compare(0) < 0) fail("insufficient_cash");
      money(balance.toExactString(), currency, false);
      next.cash[currency] = balance.toExactString();
      if (delta.compare(0) !== 0) cashLegs.push({ currency, delta: delta.toExactString(), kind });
    };
    const fee = (value: NativeMoney | null | undefined) => {
      if (value) cash(value.currency, money(value.amount, value.currency, false).mul(-1), "fee");
    };
    const position = (assetId: string): NativePosition => {
      text(assetId, "asset_id"); const found = next.positions.find(row => row.assetId === assetId);
      if (!found) fail("position_missing"); return found!;
    };
    switch (event.type) {
      case "deposit": case "withdraw": case "dividend": case "fee": {
        // A receipt may arrive after disposal. The writer checks the linked
        // asset against this account, independently of replayed positions.
        if (event.income !== undefined) {
          if (!validIncomeEvent(event)) fail("invalid_income");
        } else if (event.assetId !== undefined) position(event.assetId);
        const value = money(event.amount, event.currency, true);
        // These are recorded investment facts even when balances are outside the ledger.
        if (event.cashTracking !== undefined && (event.cashTracking !== "excluded" ||
            (event.type !== "dividend" && event.type !== "fee"))) fail("invalid_cash_tracking");
        if ((next.cashTracking === "excluded" || event.cashTracking === "excluded") &&
            (event.type === "dividend" || event.type === "fee")) break;
        cash(event.currency, value.mul(event.type === "withdraw" || event.type === "fee" ? -1 : 1), event.type === "deposit" || event.type === "withdraw" ? "external" : event.type === "dividend" ? "income" : "fee");
        break;
      }
      case "buy": case "sell": {
        text(event.assetId, "asset_id");
        if (!isCurrency(event.currency)) fail("invalid_currency");
        const amount = quantity(event.quantity, true);
        execution = investmentOnly ? resolveStoredNativeTrade(event) : resolveNativeTrade(event, priorLegacyFx);
        const settlement = execution.settlement;
        const consideration = investmentOnly
          ? execution.legacyFxConflict ? null : execution.grossKrw !== null ? { amount: execution.grossKrw, currency: "KRW" as const } : execution.calculatedConsideration ?? settlement
          : settlement;
        const gross = consideration ? Decimal.from(consideration.amount) : null;
        let holding = next.positions.find(row => row.assetId === event.assetId);
        if (!holding && event.type === "buy") {
          // The parent writer has verified this is an existing owned assets.id.
          holding = { assetId: event.assetId, currency: event.currency, quantity: "0", costLots: [] };
          next.positions.push(holding);
        }
        if (!holding) fail("position_missing");
        if (holding!.currency !== event.currency) fail("instrument_currency_mismatch");
        const oldQuantity = quantity(holding!.quantity);
        if (event.type === "buy") {
          if (settlement) { cash(settlement.currency, Decimal.from(settlement.amount).mul(-1), "trade"); fee(event.fee); fee(event.tax); }
          holding!.quantity = quantity(oldQuantity.add(amount).toExactString()).toExactString();
          if (oldQuantity.compare(0) === 0) holding!.costLots = [];
          // A known new purchase cannot fill unknown original acquisition evidence.
          if (!consideration) holding!.costLots = null;
          else if (holding!.costLots !== null && gross) holding!.costLots.push({ amount: gross.toExactString(), currency: consideration.currency, at: event.at, source: event.source, remaining: { n: "1", d: "1" }, ...(event.dateEvidence ? { dateEvidence: event.dateEvidence } : {}) });
          quantityDelta = { assetId: event.assetId, quantity: amount.toExactString() };
        } else {
          const sale = allocateNativeSale(holding!.costLots, oldQuantity, amount);
          realized = consideration && gross ? { proceeds: { amount: gross.toExactString(), currency: consideration.currency }, disposedCostLots: sale.disposed } : null;
          holding!.quantity = oldQuantity.sub(amount).toExactString();
          holding!.costLots = sale.retained;
          if (settlement) { cash(settlement.currency, Decimal.from(settlement.amount), "trade"); fee(event.fee); fee(event.tax); }
          quantityDelta = { assetId: event.assetId, quantity: amount.mul(-1).toExactString() };
        }
        // In a holdings-only account the journal retains each original fill.
        // State needs only one outstanding evidence marker per instrument to
        // protect its cost basis, never a growing cash reconciliation queue.
        if (!settlement && (next.cashTracking !== "excluded" ||
            !next.unsettledTrades?.some(trade => trade.assetId === event.assetId))) {
          next.unsettledTrades = [...(next.unsettledTrades ?? []), { id: event.id, assetId: event.assetId,
            type: event.type, at: event.at, ...(event.dateEvidence ? { dateEvidence: event.dateEvidence } : {}) }];
        }
        break;
      }
      case "exchange": {
        if (event.debit.currency === event.credit.currency) fail("exchange_requires_two_currencies");
        cash(event.debit.currency, money(event.debit.amount, event.debit.currency, true).mul(-1), "exchange");
        cash(event.credit.currency, money(event.credit.amount, event.credit.currency, true), "exchange"); fee(event.fee);
        break;
      }
      case "transfer": {
        text(event.transferId, "transfer_id"); text(event.peerAccountId, "peer_account_id");
        if (event.peerAccountId === state.accountId || !["in", "out"].includes(event.direction)) fail("invalid_transfer");
        cash(event.currency, money(event.amount, event.currency, true).mul(event.direction === "out" ? -1 : 1), "transfer");
        break;
      }
      case "split": {
        const holding = position(event.assetId), before = quantity(holding.quantity), ratio = fraction(event.ratio, false);
        if (ratio.compare(0) <= 0 || ratio.compare(1) === 0) fail("invalid_split_ratio");
        if (before.compare(0) === 0) fail("empty_position");
        const after = quantity(before.mul(ratio).toExactString());
        holding.quantity = after.toExactString(); quantityDelta = { assetId: event.assetId, quantity: after.sub(before).toExactString() };
        // This is an actual quantity event. Original cost and price history are untouched.
        break;
      }
      case "cost_basis": {
        const holding = position(event.assetId);
        if (next.unsettledTrades?.some(trade => trade.assetId === event.assetId)) fail("settlement_unconfirmed");
        if (holding.costLots !== null) fail("cost_basis_already_known");
        if (quantity(holding.quantity).compare(0) <= 0) fail("empty_position");
        if (!Array.isArray(event.costLots)) fail("invalid_cost_lots");
        validateLots(event.costLots, event.at, true);
        holding.costLots = normalizeLots(event.costLots);
        break;
      }
      default: fail("unsupported_event");
    }
    // A confirmed sequence can put a date-only trade before an exact morning
    // fill. Keep the state boundary monotone and both original event times intact.
    if (!earlier) {
      next.at = event.at;
      if (event.dateEvidence) next.dateEvidence = event.dateEvidence;
      else delete next.dateEvidence;
    }
    next.sequence = event.sequence;
    validateState(next, investmentOnly);
    return { ok: true, next, cashLegs, quantityDelta, realized, execution };
  } catch (error) { return failure(error); }
}

/** Exact cost components retain their original currency and acquisition date for dated FX conversion. */
export function nativeCostAmounts(lots: readonly NativeCostLot[] | null): { amount: Decimal; currency: Currency; at: string; source: string }[] | null {
  return lots === null ? null : lots.map(lot => ({ amount: Decimal.from(lot.amount).mul(fraction(lot.remaining)), currency: lot.currency, at: lot.at, source: lot.source }));
}

function fail(reason: string): never { throw new Error(reason); }
function failure(error: unknown): { ok: false; reason: string } { return { ok: false, reason: error instanceof Error ? error.message : "invalid_ledger_input" }; }
function text(value: unknown, name: string) { if (typeof value !== "string" || !value.trim() || value.length > 200) fail(`invalid_${name}`); }
function timestamp(at: unknown, evidence?: NativeDateEvidence) {
  // Date-only/local timestamps cannot locate an actual cash flow across service boundaries.
  if (typeof at !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(at)) fail("invalid_event_time");
  validateNativeDateEvidence(at, evidence);
  if (!nativeTradeTimeAllowed(at, evidence)) fail("invalid_event_time");
  const day = at.slice(0, 10);
  if (new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) !== day) fail("invalid_event_time");
}
function money(value: string, currency: Currency, positive: boolean) {
  if (!isCurrency(currency) || typeof value !== "string" || !/^\d+(?:\.\d+)?$/.test(value) || value.length > 60) fail("invalid_money");
  const amount = Decimal.from(value);
  if (amount.compare(0) < 0 || (positive && amount.compare(0) === 0)) fail("invalid_money");
  moneyMinor(value, currency);
  return amount;
}
function quantity(value: string, positive = false) {
  if (typeof value !== "string" || !SHARE_QUANTITY.test(value)) fail("invalid_quantity");
  const amount = Decimal.from(value); if (positive && amount.compare(0) <= 0) fail("invalid_quantity"); return amount;
}
function positivePrice(value: string) {
  if (typeof value !== "string" || !/^\d{1,16}(?:\.\d{1,12})?$/.test(value)) fail("invalid_price");
  const amount = Decimal.from(value); if (amount.compare(0) <= 0) fail("invalid_price"); return amount;
}
/** Same exact proportional disposal for effective trades and reviewed opening estimates. */
export function allocateNativeSale(lots: NativeCostLot[] | null, held: Decimal, sold: Decimal) {
  if (sold.compare(0) <= 0 || held.compare(sold) < 0) fail("insufficient_quantity");
  const portion = (ratio: Decimal) => lots === null ? null :
    lots.map(lot => ({ ...lot, remaining: encoded(fraction(lot.remaining).mul(ratio)) }));
  return {
    disposed: portion(sold.div(held)),
    retained: held.compare(sold) === 0 ? [] : portion(held.sub(sold).div(held)),
  };
}
function fraction(value: NativeFraction, atMostOne = true) {
  if (!value || typeof value.n !== "string" || typeof value.d !== "string" || !/^\d+$/.test(value.n) || !/^[1-9]\d*$/.test(value.d) || value.n.length > NATIVE_LEDGER_POLICY.rationalDigits || value.d.length > NATIVE_LEDGER_POLICY.rationalDigits) fail("invalid_cost_fraction");
  const result = new Decimal(BigInt(value.n), BigInt(value.d));
  if (result.compare(0) <= 0 || (atMostOne && result.compare(1) > 0)) fail("invalid_cost_fraction");
  return result;
}
function encoded(value: Decimal): NativeFraction {
  const result = { n: value.n.toString(), d: value.d.toString() };
  if (result.n.length > NATIVE_LEDGER_POLICY.rationalDigits || result.d.length > NATIVE_LEDGER_POLICY.rationalDigits) fail("cost_fraction_capacity");
  return result;
}
function validateLots(lots: NativeCostLot[] | null, asOf: string, positiveQuantity: boolean, investmentOnly = false) {
  if (lots === null) return;
  if (!Array.isArray(lots) || lots.length > NATIVE_LEDGER_POLICY.maxCostLots || (positiveQuantity && lots.length === 0)) fail("invalid_cost_lots");
  for (const lot of lots) {
    if (investmentOnly) { if (!isCurrency(lot.currency) || typeof lot.amount !== "string" || !/^\d+(?:\.\d+)?$/.test(lot.amount) || lot.amount.length > 100 || Decimal.from(lot.amount).compare(0) < 0) fail("invalid_cost_lots"); }
    else money(lot.amount, lot.currency, false);
    timestamp(lot.at, lot.dateEvidence); text(lot.source, "cost_source"); if (Date.parse(lot.at) > Date.parse(asOf)) fail("future_cost_evidence"); fraction(lot.remaining);
  }
}
function normalizeLots(lots: NativeCostLot[] | null) { return lots === null ? null : lots.map(lot => ({ ...lot, amount: Decimal.from(lot.amount).toExactString(), remaining: encoded(fraction(lot.remaining)) })); }
function validateState(state: NativePortfolioState, investmentOnly = false) {
  if (!state || state.version !== 1) fail("invalid_state");
  text(state.accountId, "account_id"); timestamp(state.startedAt); timestamp(state.at, state.dateEvidence);
  if (Date.parse(state.startedAt) > Date.parse(state.at) || !Number.isSafeInteger(state.sequence) || state.sequence < 0) fail("invalid_state");
  if (state.cashTracking === "excluded") {
    if (state.cash?.KRW !== null || state.cash?.USD !== null) fail("invalid_cash_tracking");
  } else {
    if (state.cashTracking !== undefined) fail("invalid_cash_tracking");
    money(state.cash?.KRW, "KRW", false); money(state.cash?.USD, "USD", false);
  }
  if (state.unsettledTrades !== undefined) {
    if (!Array.isArray(state.unsettledTrades) || state.unsettledTrades.length > 2000) fail("invalid_unsettled_trades");
    const seen = new Set<string>();
    for (const trade of state.unsettledTrades) {
      text(trade.id, "event_id"); text(trade.assetId, "asset_id"); timestamp(trade.at, trade.dateEvidence);
      if (seen.has(trade.id) || !["buy", "sell"].includes(trade.type) || Date.parse(trade.at) > Date.parse(state.at) || !state.positions?.some(p => p.assetId === trade.assetId)) fail("invalid_unsettled_trades");
      seen.add(trade.id);
    }
  }
  if (!Array.isArray(state.positions) || state.positions.length > NATIVE_LEDGER_POLICY.maxPositions) fail("invalid_positions");
  const ids = new Set<string>();
  for (const row of state.positions) {
    text(row.assetId, "asset_id"); if (ids.has(row.assetId)) fail("duplicate_position"); ids.add(row.assetId);
    if (!isCurrency(row.currency)) fail("invalid_currency");
    const amount = quantity(row.quantity); validateLots(row.costLots, state.at, amount.compare(0) > 0, investmentOnly);
    if (amount.compare(0) === 0 && row.costLots !== null && row.costLots.length > 0) fail("empty_position_cost");
  }
}
