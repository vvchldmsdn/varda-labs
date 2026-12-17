import { SHARE_SCALE } from "./share-quantity.ts";
import { Decimal, isCurrency } from "./money.ts";
import { nativeDateOnlyAt, nativeTradeServiceDate, resolveNativeTrade, type NativeTradeEvidence } from "./native-portfolio-ledger.ts";
import { photoAmountsOverlap, photoEvidenceKeys, reviewedPhotoEvidence, tradePhotoDate, tradePhotoNumber, type TradePhotoCandidate } from "./trade-photo.ts";
import { TRADE_BATCH_LIMIT, tradeCharge, tradeClock, type TradeCsvFields } from "./trade-csv.ts";
import type { NativeMutation, NativeStoredAccount, NativeStoredEntry } from "@/db/queries/native-portfolio-ledger";

export type ImportEntry = {
  id: string;
  operationId: string;
  accountId: string;
  type: string;
  at: string;
  date: string;
  dateOnly?: boolean;
  assetId?: string;
  quantity?: string;
  sequence?: number;
  price?: string;
  executionTotal?: string;
};
export type TradeImportContext = {
  sessionKey: string;
  serverNow: string;
  canWrite: boolean;
  complete: boolean;
  scopeAccountId?: string;
  accounts: NativeStoredAccount[];
  entries: ImportEntry[];
};
export type ReviewedPhotoTrade = TradePhotoCandidate & TradeCsvFields & {
  manual?: boolean;
  source?: "csv" | "manual";
  csvLine?: number;
  key: string;
  operationId: string;
  accountId: string;
  assetId: string;
  verified: boolean;
  afterEventId: string;
  status: "review" | "saved" | "excluded";
};
export const koreaTradeDay = (at: string) => new Date(Date.parse(at) + 9 * 3600000).toISOString().slice(0, 10);
export function photoImportEntries(entries: NativeStoredEntry[]): ImportEntry[] {
  return entries.map((e) => {
    const event = e.data.event;
    const dateOnly = "dateEvidence" in event && event.dateEvidence?.precision === "date_only";
    return {
      id: e.id,
      operationId: e.operationId,
      accountId: e.accountId,
      type: event.type,
      at: event.at,
      sequence: e.data.state.sequence,
      ...(event.type === "buy" || event.type === "sell" ? { price: event.executionUnitPrice?.amount ?? event.price,
        ...(event.executionTotal?.currency === event.currency ? { executionTotal: event.executionTotal.amount } : {}) } : {}),
      date: dateOnly ? event.dateEvidence!.reportedDate : nativeTradeServiceDate(Date.parse(event.at)),
      dateOnly: !!dateOnly,
      ...("assetId" in event ? { assetId: event.assetId } : {}),
      ...("quantity" in event ? { quantity: event.quantity } : {}),
    };
  });
}
type FillDate = { date: string; time?: string };
function exactAt(row: FillDate) {
  const time = row.time && tradeClock(row.time);
  if (!time || !row.date || tradePhotoDate(row.date) !== row.date) return null;
  return new Date(row.date + "T" + time + "+09:00").toISOString();
}
export function importDay(row: FillDate) {
  const at = exactAt(row);
  return at ? nativeTradeServiceDate(Date.parse(at)) : row.date;
}
export function overlappingFills(a: FillDate, b: FillDate) {
  return a.time && b.time ? exactAt(a) === exactAt(b) : importDay(a) === importDay(b);
}
export function overlapsRecord(row: FillDate, entry: ImportEntry) {
  const at = exactAt(row);
  return !at || entry.dateOnly || Date.parse(at) === Date.parse(entry.at);
}
/** Keep unranked rows and explicit predecessors in their reviewed order.
 * An unrelated holding or another account cannot disable exact-time sorting. */
