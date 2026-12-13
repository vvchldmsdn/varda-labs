"use client";
import { TradeSnapshotStatus } from "@/components/trade-snapshot-status";
import type { TradeReplayIssue } from "@/lib/native-ledger-replay";
import { nativeRecordNumber } from "@/lib/native-ledger-records";
import { instrumentLabel } from "@/lib/instrument-display";
import { Button as CairnButton, Checkbox as CairnCheckbox, Field as CairnField, Fieldset as CairnFieldset, Form as CairnForm, Input as CairnInput, PageTitle as CairnPageTitle, Select as CairnSelect, FormActions as CairnFormActions, FormSection as CairnFormSection, Status as CairnStatus } from "@/components/cairn-ui";


import Link from "next/link";
import { OnboardingInstrumentSearch as InstrumentSearch } from "./onboarding-instrument-search";
import { hasUnsettledTrades, nativeDateOnlyAt, nativeTradeServiceDate, nativeTradeTimeAllowed, resolveNativeTrade, type NativeDateEvidence, type NativeTradeInput } from "../../../lib/native-portfolio-ledger";
import { NativeLedgerTimestamp } from "./native-ledger-timestamp";
import { NativeTradeFields } from "./native-trade-fields";
import { tradeCashAmount, tradeInputFromFields } from "./native-trade-input";
import { fieldsAfterLedgerSave, resolveTradeRecordSelection, tradePhotoImportHref } from "../../../lib/trade-record-intent";
import { useEffect, useRef, useState, type FormEvent, type RefObject } from "react";

import { MoneyInput } from "./money-input";
import { useI18n } from "./native-locale";
import { Decimal, formatMoney, isCurrency, moneyMinor, type Currency } from "../../../lib/money";
import type { NativeMutation, NativeStoredAccount } from "../../../db/queries/native-portfolio-ledger";
import styles from "./native-ledger-view.module.css";
import { rememberTrade, pendingTrade, forgetTrade } from "../../../lib/trade-operation-recovery";
import { observeNativeLedgerClock, nativeLedgerNow, nativeLedgerLocalTime, type NativeLedgerClock } from "../../../lib/native-ledger-clock";

import { readTradeEntry, saveTradeEntry, clearTradeEntry, tradeEntryKey, tradeEntryStorage } from "@/lib/trade-entry-draft";
import { TradeEditSheet, type TradeEditSheetHandle } from "./trade-edit-sheet";
import { correctionDraft, newTradeDraft, tradeCorrectionChanges, type RecordedTrade, type TradeDraftInput } from "@/lib/trade-correction-draft";
import { accountContextHref } from "@/lib/portfolio-navigation-context";
import { NativeLedgerRecords } from "@/components/native-ledger-records";
import { editLedgerDraft, freshLedgerKindDraft, applyTradePhotoFields, selectNewInstrument } from "@/lib/ledger-form-draft";
import { existingPhotoFillTrades } from "@/lib/trade-photo-ledger";
import { TradePhotoFill } from "@/components/trade-import/trade-photo-fill";
import entryMotion from "@/components/onboarding/entry-motion.module.css";

type EventKind = NonNullable<NativeMutation["event"]>["type"];
type Account = NativeStoredAccount & { active?: boolean; assets: (NativeStoredAccount["assets"][number] & { name?: string; ticker?: string })[] };
type SelectionHint = { accountId?: string; assetId?: string; action?: string };
type LedgerData = { serverNow: string; sessionKey: string; accounts: Account[]; canWrite: boolean; ordering?: {id:string;accountId:string;type:string;at:string}[]; trades?: { id:string; accountId:string; event: NonNullable<NativeMutation["event"]> }[] };
type CostField = { amount: string; currency: Currency; at: string };
type Fields = Record<string, string>;
type PendingOperation = {sessionKey:string;mutation:NativeMutation};
const EVENTS: [EventKind, string, string][] = [["deposit", "입금", "Deposit"], ["withdraw", "출금", "Withdraw"], ["buy", "매수", "Buy"], ["sell", "매도", "Sell"], ["dividend", "배당금", "Dividend"], ["fee", "수수료·세금", "Fee / tax"], ["exchange", "환전", "Exchange"], ["transfer", "내 계좌 간 이동", "Between my accounts"], ["split", "주식 분할·병합", "Stock split"], ["cost_basis", "매입원가 보완", "Add acquisition cost"]];

function timestamp(value: string, nowMs: number) { const at = new Date(value); if (!value || !Number.isFinite(at.getTime()) || !Number.isFinite(nowMs) || at.getTime() > nowMs) throw new Error("invalid_time"); return at.toISOString(); }
function exact(value: string, currency?: Currency, positive = true) { if (!/^\d+(?:\.\d+)?$/.test(value)) throw new Error("invalid_amount"); const amount = Decimal.from(value); if (amount.compare(0) < 0 || (positive && amount.compare(0) === 0)) throw new Error("invalid_amount"); if (currency) moneyMinor(value, currency); return amount.toExactString(); }
function currency(value: string): Currency { if (!isCurrency(value)) throw new Error("invalid_currency"); return value; }

/** UI request builder only. The authenticated writer revalidates all ownership,
 * settlement precision, quantities and original dated costs independently. */
export function buildNativeLedgerMutation({ account, kind, fields, lots, operationId, newAssetId, confirmed, nowMs = Date.now() }: {
  account: Account; kind: EventKind; fields: Fields; lots: CostField[]; operationId: string; newAssetId: string; confirmed: boolean; nowMs?: number;
}): NativeMutation {
  const dateEvidence: NativeDateEvidence | undefined = account.state && (kind === "buy" || kind === "sell") && fields.timePrecision === "date_only"
    ? { precision: "date_only", reportedDate: fields.tradeDate, timeZone: "Asia/Seoul", policy: "service_day_midpoint" } : undefined;
  const base = { operationId, accountId: account.id, expectedSequence: account.state?.sequence ?? null };
  if (fields.void === "yes") {
    if (!account.state || !fields.replaces || !fields.reason?.trim()) throw new Error("correction_reason_required");
    return { ...base, history: { void:true, replaces:fields.replaces, reason:fields.reason.trim(), notInOpening:true } };
  }
  const at = dateEvidence ? nativeDateOnlyAt(dateEvidence.reportedDate) : timestamp(fields.at, nowMs);
  if (!nativeTradeTimeAllowed(at, dateEvidence, nowMs)) throw new Error("invalid_time");
  if (!account.state) {
    if (!confirmed) throw new Error("opening_confirmation_required");
    return { ...base, opening: { at, cash: { KRW: exact(fields.cashKrw ?? "", "KRW", false), USD: exact(fields.cashUsd ?? "", "USD", false) }, positions: account.assets.filter(row => !row.archived).map(row => ({ assetId: row.id, currency: currency(row.currency), quantity: exact(row.quantity, undefined, false), costLots: null })) } };
  }
  if (fields.replaces && !fields.historyMode) throw new Error("invalid_input");
  const asset = account.assets.find(row => row.id === fields.assetId);
  const position = account.state.positions.find(row => row.assetId === fields.assetId);
  if (["split", "cost_basis"].includes(kind) && !position) throw new Error("holding_required");
  if (kind === "deposit" || kind === "withdraw" || kind === "dividend" || kind === "fee") {
    const unit = currency(fields.currency);
    if ((kind === "dividend" || kind === "fee") && fields.assetId && !position) throw new Error("holding_required");
    return { ...base, event: { type: kind, at, currency: unit, amount: exact(fields.amount, unit), ...((kind === "dividend" || kind === "fee") && position ? { assetId: position.assetId } : {}) } };
  }
  if (kind === "buy" || kind === "sell") {
    const isNew = kind === "buy" && fields.assetId === "new";
    if (!isNew && !asset) throw new Error("holding_required");
    const unit = currency(isNew ? fields.currency : asset!.currency);
    const event = { ...tradeInputFromFields(kind, fields, unit, isNew ? newAssetId : asset!.id), at, ...(dateEvidence ? { dateEvidence } : {}) };
    resolveNativeTrade(event);
    if (fields.historyMode && fields.notInOpening !== "yes") throw new Error("opening_confirmation_required");
    const history = fields.historyMode || fields.afterEventId ? {
      reason: fields.reason?.trim() || "Confirmed execution order", notInOpening:true as const,
      ...(fields.replaces ? {replaces:fields.replaces} : {}), ...(fields.afterEventId ? {afterEventId:fields.afterEventId} : {}),
    } : undefined;
    if (!isNew) return { ...base, event, ...(history ? {history} : {}) };
    if (fields.replaces) throw new Error("historical_identity_mismatch");
    const name = fields.name?.trim(), ticker = fields.ticker?.trim().toUpperCase();
    if (!name || name.length > 100 || !/^[A-Z0-9.\-]{1,20}$/.test(ticker ?? "")) throw new Error("instrument_required");
    return { ...base, event, ...(history ? {history} : {}), newAsset: { id: newAssetId, name, ticker, market: unit === "USD" ? "us" : "korea", currency: unit, assetType: fields.assetType === "stock" ? "stock" : "etf" } };
  }
  if (kind === "exchange") {
    const debitCurrency = currency(fields.currency), creditCurrency = debitCurrency === "USD" ? "KRW" : "USD";
    return { ...base, event: { type: kind, at, debit: { amount: exact(fields.amount, debitCurrency), currency: debitCurrency }, credit: { amount: exact(fields.credit, creditCurrency), currency: creditCurrency }, ...(fields.fee ? { fee: { amount: exact(fields.fee, debitCurrency, false), currency: debitCurrency } } : {}) } };
  }
  if (kind === "transfer") {
    if (!fields.peerAccountId || fields.peerAccountId === account.id) throw new Error("peer_account_required");
    const unit = currency(fields.currency);
    return { ...base, event: { type: kind, at, amount: exact(fields.amount, unit), currency: unit, direction: "out", peerAccountId: fields.peerAccountId, transferId: operationId } };
  }
  if (kind === "split") return { ...base, event: { type: kind, at, assetId: position!.assetId, ratio: { n: exact(fields.ratioN), d: exact(fields.ratioD) } } };
  if (kind === "cost_basis") {
    if (!lots.length || position!.costLots !== null) throw new Error("cost_basis_already_known");
    return { ...base, event: { type: kind, at, assetId: position!.assetId, costLots: lots.map(lot => ({ amount: exact(lot.amount, lot.currency, false), currency: lot.currency, at: timestamp(lot.at, nowMs), source: "user_native_ledger", remaining: { n: "1", d: "1" } })) } };
  }
  throw new Error("invalid_input");
}

export function resolveNativeLedgerSelection(accounts: Account[], hint: SelectionHint) {
  return resolveTradeRecordSelection(accounts, hint);
}

export type NativeLedgerViewProps = { entrySheet?: RefObject<TradeEditSheetHandle | null>; reportingCurrency?: Currency; embedded?: boolean; scopedAccountId?: string; onSwitchAccount?: (accountId: string) => void; homeHref?: string; signInHref?: string; accountsHref?: string; initialSelection?: SelectionHint; compact?: boolean; newInstrument?: boolean; onSaved?: () => void; onBusyChange?: (busy: boolean) => void; onPendingChange?: (pending: boolean) => void };
type LedgerSurface = Pick<ReturnType<typeof useI18n>, "locale" | "t"> & {
  navigation?: (accountId?: string) => React.ReactNode;
  TradeFields?: typeof NativeTradeFields;
  Timestamp?: typeof NativeLedgerTimestamp;
  Search?: typeof import("@/components/onboarding/instrument-search").InstrumentSearch;
};
export function NativeLedgerView(props: NativeLedgerViewProps) {
  return useNativeLedgerForm(props, useI18n());
}

