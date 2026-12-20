import { applyNativeEvent, legacyFxEvidence, nativeTradeImpactAt, nativeTradeServiceDate, type NativeEvent, type NativePortfolioState } from "./native-portfolio-ledger";
import { Decimal } from "./money";
import type { NativeMutation, NativeStoredAccount, NativeStoredEntry } from "@/db/queries/native-portfolio-ledger";

export type HistoricalTrade = { reason: string; notInOpening: true; replaces?: string; afterEventId?: string; void?: true };
export type TradeReplayIssue = {
  id: string; date: string; type: string; quantity?: string; shortage?: string; assetId?: string;
  preceding?: { id: string; label: string }[];
};
export class TradeReplayError extends Error {
  constructor(reason: string, readonly issue: TradeReplayIssue) { super(reason); }
}

type Event = NativeStoredEntry["data"]["event"];
function day(event: Event) {
  return nativeTradeServiceDate(Date.parse(event.at));
}
function overlaps(a: Event, b: Event) {
  return ("dateEvidence" in a && a.dateEvidence || "dateEvidence" in b && b.dateEvidence)
    ? day(a) === day(b) : Date.parse(a.at) === Date.parse(b.at);
}

/** Only overlapping entries that can change available cash, cost basis or
 * realized proceeds require a predecessor. Independent sales and purchases
 * retain their recorded order. Never pick an order by trying balances. */
function orderMatters(trade: Extract<NativeEvent, { type: "buy" | "sell" }>, other: Event) {
  if (other.type === "opening") return true;
  if ((other.type === "dividend" || other.type === "fee") && other.income && other.cashTracking === "excluded") return false;
  if ("assetId" in other && trade.assetId === other.assetId &&
      (other.type === "split" || other.type === "cost_basis" ||
        (other.type === "buy" || other.type === "sell") && other.type !== trade.type)) return true;
  if (trade.settlementStatus === "unconfirmed") return false;
  const currency = trade.settlement?.currency ?? trade.currency;
  const costs = [currency, trade.fee?.currency, trade.tax?.currency];
  if (other.type === "buy" || other.type === "sell") {
    if (other.settlementStatus === "unconfirmed" || other.type === trade.type) return false;
    return costs.includes(other.settlement?.currency ?? other.currency);
  }
  if (other.type === "exchange") return costs.includes(other.credit.currency) || costs.includes(other.debit.currency);
  return "currency" in other && costs.includes(other.currency);
}

function orderChoice(row: NativeStoredEntry) {
  const e = row.data.event;
  const date = "dateEvidence" in e && e.dateEvidence ? e.dateEvidence.reportedDate : new Date(e.at).toISOString();
  return { id: row.id, label: [date, e.type, "quantity" in e && e.quantity, "#" + row.data.state.sequence].filter(Boolean).join(" · ") };
}

export const NATIVE_REPLAY_ACCOUNT_LIMIT = 32;
export const NATIVE_REPLAY_EVENT_LIMIT = 10000;
/** Reuses the financial engine. Sequence is replay order; the final sequence is
 * the durable command revision, so a concurrent normal writer always conflicts. */