export function orderedFillIndices(rows: (FillDate & {accountId?:string;assetId?:string;afterEventId?:string})[]) {
  const dates = rows.map(importDay);
  const order = [...rows.keys()].sort((a,b)=>dates[a].localeCompare(dates[b]));
  const slots = new Map<string, number[]>();
  const pinned = new Set<string>();
  for (const [slot, index] of order.entries()) {
    const row = rows[index];
    const group = dates[index] + "/" + (row.accountId ?? "");
    if (row.afterEventId) pinned.add(group);
    if (!row.time) continue;
    if (!slots.has(group)) slots.set(group, []);
    slots.get(group)!.push(slot);
  }
  for (const [group, positions] of slots) {
    if (pinned.has(group)) continue;
    const indices = positions.map(i=>order[i]).sort((a,b)=>(exactAt(rows[a]) ?? "").localeCompare(exactAt(rows[b]) ?? ""));
    positions.forEach((slot,i)=>{ order[slot] = indices[i]; });
  }
  return order;
}
/** Match the ledger's date-only service day [07:00 KST, next 07:00), including overnight fills. */
export function photoOrderingEntries(row: ReviewedPhotoTrade, entries: ImportEntry[]) {
  if (!row.date || tradePhotoDate(row.date) !== row.date) return [];
  const day = importDay(row);
  const midpoint = Date.parse(nativeDateOnlyAt(day));
  return entries.filter(
    (e) =>
      e.accountId === row.accountId &&
      e.operationId !== row.operationId &&
      (e.dateOnly ? e.date === day : Date.parse(e.at) >= midpoint - 12 * 3600000 && Date.parse(e.at) < midpoint + 12 * 3600000),
  );
}
export function samePhotoTrade(
  a: Pick<ReviewedPhotoTrade, "accountId" | "assetId" | "side" | "date" | "time" | "quantity">,
  b: Pick<ReviewedPhotoTrade, "accountId" | "assetId" | "side" | "date" | "time" | "quantity">,
) {
  try {
    return (
      !!a.assetId &&
      a.accountId === b.accountId &&
      a.assetId === b.assetId &&
      a.side === b.side &&
      overlappingFills(a, b) &&
      Decimal.from(a.quantity.replaceAll(",", "")).compare(b.quantity.replaceAll(",", "")) === 0
    );
  } catch {
    return false;
  }
}

function validCharges(row: TradeCsvFields, canonical = false) {
  if (!row.fee && !row.tax) return !row.chargeCurrency && (!canonical ||
    (row.fee === undefined && row.tax === undefined && row.chargeCurrency === undefined));
  const currency = row.chargeCurrency;
  if (!isCurrency(currency)) return false;
  return [row.fee, row.tax].every((value) => {
    if (value === undefined || (!canonical && value === "")) return true;
    if (typeof value !== "string") return false;
    const normalized = tradeCharge(value, currency);
    return normalized !== null && (!canonical || value === normalized);
  });
}

function normalizedCharges(row: TradeCsvFields): TradeCsvFields {
  const chargeCurrency = row.chargeCurrency;
  if (!isCurrency(chargeCurrency)) return {};
  return {
    chargeCurrency,
    ...(row.fee ? { fee: tradeCharge(row.fee, chargeCurrency)! } : {}),
    ...(row.tax ? { tax: tradeCharge(row.tax, chargeCurrency)! } : {}),
  };
}

function photoExecution(row: ReviewedPhotoTrade) {
  if (!isCurrency(row.currency)) throw new Error("currency_mismatch");
  const { chargeCurrency, fee, tax } = normalizedCharges(row);
  const { reportedFxRate, ...evidence } = reviewedPhotoEvidence(row);
  const gross = row.gross && tradePhotoNumber(row.gross);
  if (row.gross && !gross) throw new Error("invalid_execution_evidence");
  const fx = reportedFxRate ? { reportedFxRate } : {};
  const event = {
    type: row.side, assetId: row.assetId, currency: row.currency,
    quantity: tradePhotoNumber(row.quantity, SHARE_SCALE)!,
    price: tradePhotoNumber(row.price)!,
    ...(gross ? { executionTotal: { amount: gross, currency: row.currency } } : {}),
    settlementStatus: "unconfirmed" as const,
    ...evidence,
    ...(row.fractional ? { fractionalOrder: { amountKrw: tradePhotoNumber(row.orderKrw!, 0)!, ...fx } } : fx),
    ...(fee && chargeCurrency ? { fee: { amount: fee, currency: chargeCurrency } } : {}),
    ...(tax && chargeCurrency ? { tax: { amount: tax, currency: chargeCurrency } } : {}),
  };
  resolveNativeTrade(event);
  return event;
}