/** Both entry points own the same draft, conflict, retry and review state.
 * The surrounding application supplies navigation and localized controls. */
export function useNativeLedgerForm({ initialSelection = {}, reportingCurrency = "KRW", compact = false, embedded = false, scopedAccountId, onSwitchAccount, homeHref, signInHref, accountsHref, newInstrument = false, onSaved, onBusyChange, onPendingChange, entrySheet }: NativeLedgerViewProps, surface: LedgerSurface) {
  const { t, locale, navigation, TradeFields = NativeTradeFields, Timestamp = NativeLedgerTimestamp, Search = InstrumentSearch } = surface;
  const [data, setData] = useState<LedgerData | null>(null), [accountId, setAccountId] = useState("");
  const [kind, setKind] = useState<EventKind>("deposit"), [fields, setFields] = useState<Fields>({ currency: "USD", assetType: "etf" });
  const costLotsRef = useRef<HTMLDivElement>(null), entryForm = useRef<HTMLFormElement>(null);
  const [lots, setLots] = useState<CostField[]>([{ amount: "", currency: "USD", at: "" }]);
  const [savedOpening, setSavedOpening] = useState(false);
  const [confirmed, setConfirmed] = useState(false), [busy, setBusy] = useState(false), [loading, setLoading] = useState(true);
  const [error, setError] = useState(""), [success, setSuccess] = useState(false), [conflict, setConflict] = useState(false);
  const [requiredErrors, setRequiredErrors] = useState<string[]>([]);
  const [signedOut, setSignedOut] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [draftWarning, setDraftWarning] = useState(false);
  const [pendingPreview,setPendingPreview]=useState<NativeMutation["event"]|null>(null);
  const [checking, setChecking] = useState(false), [expiredOperation, setExpiredOperation] = useState("");
  const session = useRef<string | null>(null), pending = useRef<PendingOperation | null>(null), lock = useRef(false);
  const clock = useRef<NativeLedgerClock | null>(null);
  const [entryEdited, setEntryEdited] = useState(false);
  const [photoOpen, setPhotoOpen] = useState(false);
  const [recordLookupBusy, setRecordLookupBusy] = useState(false);
  const [original, setOriginal] = useState<{ sessionKey: string; accountId: string; id: string; event: RecordedTrade } | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [entryReview, setEntryReview] = useState<NativeTradeInput | null>(null);
  const fieldFocus = useRef<HTMLElement | null>(null);
  const inputScroll = useRef(0);
  const originalLookup = useRef<AbortController | null>(null);
  const [editTrigger, setEditTrigger] = useState<HTMLElement | null>(null);
  const nonTradeDraft = useRef<{kind: EventKind; fields: Fields; accountId: string; edited: boolean; lots: CostField[]; confirmed: boolean} | null>(null);
  const editSheet = useRef<TradeEditSheetHandle>(null);
  const [scopedIssue,setIssue] = useState<{sessionKey:string; accountId:string; issue:TradeReplayIssue} | null>(null);
  const [latestChanges,setLatestChanges] = useState<ReturnType<typeof tradeCorrectionChanges> | "voided" | null>(null);
  const kindDrafts = useRef<Partial<Record<EventKind, { accountId: string; fields: Fields }>>>({});
  const suspendedEntry = useRef<(TradeDraftInput & { accountId: string }) | null>(null);
  function setPendingOperation(operation:PendingOperation|null){pending.current=operation;setPendingPreview(operation?.mutation.event??null);}
  const entryKey = data ? tradeEntryKey(data.sessionKey, initialSelection) : null;
  const localNow = () => nativeLedgerLocalTime(nativeLedgerNow(clock.current));
  const activeAccounts = data?.accounts.filter(row => row.active !== false) ?? [];
  const account = activeAccounts.find(row => row.id === accountId) ?? (fields.replaces ? undefined : activeAccounts[0]);
  const issue = scopedIssue && scopedIssue.sessionKey === data?.sessionKey && scopedIssue.accountId === account?.id ? scopedIssue.issue : null;
  const chartDate = () => nativeTradeServiceDate(nativeLedgerNow(clock.current));
  const v40Entry = !!entrySheet || embedded;
  const tradeKind = kind === "buy" || kind === "sell";
  const fractional = tradeKind && fields.tradeKind === "fractional";
  const dateOnlyTrade = !!account?.state && (kind === "buy" || kind === "sell") && fields.timePrecision === "date_only";
  const asset = account?.assets.find(row => row.id === fields.assetId);
  const cashUnconfirmed = hasUnsettledTrades(account?.state);
  const unit = isCurrency(asset?.currency) && fields.assetId !== "new" ? asset.currency : isCurrency(fields.currency) ? fields.currency : "USD";
  const cachedOriginal = data?.trades?.find(row => row.id === fields.replaces && row.accountId === account?.id);
  const originalTrade = original && original.id === fields.replaces && original.sessionKey === data?.sessionKey && original.accountId === account?.id
    ? original.event : cachedOriginal && (cachedOriginal.event.type === "buy" || cachedOriginal.event.type === "sell") ? cachedOriginal.event : null;
  const editing = !!fields.replaces;
  const voiding = editing && fields.void === "yes";
  const blocked = latestChanges === "voided";
  const originalDate = originalTrade && (originalTrade.dateEvidence?.reportedDate ?? nativeTradeServiceDate(Date.parse(originalTrade.at)));
  const proposedDate = dateOnlyTrade ? fields.tradeDate : Number.isFinite(Date.parse(fields.at)) ? nativeTradeServiceDate(Date.parse(fields.at)) : "";
  const affectedFrom = originalDate && (voiding || !proposedDate || originalDate < proposedDate) ? originalDate : proposedDate;
  let correctionReview: NativeTradeInput | null = null;
  let changes: ReturnType<typeof tradeCorrectionChanges> | null = null;
  if (voiding && originalTrade) {
    correctionReview = originalTrade;
    changes = [{ ko:"유효 기록", en:"Effective record", before:originalTrade.quantity + " " + t("주","shares"), after:t("무효화","Voided") }];
  } else if (editing && originalTrade && (kind === "buy" || kind === "sell")) {
    try {
      const dateEvidence = dateOnlyTrade ? { precision: "date_only", reportedDate: fields.tradeDate, timeZone: "Asia/Seoul", policy: "service_day_midpoint" } as const : undefined;
      const at = new Date(dateEvidence ? nativeDateOnlyAt(fields.tradeDate) : fields.at).toISOString();
      const candidate = { ...tradeInputFromFields(kind, fields, unit, originalTrade.assetId), at, dateEvidence };
      correctionReview = candidate;
      changes = tradeCorrectionChanges(originalTrade, candidate);
      if (fields.afterEventId) {
        const preceding = issue?.preceding?.find(row => row.id === fields.afterEventId);
        if (preceding) changes.push({ko:"거래 순서",en:"Record order",before:t("기존 순서","Original order"),after:t(preceding.label + " 기록 다음", "After " + preceding.label)});
      }
    } catch { /* The form displays field errors and validates again before sending. */ }
  }
  const errorMessage = (code: string) => {
    if (code === "record_unavailable") return t("이 거래의 원본을 확인할 수 없어요. 목록을 새로고침한 뒤 다시 선택해 주세요.", "The original trade is unavailable. Refresh the list and select it again.");
    if (code === "event_time_order_invalid") return t("입력 시각이 최근 원장 기록보다 앞서요. 시작 잔액 이후의 거래인지 확인해 주세요.", "This time precedes a ledger event. Check the opening balance and order.");
    if (code === "opening_confirmation_required" && fields.historyMode) return t("이 거래가 시작 잔액에 포함되지 않았는지 확인해 주세요.", "Confirm that this trade was not already included in the opening balance.");
    if (code === "recovery_storage_unavailable") return t("브라우저 저장을 허용한 뒤 다시 시도해 주세요. 이 요청은 전송하지 않았어요.", "Allow browser storage before saving. This request was not sent.");
    if (code === "recovery_pending") return t("다른 창에 확인 중인 거래가 있어요. 먼저 저장 여부를 확인해 주세요.", "Another tab has a pending record. Check its save status first.");
    if (code === "trade_not_after_opening" || code === "opening_day_order_unknown") return t("시작 잔액에 포함된 거래는 다시 넣을 수 없어요. 시작 시각 이후의 누락 거래인지 확인해 주세요.", "Check that this missing trade occurred after, and was not included in, your opening balances.");
    if (code === "historical_order_required" || code === "historical_order_invalid") return t("같은 날 거래 순서를 확인해 주세요. 시각을 알면 정확한 시각으로 입력해 주세요.", "Confirm the order of same-day trades, or enter the exact execution time.");
    if (code === "historical_replay_invalid") return t("이후 거래와 잔액이 맞지 않아 저장하지 않았어요. 날짜·수량·결제금액을 확인해 주세요.", "Later trades cannot be replayed with this change. Check dates, quantities and settlement amounts.");
    if (code === "historical_scope_too_large") return t("연결된 원장이 한 번에 검증할 수 있는 범위를 넘었어요. 기존 기록은 유지됩니다.", "The connected history exceeds the safe replay budget. Existing records are unchanged.");
    if (code.startsWith("historical_")) return t("확인된 시작 잔액과 기존 종목의 거래만 정정할 수 있어요. 연결된 계좌 이력도 필요합니다.", "This change needs a verified opening, an existing instrument and complete connected-account history.");
    if (code === "sign_in_required" || code === "account_changed") return t("로그인 상태가 바뀌었어요. 다시 로그인해 주세요.", "Your sign-in changed. Please sign in again.");
    if (code === "conflict" || code === "inactive") return t("보유 정보가 바뀌었어요. 최신 내용을 확인한 후 다시 저장해 주세요.", "The account changed. Review the latest holdings before saving again.");
    if (code === "event_precedes_recorded_snapshot") return (fields.historyMode ? t("뒤에 기록된 잔액이 있어 입력을 유지했어요. 아래에서 시작 잔액 포함 여부와 거래 순서를 확인해 주세요.", "There is a later balance record. Your input is retained. Check the opening balance and transaction order below.") : t("입력한 시각 이후의 잔액 기록이 있어요. 과거 거래 순서를 확인해 주세요.", "A later balance record exists. Check the trade order."));
    if (code === "correction_reason_required") return t("수정 이유를 입력해 주세요.", "Enter a reason for the correction.");
    if (code === "invalid_time" && dateOnlyTrade) return t("체결일을 확인해 주세요. 서비스일은 한국시간 오전 7시에 시작해요.", "Check the execution date. A service day starts at 7 a.m. KST.");
    if (code === "invalid_quantity") return t("수량은 0보다 커야 하고 소수점 아래 6자리까지 입력할 수 있어요.", "Enter a positive quantity with up to six decimal places.");
    if (code === "invalid_fractional_order") return t("원화 주문금액과 적용환율을 확인해 주세요.", "Check the KRW order amount and the reported exchange rate.");
    if (code === "invalid_time") return t("거래 날짜와 시각을 확인해 주세요.", "Check the trade date and time.");
    if (code === "operation_cancelled") return t("종료한 요청이에요. 새 거래는 다시 입력해 주세요.","This request was closed. Enter a new record to continue.");
    if (code === "holding_changed") return t("보유 정보가 바뀌었어요. 창을 닫고 홈을 새로고침해 주세요.", "The holding changed. Close this window and refresh Home.");
    if (code === "opening_confirmation_required") return t("현재 보유 수량과 현금 잔액을 확인해 주세요.", "Confirm the current quantities and cash balances.");
    if (code === "invalid_memo") return t("메모는 300자 이내로 입력해 주세요.", "Keep the memo within 300 characters.");
    if (code === "insufficient_quantity" && issue?.quantity) {
      const name = instrumentLabel(account?.assets.find(row=>row.id===issue.assetId) ?? {});
      return t(`${issue.date} · ${name} ${issue.quantity}주 매도(${issue.id.slice(-8)}) 시점에 수량이 부족해요. 변경을 저장하지 않았어요.`,
        `Insufficient shares for the ${issue.date} sale of ${issue.quantity} ${name} (${issue.id.slice(-8)}). No change was saved.`);
    }
    if (code === "insufficient_quantity") return t("보유 수량보다 많이 매도할 수 없어요.", "You cannot sell more than you hold.");
    if (code === "holding_required") return t("기록할 종목을 선택해 주세요.", "Choose a holding.");
    if (code === "temporarily_unavailable") return t("현재 이 계좌에서는 거래 입력과 수정을 이용할 수 없어요. 저장된 기록은 조회할 수 있어요.", "Trade entry and corrections are currently unavailable. Saved records can still be viewed.");
    if (code === "peer_account_required") return t("잔액 확인을 마친 다른 계좌를 선택해 주세요.", "Choose another account with confirmed balances.");
    if (code === "instrument_required") return t("종목명과 티커를 확인해 주세요.", "Check the instrument name and ticker.");
    if (code === "cost_basis_already_known") return t("원가가 아직 없는 보유종목만 보완할 수 있어요.", "Acquisition cost can only be added where it is unknown.");
    if (code === "settlement_unconfirmed") return t("이 종목의 미확인 정산을 먼저 보완해 주세요. 같은 거래의 정산 정보만 정정하면 됩니다.", "Complete this holding's pending settlement by correcting that same record first.");
    if (code === "net_cost_currency_mismatch") return t("다른 통화로 낸 비용은 체결 총액 방식에서 각각 입력해 주세요.","Use gross settlement when costs were charged in another currency.");
    if (code === "net_costs_required") return t("이 거래의 수수료와 세금을 입력해 주세요. 없는 항목은 0, 모르는 항목은 확인 후 입력하세요.", "Enter the fees and tax for this trade. Enter 0 only for confirmed zero costs.");
    if (code === "invalid_net_settlement") return t("정산 금액과 수수료·세금의 관계를 확인해 주세요. 매수 정산 금액은 비용보다 커야 합니다.", "Check net settlement and costs. A buy debit must exceed fees and tax.");
    if (code === "invalid_minor_unit") return t("단가를 반올림하지 말고 ‘정산 금액’ 또는 ‘체결 총액’으로 실제 금액과 결제 통화를 입력해 주세요. 달러 결제액은 센트, 원화 결제액은 원 단위입니다.", "Do not round the unit price. Enter the actual net settlement or gross total and its currency. USD cash uses cents; KRW cash uses whole won.");
    if (["invalid_input", "invalid_request", "invalid_amount", "money_precision", "invalid_currency", "state_or_event_mismatch"].includes(code)) return t("금액·수량과 잔액을 확인해 주세요. 원화는 정수, 달러 결제액은 소수 둘째 자리까지 입력할 수 있어요.", "Check amounts, quantities and balances. KRW settlements use whole won; USD settlements use at most two decimal places.");
    return t("지금은 기록을 저장할 수 없어요. 입력을 유지한 채 다시 시도할 수 있습니다.", "The record could not be saved. Your inputs are still here for retry.");
  };
  function resetSavedFields(opening: boolean) {
    // Recovery can finish during the initial load, before React renders the
    // selected buy/sell kind. Non-trade forms ignore the trade-only fields.
    const at = localNow(), tradeDate = chartDate();
    setEntryReview(null); setReviewOpen(false); setIssue(null);
    setFields(previous => ({
      ...fieldsAfterLedgerSave(previous,opening,at),
      ...(compact ? {assetId:previous.assetId,inputMode:"execution"} : {}),
      timePrecision:"date_only",tradeDate,
    }));
  }
  function forgetEntry(key: string | null) { setIssue(null); delete kindDrafts.current[kind]; setEntryEdited(false); clearTradeEntry(tradeEntryStorage(), key); }
  function clearVisibleIdentity() {
    setIssue(null); setLatestChanges(null); setOriginal(null); setReviewOpen(false);
    setEntryEdited(false);
    suspendedEntry.current = null; nonTradeDraft.current = null; kindDrafts.current = {};
    setEntryReview(null); setSignedOut(true); setData(null); session.current=null; setPendingOperation(null);
    setUncertain(false); setExpiredOperation(""); setSuccess(false); setConflict(false); setChecking(false);
    clock.current=null; setFields({currency:"USD"}); setLots([{amount:"",currency:"USD",at:""}]);
    setAccountId(""); setConfirmed(false); setSavedOpening(false); onPendingChange?.(false);
  }
  function rejectChangedIdentity(response: Response, body: {error?:string}) {
    if(response.status===401 || response.status===403 || body.error==="account_changed") clearVisibleIdentity();
  }
  function restoreNewEntry(saved = false, readNow = Date.now) {
    setIssue(null); setConflict(false); setLatestChanges(null); setReviewOpen(false); setOriginal(null); setRequiredErrors([]);
    if (nonTradeDraft.current && nonTradeDraft.current.accountId === account?.id) {
      const previous = nonTradeDraft.current;
      nonTradeDraft.current = null;
      clearTradeEntry(tradeEntryStorage(),entryKey);
      setKind(previous.kind); setFields(previous.fields); setEntryEdited(previous.edited); setLots(previous.lots); setConfirmed(previous.confirmed);
      setPendingOperation(null); setError(""); setSuccess(saved);
      return;
    }
    const draft = suspendedEntry.current ?? newTradeDraft({ kind: kind === "sell" ? "sell" : "buy", fields: { currency: fields.currency ?? "USD", at: localNow(), inputMode: "execution", timePrecision:"date_only", tradeDate:chartDate() } });
    const restoredAccountId = suspendedEntry.current?.accountId ?? accountId;
    setAccountId(restoredAccountId);
    const retained = saveTradeEntry(tradeEntryStorage(), tradeEntryKey(session.current ?? "", initialSelection), { at: readNow(), accountId: restoredAccountId, kind: draft.kind, fields: draft.fields });
    setDraftWarning(!retained);
    suspendedEntry.current = null;
    setKind(draft.kind); setFields(draft.fields.afterEventId ? {...draft.fields,afterEventId:""} : draft.fields); setEntryEdited(true); setConfirmed(false);
    setPendingOperation(null); setError(""); setSuccess(saved);
  }
  async function load(rebase = false) {
    originalLookup.current?.abort(); originalLookup.current = null; setRecordLookupBusy(false);
    setLoading(true); setError(""); setData(null);
    try {
      const response = await fetch("/api/portfolio/ledger", { cache: "no-store", credentials: "same-origin" });
      const body = await response.json();
      if (!response.ok || typeof body.sessionKey !== "string" || !Array.isArray(body.accounts)) { rejectChangedIdentity(response,body); throw new Error(body.error ?? "unavailable"); }
      clock.current = observeNativeLedgerClock(body.serverNow);
      if (session.current && session.current !== body.sessionKey) { session.current=null; setEntryEdited(false); setIssue(null); setLatestChanges(null); setOriginal(null); setReviewOpen(false); setEntryReview(null); suspendedEntry.current = null; nonTradeDraft.current = null; kindDrafts.current = {}; setPendingOperation(null); onPendingChange?.(false); setUncertain(false); setFields({ currency: "USD", at: localNow() }); setLots([{ amount: "", currency: "USD", at: "" }]); setConfirmed(false); setAccountId(""); setError("account_changed"); setExpiredOperation(""); setChecking(false); setConflict(false); setSuccess(false); }
      const selection = resolveNativeLedgerSelection(body.accounts, { ...initialSelection, accountId: initialSelection.accountId ?? body.accounts.find((row: Account) => row.assets.some(asset => asset.id === initialSelection.assetId))?.id });
      if (compact && ((initialSelection.accountId && selection.accountId !== initialSelection.accountId) || (initialSelection.assetId && selection.assetId !== initialSelection.assetId) || !["buy", "sell"].includes(selection.action))) {
        setData({ ...body, canWrite: false }); setError("holding_changed"); return;
      }
      if (!session.current) {
        setAccountId(selection.accountId); setKind(selection.action);
        setFields(previous => ({ ...previous, inputMode: "execution", assetId: newInstrument ? "new" : selection.assetId,
          ...((selection.action === "buy" || selection.action === "sell") ? { timePrecision: "date_only", tradeDate: chartDate() } : {}) }));
        const draft = readTradeEntry(tradeEntryStorage(), tradeEntryKey(body.sessionKey, initialSelection));
        const draftAccount = draft && body.accounts.find((row: Account) => row.id === draft.accountId && row.active !== false);
        if (draft && draftAccount && (!initialSelection.accountId || draft.accountId === initialSelection.accountId) && (!initialSelection.assetId || draft.fields.assetId === initialSelection.assetId || draft.suspended?.fields.assetId === initialSelection.assetId) && (draft.fields.assetId === "new" || draftAccount.assets.some((row: Account["assets"][number]) => row.id === draft.fields.assetId))) {
          setEntryEdited(true);
          setAccountId(draft.accountId); setKind(draft.kind); setFields({...draft.fields,afterEventId:""}); suspendedEntry.current = draft.suspended ? { ...draft.suspended, accountId: draft.accountId } : null;
        }
      }
      session.current = body.sessionKey; setData(body); setSignedOut(false);
      setFields(previous => ({ ...previous, at: previous.at ?? localNow() }));
      if (rebase && !uncertain) {
        setEntryReview(null); setReviewOpen(false); setPendingOperation(null); setConfirmed(false); setIssue(null);
        setFields(previous => previous.afterEventId ? {...previous,afterEventId:""} : previous);
        if (editing && account && body.sessionKey === data?.sessionKey) {
          const response = await fetch("/api/portfolio/ledger", {method:"POST",headers:{"Content-Type":"application/json"},credentials:"same-origin",signal:AbortSignal.timeout(15000),
            body:JSON.stringify({sessionKey:body.sessionKey,action:"readRecord",accountId:account.id,recordId:fields.replaces,latest:true})});
          const current = await response.json();
          rejectChangedIdentity(response,current);
          if (!response.ok || current.sessionKey !== body.sessionKey) throw new Error("record_unavailable");
          if (current.voided) { setLatestChanges("voided"); setConflict(false); return; }
          if (current.accountId !== account.id || current.event?.assetId !== fields.assetId || current.event.type !== kind) throw new Error("record_unavailable");
          setLatestChanges(current.id === fields.replaces ? null : originalTrade ? tradeCorrectionChanges(originalTrade,current.event) : []);
          setOriginal(current);
          setFields(previous=>({...previous,replaces:current.id,afterEventId:""}));
        }
        setConflict(false);
      }
      const saved = pendingTrade(localStorage, body.sessionKey);
      if (saved) {
        setIssue(null); setChecking(true); setUncertain(true); onPendingChange?.(true);
        if ("mutation" in saved) { setPendingOperation({sessionKey:saved.sessionKey,mutation:saved.mutation}); if (saved.mutation.accountId !== accountId) setLots([{ amount: "", currency: "USD", at: "" }]); setAccountId(saved.mutation.accountId); }
        else setExpiredOperation(saved.operationId);
        const result = await fetch("/api/portfolio/ledger", { method:"POST", credentials:"same-origin", signal:AbortSignal.timeout(15000), headers:{"Content-Type":"application/json"},body:JSON.stringify({sessionKey:body.sessionKey,operationId:"mutation" in saved ? saved.mutation.operationId : saved.operationId}) });
        const status = await result.json();
        rejectChangedIdentity(result,status);
        if(!result.ok) throw new Error(status.error??"unavailable");
        if (result.ok && ["committed","cancelled"].includes(status.status)) { forgetTrade(localStorage,body.sessionKey,"mutation" in saved ? saved.mutation.operationId : saved.operationId); setPendingOperation(null); setExpiredOperation(""); setUncertain(false); onPendingChange?.(false); setSavedOpening("mutation" in saved && !!saved.mutation.opening); setSuccess(status.status==="committed"); forgetEntry(tradeEntryKey(body.sessionKey, initialSelection)); resetSavedFields(false); if (suspendedEntry.current || nonTradeDraft.current) restoreNewEntry(status.status==="committed"); }
      }
    } catch (cause) { setError(cause instanceof Error ? cause.message : "unavailable"); }
    finally { setLoading(false); setChecking(false); }
  }
  useEffect(() => {
    // Initial loading is already represented by state. Queue this external read
    // so a discarded mount can cancel before issuing its authenticated request.
    let active=true;
    queueMicrotask(()=>{if(active)void load();});
    return()=>{active=false;};
    // One initial read; accepted mutations and user retries explicitly refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!data || loading || uncertain || !accountId || !["buy", "sell"].includes(kind)) return;
    // Loading or completing a record must not turn its default time into a new draft.
    if (!entryEdited) { clearTradeEntry(tradeEntryStorage(), entryKey); return; }
    const saved = saveTradeEntry(tradeEntryStorage(), entryKey, { at: Date.now(), accountId, kind: kind as "buy" | "sell", fields, ...(suspendedEntry.current ? { suspended: suspendedEntry.current } : {}) });
    queueMicrotask(() => setDraftWarning(!saved));
  }, [data, loading, uncertain, entryEdited, entryKey, accountId, kind, fields]);
  async function retireExpiredOperation() {
    if(!data||!expiredOperation||busy||loading) return;
    setBusy(true);setError("");
    try {
      const response=await fetch("/api/portfolio/ledger",{method:"POST",credentials:"same-origin",signal:AbortSignal.timeout(15000),headers:{"Content-Type":"application/json"},body:JSON.stringify({sessionKey:data.sessionKey,operationId:expiredOperation,action:"cancel"})});
      const result=await response.json();
      rejectChangedIdentity(response,result);
      if(!response.ok||!["committed","cancelled"].includes(result.status)) throw new Error(result.error??"unavailable");
      forgetTrade(localStorage,data.sessionKey,expiredOperation);
      setPendingOperation(null);setExpiredOperation("");setUncertain(false);onPendingChange?.(false);forgetEntry(entryKey);resetSavedFields(false);setLots([{amount:"",currency:"USD",at:""}]);setSuccess(result.status==="committed");if (suspendedEntry.current || nonTradeDraft.current) restoreNewEntry(result.status==="committed");await load();
    } catch(cause) {setError(cause instanceof Error?cause.message:"unavailable");}
    finally {setBusy(false);}
  }
  function edit(name: string, value: string) {
    if (busy || uncertain || recordLookupBusy) return;
    const resetOrder = ["tradeDate","timePrecision","assetId","at","atMinute"].includes(name);
    if (resetOrder) setIssue(null);
    setRequiredErrors(previous => name === "tradeKind" ? [] : previous.filter(field => field !== name));
    setEntryEdited(true);
    setFields(current => {
      const previous = resetOrder && current.afterEventId ? {...current, afterEventId:""} : current;
      if (tradeKind && name === "timePrecision" && value === "date_only") {
        return { ...previous, timePrecision: value, tradeDate: previous.tradeDate || chartDate() };
      }
      return editLedgerDraft(previous, kind, name, value, unit);
    });
    setPendingOperation(null); setSuccess(false); setError("");
  }
  function focusReview(selector: string) {
    if (typeof requestAnimationFrame === "undefined") return;
    const content = entryForm.current?.querySelector<HTMLElement>("[data-trade-scroll]");
    inputScroll.current = content?.scrollTop ?? 0;
    requestAnimationFrame(() => {
      content?.scrollTo({ top: 0, behavior: "instant" });
      entryForm.current?.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
      if (content?.animate && !window.matchMedia("(prefers-reduced-motion: reduce)").matches
        && !content.closest('[data-reduced="true"], [data-motion="reduced"]')) {
        content.animate([{ opacity: .3, transform: "translateY(10px)" }, { opacity: 1, transform: "none" }],
          { duration: 230, easing: "ease-out" });
      }
    });
  }
  function returnToEntry() {
    setEntryReview(null); setReviewOpen(false);
    if (typeof requestAnimationFrame === "undefined") return;
    requestAnimationFrame(() => {
      entryForm.current?.querySelector<HTMLElement>("[data-trade-scroll]")?.scrollTo({ top: inputScroll.current, behavior: "instant" });
      const field = fieldFocus.current;
      if (field?.isConnected) field.focus({ preventScroll: true });
      else entryForm.current?.querySelector<HTMLElement>('[data-trade-scroll] [aria-pressed="true"]')?.focus({ preventScroll: true });
    });
  }
  function changeKind(next: EventKind) {
    if (!account || busy || uncertain || recordLookupBusy || fields.replaces || next === kind) return;
    setIssue(null);
    kindDrafts.current[kind] = { accountId: account.id, fields: { ...fields, afterEventId:"" } };
    const retained = kindDrafts.current[next];
    setFields(retained?.accountId === account.id ? { ...retained.fields } : {
      ...freshLedgerKindDraft(fields, next),
      ...((next === "buy" || next === "sell") && !fields.timePrecision ? { timePrecision: "date_only", tradeDate: chartDate() } : {}),
    });
    setKind(next); setEntryEdited(true); setConfirmed(false); setPendingOperation(null); setError(""); setSuccess(false);
  }
  async function submit(event: FormEvent, readNow: () => number) {
    event.preventDefault();
    const sourceSheet = editSheet.current ?? entrySheet?.current;
    if (sourceSheet && !sourceSheet.acceptsSubmission()) return;
    if (blocked || photoOpen || originalLookup.current || (!uncertain && editing && (!originalTrade || changes?.length === 0))) return;
    const form = event.currentTarget as HTMLFormElement;
    const missing = Array.from(form.elements).filter((control): control is HTMLInputElement =>
      "validity" in control && "name" in control && (control as HTMLInputElement).validity.valueMissing,
    );
    setRequiredErrors(missing.map(control => control.name));
    if (missing.length) {
      let disclosure = missing[0].closest('details');
      while (disclosure) { disclosure.open = true; disclosure = disclosure.parentElement?.closest('details') ?? null; }
      missing[0].focus(); return;
    }
    if (editing && !uncertain && !reviewOpen) {
      try {
        if (!account || !changes?.length) throw new Error("invalid_input");
        buildNativeLedgerMutation({account, kind, fields, lots, operationId:"", newAssetId:"", confirmed, nowMs:nativeLedgerNow(clock.current)});
        if (!fields.reason?.trim()) throw new Error("correction_reason_required");
        setReviewOpen(true); setError("");
        focusReview("[data-review-heading]");
      } catch (cause) { setError(cause instanceof Error ? cause.message : "invalid_input"); }
      return;
    }
    if(!data || !navigator.locks) {setError("recovery_storage_unavailable");return;}
    await navigator.locks.request(`cairn:trade:${data.sessionKey}`,() => {
      if (!sourceSheet || sourceSheet.acceptsSubmission()) return submitLocked(event,readNow());
    });
  }
  async function submitLocked(event: FormEvent, submittedAt: number) {
    event.preventDefault(); if (photoOpen || originalLookup.current || lock.current || loading || checking || expiredOperation || !account || !data?.canWrite || conflict) return;
    lock.current=true; setBusy(true); onBusyChange?.(true);
    setError(""); setSuccess(false);
    let dispatched = false;
    try {
      const orderedFields = fields.afterEventId && !issue?.preceding?.some(row=>row.id===fields.afterEventId)
        ? {...fields,afterEventId:""} : fields;
      const operation=pending.current??{sessionKey:data.sessionKey,mutation:buildNativeLedgerMutation({account,kind,fields:orderedFields,lots,operationId:crypto.randomUUID(),newAssetId:crypto.randomUUID(),confirmed,nowMs:nativeLedgerNow(clock.current)})};
      const proposed = operation.mutation.event;
      if (entrySheet && !editing && !uncertain && !entryReview && (proposed?.type === "buy" || proposed?.type === "sell")) {
        setEntryReview(proposed);
        focusReview("[data-entry-review]");
        return;
      }
      if(!pending.current)setPendingOperation(operation);
      rememberTrade(localStorage, {...operation,savedAt:submittedAt});
      if (uncertain) {
        const lookup = await fetch("/api/portfolio/ledger", {method:"POST",credentials:"same-origin",signal:AbortSignal.timeout(15000),headers:{"Content-Type":"application/json"},body:JSON.stringify({sessionKey:data.sessionKey,operationId:operation.mutation.operationId})});
        const status=await lookup.json();
        rejectChangedIdentity(lookup,status);
        if (!lookup.ok) throw new Error(status.error ?? "unavailable");
        if (["committed","cancelled"].includes(status.status)) { forgetTrade(localStorage,data.sessionKey,pending.current?.mutation.operationId); setPendingOperation(null); setUncertain(false); onPendingChange?.(false); forgetEntry(entryKey); resetSavedFields(!account.state); setLots([{amount:"",currency:"USD",at:""}]); setSavedOpening(!!operation.mutation.opening); setSuccess(status.status==="committed"); const resumeNewEntry = !!suspendedEntry.current || !!nonTradeDraft.current; if (resumeNewEntry) restoreNewEntry(status.status==="committed"); await load(); if (status.status==="committed" && account.state) onSaved?.(); return; }
      }
      lock.current = true; setBusy(true); onBusyChange?.(true); onPendingChange?.(true); dispatched = true;
      const response = await fetch("/api/portfolio/ledger", { method: "POST", credentials: "same-origin", signal: AbortSignal.timeout(30_000), headers: { "Content-Type": "application/json" }, body: JSON.stringify(pending.current) });
      const body = await response.json();
      if (body.error === "temporarily_unavailable") setData(previous => previous ? { ...previous, canWrite: false } : previous);
      if (!response.ok || !["created", "existing"].includes(body.status)) {
        if (body.issue && response.status === 400) {
          setIssue({sessionKey:data.sessionKey, accountId:account.id, issue:body.issue});
          if (body.issue.preceding) { setEntryReview(null); setReviewOpen(false); }
          if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => entryForm.current?.querySelector<HTMLElement>("[data-trade-scroll]")?.scrollTo({top:0}));
        }
        if ([400,409].includes(response.status) && body.error !== "account_changed") { forgetTrade(localStorage,data.sessionKey,pending.current?.mutation.operationId); setPendingOperation(null); onPendingChange?.(false); setUncertain(false); } if (response.status === 409) setConflict(true); rejectChangedIdentity(response,body); throw new Error(body.error ?? "unavailable"); }
      forgetTrade(localStorage,data.sessionKey,pending.current?.mutation.operationId);
      setEntryEdited(false);
      setPendingOperation(null); onPendingChange?.(false); setUncertain(false); forgetEntry(entryKey); setSuccess(true); setSavedOpening(!account.state); setConfirmed(false); resetSavedFields(!account.state); setLots([{ amount: "", currency: "USD", at: "" }]);
      const resumeNewEntry = !!suspendedEntry.current || !!nonTradeDraft.current;
      if (resumeNewEntry) restoreNewEntry(true);
      await load();
      if (account.state) onSaved?.();
    } catch (cause) { if (dispatched && pending.current) setUncertain(true); if(cause instanceof Error && cause.message==="recovery_pending") {setPendingOperation(null);await load();} setError(cause instanceof Error ? cause.message : "unavailable"); }
    finally { lock.current = false; setBusy(false); onBusyChange?.(false); }
  }
  function startCorrection(row: NonNullable<LedgerData["trades"]>[number], settlementOnly = false, intent?: "void" | "settlement") {
    if (busy || uncertain || row.accountId !== account?.id || (row.event.type !== "buy" && row.event.type !== "sell")) return;
    if (!fields.replaces) {
      if (kind === "buy" || kind === "sell") suspendedEntry.current = { ...newTradeDraft({kind,fields}), accountId:account.id };
      else nonTradeDraft.current = {kind,fields:{...fields},accountId:account.id,edited:entryEdited,lots,confirmed};
    }
    setOriginal({id: row.id, accountId: row.accountId, sessionKey: data!.sessionKey, event: row.event}); setReviewOpen(false); setRequiredErrors([]);
    const draft = correctionDraft(row.id, row.event, settlementOnly);
    if (intent === "void") {
      draft.fields.void = "yes";
      draft.fields.reason = t("잘못 입력한 거래 무효화","Void an incorrect record");
      draft.fields.notInOpening = "yes";
    }
    if (intent === "settlement") draft.fields.notInOpening = "yes";
    setLatestChanges(null); setIssue(null);
    setEntryEdited(true); setKind(draft.kind); setFields(draft.fields); setConfirmed(false);
    setPendingOperation(null); setError(""); setSuccess(false);
  }
  function cancelCorrection() {
    if (editSheet.current) editSheet.current.cancel();
    else restoreNewEntry();
  }
  async function editRecord(id: string, ownerAccount: string, retainDraft = false, intent?: "void" | "settlement") {
    if (!data?.canWrite || account?.id !== ownerAccount || lock.current || pending.current || busy || uncertain || conflict || loading) return;
    originalLookup.current?.abort();
    const controller = new AbortController();
    if (!retainDraft && typeof document !== "undefined" && document.activeElement instanceof HTMLElement) setEditTrigger(document.activeElement);
    originalLookup.current = controller;
    setRecordLookupBusy(true); setError("");
    try {
      const response = await fetch("/api/portfolio/ledger", {method:"POST",headers:{"Content-Type":"application/json"},credentials:"same-origin",signal:AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
        body:JSON.stringify({sessionKey:data.sessionKey,action:"readRecord",accountId:ownerAccount,recordId:id})});
      const row = await response.json();
      if (controller.signal.aborted || originalLookup.current !== controller || lock.current || pending.current) return;
      if (!response.ok) {
        if (response.status === 401 || response.status === 403 || row.error === "account_changed") { rejectChangedIdentity(response, row); throw new Error("sign_in_required"); }
        throw new Error(row.error === "temporarily_unavailable" ? row.error : "record_unavailable");
      }
      if (row.sessionKey !== data.sessionKey || row.id !== id || row.accountId !== ownerAccount || !["buy","sell"].includes(row.event?.type)) throw new Error("record_unavailable");
      if (retainDraft && fields.replaces === id) { setOriginal(row); setReviewOpen(false); }
      else startCorrection(row, intent === "settlement", intent);
    } catch (cause) { if (!controller.signal.aborted) setError(cause instanceof Error && ["sign_in_required","temporarily_unavailable"].includes(cause.message) ? cause.message : "record_unavailable"); }
    finally { if (originalLookup.current === controller) { originalLookup.current = null; setRecordLookupBusy(false); } }
  }
  useEffect(() => () => { originalLookup.current?.abort(); }, [data?.sessionKey, account?.id]);
  function completeSettlement() {
    const row = data?.trades?.find(row => row.accountId === account?.id && (row.event.type === "buy" || row.event.type === "sell") && row.event.settlementStatus === "unconfirmed" && (!compact || row.event.assetId === fields.assetId));
    if (row) startCorrection(row, true);
  }
  const label = (ko: string, en: string, name: string, type = "text") => type === "datetime-local" ? <Timestamp label={t(ko,en)} name={name} value={fields[name] ?? ""} onChange={value=>edit(name,value)} onMinuteChange={value=>edit("atMinute",value)} /> : <CairnField error={requiredErrors.includes(name) && !fields[name]?.trim() ? t("이 항목을 입력해 주세요.", "Complete this field.") : undefined}>{t(ko, en)}<CairnInput aria-invalid={requiredErrors.includes(name) && !fields[name]?.trim() || undefined} name={name} type={type} step={type === "datetime-local" ? "0.001" : undefined} value={fields[name] ?? ""} onChange={event => edit(name, event.target.value)} required /></CairnField>;
  const money = (ko: string, en: string, name: string, inCurrency: Currency, required = true) => <CairnField error={requiredErrors.includes(name) && !fields[name]?.trim() ? t("금액을 입력해 주세요.", "Enter the amount.") : undefined}>{t(ko, en)} · {inCurrency}<MoneyInput name={name} aria-invalid={requiredErrors.includes(name) && !fields[name]?.trim() || undefined} aria-label={`${t(ko, en)} ${inCurrency}`} value={fields[name] ?? ""} onValueChange={value => edit(name, value)} allowDecimals={inCurrency === "USD"} required={required} placeholder="0" /></CairnField>;
  function chooseTradeKind(value: string) {
    edit("tradeKind", value);
    entryForm.current?.querySelector<HTMLElement>("[data-trade-scroll]")?.scrollTo({ top: 0, behavior: "instant" });
  }
  const modeSwitch = <div className={styles.tradeEntryModes} role="group" aria-label={t("일반 또는 소수점 거래", "General or fractional trade")}>
    <CairnButton variant="bare" type="button" aria-pressed={!fractional} onClick={() => chooseTradeKind("general")}>{t("일반", "General")}</CairnButton>
    <CairnButton variant="bare" type="button" aria-pressed={fractional} onClick={() => chooseTradeKind("fractional")}>{t("소수점", "Fractional")}</CairnButton>
  </div>;
  const dateShownInSheet = entrySheet && account?.state && tradeKind && (dateOnlyTrade || !fields.historyMode);
  const executionDateField = entrySheet
    ? label("체결일 · 한국시간", "Execution date · KST", "tradeDate", "date")
    : label("체결일", "Execution date", "tradeDate", "date");
  const executionTimestampField = entrySheet
    ? label("체결 시각 · 기기 시간", "Execution · device time", "at", "datetime-local")
    : label("거래 날짜·시각", "Trade date and time", "at", "datetime-local");
  const executionDateHelp = <p className={styles.tradeHelp}>{t("체결이 완료된 뒤, 증권사 내역에 표시된 체결일을 입력해 주세요.", "Use the date of the completed execution shown by your broker.")}</p>;
  // A reloaded or rebased deletion can retain stale draft fields. Identify the
  // actual, currently selected ledger event on both steps of the confirmation.
  const deletionDate = voiding && originalTrade ? originalTrade.dateEvidence
    ? originalTrade.dateEvidence.reportedDate + t(" · 날짜만 확인"," · Date only")
    : nativeLedgerLocalTime(Date.parse(originalTrade.at)).replace("T"," ") + t(" · 기기 시간"," · Device time")
    : null;
  const reviewTrade = entryReview ?? (reviewOpen ? correctionReview : null);
  const summary = reviewTrade && renderTradeSummary(
    reviewTrade,
    fields.assetId === "new" ? fields.name || fields.ticker : instrumentLabel(asset ?? {}),
    deletionDate ?? (dateOnlyTrade ? fields.tradeDate + " · KST" : fields.at?.replace("T"," ") + t(" · 기기 시간"," · Device time")),
    entryReview ? "create" : voiding ? "void" : "edit", t,
  );
  const accountCash = account?.state ? <details hidden={photoOpen || editing || !!entrySheet && !cashUnconfirmed} open={compact || kind === "buy" || kind === "sell" ? undefined : true} className={styles.cashDetails}><summary>{t("계좌 현금", "Account cash")}{cashUnconfirmed ? <span>{t("정산 미확인", "Settlement pending")}</span> : null}</summary>{cashUnconfirmed ? <CairnStatus as="p" role="status" className={styles.note}>{t("체결금액은 반영됐어요. 정산 통화와 금액을 확인하기 전까지 KRW·USD 현금은 모두 미확인이에요.", "Execution consideration is recorded. Both KRW and USD cash remain unconfirmed until settlement currency and amount are known.")} {data?.trades?.some(row => row.accountId === account.id && (row.event.type === "buy" || row.event.type === "sell") && row.event.settlementStatus === "unconfirmed" && (!compact || row.event.assetId === fields.assetId)) ? <CairnButton variant="secondary" type="button" className={styles.secondary} onClick={completeSettlement}>{t("정산 보완", "Complete settlement")}</CairnButton> : <span>{t("과거 거래에서 정산을 보완할 수 있어요.", "Complete settlement in the earlier trade record.")}</span>}</CairnStatus> : null}<div className={styles.cash}>{(["KRW", "USD"] as const).map(value => <span key={value}>{t("현금", "Cash")} · {value}<strong>{cashUnconfirmed ? t("정산 미확인", "Settlement unconfirmed") : formatMoney(Number(account.state!.cash[value]), value, locale === "en" ? "en-US" : "ko-KR")}</strong></span>)}</div></details> : null;
  const holdingChoice = account?.state && (!photoOpen && (!compact || (!initialSelection.assetId && !newInstrument)) && ["buy", "sell", "split", "cost_basis"].includes(kind) ? <CairnField error={requiredErrors.includes("assetId") ? t("종목을 선택해 주세요.", "Choose a holding.") : undefined}>{t("종목", "Holding")}<CairnSelect name="assetId" required aria-invalid={requiredErrors.includes("assetId") || undefined} disabled={editing} className="cairn-form-select" value={fields.assetId ?? ""} onChange={event => edit("assetId", event.target.value)}><option value="">{t("선택하세요", "Choose a holding")}</option>{account.assets.filter(row => kind === "buy" || kind === "sell" || account.state!.positions.some(p => p.assetId === row.id && Decimal.from(p.quantity).compare(0) > 0 && (kind !== "cost_basis" || p.costLots === null))).map(row => <option key={row.id} value={row.id}>{instrumentLabel(row)} · {row.currency}</option>)}{kind === "buy" ? <option value="new">{t("새 종목 추가", "Add a new instrument")}</option> : null}</CairnSelect></CairnField> : null);
  const holdingIdentity = entrySheet && tradeKind && initialSelection.assetId && asset && !photoOpen && <div className={styles.editIdentity}><span>{t("종목", "Holding")}</span><strong>{instrumentLabel(asset)}</strong><small>{asset.currency}</small></div>;
  const currencySelect = <CairnField>{t("통화", "Currency")}<CairnSelect className="cairn-form-select" value={fields.currency ?? "USD"} onChange={event => edit("currency", event.target.value)}><option>USD</option><option>KRW</option></CairnSelect></CairnField>;
  const historyEvidence = account && data && <>{label("변경 이유", "Reason for change", "reason")}
        <CairnField className={styles.confirm}><CairnCheckbox checked={fields.notInOpening === "yes"} onChange={e => edit("notInOpening",e.target.checked ? "yes" : "")} />{t("시작 잔액에 이미 포함된 거래가 아닙니다.", "This trade was not already included in the opening balance.")}</CairnField>
        <p className={styles.note}>{t("현재 수량·현금·원가와 이후 평가를 다시 계산합니다. 원래 기록은 남습니다.", "Current shares, cash, cost and later valuations will be recalculated. The original record is retained.")}</p>
        </>;
  const inSheet = editing && !compact;
  const journalFirst = embedded && !initialSelection.action;
  const records = !compact && account && data && !signedOut && <NativeLedgerRecords key={data.sessionKey + ":" + account.id} accountId={account.id} initialAssetId={journalFirst && initialSelection.accountId === account.id ? initialSelection.assetId : undefined} sessionKey={data.sessionKey} refreshKey={`${account.state?.sequence ?? 0}:${account.revision ?? 0}`} journal={embedded} onEdit={data.canWrite ? editRecord : undefined} editingDisabled={recordLookupBusy || busy || uncertain || conflict} entryHref={journalFirst && data.canWrite ? "#beta-record-entry" : undefined} locale={locale} />;
  const accountName = (row: Account) => row.name;
  if (scopedAccountId && account && !signedOut && account.id !== scopedAccountId) {
    return <CairnStatus as="div" role="status" tone="warning">
      <p>{t("선택한 계좌와 기록 대상이 달라요. 계좌를 확인해 주세요.", "The selected account and record account differ. Check the account to continue.")}</p>
      {onSwitchAccount && <CairnButton type="button" variant="secondary" onClick={()=>onSwitchAccount(account.id)}>{account.name} {t("기록 보기", "records")}</CairnButton>}
    </CairnStatus>;
  }
  return <div data-journal-first={journalFirst || undefined} data-v40-sheet-entry={!!entrySheet || undefined} className={(compact ? styles.compact : styles.page) + (embedded ? " " + styles.embedded : "")}>{!compact && navigation?.(account?.id ?? initialSelection.accountId)}<section id={compact ? undefined : "varda-main-content"} className={styles.body}>
    {!compact && !embedded ? <div className={styles.heading}><CairnPageTitle>{t("매매·현금 기록", "Trades & cash")}</CairnPageTitle><Link href={accountContextHref(homeHref ?? "/beta?currency=KRW", account?.id ?? initialSelection.accountId, reportingCurrency)}>{t("홈으로 →", "Home →")}</Link></div> : null}
    {account && !signedOut && !compact && <TradeSnapshotStatus accountId={account.id} saved={success && !savedOpening} />}
    {journalFirst && records}
    {recordLookupBusy && <p role="status">{t("거래 원본 확인 중…","Loading the original trade…")}</p>}
    {!entrySheet && <p hidden={photoOpen} className={styles.note}>{t("증권사에서 체결한 내역을 기록해요.", "Record an executed brokerage trade.")}</p>}
    {!compact && <p><Link prefetch={false} href={tradePhotoImportHref(account ? { accountId: account.id, assetId: fields.assetId, action: kind } : initialSelection, reportingCurrency, embedded)}>{t("사진으로 거래 가져오기 ↗", "Import trades from photos ↗")}</Link></p>}
    {draftWarning && <CairnStatus as="p" role="status">{t("이 브라우저에서는 입력 중인 내용을 보관할 수 없어요. 창을 닫기 전에 기록을 마쳐 주세요.", "This browser cannot retain your draft. Finish the record before closing.")}</CairnStatus>}
    {loading ? <CairnStatus as="p" role="status" className={styles.note}>{checking ? t("저장 여부 확인 중…", "Checking whether the record was saved…") : t("보유 정보를 확인하고 있어요…", "Loading your holdings…")}</CairnStatus> : null}
    {expiredOperation ? <CairnStatus as="p" role="status">{t("입력 보관 기간이 지나 저장 여부만 확인할 수 있어요. 확인될 때까지 새 거래로 다시 입력하지 마세요.", "The draft has expired. Check this operation before entering it as a new trade.")} <CairnButton variant="secondary" type="button" onClick={() => void load()} disabled={loading}>{t("저장 여부 다시 확인", "Check save status")}</CairnButton> <CairnButton variant="secondary" type="button" onClick={()=>void retireExpiredOperation()} disabled={busy||loading}>{t("미저장 요청 종료","Close an unsaved request")}</CairnButton><small>{t("이미 저장됐다면 기록을 그대로 확인합니다.","If already saved, the record is kept.")}</small></CairnStatus> : null}
    {error ? <CairnStatus as="div" tone="danger" role="alert" className={styles.error}><p>{errorMessage(error)}</p>{signedOut ? <Link prefetch={false} href={signInHref ?? "/auth/sign-in?returnTo=%2Fportfolio%2Fledger"}>{t("로그인", "Sign in")}</Link> : conflict || !data || error === "temporarily_unavailable" ? <CairnButton variant="secondary" className={`cairn-secondary ${styles.secondary}`} type="button" onClick={() => void load(true)} disabled={loading}>{t("최신 정보 확인", "Review latest holdings")}</CairnButton> : null}</CairnStatus> : null}
    {success ? <CairnStatus as="p" tone="success" role="status" className={`${styles.success} ${entryMotion.success}`}>{savedOpening ? t("잔액을 확인했어요. 선택한 거래를 이어서 기록하세요.", "Balances confirmed. Continue with your selected transaction.") : t("기록했어요. 홈에서 변경된 보유 정보를 확인할 수 있어요.", "Recorded. Your updated holdings are available on Home.")}</CairnStatus> : null}
    {data?.canWrite && !account ? <><p className={styles.note}>{t("기록할 계좌를 먼저 선택해 주세요.", "Add an account to keep these records.")}</p><Link prefetch={false} href={accountsHref ?? "/portfolio/accounts"}>{t("계좌 추가 →", "Add an account →")}</Link></> : null}
    {data && !data.canWrite && !error ? <CairnStatus as="p" role="status" className={styles.note}>{errorMessage("temporarily_unavailable")}</CairnStatus> : null}
    {!signedOut && data && uncertain && pendingPreview ? <CairnStatus as="p" role="status" className={styles.note}>{t("확인 중인 기록", "Pending record")}: {pendingPreview.at.slice(0,10)} · {pendingPreview.type} · {"quantity" in pendingPreview ? pendingPreview.quantity : ""}</CairnStatus> : null}
    {account && data?.canWrite ? <TradeEditSheet key={inSheet ? data.sessionKey + ":" + account.id + ":" + fields.replaces : "entry"} ref={inSheet ? editSheet : undefined} origin={editTrigger} active={inSheet} title={voiding ? t("기록 삭제","Delete record") : t("기록 수정","Edit record")} locked={busy || uncertain} onCancel={() => restoreNewEntry()}><CairnForm id={embedded ? "beta-record-entry" : undefined} tabIndex={embedded ? -1 : undefined} ref={entryForm} onSubmit={event=>{void submit(event,Date.now)}} className={styles.form} onFocusCapture={event => {
      const node = event.target as HTMLElement;
      if (node.matches("input, select, textarea") && node.closest("[data-trade-scroll]")) fieldFocus.current = node;
    }} noValidate>
      {editing && <header className={styles.editHeading}><div><p>{account.name} · {instrumentLabel(asset ?? {})} · {kind === "buy" ? t("매수","Buy") : t("매도","Sell")}</p><h2 data-edit-title tabIndex={-1}>{voiding ? t("기록 삭제","Delete record") : reviewOpen ? t("수정 내용 확인","Review changes") : t("기록 수정","Edit record")}</h2></div><CairnButton variant="bare" type="button" aria-label={t("닫기","Close")} disabled={busy || uncertain} onClick={cancelCorrection}><span aria-hidden="true">×</span></CairnButton></header>}
      <div className={styles.entryBody} data-trade-scroll={inSheet || !!entrySheet || undefined}>
      {account && !signedOut && compact && <TradeSnapshotStatus accountId={account.id} saved={success && !savedOpening} />}
      {editing && inSheet && error && <CairnStatus as="p" role="alert" tone="danger">{errorMessage(error)} {conflict && <CairnButton type="button" variant="secondary" onClick={() => void load(true)}>{t("최신 정보 확인","Review latest holdings")}</CairnButton>}</CairnStatus>}
      {editing && latestChanges && <CairnStatus as="div" role="status" tone="warning">
        {blocked ? t("다른 창에서 이 거래를 삭제했어요. 입력 내용은 그대로 두었어요.", "This trade was voided elsewhere. Your draft has been retained.") :
          t("다른 창의 변경 사항을 확인해 주세요. 현재 입력은 그대로 유지했어요.", "Check the latest saved record. Your draft is unchanged.")}
        {latestChanges !== "voided" && latestChanges.map(row => <p key={row.en}>{t(row.ko,row.en)} · {row.before} → {row.after}</p>)}
      </CairnStatus>}
      {editing && !blocked && !originalTrade && <CairnStatus as="p" role="status">{errorMessage("record_unavailable")} <CairnButton type="button" variant="secondary" disabled={recordLookupBusy || loading || busy || uncertain} onClick={() => void load(true)}>{t("원거래 다시 확인","Check original trade")}</CairnButton></CairnStatus>}
      <CairnFieldset hidden={editing && reviewOpen || !!entryReview} className={styles.entryFields} disabled={recordLookupBusy || busy || uncertain || blocked}>
      {voiding ? <>
        <p className={styles.recordNote}>{t("원본을 보존하고 이 거래만 계산에서 제외해요. 이후 매도 수량이나 현금이 부족하면 전체 변경을 취소해요.", "The original stays on file. This trade will be excluded from calculations only if all later balances remain valid.")}</p>
        {originalTrade && <p>{instrumentLabel(asset ?? {})} · {deletionDate} · {originalTrade.quantity} {t("주","shares")}
          {(originalTrade.executionUnitPrice || originalTrade.price) && " × " + (originalTrade.executionUnitPrice?.amount ?? originalTrade.price) + " " + originalTrade.currency}</p>}
        {label("삭제 이유","Reason for deletion","reason")}
      </> : inSheet && (kind === "buy" || kind === "sell") ? <>
        <p className={styles.recordNote}>{t("선택한 기록을 수정해요. 저장하면 이후 거래의 잔액도 다시 계산해요.","Saving this correction recalculates the balances of later trades.")}</p>
        {modeSwitch}
        <div className={styles.tradeMainGrid}><div className={styles.editIdentity}><span>{t("종목","Holding")}</span><strong>{instrumentLabel(asset ?? {})}</strong><small>{kind === "buy" ? t("매수","Buy") : t("매도","Sell")}</small></div>
        {dateOnlyTrade ? executionDateField : label("체결일·시각 · 기기 시간","Execution date and time · Device time","at","datetime-local")}</div>
        {dateOnlyTrade && executionDateHelp}
        <TradeFields kind={kind} fields={fields} unit={unit} quantity={positionFor(account,fields.assetId)?.quantity ?? "0"} edit={edit} requiredErrors={requiredErrors}/>
        <details className={styles.options}><summary>{t("시간 입력 방식","Time precision")}</summary><CairnSelect className="cairn-form-select" aria-label={t("거래 시간","Trade timing")} value={fields.timePrecision ?? "exact"} onChange={event => edit("timePrecision",event.target.value)}><option value="exact">{t("날짜와 시각","Exact time")}</option><option value="date_only">{t("날짜만 확인 · 한국시간","Date only · Korea time")}</option></CairnSelect></details>
        {historyEvidence}
      </> : <>
      {!entrySheet && ((scopedAccountId === account.id || compact && (initialSelection.accountId === account.id || !!initialSelection.assetId && initialSelection.assetId === fields.assetId)) ? <p className={styles.selectedAccount}>{embedded && t("기록할 계좌 · ", "Record account · ")}{accountName(account)}{initialSelection.assetId ? ` · ${instrumentLabel(account.assets.find(row => row.id === fields.assetId) ?? {})}` : ""}</p> : <CairnField>{t("계좌", "Account")}<CairnSelect disabled={editing} className="cairn-form-select" value={account.id} onChange={event => { setIssue(null); setLatestChanges(null); setOriginal(null); suspendedEntry.current = null; kindDrafts.current = {}; setLots([{ amount: "", currency: "USD", at: "" }]); setAccountId(event.target.value); setPendingOperation(null); setConfirmed(false); setConflict(false); setError(""); setSuccess(false); setFields({ currency: "USD", at: localNow(), assetType: "etf", inputMode: "execution", ...(tradeKind ? {timePrecision:"date_only",tradeDate:chartDate()} : {}), ...(newInstrument ? { assetId: "new" } : {}) }); }}>{activeAccounts.map(row => <option key={row.id} value={row.id}>{accountName(row)}</option>)}</CairnSelect></CairnField>)}
      {fields.replaces && !embedded && <CairnStatus as="div" role="status">{t("기존 거래 정정 중", "Correcting an existing trade")} <CairnButton type="button" variant="secondary" onClick={() => restoreNewEntry()}>{t("새 거래 초안으로 돌아가기", "Return to new trade draft")}</CairnButton></CairnStatus>}
      {account.state ? !entrySheet && accountCash : <><p className={styles.note}>{t("처음 한 번, 현재 수량과 현금 잔액을 확인해 주세요.", "First, confirm your current shares and cash balances.")}</p><div className={styles.grid}>{money("원화 현금 잔액", "KRW cash balance", "cashKrw", "KRW")}{money("달러 현금 잔액", "USD cash balance", "cashUsd", "USD")}</div><details><summary>{t("현재 보유종목 확인", "Review current holdings")}</summary><div className={styles.holdings}>{account.assets.filter(row => !row.archived).map(row => <div key={row.id}><span>{instrumentLabel(row)}</span><span>{row.quantity} · {row.currency}</span></div>)}</div><p className={styles.note}>{t("매입원가는 나중에 보완할 수 있어요.", "Acquisition costs can be added later.")}</p></details><CairnField className={styles.confirm}><CairnCheckbox checked={confirmed} onChange={event => { setConfirmed(event.target.checked); setPendingOperation(null); }} />{t("현재 보유 수량과 현금 잔액을 확인했어요.", "I have checked the current quantities and cash balances.")}</CairnField></>}
      {account.state ? <>{compact && !photoOpen && !newInstrument && !fields.historyMode ? <div className={`${styles.tradeKinds} ${styles.tradeSide}`} role="group" aria-label={t("매매 종류", "Trade side")}>{(["buy", "sell"] as const).map(side => <CairnButton key={side} variant="selection" type="button" aria-pressed={kind === side} onClick={() => changeKind(side)}>{side === "buy" ? t("매수", "Buy") : t("매도", "Sell")}</CairnButton>)}</div> : null}{!compact && !photoOpen && !editing ? <CairnField>{t("기록 종류", "Record type")}<CairnSelect disabled={!!fields.replaces} aria-label={t("기록 종류", "Record type")} className="cairn-form-select" value={kind} onChange={event => changeKind(event.target.value as EventKind)}>{EVENTS.map(([value, ko, en]) => <option key={value} value={value}>{t(ko, en)}</option>)}</CairnSelect></CairnField> : null}
        {tradeKind && !photoOpen && modeSwitch}
        {v40Entry && tradeKind && !photoOpen ? <div className={styles.tradeMainGrid}>{holdingChoice || holdingIdentity}{dateOnlyTrade ? executionDateField : !fields.historyMode && executionTimestampField}</div> : holdingChoice}
        {kind === "buy" && fields.assetId === "new" ? <CairnFormSection><legend>{t("새 종목", "New instrument")}</legend>
          <Search privateQuery disabled={busy} onSelect={choice => { setEntryEdited(true); setPendingOperation(null); setFields(previous => selectNewInstrument(previous, choice)); }} />
          {fields.ticker ? <p>{fields.name} · {fields.ticker}</p> : null}
          <details><summary>{t("직접 입력", "Enter manually")}</summary><div className={styles.grid}>{label("종목명", "Name", "name")}{label("티커", "Ticker", "ticker")}{currencySelect}<CairnField>{t("종류", "Type")}<CairnSelect className="cairn-form-select" value={fields.assetType ?? "etf"} onChange={event => edit("assetType", event.target.value)}><option value="etf">ETF</option><option value="stock">{t("개별 주식", "Stock")}</option></CairnSelect></CairnField></div></details>
        </CairnFormSection> : null}
        {["deposit", "withdraw", "dividend", "fee", "transfer", "exchange"].includes(kind) ? <div className={styles.row}>{money(kind === "exchange" ? "환전할 금액" : "금액", kind === "exchange" ? "Amount to exchange" : "Amount", "amount", currency(fields.currency ?? "USD"))}{currencySelect}</div> : null}
        {kind === "dividend" || kind === "fee" ? <CairnField>{t("해당 종목 · 선택", "Related holding · optional")}<CairnSelect className="cairn-form-select" value={fields.assetId ?? ""} onChange={event => edit("assetId", event.target.value)}><option value="">{t("계좌 공통 / 아직 모름", "Account-wide / unknown")}</option>{account.assets.filter(row => account.state!.positions.some(p => p.assetId === row.id)).map(row => <option key={row.id} value={row.id}>{instrumentLabel(row)}</option>)}</CairnSelect></CairnField> : null}
        {v40Entry && dateOnlyTrade && !photoOpen && <>
          {!entrySheet && executionDateHelp}
        </>}
        {tradeKind && !fractional && !fields.replaces && fields.assetId !== "new" ? <TradePhotoFill
          key={`${data.sessionKey}:${account.id}:${kind}:${fields.assetId ?? ""}`} accountId={account.id}
          holdings={(compact && initialSelection.assetId ? account.assets.filter(row => row.id === initialSelection.assetId) : account.assets).map(row => ({ ...row, name: row.name ?? row.ticker ?? t("종목 확인 필요", "Check holding") }))}
          selectedAssetId={fields.assetId} side={kind} serverNow={data.serverNow} readServerNow={() => new Date(nativeLedgerNow(clock.current)).toISOString()} t={t}
          existingTrades={existingPhotoFillTrades(data.trades ?? [], account.id)}
          disabled={busy || uncertain || conflict} onOpenChange={setPhotoOpen}
          onApply={photo => {
            if (busy || uncertain || conflict) return;
            setFields(previous => applyTradePhotoFields(previous, photo.assetId, photo.fields));
            setKind(photo.side); setAccountId(account.id); setEntryEdited(true); setConfirmed(false);
            setPendingOperation(null); setRequiredErrors([]); setError(""); setSuccess(false); setPhotoOpen(false);
            requestAnimationFrame(() => entryForm.current?.querySelector<HTMLInputElement>('input[name="quantity"]')?.focus());
          }} /> : null}
        {kind === "buy" || kind === "sell" ? <div className={styles.tradeFields} hidden={photoOpen}><TradeFields entrySheet={!!entrySheet} kind={kind} fields={fields} unit={unit} quantity={positionFor(account, fields.assetId)?.quantity ?? "0"} edit={edit} requiredErrors={requiredErrors} /></div> : null}
        {entrySheet && accountCash}
        {kind === "exchange" ? <>{fields.exchangeDirectionChanged && <p className={styles.note} role="status">{t("보내는 금액과 받는 금액을 맞바꿨어요. 통화와 수수료를 확인해 주세요.", "Debit and credit amounts were swapped. Check the currencies and fee.")}</p>}{money("실제로 받은 금액", "Amount actually received", "credit", fields.currency === "USD" ? "KRW" : "USD")}<details><summary>{t("환전 수수료", "Exchange fee")}</summary>{money("별도 차감 수수료", "Separately debited fee", "fee", currency(fields.currency ?? "USD"), false)}</details></> : null}
        {kind === "transfer" ? <CairnField>{t("받는 내 계좌", "My receiving account")}<CairnSelect className="cairn-form-select" value={fields.peerAccountId ?? ""} onChange={event => edit("peerAccountId", event.target.value)}><option value="">{t("계좌 선택", "Choose an account")}</option>{activeAccounts.filter(row => row.id !== account.id && row.state).map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</CairnSelect></CairnField> : null}
        {kind === "split" ? <><div className={styles.grid}>{label("변경 후 주식 수", "Shares after split", "ratioN")}{label("변경 전 주식 수", "Shares before split", "ratioD")}</div><p className={styles.note}>{t("예: 1주가 4주가 되었다면 4와 1을 입력하세요.", "For a four-for-one split, enter 4 and 1.")}</p></> : null}
        {kind === "cost_basis" ? <CairnFormSection><legend>{t("현재 보유분의 매입원가", "Cost of the current holding")}</legend><p className={styles.note}>{t("현재 남아 있는 보유분에 해당하는 금액과 실제 매입 날짜를 입력하세요. 여러 날짜라면 나누어 추가하세요.", "Enter the cost attributable to your remaining holding and its actual acquisition date. Add separate dates when needed.")}</p><div className={styles.lots} ref={costLotsRef}>{lots.map((lot, index) => <div className={styles.lot} key={index} data-cost-lot role="group" aria-label={t(`매입 근거 ${index + 1}`, `Acquisition entry ${index + 1}`)}><p>{t(`매입 근거 ${index + 1}`, `Acquisition entry ${index + 1}`)}</p><div className={styles.row}><CairnField>{t("매입원가", "Acquisition cost")}<MoneyInput aria-label={t(`매입 근거 ${index + 1} · 매입원가`, `Acquisition entry ${index + 1} · Cost`)} value={lot.amount} allowDecimals={lot.currency === "USD"} onValueChange={value => { setLots(previous => previous.map((row, i) => i === index ? { ...row, amount: value } : row)); setPendingOperation(null); }} /></CairnField><CairnField>{t("통화", "Currency")}<CairnSelect aria-label={t(`매입 근거 ${index + 1} · 통화`, `Acquisition entry ${index + 1} · Currency`)} className="cairn-form-select" value={lot.currency} onChange={event => { setLots(previous => previous.map((row, i) => i === index ? { ...row, currency: event.target.value as Currency } : row)); setPendingOperation(null); }}><option>USD</option><option>KRW</option></CairnSelect></CairnField></div><CairnField>{t("실제 매입 시각", "Acquired at")}<CairnInput aria-label={t(`매입 근거 ${index + 1} · 실제 매입 시각`, `Acquisition entry ${index + 1} · Acquired at`)} type="datetime-local" step="0.001" value={lot.at} onChange={event => { setLots(previous => previous.map((row, i) => i === index ? { ...row, at: event.target.value } : row)); setPendingOperation(null); }} /></CairnField>{lots.length > 1 ? <CairnButton variant="secondary" type="button" className={`cairn-secondary ${styles.secondary}`} aria-label={t(`매입 근거 ${index + 1} 입력 지우기`, `Remove acquisition entry ${index + 1}`)} onClick={() => { const nextIndex = Math.min(index, lots.length - 2); setLots(previous => previous.filter((_, i) => i !== index)); setPendingOperation(null); requestAnimationFrame(() => costLotsRef.current?.querySelectorAll("[data-cost-lot]")[nextIndex]?.querySelector<HTMLInputElement>("input")?.focus()); }}>{t("이 입력 지우기", "Remove this entry")}</CairnButton> : null}</div>)}</div><CairnButton variant="secondary" type="button" className={`cairn-secondary ${styles.secondary}`} onClick={() => { setLots(previous => [...previous, { amount: "", currency: unit, at: "" }]); setPendingOperation(null); }}>{t("다른 매입 날짜 추가", "Add another acquisition date")}</CairnButton></CairnFormSection> : null}
      </> : null}
      {account.state && tradeKind && !v40Entry && !photoOpen && (dateOnlyTrade ? <>{executionDateField}{executionDateHelp}</> : !fields.historyMode && executionTimestampField)}
      <details hidden={photoOpen} className={styles.options} open={fields.historyMode ? true : undefined}><summary>{v40Entry ? t("체결 시각 선택", "Execution time") : t("거래일·정정", "Date & corrections")}
        {!dateShownInSheet && <span>{dateOnlyTrade ? fields.tradeDate || "—" : fields.at?.replace("T", " ").slice(0, 16) || "—"} · {dateOnlyTrade ? t("한국시간", "Korea time") : t("기기 시간", "Device time")}</span>}
      </summary>
      {account.state && (kind === "buy" || kind === "sell") ? <CairnField>{t("거래 시간", "Trade timing")}<CairnSelect className="cairn-form-select" value={fields.timePrecision ?? "exact"} onChange={event => edit("timePrecision", event.target.value)}><option value="exact">{t("날짜와 시각", "Date and time")}</option><option value="date_only">{t("날짜만 확인 · 한국시간", "Date only · Korea time")}</option></CairnSelect></CairnField> : null}
      {editing && historyEvidence}
      {dateOnlyTrade ? null
        : (!account.state || !tradeKind || fields.historyMode) ? label("기록 시각 · 기기 시간대", "Recorded at · Device time zone", "at", "datetime-local") : null}
      </details></>}
      {issue?.preceding && !voiding && <CairnField>{t("이 거래 직전의 기록","Immediately preceding record")}
        <CairnSelect value={fields.afterEventId ?? ""} required onChange={event=>edit("afterEventId",event.target.value)}>
          <option value="">{t("순서를 선택하세요","Choose the order")}</option>
          {issue.preceding.map(item=><option key={item.id} value={item.id}>{item.label}</option>)}
        </CairnSelect></CairnField>}
      </CairnFieldset>
      {summary}
      {editing && reviewOpen && <>
        <section className={styles.changes} aria-live="polite"><h3 data-review-heading={!summary || undefined} tabIndex={-1}>{t("수정 전 → 수정 후","Before → After")}</h3>
        <dl>{changes?.map(row => <div key={row.en}><dt>{t(row.ko,row.en)}</dt><dd><del>{row.before}</del> → <strong>{row.after}</strong></dd></div>)}</dl>
        <p>{affectedFrom} {t("서비스일부터 보유 수량·현금·원가와 평가를 다시 계산해요.","Subsequent holdings, cash, costs and valuations will be recalculated.")}</p>
      </section></>}
      {uncertain ? <p className={styles.note}>{t("저장 결과를 확인하지 못했어요. 같은 내용으로 다시 확인해 주세요.", "The save result is uncertain. Retry this same record to confirm it.")}</p> : null}</div><CairnFormActions hidden={photoOpen} className={styles.actions}>{(editing || entryReview) && <CairnButton type="button" variant="secondary" disabled={busy || uncertain} onClick={reviewOpen || entryReview ? returnToEntry : cancelCorrection}>{reviewOpen || entryReview ? t("다시 입력","Back to edit") : t("취소","Cancel")}</CairnButton>}<CairnButton variant="primary" className={`cairn-primary ${styles.primary}`} type="submit" disabled={photoOpen || recordLookupBusy || busy || loading || conflict || signedOut || blocked || editing && !uncertain && (!originalTrade || changes?.length === 0) || !!fields.historyMode && fields.assetId === "new"}>{busy ? (uncertain ? t("저장 여부 확인 중…","Checking save status…") : t("기록 중…", "Saving…")) : uncertain ? t("저장 여부 확인·재시도","Check save / retry") : editing ? reviewOpen ? voiding ? t("삭제 확정","Confirm deletion") : t("수정 저장","Save correction") : t("변경 내용 확인","Review changes") : entrySheet && account.state && !entryReview ? t("기록 확인","Review trade") : account.state ? kind === "buy" ? t("매수 기록 저장", "Save buy record") : kind === "sell" ? t("매도 기록 저장", "Save sell record") : t("기록하기", "Save record") : t("잔액 확인 후 계속", "Confirm balances and continue")}</CairnButton>{!compact && !editing ? <Link href={accountContextHref(homeHref ?? "/beta?currency=KRW", account?.id ?? initialSelection.accountId, reportingCurrency)}>{t("나중에 하기", "Later")}</Link> : null}</CairnFormActions>
    </CairnForm></TradeEditSheet> : null}
    {!journalFirst && records}
  </section></div>;
}

