import { Decimal } from "./money.ts";
import type { NativeDateEvidence, NativeMoney, NativeTradeInput } from "./native-portfolio-ledger";

export type RecordedTrade = NativeTradeInput & { at: string; dateEvidence?: NativeDateEvidence };

export type TradeDraftInput = { kind: "buy" | "sell"; fields: Record<string, string> };
/** A correction gets its own fields. Never inherit the new trade's confirmations or amounts. */
export function correctionDraft(id: string, trade: RecordedTrade, settlementOnly = false): TradeDraftInput {
  return { kind: trade.type, fields: {
    currency: trade.currency, assetId: trade.assetId, quantity: trade.quantity,
    ...(trade.fractionalOrder ? { tradeKind: "fractional", orderAmountKrw: trade.fractionalOrder.amountKrw, reportedFxRate: trade.fractionalOrder.reportedFxRate ?? "" } : {}),
    inputMode: settlementOnly ? "total" : trade.settlementStatus === "unconfirmed" ? trade.executionTotal ? "execution_total" : "execution" : trade.settlement ? "total" : "price",
    executionInputMode: trade.executionTotal ? "execution_total" : "execution",
    settlementMode: settlementOnly || trade.settlement ? "total" : "none",
    total: trade.settlement?.amount ?? "", settlementCurrency: trade.settlement?.currency ?? trade.currency,
    price: trade.executionUnitPrice?.amount ?? trade.price ?? "", executionTotal: trade.executionTotal?.amount ?? "",
    memo: trade.memo ?? "", fee: trade.fee?.amount ?? "", tax: trade.tax?.amount ?? "",
    orderPrice: trade.orderUnitPrice?.amount ?? "",
    ...(trade.fee ? { feeCurrency: trade.fee.currency } : {}),
    ...(trade.tax ? { taxCurrency: trade.tax.currency } : {}),
    historyMode: "yes", replaces: id, reason: settlementOnly ? "체결 기록의 정산 정보 보완" : "", notInOpening: "",
    timePrecision: trade.dateEvidence?.precision ?? "exact", tradeDate: trade.dateEvidence?.reportedDate ?? "",
    at: trade.dateEvidence ? "" : new Date(Date.parse(trade.at) - new Date(trade.at).getTimezoneOffset() * 60000).toISOString().slice(0, -1),
  } };
}

type ReviewValue = { ko: string; en: string; before: string; after: string };
const number = (value: string) => Decimal.from(value).toExactString();
const money = (value?: NativeMoney | null) => value ? number(value.amount) + " " + value.currency : "—";
function dateLabel(trade: RecordedTrade) {
  if (trade.dateEvidence) return trade.dateEvidence.reportedDate + " (KST)";
  const date = new Date(trade.at);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0,-1).replace("T"," ");
}

/** Compare exact execution evidence; zero fees and unknown fees are distinct. */
export function tradeCorrectionChanges(before: RecordedTrade, after: RecordedTrade): ReviewValue[] {
  const changes: ReviewValue[] = [];
  const compare = (ko: string, en: string, from: string, to: string) => {
    if (from !== to) changes.push({ ko, en, before: from, after: to });
  };
  const unit = (event: RecordedTrade) => event.executionUnitPrice ?? (event.price ? { amount:event.price, currency:event.currency } : undefined);
  compare("거래 시각", "Trade time", dateLabel(before), dateLabel(after));
  compare("수량", "Quantity", number(before.quantity), number(after.quantity));
  compare("체결 단가", "Execution price", money(unit(before)), money(unit(after)));
  compare("총 체결금액", "Execution total", money(before.executionTotal), money(after.executionTotal));
  compare("정산 기준금액", "Settlement basis", money(before.settlement), money(after.settlement));
  if (before.settlementStatus !== after.settlementStatus) compare("정산 상태", "Settlement status", before.settlementStatus ?? "confirmed", after.settlementStatus ?? "confirmed");
  compare("입력 방식", "Trade entry mode", before.fractionalOrder ? "소수점" : "일반", after.fractionalOrder ? "소수점" : "일반");
  compare("원화 주문금액", "KRW order amount", before.fractionalOrder ? before.fractionalOrder.amountKrw + " KRW" : "—", after.fractionalOrder ? after.fractionalOrder.amountKrw + " KRW" : "—");
  compare("실제 적용환율", "Reported exchange rate", before.fractionalOrder?.reportedFxRate ?? "—", after.fractionalOrder?.reportedFxRate ?? "—");
  compare("주문 참고 단가", "Order price", money(before.orderUnitPrice), money(after.orderUnitPrice));
  compare("수수료", "Fee", money(before.fee), money(after.fee));
  compare("세금", "Tax", money(before.tax), money(after.tax));
  compare("메모", "Memo", before.memo || "—", after.memo || "—");
  return changes;
}

export function newTradeDraft(draft: TradeDraftInput): TradeDraftInput {
  const fields = { ...draft.fields };
  // Old drafts may have retained a target after unchecking history mode.
  if (fields.replaces) for (const key of ["replaces", "reason", "notInOpening", "afterEventId"]) delete fields[key];
  return { kind: draft.kind, fields };
}