export function importIssue(row: ReviewedPhotoTrade, context: TradeImportContext, queue: ReviewedPhotoTrade[] = []): string | null {
  if (context.scopeAccountId && context.scopeAccountId !== row.accountId) return "history_not_loaded";
  if (!context.complete) return "incomplete_history";
  if (!context.canWrite) return "write_unavailable";
  const account = context.accounts.find((a) => a.id === row.accountId && a.active !== false);
  if (!account?.state) return "opening_required";
  const asset = account.assets.find((a) => a.id === row.assetId);
  if (!asset || !isCurrency(asset.currency)) return "instrument_required";
  if (row.currency !== asset.currency) return "currency_mismatch";
  if (!/^[\d,.]+$/.test(row.quantity) || !tradePhotoNumber(row.quantity, SHARE_SCALE)) return "invalid_quantity";
  if (!/^[\d,.]+$/.test(row.price) || !tradePhotoNumber(row.price)) return "invalid_amount";
  if (row.fractional && (row.currency !== "USD" || !/^[\d,]+$/.test(row.orderKrw ?? "") || !tradePhotoNumber(row.orderKrw ?? "", 0)))
    return "invalid_fractional_order";
  if (!validCharges(row)) return "invalid_charges";
  try { photoExecution(row); }
  catch (error) { return error instanceof Error && error.message === "execution_evidence_conflict" ? error.message : "invalid_execution_evidence"; }
  const at = exactAt(row);
  if (row.time && !at) return "invalid_time";
  const day = importDay(row);
  if (
    !row.date ||
    tradePhotoDate(row.date) !== row.date ||
    !Number.isFinite(Date.parse(context.serverNow)) ||
    (at ? Date.parse(at) > Date.parse(context.serverNow) : row.date > nativeTradeServiceDate(Date.parse(context.serverNow)))
  )
    return "invalid_date";
  const opening = Date.parse(account.state.startedAt);
  if (at ? Date.parse(at) <= opening : row.date <= nativeTradeServiceDate(opening)) return "included_in_opening";
  if (
    context.entries.some(
      (e) =>
        e.operationId !== row.operationId &&
        e.accountId === row.accountId &&
        e.assetId === row.assetId &&
        e.type === row.side &&
        e.date === day && overlapsRecord(row, e) &&
        e.quantity &&
        Decimal.from(e.quantity).compare(tradePhotoNumber(row.quantity, SHARE_SCALE)!) === 0 &&
        ((!e.price && !e.executionTotal) || photoAmountsOverlap(row, { ...e, quantity: e.quantity })),
    )
  )
    return "duplicate_record";
  if (
    queue.some(
      (other) =>
        other.key !== row.key &&
        other.status === "review" &&
        samePhotoTrade(row, other) &&
        photoAmountsOverlap(row, other),
    )
  )
    return "duplicate_photo";
  if (!row.verified) return "review_required";
  const sameDay = photoOrderingEntries(row, context.entries);
  const earlier = queue
    .slice(
      0,
      queue.findIndex((other) => other.key === row.key),
    )
    .some(
      (other) =>
        other.status !== "excluded" &&
        other.accountId === row.accountId &&
        overlappingFills(row, other) &&
        other.assetId === row.assetId &&
        other.side !== row.side,
    );
  if (
    (sameDay.some((e) => overlapsRecord(row, e) && e.assetId === row.assetId && [row.side === "buy" ? "sell" : "buy", "split", "cost_basis"].includes(e.type)) ||
      earlier) &&
    !row.afterEventId
  )
    return "ordering_required";
  const currentIndex = queue.findIndex((other) => other.key === row.key);
  if (
    row.afterEventId &&
    currentIndex > 0 &&
    queue
      .slice(0, currentIndex)
      .some(
        (other) =>
          other.status === "review" && other.accountId === row.accountId && importDay(other) === day && other.afterEventId === row.afterEventId,
      )
  )
    return "duplicate_order_slot";
  if (row.afterEventId === "first") {
    // The immediate predecessor may itself be an earlier date in this
    // import. Resolve the date boundary only against the current replay.
    if (!context.entries.some((e) => e.accountId === row.accountId && e.date < day)) return "ordering_required";
  } else if (row.afterEventId.startsWith("queue:")) {
    const priorIndex = queue.findIndex((other) => `queue:${other.key}` === row.afterEventId);
    const ownIndex = queue.findIndex((other) => other.key === row.key);
    const prior = queue[priorIndex];
    if (!prior || priorIndex >= ownIndex || prior.status === "excluded" || prior.accountId !== row.accountId || importDay(prior) !== day)
      return "ordering_required";
  } else if (row.afterEventId && !context.entries.some((e) => e.id === row.afterEventId && e.accountId === row.accountId))
    return "ordering_required";
  return null;
}
export function preparePhotoTrade(row: ReviewedPhotoTrade, context: TradeImportContext, queue: ReviewedPhotoTrade[]): NativeMutation {
  const issue = importIssue(row, context, queue);
  if (issue) throw new Error(issue);
  const account = context.accounts.find((a) => a.id === row.accountId)!;
  let afterEventId = row.afterEventId;
  if (afterEventId === "first") {
    afterEventId =
      context.entries
        .filter((e) => e.accountId === row.accountId && e.date < importDay(row))
        .toSorted((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0))
        .at(-1)?.id ?? "";
    if (!afterEventId) throw new Error("ordering_required");
  }
  if (afterEventId.startsWith("queue:")) {
    const prior = queue.find((other) => `queue:${other.key}` === afterEventId)!;
    afterEventId = context.entries.find((e) => e.operationId === prior.operationId)?.id ?? "";
    if (!afterEventId) throw new Error("ordering_required");
  }
  const at = exactAt(row);
  const event = {
    ...photoExecution(row),
    at: at ?? nativeDateOnlyAt(row.date),
    ...(!at ? { dateEvidence: {
      precision: "date_only" as const,
      reportedDate: row.date,
      timeZone: "Asia/Seoul" as const,
      policy: "service_day_midpoint" as const,
    } } : {}),
  };
  return {
    operationId: row.operationId,
    accountId: account.id,
    expectedSequence: account.state!.sequence,
    event,
    history: { reason: "체결 내역 확인 후 일괄 등록", notInOpening: true, ...(afterEventId ? { afterEventId } : {}) },
  };
}

