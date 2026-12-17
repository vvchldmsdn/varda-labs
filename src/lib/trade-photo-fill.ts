import { SHARE_SCALE } from "./share-quantity.ts";
import { exactPhotoInstrument } from './photo-instruments.ts';
import { Decimal, isCurrency, type Currency } from './money.ts';
import { nativeTradeServiceDate, resolveNativeTrade, type NativeTradeEvidence } from './native-portfolio-ledger.ts';
import { nativeLedgerLocalTime } from './native-ledger-clock.ts';
import { photoAmountsOverlap, reviewedPhotoEvidence, tradePhotoDate, tradePhotoNumber, type TradePhotoCandidate } from './trade-photo.ts';

export type TradePhotoFillHolding = { id: string; name: string; ticker?: string | null; currency: string; archived?: boolean };
export type ExistingPhotoFillTrade = { assetId: string; side: 'buy' | 'sell'; date: string; at?: string; quantity: string; price?: string; executionTotal?: string };
export type TradePhotoFillReview = NativeTradeEvidence & {
  orderKrw?: string;
  label: string; assetId: string; side: 'buy' | 'sell'; date: string; time: string;
  quantity: string; price: string; executionTotal: string; currency: Currency | '';
  mode: 'execution' | 'execution_total'; verified: boolean;
};
export type TradePhotoFillApplication = {
  assetId: string; side: 'buy' | 'sell'; fields: NativeTradeEvidence & {
    tradeKind?: "fractional"; orderAmountKrw?: string;
    quantity: string; price: string; executionTotal: string; currency: Currency;
    inputMode: 'execution' | 'execution_total'; executionInputMode: 'execution' | 'execution_total' | 'paired';
    timePrecision: 'date_only' | 'exact'; tradeDate: string; at: string;
  };
};
export type TradePhotoFillIssue = { field: 'assetId' | 'side' | 'date' | 'time' | 'quantity' | 'price' | 'executionTotal' | 'currency' | 'verified'; reason: 'holding' | 'side' | 'date' | 'time' | 'future' | 'quantity' | 'amount' | 'currency' | 'currency_mismatch' | 'duplicate' | 'review' | 'evidence' };

/** A navigation selection is not evidence of the pictured instrument. Only an
 * exact, unique name or ticker match can preselect a holding in this account. */
export function matchedPhotoHolding(label: string, holdings: readonly TradePhotoFillHolding[]): string {
  return exactPhotoInstrument(label, holdings);
}

export function photoFillReview(candidate: TradePhotoCandidate, holdings: readonly TradePhotoFillHolding[]): TradePhotoFillReview {
  return { label: candidate.label, assetId: matchedPhotoHolding(candidate.label, holdings), side: candidate.side,
    executionGrossKrw: candidate.executionGrossKrw, reportedFxRate: candidate.reportedFxRate, netSettlementKrw: candidate.netSettlementKrw,
    ...(candidate.fractional && candidate.orderKrw ? { orderKrw: candidate.orderKrw } : {}),
    date: candidate.date, time: '', quantity: candidate.quantity,
    // A reported total is exact evidence; a derived average may be recurring.
    price: candidate.priceSource === 'reported' ? candidate.price : '', executionTotal: candidate.gross,
    currency: candidate.currency, mode: candidate.priceSource === 'reported' && candidate.price ? 'execution' : candidate.gross ? 'execution_total' : 'execution', verified: false };
}

export function photoFillNeedsTime(date: string, serverNow?: string): boolean {
  if (tradePhotoDate(date) !== date || !date || !serverNow || !Number.isFinite(Date.parse(serverNow))) return false;
  return date > nativeTradeServiceDate(Date.parse(serverNow));
}