export function replayNativeTrade(accounts: NativeStoredAccount[], entries: NativeStoredEntry[], input: NativeMutation) {
  const history = input.history;
  const event = input.event;
  if (!history || (history.void ? !!event || !history.replaces : !event || !["buy", "sell"].includes(event.type))) throw new Error("historical_trade_required");
  if (!history.notInOpening) throw new Error("opening_already_includes_trade");
  const primary = accounts.find(a => a.id === input.accountId);
  if (!primary?.state || primary.state.sequence !== input.expectedSequence) throw new Error("conflict");
  // Transfers are immutable in this flow. Replay every connected account and
  // compare the two recorded legs, rather than silently recalculating one side.
  const affected = new Set([input.accountId]);
  for (let changed = true; changed;) {
    changed = false;
    for (const entry of entries) if (entry.data.event.type === "transfer" && affected.has(entry.accountId)) {
      if (!affected.has(entry.data.event.peerAccountId)) { affected.add(entry.data.event.peerAccountId); changed = true; }
    }
  }
  if (affected.size > NATIVE_REPLAY_ACCOUNT_LIMIT) throw new Error("historical_scope_too_large");
  const relevant = entries.filter(e => affected.has(e.accountId));
  if (relevant.length > NATIVE_REPLAY_EVENT_LIMIT) throw new Error("historical_scope_too_large");
  for (const e of relevant) if (e.data.event.type === "transfer") {
    const transfer = e.data.event;
    const peer = relevant.filter(p => p.accountId === transfer.peerAccountId && p.data.event.type === "transfer" && p.data.event.transferId === transfer.transferId);
    if (peer.length !== 1 || peer[0].data.event.type !== "transfer" || peer[0].data.event.direction === transfer.direction || peer[0].data.event.amount !== transfer.amount || peer[0].data.event.currency !== transfer.currency || peer[0].data.event.at !== transfer.at || peer[0].data.event.peerAccountId !== e.accountId) throw new Error("historical_transfer_evidence_missing");
  }
  const original = history.replaces ? relevant.find(e => e.accountId === input.accountId && e.id === history.replaces) : null;
  if (history.replaces && (!original || !["buy", "sell"].includes(original.data.event.type))) throw new Error("historical_original_missing");
  if (event && original && ("assetId" in event && "assetId" in original.data.event) &&
    (event.assetId !== original.data.event.assetId || event.type !== original.data.event.type)) throw new Error("historical_identity_mismatch");
  const replaced = original?.data.event;
  const affectedAt = new Date(Math.min(
    event ? Date.parse(nativeTradeImpactAt(event.at,event.dateEvidence)) : Infinity,
    replaced && replaced.type !== "opening" ? Date.parse(nativeTradeImpactAt(replaced.at,replaced.dateEvidence)) : Infinity,
  )).toISOString();
  return [...affected].sort().map(accountId => {
    const account = accounts.find(a => a.id === accountId);
    if (!account?.state || account.active === false) throw new Error("historical_account_unavailable");
    const rows = relevant.filter(e => e.accountId === accountId).sort((a,b) => a.data.state.sequence - b.data.state.sequence);
    const opening = rows[0];
    if (opening?.data.event.type !== "opening" || opening.data.state.sequence !== 0 || opening.data.state.startedAt !== account.state.startedAt) throw new Error("historical_opening_missing");
    if (accountId === input.accountId && event && Date.parse(event.at) <= Date.parse(opening.data.event.at)) throw new Error("trade_not_after_opening");
    if (accountId === input.accountId && event?.dateEvidence && event.dateEvidence.reportedDate <= day(opening.data.event)
      && (!original || original.data.event.at !== event.at)) throw new Error("opening_day_order_unknown");
    const events = rows.slice(1).filter(e => e.id !== original?.id);
    if (events.some(e => e.data.event.type === "opening")) throw new Error("historical_opening_ambiguous");
    if (accountId === input.accountId && event && (event.type === "buy" || event.type === "sell")) {
      const next = { id: input.operationId, accountId, operationId: input.operationId,
        data: { request: input, event: { ...event, id: input.operationId, source: "user_native_ledger", sequence: 0 } as NativeEvent, state: account.state, effect: null } };
      // A date-only event overlaps every event reported on that day. The caller
      // must supply the confirmed immediate predecessor; never sort to fit cash.
      const candidate = next.data.event as Extract<NativeEvent, {type: "buy" | "sell"}>;
      // Existing order constrains where a same-day fill can be inserted.
      // A prior exact fill can already order an otherwise ambiguous sale.
      let lower = 0, upper = events.length;
      for (const [i, row] of events.entries()) {
        if (overlaps(candidate, row.data.event)) continue;
        if (Date.parse(row.data.event.at) < Date.parse(candidate.at)) lower = i + 1;
        else upper = Math.min(upper, i);
      }
      if (lower > upper) throw new Error("historical_order_invalid");
      const previous = original?.data.event;
      const unchangedTime = previous && previous.type !== "opening" && previous.at === event.at
        && previous.dateEvidence?.reportedDate === event.dateEvidence?.reportedDate;
      if (!history.afterEventId && !unchangedTime &&
          events.slice(lower, upper).some(row => orderMatters(candidate, row.data.event))) {
        const preceding = [opening, ...events].slice(lower, upper + 1).map(orderChoice);
        throw new TradeReplayError("historical_order_required", { id: input.operationId, date: day(candidate), type: event.type, preceding });
      }
      if (history.afterEventId) {
        const predecessor = history.afterEventId === opening.id ? -1 : events.findIndex(e => e.id === history.afterEventId);
        if ((predecessor === -1 && history.afterEventId !== opening.id) ||
            predecessor + 1 < lower || predecessor + 1 > upper) throw new Error("historical_order_invalid");
        events.splice(predecessor + 1, 0, next);
      } else if (unchangedTime && original) {
        const index = events.findIndex(e => e.data.state.sequence > original.data.state.sequence);
        events.splice(index < 0 ? events.length : index, 0, next);
      } else {
        events.splice(upper, 0, next);
      }
    }
    // Reuse an unchanged checkpoint only before the affected service day.
    // The effective stream remains complete, including its opening at seq 0.
    const firstDay = nativeTradeServiceDate(Date.parse(affectedAt));
    const start = events.findIndex(row => day(row.data.event) >= firstDay);
    const prefix = start < 0 ? events.length : start;
    const effective = [opening, ...events.slice(0, prefix)];
    let state: NativePortfolioState = structuredClone(effective.at(-1)!.data.state);
    for (const row of events.slice(prefix)) {
      if (row.data.event.type === "opening") throw new Error("historical_opening_ambiguous");
      // A new command cannot supply its own exception for contradictory
      // pre-existing FX. Compare only with this account's stored evidence.
      const prior = row.id === input.operationId ? replaced : row.data.event;
      const priorFx = prior?.type === "buy" || prior?.type === "sell" ? legacyFxEvidence(prior) : undefined;
      const applied = applyNativeEvent(state, { ...row.data.event, sequence: state.sequence + 1 }, true, priorFx);
      if (!applied.ok) {
        const failed = row.data.event;
        if (applied.reason === "execution_evidence_conflict") throw new Error(applied.reason);
        if (failed.type === "sell" && ["position_missing", "insufficient_quantity"].includes(applied.reason)) {
          // Use the balance immediately before the first failed sale, not the
          // current balance or the quantity of the corrected purchase.
          const held = state.positions.find(p => p.assetId === failed.assetId);
          const shortage = Decimal.from(failed.quantity).sub(held?.quantity ?? "0").toExactString();
          const date = failed.dateEvidence?.reportedDate ?? new Date(Date.parse(failed.at) + 9 * 3600000).toISOString().slice(0, 10);
          throw new TradeReplayError("insufficient_quantity", { id: row.id, date,
            type: failed.type, quantity: failed.quantity, shortage, assetId: failed.assetId });
        }
        throw new Error("historical_replay_invalid");
      }
      state = applied.next;
      effective.push({ ...row, data: { ...row.data, event: { ...row.data.event, sequence: state.sequence }, state,
        effect: { cashLegs: applied.cashLegs, quantityDelta: applied.quantityDelta, realized: applied.realized, execution: applied.execution } } } as NativeStoredEntry);
    }
    state = { ...state, sequence: account.state.sequence + 1 };
    if (effective.length > 1) effective[effective.length - 1] = { ...effective.at(-1)!, data: { ...effective.at(-1)!.data, state } };
    return { accountId, expectedState: account.state, expectedAssets: account.assets, next: state, effective, affectedAt };
  });
}