export class PhotoSaveError extends Error {
  readonly definite: boolean;
  readonly index?: number;
  constructor(code: string, definite = false, index?: number) {
    super(code);
    this.definite = definite;
    this.index = index;
  }
  static fromResponse(status: number, code?: string, index?: number) {
    const reason = code ?? (status === 403 ? "write_unavailable" : "unavailable");
    return new PhotoSaveError(
      reason,
      [400, 403, 409, 413, 422].includes(status) && !["account_changed", "account_unavailable"].includes(reason),
      index,
    );
  }
}
/** Only reviewed, normalized fields enter the request. No OCR, filenames, or account owner. */
export type PhotoCommand = Pick<
  ReviewedPhotoTrade,
  "operationId" | "accountId" | "assetId" | "side" | "date" | "price" | "quantity" | "currency" | "afterEventId" | "source"
> & TradeCsvFields & NativeTradeEvidence & {
  verified: true;
  expectedSequence: number;
  orderKrw?: string;
  gross?: string;
};
export function photoCommands(rows: ReviewedPhotoTrade[], context: (id: string) => TradeImportContext) {
  const selected = rows.filter((row) => row.status === "review");
  if (!selected.length || selected.length > TRADE_BATCH_LIMIT) throw new Error("invalid_request");
  return selected.map((row): PhotoCommand => {
    const current = context(row.accountId);
    const issue = importIssue(row, current, rows);
    if (issue) throw new Error(issue);
    const afterEventId = row.afterEventId.startsWith("queue:")
      ? selected.find((r) => "queue:" + r.key === row.afterEventId)!.operationId
      : row.afterEventId;
    return {
      accountId: row.accountId,
      assetId: row.assetId,
      operationId: row.operationId,
      verified: true,
      expectedSequence: current.accounts.find((a) => a.id === row.accountId)!.state!.sequence,
      date: row.date,
      side: row.side,
      currency: row.currency,
      afterEventId,
      quantity: tradePhotoNumber(row.quantity, SHARE_SCALE)!,
      price: tradePhotoNumber(row.price)!,
      ...(row.gross ? { gross: tradePhotoNumber(row.gross)! } : {}),
      ...(row.source ? { source: row.source } : row.manual ? { source: "manual" as const } : {}),
      ...(row.time ? { time: tradeClock(row.time)! } : {}),
      ...normalizedCharges(row),
      ...reviewedPhotoEvidence(row),
      ...(row.fractional ? { orderKrw: tradePhotoNumber(row.orderKrw!, 0)! } : {}),
    };
  });
}
export function validPhotoCommands(values: unknown): values is PhotoCommand[] {
  const id = (s: unknown) => typeof s === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(s);
  const decimal = (s: unknown, scale: number) => typeof s === "string" && tradePhotoNumber(s, scale) === s;
  return (
    Array.isArray(values) &&
    values.length > 0 &&
    values.length <= TRADE_BATCH_LIMIT &&
    values.every(
      (row) =>
        row &&
        typeof row === "object" &&
        !Array.isArray(row) &&
        Object.keys(row).every((k) =>
          [
            "accountId",
            "assetId",
            "operationId",
            "verified",
            "expectedSequence",
            "date",
            "side",
            "currency",
            "afterEventId",
            "quantity",
            "price",
            "gross",
            "orderKrw",
            ...photoEvidenceKeys,
            "source",
            "time",
            "fee",
            "tax",
            "chargeCurrency",
          ].includes(k),
        ) &&
        [row.accountId, row.assetId, row.operationId].every(id) &&
        row.verified === true &&
        Number.isSafeInteger(row.expectedSequence) &&
        row.expectedSequence >= 0 &&
        typeof row.date === "string" &&
        !!row.date &&
        tradePhotoDate(row.date) === row.date &&
        ["buy", "sell"].includes(row.side) &&
        isCurrency(row.currency) &&
        (row.afterEventId === "" || row.afterEventId === "first" || id(row.afterEventId)) &&
        decimal(row.quantity, SHARE_SCALE) &&
        decimal(row.price, 12) &&
        (row.gross === undefined || decimal(row.gross, 12)) &&
        photoEvidenceKeys.every(key => row[key] === undefined || decimal(row[key], key === "netSettlementKrw" ? 0 : 12)) &&
        (row.reportedFxRate === undefined || row.currency === "USD") &&
        (row.source === "csv"
          ? ((row.time === undefined || (typeof row.time === "string" && tradeClock(row.time) === row.time)) && validCharges(row, true))
          : ((row.source === undefined || row.source === "manual") && row.time === undefined && validCharges(row, true))) &&
        (row.orderKrw === undefined || (row.currency === "USD" && decimal(row.orderKrw, 0))),
    ) &&
    new Set(values.map((row) => row.operationId)).size === values.length
  );
}