function positionFor(account: Account, assetId: string) { return account.state?.positions.find(row => row.assetId === assetId); }

// Use only the validated ledger event. An unconfirmed cost is not an explicit zero.
function renderTradeSummary(trade: NativeTradeInput, name: string, date: string, intent: "create" | "edit" | "void", t: (ko: string, en: string) => string) {
  const resolved = resolveNativeTrade(trade);
  const cash = tradeCashAmount(trade);
  const total = resolved.calculatedConsideration ?? resolved.settlement;
  const order = trade.fractionalOrder;
  const money = (value?: { amount: string; currency: Currency } | null) => value
    ? nativeRecordNumber(value.amount) + " " + value.currency
    : t("미확인", "Unconfirmed");
  const amountLabel = trade.executionTotal ? t("입력한 체결금액", "Reported consideration")
    : resolved.calculatedConsideration ? t("계산한 체결금액", "Calculated consideration")
    : t("정산 기준금액", "Settlement before costs");
  return <section className={styles.reviewSummary} aria-live="polite">
    <h3 tabIndex={-1} data-entry-review={intent === "create" || undefined} data-review-heading={intent !== "create" || undefined}>
      {intent === "create" ? t("기록 내용 확인","Review trade") : intent === "void" ? t("삭제할 거래를 확인해 주세요","Review the trade to delete") : t("수정할 내용을 확인해 주세요","Review changes")}
    </h3>
    <div className={styles.reviewIdentity}>
      <span data-side={trade.type}>{trade.type === "buy" ? t("매수","Buy") : t("매도","Sell")}</span>
      {order && <small className={styles.fractionalBadge}>{t("소수점", "Fractional")}</small>}
      <strong>{name}</strong>
    </div>
    <p className={styles.note}>{amountLabel} · {t("수수료·세금 제외","Excluding fees and taxes")}</p>
    {total && <strong>{nativeRecordNumber(total.amount, total.currency === "USD" ? 2 : 0)} <small>{total.currency}</small></strong>}
    <div className={styles.reviewGroup}>
      <h4>{t("주문과 체결","Order and execution")}</h4>
      <dl>
        {order && <div><dt>{t("원화 주문금액","KRW order amount")}</dt><dd>{nativeRecordNumber(order.amountKrw)} KRW</dd></div>}
        <div><dt>{t("실제 체결수량","Executed quantity")}</dt><dd>{nativeRecordNumber(trade.quantity)} {t("주","shares")}</dd></div>
        {resolved.executionUnitPrice && <div><dt>{t("체결 단가","Execution price")}</dt><dd>{money(resolved.executionUnitPrice)}</dd></div>}
        {order?.reportedFxRate && <div><dt>{t("실제 적용환율","Reported exchange rate")}</dt><dd>{nativeRecordNumber(order.reportedFxRate)} KRW/USD</dd></div>}
        <div><dt>{t("체결일","Execution date")}</dt><dd>{date}</dd></div>
      </dl>
    </div>
    <div className={styles.reviewGroup}>
      <h4>{t("현금 증빙과 비용","Settlement and costs")}</h4>
      <dl>
        <div><dt>{t("정산 기준금액","Settlement before costs")}</dt><dd>{money(cash?.gross)}</dd></div>
        <div><dt>{t("수수료","Fee")}</dt><dd>{money(trade.fee)}</dd></div>
        <div><dt>{t("세금","Tax")}</dt><dd>{money(trade.tax)}</dd></div>
        <div><dt>{trade.type === "buy" ? t("계산한 순출금액","Calculated net debit") : t("계산한 순입금액","Calculated net credit")}</dt>
          <dd>{money(cash?.costsKnown ? cash.cash : null)}</dd></div>
      </dl>
      {!!cash?.separateCosts.length && <p>{t("다른 통화로 낸 비용은 위 순입출금액과 별도예요.","Costs paid in another currency are separate from this cash amount.")}</p>}
    </div>
    <div className={styles.reviewGroup}><h4>{t("메모","Memo")}</h4><p>{trade.memo || t("없음","None")}</p></div>
  </section>;
}