export function photoFillDuplicate(review: TradePhotoFillReview, existing: readonly ExistingPhotoFillTrade[]): boolean {
  const quantity = tradePhotoNumber(review.quantity, SHARE_SCALE);
  if (!review.assetId || !quantity) return false;
  const at = review.time ? Date.parse(`${review.date}T${review.time}+09:00`) : NaN;
  const day = Number.isFinite(at) ? nativeTradeServiceDate(at) : review.date;
  return existing.some(row => {
    const previousQuantity = tradePhotoNumber(row.quantity, SHARE_SCALE);
    if (row.assetId !== review.assetId || row.side !== review.side || !previousQuantity) return false;
    const previousAt = row.at ? Date.parse(row.at) : NaN;
    if (Number.isFinite(at) && Number.isFinite(previousAt) ? at !== previousAt :
      day !== (Number.isFinite(previousAt) ? nativeTradeServiceDate(previousAt) : row.date)) return false;
    return Decimal.from(previousQuantity).compare(quantity) === 0 && photoAmountsOverlap(review, row);
  });
}

/** Produces editable fields only. It never saves, creates an operation id, infers
 * settlement/fees, or converts an opening balance into a new transaction. */
export function preparePhotoFill(review: TradePhotoFillReview, holdings: readonly TradePhotoFillHolding[], existing: readonly ExistingPhotoFillTrade[] = [], serverNow?: string): { ok: true; value: TradePhotoFillApplication } | { ok: false; issue: TradePhotoFillIssue } {
  const invalid = (field: TradePhotoFillIssue['field'], reason: TradePhotoFillIssue['reason']) => ({ ok: false as const, issue: { field, reason } });
  const holding = holdings.find(row => row.id === review.assetId);
  if (!holding) return invalid('assetId', 'holding');
  if (review.side !== 'buy' && review.side !== 'sell') return invalid('side', 'side');
  if (!isCurrency(review.currency)) return invalid('currency', 'currency');
  if (holding.currency !== review.currency) return invalid('currency', 'currency_mismatch');
  if (!review.date || tradePhotoDate(review.date) !== review.date) return invalid('date', 'date');
  const precise = !!review.time || photoFillNeedsTime(review.date, serverNow);
  let at = '';
  if (precise) {
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(review.time)) return invalid('time', 'time');
    const when = Date.parse(`${review.date}T${review.time.length === 5 ? review.time + ':00' : review.time}+09:00`);
    if (serverNow && Number.isFinite(Date.parse(serverNow)) && when > Date.parse(serverNow)) return invalid('time', 'future');
    at = nativeLedgerLocalTime(when);
  }
  const quantity = tradePhotoNumber(review.quantity, SHARE_SCALE);
  if (!quantity) return invalid('quantity', 'quantity');
  const field = review.mode === 'execution_total' ? 'executionTotal' : 'price';
  const price = review.price && tradePhotoNumber(review.price);
  const total = review.executionTotal && tradePhotoNumber(review.executionTotal);
  if (price === null || (field === 'price' && !price)) return invalid('price', 'amount');
  if (total === null || (field === 'executionTotal' && !total)) return invalid('executionTotal', 'amount');
  let evidence: NativeTradeEvidence;
  try {
    evidence = reviewedPhotoEvidence(review);
    resolveNativeTrade({ type: review.side, currency: review.currency, assetId: holding.id,
      quantity, settlementStatus: "unconfirmed", ...evidence,
      ...(price ? { price } : {}), ...(total ? { executionTotal: { amount: total, currency: review.currency } } : {}) });
  } catch { return invalid('verified', 'evidence'); }
  const order = review.orderKrw && tradePhotoNumber(review.orderKrw, 0);
  if (review.orderKrw && (!order || !price || review.currency !== "USD")) return invalid("verified", "evidence");
  if (photoFillDuplicate(review, existing)) return invalid('verified', 'duplicate');
  if (!review.verified) return invalid('verified', 'review');
  return { ok: true, value: { assetId: holding.id, side: review.side, fields: {
    ...evidence, ...(order ? { tradeKind: "fractional" as const, orderAmountKrw: order } : {}),
    quantity, price, executionTotal: total, currency: review.currency,
    inputMode: price ? "execution" : "execution_total", executionInputMode: price && total ? "paired" : review.mode,
    timePrecision: precise ? 'exact' : 'date_only', tradeDate: review.date, at,
  } } };
}