export type PhotoSavePort = {
  pending(): PhotoCommand[] | null;
  remember(commands: PhotoCommand[]): void;
  forget(): void;
  lookup(commands: PhotoCommand[]): Promise<"existing" | "unconfirmed">;
  post(commands: PhotoCommand[]): Promise<void>;
};
/** One immutable request per reviewed batch. Unknown outcomes are checked
 * against every original operation before any retransmission. */
export async function savePhotoTrades(commands: PhotoCommand[], port: PhotoSavePort) {
  if (!validPhotoCommands(commands)) throw new Error("invalid_request");
  const retained = port.pending();
  if (retained && JSON.stringify(retained) !== JSON.stringify(commands)) throw new Error("recovery_pending");
  if (retained) {
    // A rejected status query cannot disprove an earlier commit.
    const outcome = await port.lookup(retained);
    if (outcome === "existing") {
      port.forget();
      return;
    }
    if (outcome !== "unconfirmed") throw new Error("unavailable");
  } else port.remember(commands);
  try {
    await port.post(commands);
  } catch (error) {
    if (error instanceof PhotoSaveError && error.definite) port.forget();
    throw error;
  }
  port.forget();
}

export function photoImportMessage(code: string, t: (ko: string, en: string) => string = (ko) => ko): string {
  const english: Record<string, string> = {
    invalid_execution_evidence: "Check the KRW gross, actual FX and net cash amounts.",
    execution_evidence_conflict: "The gross amount, FX or net amount conflicts with the execution. Verify the original statement.",
    invalid_quantity: "Check the filled quantity. Use up to eight decimal places.",
    invalid_charges: "Check the charge currency, fee and tax. Use whole KRW or up to two decimals for USD.",
    invalid_time: "Use a valid fill time in Korea time or leave the time blank if unknown.",
    invalid_amount: "Enter the actual positive execution price.",
    invalid_fractional_order: "For fractional trades, check the KRW order budget and USD execution price.",
    insufficient_quantity: "Insufficient historical holdings. Check the date and order of these fills.",
    history_not_loaded: "Check this account's history.",
    incomplete_history: "Complete account history is required for duplicate detection. Check the account and retry.",
    write_unavailable: "Recording is currently unavailable.",
    opening_required: "Select an account with an opening balance.",
    instrument_required: "Select a security registered in this account. Use manual entry for new securities.",
    currency_mismatch: "The price currency must match the selected listing.",
    invalid_date: "Check the actual execution date.",
    included_in_opening: "This fill is on or before the opening date. Check for overlap.",
    duplicate_record: "A matching fill is already recorded. Compare it in manual entry before adding a distinct trade.",
    duplicate_photo: "Duplicate fill in this list. Check the source and exclude the duplicate.",
    review_required: "Verify the execution details and opening balance.",
    ordering_required: "Select the immediately preceding transaction.",
    duplicate_order_slot: "Another trade already has this position. Choose the immediately preceding trade.",
    recovery_pending: "Check the outstanding trade before continuing.",
    operation_cancelled: "This save was cancelled. Check your records.",
    conflict: "The account changed. Refresh the history before trying again.",
    account_changed: "Your login or account changed. Reload to continue.",
    historical_replay_invalid: "Check later holdings, dates and same-day order.",
    historical_order_required: "Check the same-day order.",
    historical_order_invalid: "The predecessor conflicts with the existing transaction order.",
    historical_scope_too_large: "Too much history to replay. Split the batch and retry.",
    recovery_storage_unavailable: "Browser storage unavailable. Check storage permissions.",
  };
  const korean =
    (
      {
        invalid_execution_evidence: "원화 체결대금·적용환율·순정산액을 확인해 주세요.",
        execution_evidence_conflict: "수량·단가·체결 총액·환율·순정산액이 맞지 않아요. 원본을 확인해 주세요.",
        invalid_quantity: "체결 수량을 확인해 주세요. 소수점 8자리까지 지원합니다.",
        invalid_time: "실제 체결 시각을 한국 시간으로 입력해 주세요. 모르면 비워 두세요.",
        invalid_charges: "비용 통화와 수수료·세금을 확인해 주세요. 원화는 정수, 달러는 소수점 두 자리까지 입력해 주세요.",
        invalid_fractional_order: "소수점 거래는 원화 주문금액과 달러 체결단가를 확인해 주세요.",
        insufficient_quantity: "이 거래를 반영하면 보유 수량이 부족해요. 거래 날짜와 순서를 확인해 주세요.",
        recovery_storage_unavailable: "저장 요청을 안전하게 보관하지 못했어요. 브라우저 저장 권한을 확인해 주세요.",
        history_not_loaded: "선택한 계좌의 이력을 확인해 주세요.",
        incomplete_history:
          "이 계좌의 전체 이력을 확인할 수 없어요. 중복 검사를 마쳐야 저장할 수 있어요. 계좌 이력을 다시 확인해 주세요.",
        write_unavailable: "현재 이 계좌의 거래 저장을 사용할 수 없어요.",
        opening_required: "시작 잔고를 확인한 계좌를 선택해 주세요.",
        instrument_required: "이 계좌에 등록된 종목을 선택해 주세요. 새 종목은 직접 거래 입력에서 등록할 수 있어요.",
        currency_mismatch: "체결 단가의 통화와 선택한 종목의 통화가 달라요. 원본과 대조해 주세요.",
        invalid_amount: "체결 수량과 단가를 확인해 주세요. 수량은 소수점 8자리까지 입력합니다.",
        invalid_date: "실제 체결일을 확인해 주세요. 주문일이나 결제일은 체결일과 다를 수 있어요.",
        included_in_opening: "시작 잔고 이후의 체결만 추가할 수 있어요. 같은 날 거래라면 실제 체결 시각도 확인해 주세요.",
        duplicate_record: "같은 계좌·종목·날짜·수량의 거래가 이미 있어요. 중복이 아닌 별도 체결이라면 직접 입력에서 기록을 대조해 주세요.",
        duplicate_photo: "목록에 같은 거래가 있어요. 원본을 확인하고 중복된 거래를 제외해 주세요.",
        review_required: "원본과 종목·체결일·수량·단가를 대조한 뒤 확인해 주세요.",
        ordering_required: "같은 날 거래 순서를 지정해 주세요. 순서를 알 수 없다면 정확한 체결 시각을 확인해 주세요.",
        duplicate_order_slot: "같은 순서를 선택한 거래가 있어요. 이 거래 바로 앞에 체결된 내역을 다시 선택해 주세요.",
        recovery_pending: "저장 여부를 확인 중인 거래가 있어요. 직접 거래 입력 화면에서 먼저 확인해 주세요.",
        operation_cancelled: "종료된 저장 요청입니다. 원본과 저장된 기록을 대조해 주세요.",
        conflict: "다른 창에서 계좌 정보가 바뀌었어요. 다시 확인한 후 저장해 주세요.",
        account_changed: "로그인 또는 계좌 상태가 바뀌었어요. 새로고침 후 다시 확인해 주세요.",
        historical_replay_invalid: "이후 기록과 수량이 맞지 않아요. 체결일과 같은 날 거래 순서를 확인해 주세요.",
        historical_order_required: "같은 날 거래 순서를 확인해 주세요.",
        historical_order_invalid: "선택한 거래 순서가 기존 기록과 맞지 않아요.",
        historical_scope_too_large: "한 번에 다시 계산할 수 있는 이력 범위를 넘었어요. 목록을 나눠 등록해 주세요. 기존 기록은 유지됩니다.",
        event_precedes_recorded_snapshot: "과거 평가 이후 거래를 재계산하지 못했어요. 직접 거래 입력에서 확인해 주세요.",
      } as Record<string, string>
    )[code] ?? "저장을 완료하지 못했어요. 검토 내용은 유지했어요. 저장 여부를 확인하고 다시 시도해 주세요.";
  return t(korean, english[code] ?? "Could not complete this save. Your review is preserved. Check the outcome and retry.");
}
