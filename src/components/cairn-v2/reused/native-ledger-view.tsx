"use client";
import { LedgerMonth } from "@/components/ledger-month";
import { currentKstDate } from "@/lib/current-kst-date";
import { correctionReceipt, editReceipt, receiptEvent } from "@/lib/native-income-form";
import { IncomePhoto } from "./native-income-photo";
import { TradeSnapshotStatus } from "@/components/trade-snapshot-status";
import type { TradeReplayIssue } from "@/lib/native-ledger-replay";
import { nativeRecordNumber, type NativeLedgerRecord } from "@/lib/native-ledger-records";
import { instrumentLabel } from "@/lib/instrument-display";
import { plannedTradeFields, type ContributionTradeDraft } from "@/lib/cairn-v2/contribution-trade-draft";
import { isKrxGoldManualInstrumentCandidate } from "@/lib/market-data/manual-asset-price";
import { Button as CairnButton, Checkbox as CairnCheckbox, FactList, InfoDisclosure, StatusPill, ValidationMessage, Field as CairnField, Fieldset as CairnFieldset, Form as CairnForm, Input as CairnInput, PageTitle as CairnPageTitle, Select as CairnSelect, FormActions as CairnFormActions, FormSection as CairnFormSection, Status as CairnStatus } from "@/components/cairn-ui";


import Link from "next/link";
import { OnboardingInstrumentSearch as InstrumentSearch } from "./onboarding-instrument-search";
import { nativeDateOnlyAt, nativeTradeServiceDate, nativeTradeTimeAllowed, resolveStoredNativeTrade, type NativeDateEvidence, type NativeTradeInput } from "../../../lib/native-portfolio-ledger";
import { NativeLedgerTimestamp } from "./native-ledger-timestamp";
import { NativeTradeFields } from "./native-trade-fields";
import { renderTradeAmount } from "@/components/trade-amount";
import { tradeInputFromFields } from "./native-trade-input";
import { fieldsAfterLedgerSave, resolveTradeRecordSelection, tradePhotoImportHref } from "../../../lib/trade-record-intent";
import { useEffect, useId, useRef, useState, type FormEvent, type RefObject } from "react";

import { useV42 } from "../v42/mobile";
import { MoneyInput } from "./money-input";
import { useI18n } from "./native-locale";
import { Decimal, isCurrency, moneyMinor, type Currency } from "../../../lib/money";
import type { NativeMutation } from "../../../db/queries/native-portfolio-ledger";
import { initialLedgerDraft, ledgerIncludesReceipt, readLedger, resolveLedgerSelection, type LedgerAccount as Account, type LedgerData, type LedgerReceipt } from "./native-ledger-read";
import { switchTradeEntry, type ParkedEntry } from "./native-trade-switch";
import styles from "./native-ledger-view.module.css";
import { rememberTrade, pendingTrade, forgetTrade } from "../../../lib/trade-operation-recovery";
import { photoRecovery } from "../../../lib/trade-photo-draft";
import { observeNativeLedgerClock, nativeLedgerNow, nativeLedgerLocalTime, type NativeLedgerClock } from "../../../lib/native-ledger-clock";

import { saveTradeEntry, clearTradeEntry, detachSubmittedTradeEntry, tradeEntryKey, tradeEntryStorage } from "@/lib/trade-entry-draft";
import { observeTradeBody, TradeEditSheet, type TradeEditSheetHandle } from "./trade-edit-sheet";
import { correctionDraft, newTradeDraft, tradeCorrectionChanges, type RecordedTrade, type TradeDraftInput } from "@/lib/trade-correction-draft";
import { accountContextHref } from "@/lib/portfolio-navigation-context";
import { NativeLedgerRecords } from "@/components/native-ledger-records";
import { invalidateBetaVisits, type JournalVisit } from "@/lib/cairn-v2/visit-memory";
import { editLedgerDraft, freshLedgerKindDraft, applyTradePhotoFields, selectNewInstrument } from "@/lib/ledger-form-draft";
import { existingPhotoFillTrades, readPhotoFillHistory } from "@/lib/trade-photo-ledger";
import { TradePhotoFill } from "@/components/trade-import/trade-photo-fill";
import entryMotion from "@/components/onboarding/entry-motion.module.css";

type EventKind = "buy" | "sell" | "dividend" | "fee" | "split" | "cost_basis";
type SelectionHint = { accountId?: string; assetId?: string; action?: string };
type CostField = { amount: string; currency: Currency; at: string };
type Fields = Record<string, string>;
type PendingOperation = {sessionKey:string;mutation:NativeMutation};
const EVENTS: [EventKind, string, string][] = [["buy", "매수", "Buy"], ["sell", "매도", "Sell"], ["dividend", "배당 · 분배금", "Dividend / distribution"], ["fee", "수수료·세금", "Fee / tax"], ["split", "주식 분할·병합", "Stock split"], ["cost_basis", "매입원가 보완", "Add acquisition cost"]];

function timestamp(value: string, nowMs: number) { const at = new Date(value); if (!value || !Number.isFinite(at.getTime()) || !Number.isFinite(nowMs) || at.getTime() > nowMs) throw new Error("invalid_time"); return at.toISOString(); }
function exact(value: string, currency?: Currency, positive = true) { if (!/^\d+(?:\.\d+)?$/.test(value)) throw new Error("invalid_amount"); const amount = Decimal.from(value); if (amount.compare(0) < 0 || (positive && amount.compare(0) === 0)) throw new Error("invalid_amount"); if (currency) moneyMinor(value, currency); return amount.toExactString(); }
function currency(value: string): Currency { if (!isCurrency(value)) throw new Error("invalid_currency"); return value; }

/** UI request builder only. The authenticated writer revalidates all ownership,
 * settlement precision, quantities and original dated costs independently. */
export function buildNativeLedgerMutation({ account, kind, fields, lots, operationId, newAssetId, confirmed, nowMs = Date.now() }: {
  account: Account; kind: EventKind; fields: Fields; lots: CostField[]; operationId: string; newAssetId: string; confirmed: boolean; nowMs?: number;
}): NativeMutation {
  if (!EVENTS.some(([type]) => type === kind)) throw new Error("invalid_input");
  const dateEvidence: NativeDateEvidence | undefined = account.state && (kind === "buy" || kind === "sell") && fields.timePrecision === "date_only"
    ? { precision: "date_only", reportedDate: fields.tradeDate, timeZone: "Asia/Seoul", policy: "service_day_midpoint" } : undefined;
  const base = { operationId, accountId: account.id, expectedSequence: account.state?.sequence ?? null };
  if (fields.void === "yes") {
    if (!account.state || !fields.replaces || !fields.reason?.trim()) throw new Error("correction_reason_required");
    return { ...base, history: { void:true, replaces:fields.replaces, reason:fields.reason.trim(), notInOpening:true } };
  }
  const at = account.state && (kind === "dividend" || kind === "fee") ? new Date(nowMs).toISOString() : dateEvidence ? nativeDateOnlyAt(dateEvidence.reportedDate) : timestamp(fields.at, nowMs);
  if (!nativeTradeTimeAllowed(at, dateEvidence, nowMs)) throw new Error("invalid_time");
  if (!account.state) {
    if (!confirmed) throw new Error("opening_confirmation_required");
    return { ...base, opening: { at, cashTracking: "excluded", positions: account.assets.filter(row => !row.archived).map(row => ({ assetId: row.id, currency: currency(row.currency), quantity: exact(row.quantity, undefined, false), costLots: null })) } };
  }
  if (fields.replaces && !fields.historyMode) throw new Error("invalid_input");
  const asset = account.assets.find(row => row.id === fields.assetId);
  const position = account.state.positions.find(row => row.assetId === fields.assetId);
  if (["split", "cost_basis"].includes(kind) && !position) throw new Error("holding_required");
  if (kind === "dividend" || kind === "fee") {
    const unit = currency(fields.currency);
    if (fields.assetId && !asset) throw new Error("holding_required");
    const draft = kind === "fee" ? {...fields, incomeKind:fields.incomeKind==="tax" ? "tax" : "fee"} : fields;
    return { ...base, event: receiptEvent(draft,at,unit,exact(fields.amount,unit)) };
  }
  if (kind === "buy" || kind === "sell") {
    const isNew = kind === "buy" && fields.assetId === "new";
    if (!isNew && !asset) throw new Error("holding_required");
    const unit = currency(isNew ? fields.currency : asset!.currency);
    const event = { ...tradeInputFromFields(kind, fields, unit, isNew ? newAssetId : asset!.id), at, ...(dateEvidence ? { dateEvidence } : {}) };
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

export type NativeLedgerViewProps = { journalVisit?: JournalVisit; orderDraft?: ContributionTradeDraft; mobileEntry?: boolean; parkedEntries?: RefObject<ParkedEntry[]>; recordsOnly?: boolean; entrySheet?: RefObject<TradeEditSheetHandle | null>; reportingCurrency?: Currency; embedded?: boolean; scopedAccountId?: string; onSwitchAccount?: (accountId: string) => void; homeHref?: string; signInHref?: string; accountsHref?: string; initialSelection?: SelectionHint; compact?: boolean; newInstrument?: boolean; onSaved?: () => void; onBusyChange?: (busy: boolean) => void; onPendingChange?: (pending: boolean) => void };
type LedgerSurface = Pick<ReturnType<typeof useI18n>, "locale" | "t"> & {
  navigation?: (accountId?: string) => React.ReactNode;
  TradeFields?: typeof NativeTradeFields;
  Timestamp?: typeof NativeLedgerTimestamp;
  Search?: typeof import("@/components/onboarding/instrument-search").InstrumentSearch;
};
// Keep the synchronous duplicate-submit guard and the visible preview in sync.
function usePendingOperation() {
  const pending = useRef<PendingOperation | null>(null);
  const [pendingPreview,setPreview] = useState<NativeMutation["event"]|null>(null);
  function setPendingOperation(operation:PendingOperation|null) {
    pending.current=operation;
    setPreview(operation?.mutation.event??null);
  }
  return {pending,pendingPreview,setPendingOperation};
}

export function NativeLedgerView(props: NativeLedgerViewProps) {
  return useNativeLedgerForm(props, useI18n());
}

/** Both entry points own the same draft, conflict, retry and review state.
 * The surrounding application supplies navigation and localized controls. */
export function useNativeLedgerForm({ journalVisit, initialSelection = {}, orderDraft, reportingCurrency = "KRW", compact = false, embedded = false, recordsOnly = false, scopedAccountId, onSwitchAccount, homeHref, signInHref, accountsHref, newInstrument = false, onSaved, onBusyChange, onPendingChange, entrySheet, mobileEntry, parkedEntries: sheetEntriesRef }: NativeLedgerViewProps, surface: LedgerSurface) {
  const { t, locale, navigation, TradeFields = NativeTradeFields, Timestamp = NativeLedgerTimestamp, Search = InstrumentSearch } = surface;
  const [data, setData] = useState<LedgerData | null>(null), [accountId, setAccountId] = useState("");
  const [kind, setKind] = useState<EventKind>("buy"), [fields, setFields] = useState<Fields>({ currency: "USD", assetType: "etf" });
  const costLotsRef = useRef<HTMLDivElement>(null), entryForm = useRef<HTMLFormElement>(null);
  const [lots, setLots] = useState<CostField[]>([{ amount: "", currency: "USD", at: "" }]);
  const [savedOpening, setSavedOpening] = useState(false);
  const [confirmed, setConfirmed] = useState(false), [busy, setBusy] = useState(false), [loading, setLoading] = useState(true);
  const [error, setError] = useState(""), [success, setSuccess] = useState(false), [conflict, setConflict] = useState(false);
  const [requiredErrors, setRequiredErrors] = useState<string[]>([]);
  const [signedOut, setSignedOut] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [draftWarning, setDraftWarning] = useState(false);
  const {pending,pendingPreview,setPendingOperation}=usePendingOperation();
  const [checking, setChecking] = useState(false), [expiredOperation, setExpiredOperation] = useState("");
  const session = useRef<string | null>(null), lock = useRef(false);
  const clock = useRef<NativeLedgerClock | null>(null);
  const activeRead = useRef<AbortController | null>(null);
  const requiredReceipt = useRef<LedgerReceipt | null>(null);
  const retainedDraft = useRef<{ operationId: string; accountId: string } | null>(null);
  const [entryEdited, setEntryEdited] = useState(false);
  const [photoOpen, setPhotoOpen] = useState(false);
  const [recordLookupBusy, setRecordLookupBusy] = useState(false);
  const [original, setOriginal] = useState<{ sessionKey: string; accountId: string; id: string; event: RecordedTrade } | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [entryReview, setEntryReview] = useState<NativeTradeInput | null>(null);
  const fieldFocus = useRef<HTMLElement | null>(null);
  const inputScroll = useRef(0);
  const originalLookup = useRef<AbortController | null>(null);
  const [editTrigger, setEditTrigger] = useState<{ element: HTMLElement; scrollY: number } | null>(null);
  const nonTradeDraft = useRef<{kind: EventKind; fields: Fields; accountId: string; edited: boolean; lots: CostField[]; confirmed: boolean} | null>(null);
  const editSheet = useRef<TradeEditSheetHandle>(null);
  const [scopedIssue,setIssue] = useState<{sessionKey:string; accountId:string; issue:TradeReplayIssue} | null>(null);
  const [latestChanges,setLatestChanges] = useState<ReturnType<typeof tradeCorrectionChanges> | "voided" | null>(null);
  const kindDrafts = useRef<Partial<Record<EventKind, { accountId: string; fields: Fields }>>>({});
  const formEntries = useRef<ParkedEntry[]>([]);
  const parkedEntries = sheetEntriesRef ?? formEntries;
  const suspendedEntry = useRef<(TradeDraftInput & { accountId: string }) | null>(null);
  const submission = useRef(0);
  const [monthly, setMonthly] = useState<{identity:string; month:string; open:boolean} | null>(null);
  const [incomeSaved, setIncomeSaved] = useState(false);
  const [incomeNote, setIncomeNote] = useState("");

  const entryKey = data ? tradeEntryKey(data.sessionKey, initialSelection) : null;
  const localNow = () => nativeLedgerLocalTime(nativeLedgerNow(clock.current));
  const activeAccounts = data?.accounts.filter(row => row.active !== false) ?? [];
  const account = activeAccounts.find(row => row.id === accountId) ?? (fields.replaces || accountId || initialSelection.accountId ? undefined : activeAccounts[0]);
  const issue = scopedIssue && scopedIssue.sessionKey === data?.sessionKey && scopedIssue.accountId === account?.id ? scopedIssue.issue : null;
  const paymentDate = () => currentKstDate(new Date(nativeLedgerNow(clock.current)));
  const chartDate = () => nativeTradeServiceDate(nativeLedgerNow(clock.current));
  const v40Entry = !!entrySheet || embedded;
  const tradeKind = kind === "buy" || kind === "sell";
  const receiptKind = kind === "dividend" || kind === "fee";
  const cost = kind === "fee" || fields.incomeKind === "fee" || fields.incomeKind === "tax";
  const fractional = tradeKind && fields.tradeKind === "fractional";
  const dateOnlyTrade = !!account?.state && (kind === "buy" || kind === "sell") && fields.timePrecision === "date_only";
  const asset = account?.assets.find(row => row.id === fields.assetId);
  const quantityUnit = asset && isKrxGoldManualInstrumentCandidate(asset) ? "g" : t("주", "shares");
  const unit = isCurrency(asset?.currency) && fields.assetId !== "new" ? asset.currency : isCurrency(fields.currency) ? fields.currency : "USD";
  const cachedOriginal = data?.trades?.find(row => row.id === fields.replaces && row.accountId === account?.id);
  const originalTrade = original && original.id === fields.replaces && original.sessionKey === data?.sessionKey && original.accountId === account?.id
    ? original.event : cachedOriginal && (cachedOriginal.event.type === "buy" || cachedOriginal.event.type === "sell") ? cachedOriginal.event : null;
  const editing = !!fields.replaces;
  const voiding = editing && fields.void === "yes";
  const blocked = latestChanges === "voided";
  const originalDate = originalTrade && (originalTrade.dateEvidence?.reportedDate ?? nativeTradeServiceDate(Date.parse(originalTrade.at)));
  const proposedDate = dateOnlyTrade ? fields.tradeDate : Number.isFinite(Date.parse(fields.at)) ? nativeTradeServiceDate(Date.parse(fields.at)) : "";
  // The ledger read includes a limited trade history. Only current holdings
  // are authoritative here. The writer validates the earlier position.
  const historicalTrade = !!fields.historyMode || !!fields.afterEventId || !!(data && proposedDate &&
    (proposedDate < nativeTradeServiceDate(Date.parse(data.serverNow)) ||
      (!dateOnlyTrade && account?.state && Date.parse(fields.at) < Date.parse(account.state.at))));
  const confirmationErrorId = useId();
  const openingError = !account?.state && !confirmed &&
    (requiredErrors.includes("openingConfirmation") || error === "opening_confirmation_required");
  const historyError = !!account?.state && editing && !voiding && fields.notInOpening !== "yes" &&
    (requiredErrors.includes("notInOpening") || error === "opening_confirmation_required");
  const affectedFrom = originalDate && (voiding || !proposedDate || originalDate < proposedDate) ? originalDate : proposedDate;
  let correctionReview: NativeTradeInput | null = null;
  let changes: ReturnType<typeof tradeCorrectionChanges> | null = null;
  if (voiding && originalTrade) {
    correctionReview = originalTrade;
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
    if (code === "ledger_read_failed") return success
      ? t("저장은 완료했지만 최신 보유 정보를 불러오지 못했어요. 다시 기록할 필요 없이 조회만 재시도해 주세요.", "Saved, but the latest holdings could not be loaded. Retry the refresh without recording again.")
      : t("거래 기록과 보유 정보를 불러오지 못했어요. 다시 조회해 주세요.", "Could not load trades and holdings. Try refreshing again.");
    if (code === "invalid_income") return t("날짜·금액·공제 내역과 증빙을 확인해 주세요. 미래 날짜는 기록할 수 없어요.", "Check dates, amounts, deductions and evidence. Future dates are unavailable.");
    if (code === "income_reference_used") return t("같은 증권사와 원거래 번호가 이미 있어요.", "This broker reference is already recorded.");
    if (code === "similar_income") return t("같은 날짜·금액의 기록이 있어요. 별도 건인지 확인해 주세요.", "Check whether this is a separate payment on the same date.");
    if (code === "invalid_reinvestment") return t("지급일 이후 이 계좌의 유효한 매수를 선택해 주세요.", "Select an active purchase in this account on or after payment.");
    if (code === "record_unavailable") return t("이 거래의 원본을 확인할 수 없어요. 목록을 새로고침한 뒤 다시 선택해 주세요.", "The original trade is unavailable. Refresh the list and select it again.");
    if (code === "event_time_order_invalid") return t("입력 시각이 최근 원장 기록보다 앞서요. 처음 보유 수량을 확인한 뒤의 거래인지 확인해 주세요.", "This time precedes a ledger event. Check the opening holdings and trade order.");
    if (code === "opening_confirmation_required" && fields.historyMode) return t("이 거래가 처음 확인한 보유 수량에 포함되지 않았는지 확인해 주세요.", "Confirm that this trade was not already included in the opening holdings.");
    if (code === "recovery_storage_unavailable") return t("브라우저 저장을 허용한 뒤 다시 시도해 주세요. 이 요청은 전송하지 않았어요.", "Allow browser storage before saving. This request was not sent.");
    if (code === "recovery_pending") return t("다른 창에 확인 중인 거래가 있어요. 먼저 저장 여부를 확인해 주세요.", "Another tab has a pending record. Check its save status first.");
    if (code === "opening_day_order_unknown") return t("보유 수량 기준일과 같은 날 체결했다면 기준 시각 이후의 정확한 체결 시각을 입력해 주세요.", "For a trade on the opening date, enter its exact execution time after the opening timestamp.");
    if (code === "trade_not_after_opening") return t("처음 확인한 보유 수량에 포함된 거래는 다시 넣을 수 없어요. 시작 시각 이후의 누락 거래인지 확인해 주세요.", "Check that this missing trade occurred after, and was not included in, your opening holdings.");
    if (code === "historical_order_required" || code === "historical_order_invalid") return t("같은 날 거래 순서를 확인해 주세요. 시각을 알면 정확한 시각으로 입력해 주세요.", "Confirm the order of same-day trades, or enter the exact execution time.");
    if (code === "historical_replay_invalid") return t("이후 거래와 맞지 않아 저장하지 않았어요. 날짜와 수량을 확인해 주세요.", "Later trades cannot be replayed with this change. Check dates and quantities.");
    if (code === "historical_scope_too_large") return t("연결된 원장이 한 번에 검증할 수 있는 범위를 넘었어요. 기존 기록은 유지됩니다.", "The connected history exceeds the safe replay budget. Existing records are unchanged.");
    if (code.startsWith("historical_")) return t("처음 확인한 보유 수량과 기존 종목의 거래만 정정할 수 있어요. 연결된 계좌 이력도 필요합니다.", "This change needs a verified opening, an existing instrument and complete connected-account history.");
    if (code === "sign_in_required" || code === "account_changed") return t("로그인 상태가 바뀌었어요. 다시 로그인해 주세요.", "Your sign-in changed. Please sign in again.");
    if (code === "conflict" || code === "inactive") return t("보유 정보가 바뀌었어요. 최신 내용을 확인한 후 다시 저장해 주세요.", "The account changed. Review the latest holdings before saving again.");
    if (code === "event_precedes_recorded_snapshot") return (fields.historyMode ? t("뒤에 기록된 보유 수량이 있어 입력을 유지했어요. 아래에서 처음 확인한 보유 수량과 거래 순서를 확인해 주세요.", "There is a later holdings record. Your input is retained. Check the opening holdings and transaction order below.") : t("입력한 시각 이후의 보유 수량 기록이 있어요. 과거 거래 순서를 확인해 주세요.", "A later holdings record exists. Check the trade order."));
    if (code === "correction_reason_required") return t("수정 이유를 입력해 주세요.", "Enter a reason for the correction.");
    if (code === "invalid_time" && dateOnlyTrade) return t("체결일을 확인해 주세요. 서비스일은 한국시간 오전 7시에 시작해요.", "Check the execution date. A service day starts at 7 a.m. KST.");
    if (code === "invalid_quantity") return t("수량은 0보다 커야 하고 소수점 아래 8자리까지 입력할 수 있어요.", "Enter a positive quantity with up to eight decimal places.");
    if (code === "quantity_precision_unavailable") return t("아직 7~8자리 수량을 저장할 수 없어요. 입력값은 유지됩니다. 서비스 업데이트 후 다시 시도해 주세요.", "Seven or eight decimal places are not supported yet. Your input is preserved. Retry after the update.");
    if (code === "invalid_fractional_order") return t("원화 주문금액과 적용환율을 확인해 주세요.", "Check the KRW order amount and the reported exchange rate.");
    if (code === "invalid_time") return t("거래 날짜와 시각을 확인해 주세요.", "Check the trade date and time.");
    if (code === "operation_cancelled") return t("종료한 요청이에요. 새 거래는 다시 입력해 주세요.","This request was closed. Enter a new record to continue.");
    if (code === "holding_changed") return t("보유 정보가 바뀌었어요. 창을 닫고 홈을 새로고침해 주세요.", "The holding changed. Close this window and refresh Home.");
    if (code === "opening_confirmation_required") return t("처음 보유 수량을 확인해 주세요.", "Confirm your opening holdings.");
    if (code === "invalid_memo") return t("메모는 300자 이내로 입력해 주세요.", "Keep the memo within 300 characters.");
    if (code === "insufficient_quantity" && issue?.quantity) {
      const issueAsset = account?.assets.find(row=>row.id===issue.assetId);
      const name = instrumentLabel(issueAsset ?? {});
      const grams = issueAsset && isKrxGoldManualInstrumentCandidate(issueAsset);
      const issueUnit = grams ? "g" : "주";
      return t(`${issue.date} · ${name} ${issue.quantity}${issueUnit} 매도(${issue.id.slice(-8)}) 시점에 ${issue.shortage ? issue.shortage + issueUnit + "가" : "수량이"} 부족해요. 변경을 저장하지 않았어요.`,
        `${issue.shortage ? issue.shortage + (grams ? " g short" : " shares short") : grams ? "Insufficient quantity" : "Insufficient shares"} for the ${issue.date} sale of ${issue.quantity}${grams ? " g" : ""} ${name} (${issue.id.slice(-8)}). No change was saved.`);
    }
    if (code === "insufficient_quantity") return t("보유 수량보다 많이 매도할 수 없어요.", "You cannot sell more than you hold.");
    if (code === "holding_required") return t("기록할 종목을 선택해 주세요.", "Choose a holding.");
    if (code === "temporarily_unavailable") return t("현재 이 계좌에서는 거래 입력과 수정을 이용할 수 없어요. 저장된 기록은 조회할 수 있어요.", "Trade entry and corrections are currently unavailable. Saved records can still be viewed.");
    if (code === "instrument_required") return t("종목명과 티커를 확인해 주세요.", "Check the instrument name and ticker.");
    if (code === "cost_basis_already_known") return t("원가가 아직 없는 보유종목만 보완할 수 있어요.", "Acquisition cost can only be added where it is unknown.");
    if (code === "settlement_unconfirmed") return t("체결 기록이 있는 종목은 해당 거래에서 원가를 수정해 주세요.", "Correct the acquisition cost in the original trade record.");
    if (code === "execution_evidence_conflict") return t("체결 수량과 단가, 원거래 금액을 확인해 주세요.", "Check the quantity, execution price and original amount.");
    if (code === "invalid_minor_unit") return t("금액은 원화는 정수, 달러는 소수 둘째 자리까지 입력해 주세요. 체결 단가는 그대로 유지하세요.", "Use whole KRW or USD cents. Keep the exact execution price.");
    if (["invalid_input", "invalid_request", "invalid_amount", "money_precision", "invalid_currency", "state_or_event_mismatch"].includes(code)) return t("금액·통화·수량을 확인해 주세요.", "Check amounts, currencies and quantities.");
    return t("지금은 기록을 저장할 수 없어요. 입력을 유지한 채 다시 시도할 수 있습니다.", "The record could not be saved. Your inputs are still here for retry.");
  };
  function resetSavedFields(opening: boolean) {
    // Recovery can finish during the initial load, before React renders the
    // selected buy/sell kind. Non-trade forms ignore the trade-only fields.
    const at = localNow(), tradeDate = chartDate();
    setEntryReview(null); setReviewOpen(false); setIssue(null);
    setFields(previous => ({
      ...fieldsAfterLedgerSave(previous,opening,at),
      ...(receiptKind ? { paidOn: paymentDate(),incomeKind:kind } : {}),
      ...(compact ? {assetId:previous.assetId,inputMode:"execution"} : {}),
      timePrecision:"date_only",tradeDate,
    }));
  }
  function forgetEntry() {
    setIssue(null);
    if (!fields.incomeReplaces) delete kindDrafts.current[kind];
    if (sheetEntriesRef) sheetEntriesRef.current = [];
    setEntryEdited(false);
  }
  function resumeRetainedDraft(operationId: string) {
    if (retainedDraft.current?.operationId !== operationId) return false;
    setAccountId(retainedDraft.current.accountId);
    retainedDraft.current = null;
    return true;
  }
  function clearVisibleIdentity() {
    setIssue(null); setLatestChanges(null); setOriginal(null); setReviewOpen(false);
    setEntryEdited(false);
    suspendedEntry.current = null; nonTradeDraft.current = null; kindDrafts.current = {};
    parkedEntries.current = [];
    requiredReceipt.current = null;
    retainedDraft.current = null;
    setEntryReview(null); setSignedOut(true); setData(null); session.current=null; setPendingOperation(null);
    setUncertain(false); setExpiredOperation(""); setSuccess(false); setConflict(false); setChecking(false);
    setMonthly(null); setIncomeSaved(false);
    clock.current=null; setFields({currency:"USD"}); setLots([{amount:"",currency:"USD",at:""}]);
    setAccountId(""); setConfirmed(false); setSavedOpening(false); onPendingChange?.(false);
  }
  function rejectChangedIdentity(response: Response, body: {error?:string}) {
    if(response.status===401 || response.status===403 || body.error==="account_changed") clearVisibleIdentity();
  }
  function restoreNewEntry(saved = false, readNow = Date.now) {
    submission.current++;
    setIssue(null); setConflict(false); setLatestChanges(null); setReviewOpen(false); setOriginal(null); setRequiredErrors([]);
    if (nonTradeDraft.current && nonTradeDraft.current.accountId === account?.id) {
      const previous = nonTradeDraft.current;
      nonTradeDraft.current = null;
      clearTradeEntry(tradeEntryStorage(),entryKey);
      setKind(previous.kind); setFields(previous.fields); setEntryEdited(previous.edited); setLots(previous.lots); setConfirmed(previous.confirmed);
      setPendingOperation(null); setError(""); setSuccess(saved);
      return;
    }
    const resume = !!suspendedEntry.current;
    const draft = suspendedEntry.current ?? newTradeDraft({ kind: kind === "sell" ? "sell" : "buy", fields: { currency: fields.currency ?? "USD", at: localNow(), inputMode: "execution", timePrecision:"date_only", tradeDate:chartDate() } });
    const restoredAccountId = suspendedEntry.current?.accountId ?? accountId;
    setAccountId(restoredAccountId);
    if (!resume) clearTradeEntry(tradeEntryStorage(), entryKey);
    const retained = !resume || saveTradeEntry(tradeEntryStorage(), tradeEntryKey(session.current ?? "", initialSelection), { at: readNow(), accountId: restoredAccountId, kind: draft.kind, fields: draft.fields });
    setDraftWarning(!retained);
    suspendedEntry.current = null;
    setKind(draft.kind); setFields(draft.fields.afterEventId ? {...draft.fields,afterEventId:""} : draft.fields); setEntryEdited(resume); setConfirmed(false);
    setPendingOperation(null); setError(""); setSuccess(saved);
  }
  function markSavedIncome(operation: PendingOperation) {
    const event = operation.mutation.event;
    const receipt = event?.type === "dividend" || event?.type === "fee" ? event.income : undefined;
    setIncomeSaved(!!receipt);
    setIncomeNote(receipt?.void ? t("원본을 남기고 집계에서 제외했어요.", "Original retained and removed from totals.")
      : event?.type === "fee" ? t("별도 비용을 기록했어요.", "Separate expense recorded.")
      : t("수령액을 지급월에 기록했어요.", "Income recorded in the payment month."));
    if (receipt) setMonthly({identity:operation.sessionKey + operation.mutation.accountId, month:receipt.paidOn.slice(0,7), open:true});
    return !!receipt;
  }
  async function load(rebase = false) {
    if (activeRead.current) return;
    const controller = new AbortController();
    activeRead.current = controller;
    originalLookup.current?.abort(); originalLookup.current = null; setRecordLookupBusy(false);
    setLoading(true); setError(""); setData(null);
    let readComplete = false;
    try {
      const body = await readLedger(controller.signal);
      if (controller.signal.aborted) return;
      if (session.current && session.current !== body.sessionKey) throw new Error("account_changed");
      if (requiredReceipt.current && !ledgerIncludesReceipt(body, requiredReceipt.current)) throw new Error("ledger_read_failed");
      requiredReceipt.current = null;
      clock.current = observeNativeLedgerClock(body.serverNow);
      const selection = resolveLedgerSelection(body, initialSelection);
      if ((initialSelection.accountId && selection.accountId !== initialSelection.accountId) ||
          (compact && ((initialSelection.assetId && selection.assetId !== initialSelection.assetId) || !["buy", "sell"].includes(selection.action)))) {
        setData({ ...body, canWrite: false }); setError("holding_changed"); return;
      }
      let draftAccountId = entryEdited ? accountId : "";
      const saved = pendingTrade(localStorage, body.sessionKey);
      if (!session.current) {
        if (sheetEntriesRef) sheetEntriesRef.current = sheetEntriesRef.current.filter(entry => entry.sessionKey === body.sessionKey);
        setAccountId(selection.accountId); setKind(selection.action);
        setFields(previous => ({ ...previous, inputMode: "execution", assetId: newInstrument ? "new" : selection.assetId,
          ...((selection.action === "buy" || selection.action === "sell") ? { timePrecision: "date_only", tradeDate: chartDate() } : {}) }));
        const draft = initialLedgerDraft(body, initialSelection, selection.accountId, newInstrument);
        if (draft) {
          draftAccountId = draft.accountId;
          setEntryEdited(true);
          setAccountId(draft.accountId); setKind(draft.kind); setFields(draft.fields);
          suspendedEntry.current = draft.suspended;
        } else if (compact && entrySheet && orderDraft && body.canWrite && !saved && scopedAccountId === selection.accountId) {
          const selected = body.accounts.find(row => row.active !== false && row.id === selection.accountId);
          const instrument = selected?.assets.find(row => row.id === selection.assetId);
          const planned = selected?.state && instrument && plannedTradeFields(orderDraft, {
            ...selection, currency:instrument.currency, unit:isKrxGoldManualInstrumentCandidate(instrument) ? "gram" : "share",
          });
          // Keep this suggestion in memory until the first edit. A pre-existing
          // draft or a pending save always takes precedence over the plan.
          if (planned) setFields(previous => ({...previous, ...planned}));
        }
      }
      readComplete = true;
      session.current = body.sessionKey; setSignedOut(false);
      if (!saved) setData(body);
      setFields(previous => ({ ...previous, at: previous.at ?? localNow() }));
      if (rebase && !uncertain && !saved) {
        setEntryReview(null); setReviewOpen(false); setPendingOperation(null); setConfirmed(false); setIssue(null);
        setFields(previous => previous.afterEventId ? {...previous,afterEventId:""} : previous);
        if (editing && account && body.sessionKey === data?.sessionKey) {
          const response = await fetch("/api/portfolio/ledger", {method:"POST",headers:{"Content-Type":"application/json"},credentials:"same-origin",signal:AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
            body:JSON.stringify({sessionKey:body.sessionKey,action:"readRecord",accountId:account.id,recordId:fields.replaces,latest:true})});
          const current = await response.json();
          if (controller.signal.aborted) return;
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
      if (saved) {
        setIssue(null); setChecking(true); setUncertain(true); onPendingChange?.(true);
        const operationId = "mutation" in saved ? saved.mutation.operationId : saved.operationId;
        // A submitted entry was detached at dispatch. The draft restored from
        // this tab belongs to a separate edit, even with the same instrument.
        if (!("mutation" in saved) || (scopedAccountId && saved.mutation.accountId !== scopedAccountId) ||
            (draftAccountId && (scopedAccountId || (draftAccountId === saved.mutation.accountId && !suspendedEntry.current)))) {
          retainedDraft.current ??= { operationId, accountId: draftAccountId || selection.accountId };
        }
        if ("mutation" in saved) { setPendingOperation({sessionKey:saved.sessionKey,mutation:saved.mutation}); if (saved.mutation.accountId !== accountId) setLots([{ amount: "", currency: "USD", at: "" }]); setAccountId(saved.mutation.accountId); }
        else setExpiredOperation(saved.operationId);
        const result = await fetch("/api/portfolio/ledger", { method:"POST", credentials:"same-origin", signal:AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]), headers:{"Content-Type":"application/json"},body:JSON.stringify({sessionKey:body.sessionKey,operationId}) });
        const status = await result.json();
        if (controller.signal.aborted) return;
        rejectChangedIdentity(result,status);
        if(!result.ok) throw new Error(status.error??"unavailable");
        if ((status.operationId != null && status.operationId !== operationId) ||
            (status.accountId != null && "mutation" in saved && status.accountId !== saved.mutation.accountId)) {
          throw new Error("account_changed");
        }
        if (!["committed","cancelled"].includes(status.status)) { setData(body); return; }
        const committed = status.status === "committed";
        forgetTrade(localStorage,body.sessionKey,operationId);
        setPendingOperation(null); setExpiredOperation(""); setUncertain(false); onPendingChange?.(false);
        if (!resumeRetainedDraft(operationId)) {
          setSavedOpening("mutation" in saved && !!saved.mutation.opening);
          setSuccess(committed);
          if (committed && "mutation" in saved) markSavedIncome(saved);
          forgetEntry();
          resetSavedFields(false);
          if (suspendedEntry.current || nonTradeDraft.current) restoreNewEntry(committed);
        }
        const receipt = typeof status.accountId === "string" && Number.isSafeInteger(status.sequence) && status.sequence >= 0
          ? { accountId: status.accountId, sequence: status.sequence, revision: status.revision } : null;
        if (committed && (!receipt || !ledgerIncludesReceipt(body, receipt))) {
          // Retire the write before refreshing. A failed or still-behind GET
          // must only offer another read, never a second mutation.
          requiredReceipt.current = receipt;
          readComplete = false;
          const refreshed = await readLedger(controller.signal);
          if (controller.signal.aborted) return;
          if (refreshed.sessionKey !== body.sessionKey) throw new Error("account_changed");
          if (receipt && !ledgerIncludesReceipt(refreshed, receipt)) throw new Error("ledger_read_failed");
          const current = resolveLedgerSelection(refreshed, initialSelection);
          if (current.accountId !== selection.accountId || (compact && current.assetId !== selection.assetId)) throw new Error("holding_changed");
          requiredReceipt.current = null;
          clock.current = observeNativeLedgerClock(refreshed.serverNow);
          setData(refreshed);
        } else setData(body);
      }
    } catch (cause) {
      if (controller.signal.aborted) return;
      const code = cause instanceof Error ? cause.message : "unavailable";
      if (code === "account_changed" || code === "sign_in_required") {
        clearVisibleIdentity();
        setError(code);
      } else {
        setError(readComplete ? code : "ledger_read_failed");
      }
    } finally {
      if (activeRead.current === controller) {
        activeRead.current = null;
        setLoading(false); setChecking(false);
      }
    }
  }
  useEffect(() => {
    // Initial loading is already represented by state. Queue this external read
    // so a discarded mount can cancel before issuing its authenticated request.
    let active=true;
    queueMicrotask(()=>{if(active)void load();});
    return()=>{active=false; activeRead.current?.abort(); activeRead.current=null;};
    // One initial read; accepted mutations and user retries explicitly refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    // A server rejection releases busy and persists the editable draft again.
    if (!data?.canWrite || loading || busy || uncertain || !entryEdited || !accountId || !["buy", "sell"].includes(kind)) return;
    const saved = saveTradeEntry(tradeEntryStorage(), entryKey, { at: Date.now(), accountId, kind: kind as "buy" | "sell", fields, ...(suspendedEntry.current ? { suspended: suspendedEntry.current } : {}) });
    queueMicrotask(() => setDraftWarning(!saved));
  }, [data, loading, busy, uncertain, entryEdited, entryKey, accountId, kind, fields]);
  async function retireExpiredOperation() {
    if(!data||!expiredOperation||busy||loading) return;
    setBusy(true);setError("");
    try {
      const response=await fetch("/api/portfolio/ledger",{method:"POST",credentials:"same-origin",signal:AbortSignal.timeout(15000),headers:{"Content-Type":"application/json"},body:JSON.stringify({sessionKey:data.sessionKey,operationId:expiredOperation,action:"cancel"})});
      const result=await response.json();
      rejectChangedIdentity(response,result);
      if(!response.ok||!["committed","cancelled"].includes(result.status)) throw new Error(result.error??"unavailable");
      if (result.operationId != null && result.operationId !== expiredOperation) throw new Error("unavailable");
      forgetTrade(localStorage,data.sessionKey,expiredOperation);
      setPendingOperation(null); setExpiredOperation(""); setUncertain(false); onPendingChange?.(false);
      resumeRetainedDraft(expiredOperation);
      setSuccess(result.status==="committed" && result.accountId===account?.id);
      void load();
    } catch(cause) {setError(cause instanceof Error?cause.message:"unavailable");}
    finally {setBusy(false);}
  }
  function switchAccount(id: string) {
    const destination = activeAccounts.find(row => row.id === id);
    if (!data || !account || !destination || editing || destination.id === account.id ||
        busy || uncertain || recordLookupBusy || pending.current) return;
    const blank: Fields = {
      currency: "USD", at: localNow(), assetType: "etf", inputMode: "execution",
      ...(receiptKind ? { paidOn:paymentDate(), incomeKind:kind } : {}),
      ...(tradeKind ? { timePrecision:"date_only", tradeDate:chartDate() } : {}),
      ...(newInstrument ? { assetId:"new" } : {}),
    };
    const next = tradeKind
      ? switchTradeEntry(parkedEntries.current, data.sessionKey, kind, account, fields, entryEdited, destination, blank)
      : blank;
    submission.current++;
    setIssue(null); setLatestChanges(null); setOriginal(null);
    suspendedEntry.current = null; kindDrafts.current = {}; nonTradeDraft.current = null;
    setLots([{ amount: "", currency: "USD", at: "" }]); setAccountId(id);
    setRequiredErrors([]); setPendingOperation(null); setConfirmed(false);
    setConflict(false); setError(""); setSuccess(false); setEntryEdited(next !== blank); setFields(next);
  }
  function switchInstrument(next: Fields) {
    if (!tradeKind || !account || !data || editing || busy || uncertain || recordLookupBusy || pending.current) return;
    submission.current++;
    setFields(switchTradeEntry(parkedEntries.current, data.sessionKey, kind, account, fields, entryEdited, account, next));
    setEntryEdited(true); setRequiredErrors([]); setConfirmed(false); setIssue(null);
    setPendingOperation(null); setSuccess(false); setError("");
  }
  function edit(name: string, value: string) {
    if (busy || uncertain || recordLookupBusy) return;
    if (tradeKind && fields.assetId === "new" && (name === "ticker" || name === "assetType")) {
      switchInstrument(selectNewInstrument(fields, {
        ticker: fields.ticker ?? "", name: fields.name ?? "", currency: fields.currency ?? unit,
        assetType: fields.assetType ?? "etf", [name]:value,
      }));
      return;
    }
    if (tradeKind && (name === "assetId" || (name === "currency" && fields.assetId === "new"))) {
      switchInstrument(editLedgerDraft(fields, kind, name, value, unit));
      return;
    }
    editValue(name,value);
  }
  function editValue(name:string,value:string) {
    if (busy || uncertain || recordLookupBusy) return;
    const resetOrder = ["tradeDate","timePrecision","assetId","at","atMinute"].includes(name);
    if (resetOrder) setIssue(null);
    setRequiredErrors(previous => name === "tradeKind" ? [] : previous.filter(field => field !== name));
    setEntryEdited(true);
    setFields(current => {
      if (receiptKind) return editReceipt(current,name,value);
      const previous = resetOrder && current.afterEventId ? {...current, afterEventId:""} : current;
      if (tradeKind && name === "timePrecision" && value === "date_only") {
        return { ...previous, timePrecision: value, tradeDate: previous.tradeDate || chartDate() };
      }
      return editLedgerDraft(previous, kind, name, value, unit);
    });
    setPendingOperation(null); setSuccess(false); setError("");
  }
  function sheetScroller() {
    const form = entryForm.current;
    return form?.closest<HTMLElement>("dialog[data-scroll-whole]") ?? form?.querySelector<HTMLElement>("[data-trade-scroll]");
  }
  function focusReview(selector: string) {
    if (typeof requestAnimationFrame === "undefined") return;
    inputScroll.current = sheetScroller()?.scrollTop ?? 0;
    requestAnimationFrame(() => {
      const content = sheetScroller();
      // The keyboard can close after this frame and hand scrolling back to
      // the inner body. Its input position must not carry into the review.
      if (content?.matches("dialog")) {
        content.querySelector<HTMLElement>("[data-trade-scroll]")?.scrollTo({top:0, behavior:"instant"});
      }
      content?.scrollTo({ top: 0, behavior: "instant" });
      entryForm.current?.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
      if (content?.animate && !content.matches("dialog") && !window.matchMedia("(prefers-reduced-motion: reduce)").matches
        && !content.closest('[data-reduced="true"], [data-motion="reduced"]')) {
        content.animate([{ opacity: .3, transform: "translateY(10px)" }, { opacity: 1, transform: "none" }],
          { duration: 230, easing: "ease-out" });
      }
    });
  }
  function returnToEntry() {
    submission.current++;
    setEntryReview(null); setReviewOpen(false);
    if (typeof requestAnimationFrame === "undefined") return;
    requestAnimationFrame(() => {
      sheetScroller()?.scrollTo({ top: inputScroll.current, behavior: "instant" });
      const field = fieldFocus.current;
      if (field?.isConnected) {
        field.focus({ preventScroll: true });
        const frame = sheetScroller()?.getBoundingClientRect();
        const rect = field.getBoundingClientRect();
        if (frame && (rect.top < frame.top || rect.bottom > frame.bottom)) {
          field.scrollIntoView({ block:"nearest", behavior:"instant" });
        }
      }
      else {
        const form = entryForm.current;
        // A deletion can be reviewed with its default reason and no field interaction.
        const target = form?.querySelector<HTMLElement>('[data-trade-scroll] [aria-pressed="true"]')
          ?? form?.closest("dialog")?.querySelector<HTMLElement>("[data-edit-title]");
        target?.focus({ preventScroll: true });
      }
    });
  }
  function changeKind(next: EventKind) {
    if (!account || busy || uncertain || recordLookupBusy || fields.replaces || next === kind) return;
    submission.current++;
    setIssue(null);
    const blank: Fields = {
      ...freshLedgerKindDraft(fields, next),
      ...(next === "dividend" || next === "fee" ? { paidOn: paymentDate(),incomeKind:next,assetId: initialSelection.assetId ?? "" } : {}),
      ...((next === "buy" || next === "sell") && !fields.timePrecision ? { timePrecision: "date_only", tradeDate: chartDate() } : {}),
    };
    if (sheetEntriesRef && data && tradeKind && (next === "buy" || next === "sell")) {
      // Only seed the first visit. A parked draft owns its mode and all its execution evidence.
      if (mobileEntry) blank.tradeKind = fractional ? "fractional" : "general";
      setFields(switchTradeEntry(sheetEntriesRef.current, data.sessionKey, kind, account, fields, entryEdited, account, blank, next));
    } else {
      kindDrafts.current[kind] = { accountId: account.id, fields: { ...fields, afterEventId:"" } };
      const retained = kindDrafts.current[next];
      setFields(retained?.accountId === account.id ? { ...retained.fields } : blank);
    }
    setKind(next); setEntryEdited(true); setConfirmed(false); setPendingOperation(null); setError(""); setSuccess(false);
  }
  async function submit(event: FormEvent, readNow: () => number) {
    event.preventDefault();
    const sourceSheet = editSheet.current ?? entrySheet?.current;
    if (sourceSheet && !sourceSheet.acceptsSubmission()) return;
    if (blocked || photoOpen || originalLookup.current || (!uncertain && editing && (!originalTrade || changes?.length === 0))) return;
    const form = event.currentTarget as HTMLFormElement;
    const missing = Array.from(form.elements).filter((control): control is HTMLInputElement =>
      "validity" in control && "name" in control && (control as HTMLInputElement).willValidate !== false &&
      (control as HTMLInputElement).validity.valueMissing,
    );
    setRequiredErrors(missing.map(control => control.name));
    if (missing.length) {
      let disclosure = missing[0].closest('details');
      while (disclosure) { disclosure.open = true; disclosure = disclosure.parentElement?.closest('details') ?? null; }
      const first = missing[0];
      first.focus();
      if (first.type === "checkbox") {
        requestAnimationFrame(() => {
          if (first.isConnected && document.activeElement === first) {
            first.closest("label")?.scrollIntoView({ block: "center", behavior: "instant" });
          }
        });
      }
      return;
    }
    if (editing && !uncertain && !reviewOpen) {
      try {
        if (!account || (!voiding && !changes?.length)) throw new Error("invalid_input");
        buildNativeLedgerMutation({account, kind, fields, lots, operationId:"", newAssetId:"", confirmed, nowMs:nativeLedgerNow(clock.current)});
        if (!fields.reason?.trim()) throw new Error("correction_reason_required");
        setReviewOpen(true); setError("");
        focusReview("[data-review-heading]");
      } catch (cause) { setError(cause instanceof Error ? cause.message : "invalid_input"); }
      return;
    }
    if(!data || !navigator.locks) {setError("recovery_storage_unavailable");return;}
    // Another tab can hold the lock while the user backs out of confirmation.
    const attempt = ++submission.current;
    await navigator.locks.request(`cairn:trade:${data.sessionKey}`,() => {
      if (form.isConnected === false || submission.current !== attempt) return;
      if (!sourceSheet || sourceSheet.acceptsSubmission()) return submitLocked(event,readNow());
    });
  }
  function refreshAfterSave(notifyParent: boolean) {
    // These callers close the entry sheet or remount a fresh journal. A
    // second GET here would delay them and quickly be discarded.
    if (notifyParent && onSaved) {
      setData(null);
      try { onSaved(); }
      catch { setError("ledger_read_failed"); }
    } else {
      // The saved operation is final. Release its write lock before the
      // next read finishes, keeping the form unavailable until it succeeds.
      void load();
    }
  }
  async function submitLocked(event: FormEvent, submittedAt: number) {
    event.preventDefault(); if (photoOpen || originalLookup.current || lock.current || loading || checking || expiredOperation || !account || !data?.canWrite || conflict) return;
    lock.current=true; setBusy(true); onBusyChange?.(true);
    setError(""); setSuccess(false);
    let dispatched = false;
    try {
      // Check under the same Web Lock used for the photo batch, including
      // a second submission after the compact form's review step.
      if(!pending.current && !editing && account.state && (kind==="buy" || kind==="sell") && photoRecovery(localStorage,data.sessionKey).read()){
        setError("photo_recovery_pending");
        if(typeof requestAnimationFrame==="function")requestAnimationFrame(()=>sheetScroller()?.scrollTo({top:0}));
        return;
      }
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
      if (!uncertain && tradeKind && entryEdited) {
        try {
          detachSubmittedTradeEntry(tradeEntryStorage(), entryKey, { accountId: account.id, kind, fields });
        } catch (error) {
          // No POST was issued. Keep the original fields editable.
          forgetTrade(localStorage, data.sessionKey, operation.mutation.operationId);
          setPendingOperation(null);
          throw error;
        }
      }
      if (uncertain) {
        const lookup = await fetch("/api/portfolio/ledger", {method:"POST",credentials:"same-origin",signal:AbortSignal.timeout(15000),headers:{"Content-Type":"application/json"},body:JSON.stringify({sessionKey:data.sessionKey,operationId:operation.mutation.operationId})});
        const status=await lookup.json();
        rejectChangedIdentity(lookup,status);
        if (!lookup.ok) throw new Error(status.error ?? "unavailable");
        if ((status.operationId != null && status.operationId !== operation.mutation.operationId) ||
            (status.accountId != null && status.accountId !== operation.mutation.accountId)) throw new Error("unavailable");
        if (["committed","cancelled"].includes(status.status)) {
          if (status.status === "committed") invalidateBetaVisits();
          forgetTrade(localStorage,data.sessionKey,operation.mutation.operationId);
          setPendingOperation(null); setUncertain(false); onPendingChange?.(false);
          if (resumeRetainedDraft(operation.mutation.operationId)) { void load(); return; }
          forgetEntry(); resetSavedFields(!account.state); setLots([{amount:"",currency:"USD",at:""}]);
          setSavedOpening(!!operation.mutation.opening); setSuccess(status.status==="committed");
          const paid = status.status==="committed" && markSavedIncome(operation);
          const resumeNewEntry = incomeSheet ? !!account.state : !!suspendedEntry.current || !!nonTradeDraft.current;
          if (resumeNewEntry) restoreNewEntry(status.status==="committed");
          refreshAfterSave(status.status==="committed" && !!account.state && !paid); return;
        }
      }
      // A timeout may leave the write committed even without a parent receipt.
      invalidateBetaVisits();
      onPendingChange?.(true); dispatched = true;
      const response = await fetch("/api/portfolio/ledger", { method: "POST", credentials: "same-origin", signal: AbortSignal.timeout(30_000), headers: { "Content-Type": "application/json" }, body: JSON.stringify(pending.current) });
      const body = await response.json();
      if (body.error === "temporarily_unavailable") setData(previous => previous ? { ...previous, canWrite: false } : previous);
      if (!response.ok || !["created", "existing"].includes(body.status)) {
        if (body.issue && response.status === 400) {
          setIssue({sessionKey:data.sessionKey, accountId:account.id, issue:body.issue});
          if (body.issue.preceding) { setEntryReview(null); setReviewOpen(false); }
          if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => sheetScroller()?.scrollTo({top:0}));
        }
        if ([400,409].includes(response.status) && body.error !== "account_changed") { forgetTrade(localStorage,data.sessionKey,pending.current?.mutation.operationId); setPendingOperation(null); onPendingChange?.(false); setUncertain(false); } if (response.status === 409) setConflict(true); rejectChangedIdentity(response,body); throw new Error(body.error ?? "unavailable"); }
      forgetTrade(localStorage,data.sessionKey,pending.current?.mutation.operationId);
      setPendingOperation(null); onPendingChange?.(false); setUncertain(false);
      if (resumeRetainedDraft(operation.mutation.operationId)) { void load(); return; }
      forgetEntry(); setSuccess(true); setSavedOpening(!account.state); setConfirmed(false); resetSavedFields(!account.state); setLots([{ amount: "", currency: "USD", at: "" }]);
      const resumeNewEntry = incomeSheet ? !!account.state : !!suspendedEntry.current || !!nonTradeDraft.current;
      const paid = markSavedIncome(operation);
      if (resumeNewEntry) restoreNewEntry(true);
      refreshAfterSave(!!account.state && !paid);
    } catch (cause) { if (dispatched && pending.current) setUncertain(true); if(cause instanceof Error && cause.message==="recovery_pending") {setPendingOperation(null);await load();} setError(cause instanceof Error ? cause.message : "unavailable"); }
    finally { lock.current = false; setBusy(false); onBusyChange?.(false); }
  }
  function startCorrection(row: NonNullable<LedgerData["trades"]>[number], intent?: "void") {
    if (busy || uncertain || row.accountId !== account?.id || (row.event.type !== "buy" && row.event.type !== "sell")) return;
    if (!fields.replaces) {
      if (kind === "buy" || kind === "sell") suspendedEntry.current = entryEdited ? { ...newTradeDraft({kind,fields}), accountId:account.id } : null;
      else nonTradeDraft.current = {kind,fields:{...fields},accountId:account.id,edited:entryEdited,lots,confirmed};
    }
    setOriginal({id: row.id, accountId: row.accountId, sessionKey: data!.sessionKey, event: row.event}); setReviewOpen(false); setRequiredErrors([]);
    const draft = correctionDraft(row.id, row.event);
    if (intent === "void") {
      draft.fields.void = "yes";
      draft.fields.reason = t("잘못 입력한 거래 무효화","Void an incorrect record");
      draft.fields.notInOpening = "yes";
    }
    setLatestChanges(null); setIssue(null);
    setEntryEdited(true); setKind(draft.kind); setFields(draft.fields); setConfirmed(false);
    setPendingOperation(null); setError(""); setSuccess(false);
  }
  function cancelCorrection() {
    if (editSheet.current) editSheet.current.cancel();
    else restoreNewEntry();
  }
  async function editRecord(id: string, ownerAccount: string, retainDraft = false, intent?: "void", trigger?: HTMLElement, receipt?: NativeLedgerRecord) {
    if (!data?.canWrite || account?.id !== ownerAccount || lock.current || pending.current || busy || uncertain || conflict || loading) return;
    if (receipt && trigger && receipt.id===id && receipt.accountId===ownerAccount && receipt.income) {
      if (editing || recordLookupBusy) return;
      if (!tradeKind) nonTradeDraft.current = {kind,fields:{...fields},accountId:account.id,edited:entryEdited,lots,confirmed};
      beginIncome(trigger);
      setFields(correctionReceipt(receipt,intent)); setError(""); setSuccess(false);
      return;
    }
    originalLookup.current?.abort();
    const controller = new AbortController();
    if (!retainDraft && typeof window !== "undefined") {
      // Touch browsers may not focus a tapped button. Keep its actual element
      // and the document offset before loading/replacing the inline form.
      const source = trigger ?? document.activeElement;
      setEditTrigger(source instanceof HTMLElement ? {element:source, scrollY:window.scrollY} : null);
    }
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
      if (trigger && !trigger.isConnected) return;
      if (retainDraft && fields.replaces === id) { setOriginal(row); setReviewOpen(false); }
      else startCorrection(row, intent);
    } catch (cause) { if (!controller.signal.aborted) setError(cause instanceof Error && ["sign_in_required","temporarily_unavailable"].includes(cause.message) ? cause.message : "record_unavailable"); }
    finally { if (originalLookup.current === controller) { originalLookup.current = null; setRecordLookupBusy(false); } }
  }
  useEffect(() => () => { originalLookup.current?.abort(); }, [data?.sessionKey, account?.id]);
  const label = (ko: string, en: string, name: string, type = "text") => type === "datetime-local" ? <Timestamp label={t(ko,en)} name={name} value={fields[name] ?? ""} onChange={value=>editValue(name,value)} onMinuteChange={value=>editValue("atMinute",value)} /> : <CairnField error={requiredErrors.includes(name) && !fields[name]?.trim() ? t("이 항목을 입력해 주세요.", "Complete this field.") : undefined}>{t(ko, en)}<CairnInput aria-invalid={requiredErrors.includes(name) && !fields[name]?.trim() || undefined} name={name} type={type} step={type === "datetime-local" ? "0.001" : undefined} value={fields[name] ?? ""} onChange={event => editValue(name, event.target.value)} required /></CairnField>;
  const money = (ko: string, en: string, name: string, inCurrency: Currency, required = true) => <CairnField error={requiredErrors.includes(name) && !fields[name]?.trim() ? t("금액을 입력해 주세요.", "Enter the amount.") : undefined}>{t(ko, en)} · {inCurrency}<MoneyInput name={name} aria-invalid={requiredErrors.includes(name) && !fields[name]?.trim() || undefined} aria-label={`${t(ko, en)} ${inCurrency}`} value={fields[name] ?? ""} onValueChange={value => editValue(name, value)} allowDecimals={inCurrency === "USD"} required={required} placeholder="0" /></CairnField>;
  function chooseTradeKind(value: string) {
    edit("tradeKind", value);
    sheetScroller()?.scrollTo({ top: 0, behavior: "instant" });
  }
  const mobileTrade = mobileEntry && entrySheet && !editing && tradeKind && !photoOpen;
  const reviewEntryLabel = !mobileTrade ? t("기록 확인", "Review trade")
    : kind === "buy" ? t("매수 기록 남기기", "Record purchase") : t("매도 기록 남기기", "Record sale");
  const sideSwitch = compact && !photoOpen && !newInstrument && !fields.historyMode ? <div className={`${styles.tradeKinds} ${styles.tradeSide}`} role="group" aria-label={t("매매 종류", "Trade side")}>{(["buy", "sell"] as const).map(side => <CairnButton key={side} variant="selection" type="button" aria-pressed={kind === side} onClick={() => changeKind(side)}>{side === "buy" ? t("매수", "Buy") : t("매도", "Sell")}</CairnButton>)}</div> : null;
  const modeSwitch = !(editing && (fields.inputMode === "price" || fields.inputMode === "unit")) && <div className={styles.tradeEntryModes} data-cairn-entry-modes={entrySheet && !editing ? "new" : undefined} role="group" aria-label={t("일반 또는 소수점 거래", "General or fractional trade")}>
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
    entryReview ? "create" : voiding ? "void" : "edit", t, voiding ? !!originalTrade?.dateEvidence : dateOnlyTrade,
    quantityUnit,
    voiding ? { affectedFrom, reason: fields.reason } : undefined,
  );
  const holdingChoice = account?.state && (!photoOpen && (!compact || (!initialSelection.assetId && !newInstrument)) && ["buy", "sell", "split", "cost_basis"].includes(kind) ? <CairnField error={requiredErrors.includes("assetId") ? t("종목을 선택해 주세요.", "Choose a holding.") : undefined}>{t("종목", "Holding")}<CairnSelect name="assetId" aria-label={mobileTrade ? t("종목 선택", "Choose a holding") : undefined} required aria-invalid={requiredErrors.includes("assetId") || undefined} disabled={editing} className="cairn-form-select" value={fields.assetId ?? ""} onChange={event => edit("assetId", event.target.value)}><option value="">{t("선택하세요", "Choose a holding")}</option>{account.assets.filter(row => kind === "buy" || kind === "sell" || account.state!.positions.some(p => p.assetId === row.id && Decimal.from(p.quantity).compare(0) > 0 && (kind !== "cost_basis" || p.costLots === null))).map(row => <option key={row.id} value={row.id}>{mobileTrade && row.ticker && row.currency === "USD" ? row.ticker : instrumentLabel(row) + " · " + row.currency}</option>)}{kind === "buy" ? <option value="new">{t("새 종목 추가", "Add a new instrument")}</option> : null}</CairnSelect></CairnField> : null);
  const holdingIdentity = entrySheet && tradeKind && initialSelection.assetId && asset && !photoOpen && <div className={styles.editIdentity}><span>{t("종목", "Holding")}</span><strong>{instrumentLabel(asset)}</strong><small>{asset.currency}</small></div>;
  const currencySelect = <CairnField>{t("통화", "Currency")}<CairnSelect className="cairn-form-select" value={fields.currency ?? "USD"} onChange={event => edit("currency", event.target.value)}><option>USD</option><option>KRW</option></CairnSelect></CairnField>;
  const newHolding = kind === "buy" && fields.assetId === "new" ? <CairnFormSection><legend>{t("새 종목", "New instrument")}</legend>
          <Search privateQuery disabled={busy} onSelect={choice => switchInstrument(selectNewInstrument(fields, choice))} />
          {fields.ticker ? <p>{fields.name} · {fields.ticker}</p> : null}
          <details><summary>{t("직접 입력", "Enter manually")}</summary><div className={styles.grid}>{label("종목명", "Name", "name")}<CairnField error={requiredErrors.includes("ticker") && !fields.ticker?.trim() ? t("이 항목을 입력해 주세요.", "Complete this field.") : undefined}>{t("티커","Ticker")}<CairnInput name="ticker" value={fields.ticker ?? ""} onChange={event=>edit("ticker",event.target.value)} required/></CairnField>{currencySelect}<CairnField>{t("종류", "Type")}<CairnSelect className="cairn-form-select" value={fields.assetType ?? "etf"} onChange={event => edit("assetType", event.target.value)}><option value="etf">ETF</option><option value="stock">{t("개별 주식", "Stock")}</option></CairnSelect></CairnField></div></details>
        </CairnFormSection> : null;
  const tradeDate = dateOnlyTrade ? executionDateField : !fields.historyMode && executionTimestampField;
  const historyEvidence = account && data && <>{label("변경 이유", "Reason for change", "reason")}
        <CairnField className={styles.confirm}><CairnCheckbox name="notInOpening" required aria-invalid={historyError || undefined} aria-describedby={historyError ? confirmationErrorId : undefined} checked={fields.notInOpening === "yes"} onChange={e => edit("notInOpening",e.target.checked ? "yes" : "")} />{t("처음 확인한 보유 수량에 이미 포함된 거래가 아닙니다.", "This trade was not already included in the opening holdings.")}</CairnField>
        {historyError && <ValidationMessage id={confirmationErrorId}>{errorMessage("opening_confirmation_required")}</ValidationMessage>}
        <p className={styles.note}>{t("현재 수량·원가와 이후 평가를 다시 계산합니다. 원래 기록은 남습니다.", "Current shares, cost and later valuations will be recalculated. The original record is retained.")}</p>
        </>;
  const incomeSheet = !compact && kind === "dividend" && (recordsOnly && embedded || !!fields.incomeReplaces);
  const inSheet = (editing || incomeSheet) && !compact;
  const incomeTitle = fields.incomeVoid === "yes" ? t("기록 무효화","Void record") : fields.incomeReplaces
    ? t("기록 수정","Edit record") : t("배당 · 분배금 · 비용", "Income and expenses");
  function beginIncome(trigger: HTMLElement) {
    if (!account || busy || uncertain || recordLookupBusy || pending.current || editing || conflict) return;
    if (tradeKind && entryEdited) suspendedEntry.current = { ...newTradeDraft({kind,fields}), accountId:account.id };
    setEditTrigger({ element: trigger, scrollY: window.scrollY });
    setRequiredErrors([]);
    changeKind("dividend");
  }
  const canFillPhoto = tradeKind && !fractional && !editing && fields.assetId !== "new";
  const photoImport = (!compact || mobileEntry && (!entrySheet || initialSelection.assetId || orderDraft)) && !editing && !receiptKind && <Link prefetch={false}
    href={tradePhotoImportHref(account ? { accountId: account.id, assetId: fields.assetId, action: kind } : initialSelection, reportingCurrency, embedded || !!mobileEntry)}>
    {t("사진 · CSV 가져오기", "Import photos or CSV")}
  </Link>;
  const journalFirst = embedded && !initialSelection.action;
  // Always keep correction and recovery flows reachable. Fresh trades open in the + sheet.
  const browsing = recordsOnly && journalFirst && !incomeSheet && !editing && !uncertain && !conflict && !expiredOperation && !photoOpen;
  const calendarFirst = useV42() && browsing && !success;
  const journalAsset = journalFirst && initialSelection.accountId === account?.id ? initialSelection.assetId : undefined;
  function expireLedger() {
    clearVisibleIdentity();
    setError("account_changed");
  }
  const selectedMonth = data && account && monthly?.identity === data.sessionKey + account.id ? monthly : null;
  const review = !compact && data && account && !signedOut && <LedgerMonth
      key={data.sessionKey + account.id} accountId={account.id} accountName={account.name} journal={journalFirst}
      sessionKey={data.sessionKey} sequence={account.state?.sequence ?? 0}
      today={currentKstDate(new Date(data.serverNow))} locale={locale}
      selection={selectedMonth}
      onSelect={(month,open)=>setMonthly({identity:data.sessionKey + account.id, month, open})}
      onIdentityChange={expireLedger}
      onRefresh={() => { if (!lock.current) void load(true); }}
      importLink={data.canWrite && journalFirst ? photoImport : null}
      onRecord={data.canWrite && recordsOnly && journalFirst && !editing && !conflict && !uncertain && !busy && !loading && !recordLookupBusy ? beginIncome : undefined} />;
  const records = !compact && account && data && !signedOut && <NativeLedgerRecords
    journalVisit={journalVisit}
    review={journalFirst ? review : null} reviewOpen={selectedMonth?.open}
    gramAssetIds={new Set(account.assets.filter(isKrxGoldManualInstrumentCandidate).map(row => row.id))}
    key={JSON.stringify([data.sessionKey,account.id,journalAsset])} accountId={account.id} accountName={account.name} initialAssetId={journalAsset}
    sessionKey={data.sessionKey} refreshKey={`${account.state?.sequence ?? 0}:${account.revision ?? 0}`} journal={embedded}
    onIdentityChange={expireLedger} onEdit={data.canWrite ? editRecord : undefined} editingDisabled={recordLookupBusy || busy || uncertain || conflict}
    entryHref={!recordsOnly && journalFirst && data.canWrite ? "#beta-record-entry" : undefined} locale={locale} />;
  const accountName = (row: Account) => row.name;
  if (scopedAccountId && account && !signedOut && account.id !== scopedAccountId) {
    return <CairnStatus as="div" role="status" tone="warning">
      <p>{t("선택한 계좌와 기록 대상이 달라요. 계좌를 확인해 주세요.", "The selected account and record account differ. Check the account to continue.")}</p>
      {onSwitchAccount && <CairnButton type="button" variant="secondary" onClick={()=>onSwitchAccount(account.id)}>{account.name} {t("기록 보기", "records")}</CairnButton>}
    </CairnStatus>;
  }
  const accountProgress = account && !signedOut && !compact && <TradeSnapshotStatus hideComplete={journalFirst} accountId={account.id} saved={success && !savedOpening && !incomeSaved} />;
  const snapshotStatus = account && !signedOut && compact && <TradeSnapshotStatus hideComplete={!!entrySheet} accountId={account.id} saved={success && !savedOpening && !incomeSaved} />;
  return <div data-journal-first={journalFirst || undefined} data-v40-sheet-entry={!!entrySheet || undefined} className={(compact ? styles.compact : styles.page) + (embedded ? " " + styles.embedded : "")}>{!compact && navigation?.(account?.id ?? initialSelection.accountId)}<section id={compact ? undefined : "varda-main-content"} className={styles.body}>
    {!compact && !embedded ? <div className={styles.heading}><CairnPageTitle>{t("거래 기록", "Trade records")}</CairnPageTitle><Link href={accountContextHref(homeHref ?? "/beta?currency=KRW", account?.id ?? initialSelection.accountId, reportingCurrency)}>{t("홈으로 →", "Home →")}</Link></div> : null}
    {!calendarFirst && accountProgress}
    {browsing && entryEdited && data?.canWrite && <a href="#beta-record-entry" className={styles.note}>{t("작성 중인 거래 이어서 입력", "Resume trade draft")}</a>}
    {success && incomeSaved && !signedOut && <CairnStatus as="p" tone="success" role="status">{incomeNote}</CairnStatus>}
    {!journalFirst && review}
    {journalFirst && records}
    {calendarFirst && accountProgress}
    {recordLookupBusy && <p role="status">{t("거래 원본 확인 중…","Loading the original trade…")}</p>}
    {!browsing && !entrySheet && <p hidden={photoOpen} className={styles.note}>{t("증권사에서 체결한 내역을 기록해요.", "Record an executed brokerage trade.")}</p>}
    {!browsing && (!compact || mobileEntry && account && data?.canWrite) && !account?.state && !editing && <InfoDisclosure summary={t("입력 방식 변경", "Change entry method")}>{photoImport}</InfoDisclosure>}
    {draftWarning && <CairnStatus as="p" role="status">{t("이 브라우저에서는 입력 중인 내용을 보관할 수 없어요. 창을 닫기 전에 기록을 마쳐 주세요.", "This browser cannot retain your draft. Finish the record before closing.")}</CairnStatus>}
    {loading ? <CairnStatus as="p" role="status" className={styles.note}>{checking ? t("저장 여부 확인 중…", "Checking whether the record was saved…") : t("보유 정보를 확인하고 있어요…", "Loading your holdings…")}</CairnStatus> : null}
    {expiredOperation ? <CairnStatus as="p" role="status">{t("입력 보관 기간이 지나 저장 여부만 확인할 수 있어요. 확인될 때까지 새 거래로 다시 입력하지 마세요.", "The draft has expired. Check this operation before entering it as a new trade.")} <CairnButton variant="secondary" type="button" onClick={() => void load()} disabled={loading}>{t("저장 여부 다시 확인", "Check save status")}</CairnButton> <CairnButton variant="secondary" type="button" onClick={()=>void retireExpiredOperation()} disabled={busy||loading}>{t("미저장 요청 종료","Close an unsaved request")}</CairnButton><small>{t("이미 저장됐다면 기록을 그대로 확인합니다.","If already saved, the record is kept.")}</small></CairnStatus> : null}
    {error==="photo_recovery_pending" ? <CairnStatus as="div" role="alert" tone="warning">
      <p>{t("일괄 등록한 거래의 저장 여부를 먼저 확인해 주세요. 입력한 내용은 유지됩니다.","Check the pending import first. Your input is retained.")}</p>
      <Link prefetch={false} href={tradePhotoImportHref(account ? {accountId:account.id,assetId:fields.assetId,action:kind} : initialSelection,reportingCurrency,embedded)}>{t("일괄 등록 확인","Check import")}</Link>
    </CairnStatus> : error && !(error === "opening_confirmation_required" && (openingError || historyError)) && !(inSheet && account && data?.canWrite) ? <CairnStatus as="div" tone="danger" role="alert" className={styles.error}><p>{errorMessage(error)}</p>{signedOut ? <Link prefetch={false} href={signInHref ?? "/auth/sign-in?returnTo=%2Fportfolio%2Fledger"}>{t("로그인", "Sign in")}</Link> : conflict || !data || error === "temporarily_unavailable" ? <CairnButton variant="secondary" className={`cairn-secondary ${styles.secondary}`} type="button" onClick={() => void load(true)} disabled={loading}>{t("최신 정보 확인", "Review latest holdings")}</CairnButton> : null}</CairnStatus> : null}
    {success && !incomeSaved && error !== "ledger_read_failed" ? <CairnStatus as="p" tone="success" role="status" className={`${styles.success} ${entryMotion.success}`}>{savedOpening ? t("보유 수량을 확인했어요. 선택한 거래를 이어서 기록하세요.", "Holdings confirmed. Continue with your selected transaction.") : t("기록했어요. 홈에서 변경된 보유 정보를 확인할 수 있어요.", "Recorded. Your updated holdings are available on Home.")}</CairnStatus> : null}
    {data?.canWrite && !account ? <><p className={styles.note}>{t("기록할 계좌를 먼저 선택해 주세요.", "Add an account to keep these records.")}</p><Link prefetch={false} href={accountsHref ?? "/portfolio/accounts"}>{t("계좌 추가 →", "Add an account →")}</Link></> : null}
    {data && !data.canWrite && !error ? <CairnStatus as="p" role="status" className={styles.note}>{errorMessage("temporarily_unavailable")}</CairnStatus> : null}
    {!signedOut && data && uncertain && pendingPreview ? <CairnStatus as="p" role="status" className={styles.note}>{t("확인 중인 기록", "Pending record")}: {pendingPreview.at.slice(0,10)} · {pendingPreview.type} · {"quantity" in pendingPreview ? pendingPreview.quantity : ""}</CairnStatus> : null}
    {!browsing && account && data?.canWrite ? <TradeEditSheet key={inSheet ? data.sessionKey + ":" + account.id + ":" + fields.replaces : "entry"}
      ref={inSheet ? editSheet : undefined} origin={editTrigger?.element ?? null} returnScrollY={editTrigger?.scrollY}
      active={inSheet} transient={embedded} title={incomeSheet ? incomeTitle : voiding ? t("기록 삭제","Delete record") : t("기록 수정","Edit record")}
      backStep={reviewOpen || entryReview ? returnToEntry : null}
      locked={busy || uncertain} onCancel={() => {
        if (incomeSheet && !fields.incomeReplaces) kindDrafts.current.dividend = { accountId:account.id, fields:{...fields} };
        restoreNewEntry();
      }}>
    <CairnForm id={embedded ? "beta-record-entry" : undefined} tabIndex={embedded ? -1 : undefined} ref={entryForm} onSubmit={event=>{void submit(event,Date.now)}} className={styles.form} onInputCapture={()=>{submission.current++;}} onFocusCapture={event => {
      const node = event.target as HTMLElement;
      if (node.matches("input, select, textarea") && node.closest("[data-trade-scroll]")) fieldFocus.current = node;
    }} noValidate>
      {incomeSheet && <header className={styles.editHeading} data-trade-titlebar>
        <div><p>{account.name}</p><h2 data-edit-title tabIndex={-1}>{incomeTitle}</h2></div>
        <CairnButton type="button" variant="bare" disabled={busy || uncertain} onClick={cancelCorrection} aria-label={t("닫기","Close")}>×</CairnButton>
      </header>}
      {editing && <header className={styles.editHeading} data-trade-titlebar>
        <div>
          <p>{account.name} · {instrumentLabel(asset ?? {})} · {kind === "buy" ? t("매수","Buy") : t("매도","Sell")}</p>
          <h2 data-edit-title tabIndex={-1}>{voiding ? t("기록 삭제","Delete record") : reviewOpen ? t("수정 내용 확인","Review changes") : t("기록 수정","Edit record")}</h2>
        </div>
        <CairnButton variant="bare" type="button" disabled={busy || uncertain} onClick={cancelCorrection}>
          <span className={styles.closeIcon}><span aria-hidden="true">×</span><span className="sr-only">{t("닫기","Close")}</span></span>
          <span className={styles.cancelLabel}><span className="sr-only">{voiding ? t("기록 삭제 ","Delete record · ") : t("기록 수정 ","Edit record · ")}</span>{t("취소","Cancel")}</span>
        </CairnButton>
      </header>}
      <div className={styles.entryBody} data-trade-scroll={inSheet || !!entrySheet || undefined} ref={inSheet || entrySheet ? observeTradeBody : undefined}>
      {incomeSheet && <p className={styles.editContext}>{account.name}</p>}
      {editing && inSheet && <p className={styles.editContext}>{account.name} · {instrumentLabel(asset ?? {})} · {kind === "buy" ? t("매수","Buy") : t("매도","Sell")}</p>}
      {!entrySheet && snapshotStatus}
      {inSheet && error && !(error === "opening_confirmation_required" && historyError) && <CairnStatus as="p" role="alert" tone="danger">{errorMessage(error)} {conflict && <CairnButton type="button" variant="secondary" onClick={() => void load(true)}>{t("최신 정보 확인","Review latest holdings")}</CairnButton>}</CairnStatus>}
      {editing && latestChanges && <CairnStatus as="div" role="status" tone="warning">
        {blocked ? t("다른 창에서 이 거래를 삭제했어요. 입력 내용은 그대로 두었어요.", "This trade was voided elsewhere. Your draft has been retained.") :
          t("다른 창의 변경 사항을 확인해 주세요. 현재 입력은 그대로 유지했어요.", "Check the latest saved record. Your draft is unchanged.")}
        {latestChanges !== "voided" && latestChanges.map(row => <p key={row.en}>{t(row.ko,row.en)} · {row.before} → {row.after}</p>)}
      </CairnStatus>}
      {editing && !blocked && !originalTrade && <CairnStatus as="p" role="status">{errorMessage("record_unavailable")} <CairnButton type="button" variant="secondary" disabled={recordLookupBusy || loading || busy || uncertain} onClick={() => void load(true)}>{t("원거래 다시 확인","Check original trade")}</CairnButton></CairnStatus>}
      <CairnFieldset hidden={editing && reviewOpen || !!entryReview} className={styles.entryFields} disabled={recordLookupBusy || busy || uncertain || blocked}>
      {voiding ? <>
        <p className={styles.recordNote}>{t("원본을 보존하고 이 거래만 계산에서 제외해요. 이후 매도할 수량이 부족해지면 전체 변경을 취소해요.", "The original stays on file. This trade will be excluded from calculations only if all later sales have enough shares.")}</p>
        {originalTrade && <p>{instrumentLabel(asset ?? {})} · {deletionDate} · {originalTrade.quantity} {quantityUnit}
          {(originalTrade.executionUnitPrice || originalTrade.price) && " × " + (originalTrade.executionUnitPrice?.amount ?? originalTrade.price) + " " + originalTrade.currency}</p>}
        {label("삭제 이유","Reason for deletion","reason")}
      </> : inSheet && (kind === "buy" || kind === "sell") ? <>
        <p className={styles.recordNote}>{t("선택한 기록을 수정해요. 저장하면 이후 거래의 보유 수량도 다시 계산해요.","Saving this correction recalculates subsequent holdings.")}</p>
        {modeSwitch}
        <div className={styles.tradeMainGrid}><div className={styles.editIdentity}><span>{t("종목","Holding")}</span><strong>{instrumentLabel(asset ?? {})}</strong><small>{kind === "buy" ? t("매수","Buy") : t("매도","Sell")}</small></div>
        {dateOnlyTrade ? executionDateField : label("체결일·시각 · 기기 시간","Execution date and time · Device time","at","datetime-local")}</div>
        {dateOnlyTrade && executionDateHelp}
        <TradeFields kind={kind} fields={fields} unit={unit} quantity={positionFor(account,fields.assetId)?.quantity} historical edit={edit} requiredErrors={requiredErrors}/>
        <details className={styles.options}><summary>{t("시간 입력 방식","Time precision")}</summary><CairnSelect className="cairn-form-select" aria-label={t("거래 시간","Trade timing")} value={fields.timePrecision ?? "exact"} onChange={event => edit("timePrecision",event.target.value)}><option value="exact">{t("날짜와 시각","Exact time")}</option><option value="date_only">{t("날짜만 확인 · 한국시간","Date only · Korea time")}</option></CairnSelect></details>
        {historyEvidence}
      </> : <>
      {!incomeSheet && !entrySheet && ((activeAccounts.length === 1 || scopedAccountId === account.id || compact && (initialSelection.accountId === account.id || !!initialSelection.assetId && initialSelection.assetId === fields.assetId)) ? <p className={styles.selectedAccount}>{embedded && t("기록할 계좌 · ", "Record account · ")}{accountName(account)}{initialSelection.assetId ? ` · ${instrumentLabel(account.assets.find(row => row.id === fields.assetId) ?? {})}` : ""}</p> : <CairnField>{t("계좌", "Account")}<CairnSelect disabled={editing} className="cairn-form-select" value={account.id} onChange={event => switchAccount(event.target.value)}>{activeAccounts.map(row => <option key={row.id} value={row.id}>{accountName(row)}</option>)}</CairnSelect></CairnField>)}
      {fields.replaces && !embedded && <CairnStatus as="div" role="status">{t("기존 거래 정정 중", "Correcting an existing trade")} <CairnButton type="button" variant="secondary" onClick={() => restoreNewEntry()}>{t("새 거래 초안으로 돌아가기", "Return to new trade draft")}</CairnButton></CairnStatus>}
      {!account.state && <>
        <p className={styles.note}>{t("처음 한 번, 기록할 거래를 반영하기 전의 보유 수량을 확인해 주세요.", "Confirm your holdings before the trade you want to record.")}</p>
        <div className={styles.holdings}>{account.assets.filter(row => !row.archived).map(row => <div key={row.id}><span>{instrumentLabel(row)}</span><span>{row.quantity} {isKrxGoldManualInstrumentCandidate(row) ? "g" : t("주", "shares")}</span></div>)}</div>
        {!account.assets.some(row => !row.archived) && <p className={styles.note}>{t("보유 종목이 없어요.", "No holdings.")}</p>}
        {label("보유 수량 기준 시각 · 기기 시간", "Opening holdings · device time", "at", "datetime-local")}
        <p className={styles.note}>{t("체결일만 아는 경우, 그날 한국시간 오전 7시 전의 보유 수량과 기준 시각을 확인해 주세요. 기준 시각 이후의 거래만 기록할 수 있어요.", "If you only know the trade date, confirm the holdings and their timestamp before 7 a.m. KST that day. Trades must follow the opening timestamp.")}</p>
        <CairnField className={styles.confirm}><CairnCheckbox name="openingConfirmation" required
          checked={confirmed} aria-invalid={openingError || undefined} aria-describedby={openingError ? confirmationErrorId : undefined}
          onChange={event => {
            setConfirmed(event.target.checked);
            setPendingOperation(null);
            setRequiredErrors(previous => previous.filter(field => field !== "openingConfirmation"));
            setError(previous => previous === "opening_confirmation_required" ? "" : previous);
          }} />{t("처음 보유 수량을 확인했어요.", "I have checked my opening holdings.")}</CairnField>
        {openingError && <ValidationMessage id={confirmationErrorId}>{errorMessage("opening_confirmation_required")}</ValidationMessage>}
      </>}
      {account.state ? <>
        {mobileTrade ? <div className={styles.entrySwitches}>{sideSwitch}{modeSwitch}</div> : sideSwitch}
        {fields.allocationPhase && !entryReview && !editing && <p role="status" className={styles.note}>
          {fields.allocationPhase === "settlement" ? t("결제 후 매수 초안","Post-settlement buy draft") : t("배분안 초안","Allocation draft")}
          {t(" · 체결 미확인. 실제 체결 수량과 단가를 확인해 주세요."," · Unconfirmed. Check your executed quantity and price.")}
        </p>}
        {!compact && !photoOpen && !editing && !incomeSheet ? <CairnField>{t("기록 종류", "Record type")}<CairnSelect disabled={!!fields.replaces} aria-label={t("기록 종류", "Record type")} className="cairn-form-select" value={kind} onChange={event => changeKind(event.target.value as EventKind)}>{EVENTS.map(([value, ko, en]) => <option key={value} value={value}>{t(ko, en)}</option>)}</CairnSelect></CairnField> : null}
        {!mobileTrade && <>
          {tradeKind && !photoOpen && modeSwitch}
          {v40Entry && tradeKind && !photoOpen ? <div className={styles.tradeMainGrid}>{holdingChoice || holdingIdentity}{tradeDate}</div> : holdingChoice}
          {newHolding}
        </>}
        {receiptKind && fields.incomeReplaces && <p className={styles.note}>{t("원본","Original")} · {fields.originalPaidOn} · {instrumentLabel(asset ?? {})} · {fields.originalAmount} {fields.originalCurrency}</p>}
        {receiptKind && fields.incomeVoid === "yes" && <p>{t("기존 기록은 남기고 성과 집계에서 제외해요. 연결한 매수는 유지돼요.", "The original stays on file but is excluded from returns. Linked purchases remain unchanged.")}</p>}
        {receiptKind && fields.incomeVoid !== "yes" && <>
          {kind === "dividend" && !fields.incomeReplaces && <IncomePhoto key={account.id + data.sessionKey}
            disabled={busy || uncertain || conflict} paymentDate={paymentDate} t={t} apply={values=>{
              setFields({...values,assetId:""});setEntryEdited(true);setError("");setSuccess(false);
              setPendingOperation(null);setRequiredErrors([]);
            }} />}
          <div className={styles.incomeDate}>
            <CairnField>{t("유형", "Income type")}<CairnSelect className="cairn-form-select" value={fields.incomeKind ?? "dividend"} onChange={event=>edit("incomeKind",event.target.value)}>
              {kind !== "fee" && (!fields.incomeReplaces || !cost) && <>
                <option value="dividend">{t("배당금","Dividend")}</option>
                <option value="distribution">{t("분배금","Distribution")}</option>
              </>}
              {(!fields.incomeReplaces || cost) && <>
                <option value="fee">{t("별도 수수료","Separate fee")}</option>
                <option value="tax">{t("별도 세금","Separate tax")}</option>
              </>}
            </CairnSelect></CairnField>
            {label(cost ? "비용일 · 한국시간" : "지급일 · 한국시간","Payment date · KST","paidOn","date")}
          </div>
          <div className={styles.row}>{money(cost?"금액":"세후 수령액",cost?"Amount":"Net received","amount",currency(fields.currency ?? "USD"))}{currencySelect}</div>
          {!cost && money("원천징수세액 · 선택","Withholding · optional","withholding",currency(fields.currency ?? "USD"),false)}
          {!cost && <p className={styles.note}>{t("세금은 다시 빼지 않아요. 모르면 비워 두세요.", "Tax is already deducted. Leave unknown tax blank.")}</p>}
          <CairnField>{t("해당 종목 · 선택", "Related holding · optional")}<CairnSelect className="cairn-form-select" value={fields.assetId ?? ""} onChange={event => edit("assetId", event.target.value)}>
            <option value="">{t("계좌 공통 / 아직 모름", "Account-wide / unknown")}</option>
            {account.assets.map(row => <option key={row.id} value={row.id}>{instrumentLabel(row)}</option>)}
          </CairnSelect></CairnField>
          <details className={styles.options} open={fields.incomeSource==="photo" && !fields.incomeReplaces || undefined}>
            <summary>{t("증빙 · 선택","Evidence · optional")}</summary>
            {!cost && <>
              {money("세전 지급액","Gross payment","gross",currency(fields.currency),false)}
              {money("기타 공제","Other deduction","otherDeduction",currency(fields.currency),false)}
            </>}
            {fields.currency==="USD" && <>
              {money(cost ? "실제 원화 비용" : "실제 원화 수령액",cost?"Actual KRW expense":"Actual KRW received","actualKrw","KRW",false)}
              <CairnField>{t("증빙 환율 · 원/달러","Reported FX · KRW/USD")}<CairnInput name="reportedFxRate" inputMode="decimal" value={fields.reportedFxRate??""} onChange={event=>edit("reportedFxRate",event.target.value)}/></CairnField>
            </>}
            <CairnField>{t("증권사","Broker")}<CairnInput name="broker" maxLength={32} required={!!fields.reference} value={fields.broker??""} onChange={event=>edit("broker",event.target.value)}/></CairnField>
            <CairnField>{t("원거래 번호","Broker reference")}<CairnInput name="reference" maxLength={80} required={!!fields.broker} value={fields.reference??""} onChange={event=>edit("reference",event.target.value)}/></CairnField>
            {!cost && <CairnField>{t("재투자 매수 연결","Link reinvestment")}<CairnSelect value={fields.reinvestmentId??""} onChange={event=>edit("reinvestmentId",event.target.value)}>
              <option value="">{t("연결 안 함","No linked purchase")}</option>
              {fields.reinvestmentId && !data.trades?.some(row=>row.id===fields.reinvestmentId) && <option value={fields.reinvestmentId}>{t("기존 연결 확인","Check existing link")}</option>}
              {data.trades?.map(({accountId,id,event})=>{
                if (accountId !== account.id || event.type!=="buy") return null;
                const day = event.dateEvidence?.reportedDate ?? currentKstDate(new Date(event.at));
                return day < fields.paidOn ? null : <option key={id} value={id}>
                  {day} · {instrumentLabel(account.assets.find(row=>row.id===event.assetId) ?? {})} · {event.quantity}
                </option>;
              })}
            </CairnSelect></CairnField>}
          </details>
          {cost && <CairnField className={styles.confirm}>
            <CairnCheckbox name="separateExpense" required checked={fields.separateExpense==="yes"} onChange={event=>edit("separateExpense",event.target.checked ? "yes" : "")}/>
            {t("매매·배당에 포함되지 않은 별도 비용이에요.","This expense is separate from trades and income.")}
          </CairnField>}
          {(error==="similar_income" || fields.separatePayment==="yes") && <CairnField className={styles.confirm}>
            <CairnCheckbox name="separatePayment" required checked={fields.separatePayment==="yes"} onChange={event=>edit("separatePayment",event.target.checked ? "yes" : "")}/>
            {t("같은 금액의 별도 건임을 확인했어요.","I verified this is a separate entry.")}
          </CairnField>}
          {fields.incomeSource==="photo" && !fields.incomeReplaces && <CairnField className={styles.confirm}>
            <CairnCheckbox name="photoConfirmed" required checked={fields.photoConfirmed==="yes"} onChange={event=>edit("photoConfirmed",event.target.checked ? "yes" : "")}/>
            {t("사진과 지급일·통화·실수령액을 대조했어요.","I checked the date, currency and net payment against the photo.")}
          </CairnField>}
        </>}
        {v40Entry && dateOnlyTrade && !photoOpen && <>
          {!entrySheet && executionDateHelp}
        </>}
        {kind === "buy" || kind === "sell" ? <div className={styles.tradeFields} hidden={photoOpen}><TradeFields
          grams={quantityUnit === "g"}
          mobileLayout={mobileTrade ? {
            quantityUnit,
            needsInstrument: !fields.assetId,
            instrument: fields.assetId === "new" ? fields.ticker : asset?.ticker || asset?.name || undefined,
            holding: <><div className={styles.entryHolding}>{holdingChoice || holdingIdentity}</div>{newHolding}</>,
            date: tradeDate,
          } : undefined}
          entrySheet={!!entrySheet} kind={kind} fields={fields} unit={unit} quantity={positionFor(account, fields.assetId)?.quantity} historical={historicalTrade} edit={edit} requiredErrors={requiredErrors} /></div> : null}
        {(canFillPhoto || photoImport) && <InfoDisclosure className={styles.method} summary={v40Entry && mobileEntry && canFillPhoto && !photoImport ? t("사진으로 채우기", "Fill from a photo") : t("입력 방식 변경", "Change entry method")}
          data-photo-review={photoOpen || undefined}>
          {canFillPhoto && <TradePhotoFill
          key={`${data.sessionKey}:${account.id}:${kind}:${fields.assetId ?? ""}`} accountId={account.id}
          holdings={(compact && initialSelection.assetId ? account.assets.filter(row => row.id === initialSelection.assetId) : account.assets).map(row => ({ ...row, name: row.name ?? row.ticker ?? t("종목 확인 필요", "Check holding") }))}
          selectedAssetId={fields.assetId} side={kind} serverNow={data.serverNow} readServerNow={() => new Date(nativeLedgerNow(clock.current)).toISOString()} t={t}
          existingTrades={existingPhotoFillTrades(data.trades ?? [], account.id)}
          readHistory={signal => readPhotoFillHistory(account.id, data.sessionKey, account.state!.sequence, signal)}
          disabled={busy || uncertain || conflict} onOpenChange={setPhotoOpen}
          onApply={photo => {
            if (busy || uncertain || conflict) return;
            setFields(previous => applyTradePhotoFields(previous, photo.assetId, photo.fields));
            setKind(photo.side); setAccountId(account.id); setEntryEdited(true); setConfirmed(false);
            setPendingOperation(null); setRequiredErrors([]); setError(""); setSuccess(false); setPhotoOpen(false);
            requestAnimationFrame(() => entryForm.current?.querySelector<HTMLInputElement>('input[name="quantity"]')?.focus());
          }} />}
          {!photoOpen && photoImport}
        </InfoDisclosure>}
        {kind === "split" ? <><div className={styles.grid}>{label("변경 후 주식 수", "Shares after split", "ratioN")}{label("변경 전 주식 수", "Shares before split", "ratioD")}</div><p className={styles.note}>{t("예: 1주가 4주가 되었다면 4와 1을 입력하세요.", "For a four-for-one split, enter 4 and 1.")}</p></> : null}
        {kind === "cost_basis" ? <CairnFormSection><legend>{t("현재 보유분의 매입원가", "Cost of the current holding")}</legend><p className={styles.note}>{t("현재 남아 있는 보유분에 해당하는 금액과 실제 매입 날짜를 입력하세요. 여러 날짜라면 나누어 추가하세요.", "Enter the cost attributable to your remaining holding and its actual acquisition date. Add separate dates when needed.")}</p><div className={styles.lots} ref={costLotsRef}>{lots.map((lot, index) => <div className={styles.lot} key={index} data-cost-lot role="group" aria-label={t(`매입 근거 ${index + 1}`, `Acquisition entry ${index + 1}`)}><p>{t(`매입 근거 ${index + 1}`, `Acquisition entry ${index + 1}`)}</p><div className={styles.row}><CairnField>{t("매입원가", "Acquisition cost")}<MoneyInput aria-label={t(`매입 근거 ${index + 1} · 매입원가`, `Acquisition entry ${index + 1} · Cost`)} value={lot.amount} allowDecimals={lot.currency === "USD"} onValueChange={value => { setLots(previous => previous.map((row, i) => i === index ? { ...row, amount: value } : row)); setPendingOperation(null); }} /></CairnField><CairnField>{t("통화", "Currency")}<CairnSelect aria-label={t(`매입 근거 ${index + 1} · 통화`, `Acquisition entry ${index + 1} · Currency`)} className="cairn-form-select" value={lot.currency} onChange={event => { setLots(previous => previous.map((row, i) => i === index ? { ...row, currency: event.target.value as Currency } : row)); setPendingOperation(null); }}><option>USD</option><option>KRW</option></CairnSelect></CairnField></div><CairnField>{t("실제 매입 시각", "Acquired at")}<CairnInput aria-label={t(`매입 근거 ${index + 1} · 실제 매입 시각`, `Acquisition entry ${index + 1} · Acquired at`)} type="datetime-local" step="0.001" value={lot.at} onChange={event => { setLots(previous => previous.map((row, i) => i === index ? { ...row, at: event.target.value } : row)); setPendingOperation(null); }} /></CairnField>{lots.length > 1 ? <CairnButton variant="secondary" type="button" className={`cairn-secondary ${styles.secondary}`} aria-label={t(`매입 근거 ${index + 1} 입력 지우기`, `Remove acquisition entry ${index + 1}`)} onClick={() => { const nextIndex = Math.min(index, lots.length - 2); setLots(previous => previous.filter((_, i) => i !== index)); setPendingOperation(null); requestAnimationFrame(() => costLotsRef.current?.querySelectorAll("[data-cost-lot]")[nextIndex]?.querySelector<HTMLInputElement>("input")?.focus()); }}>{t("이 입력 지우기", "Remove this entry")}</CairnButton> : null}</div>)}</div><CairnButton variant="secondary" type="button" className={`cairn-secondary ${styles.secondary}`} onClick={() => { setLots(previous => [...previous, { amount: "", currency: unit, at: "" }]); setPendingOperation(null); }}>{t("다른 매입 날짜 추가", "Add another acquisition date")}</CairnButton></CairnFormSection> : null}
      </> : null}
      {account.state && tradeKind && !v40Entry && !photoOpen && (dateOnlyTrade ? <>{executionDateField}{executionDateHelp}</> : !fields.historyMode && executionTimestampField)}
      {account.state && !receiptKind && <details hidden={photoOpen} className={styles.options} open={fields.historyMode ? true : undefined}><summary>{v40Entry ? t("체결 시각 선택", "Execution time") : t("거래일·정정", "Date & corrections")}
        {!dateShownInSheet && <span>{dateOnlyTrade ? fields.tradeDate || "—" : fields.at?.replace("T", " ").slice(0, 16) || "—"} · {dateOnlyTrade ? t("한국시간", "Korea time") : t("기기 시간", "Device time")}</span>}
      </summary>
      {tradeKind ? <CairnField>{t("거래 시간", "Trade timing")}<CairnSelect className="cairn-form-select" value={fields.timePrecision ?? "exact"} onChange={event => edit("timePrecision", event.target.value)}><option value="exact">{t("날짜와 시각", "Date and time")}</option><option value="date_only">{t("날짜만 확인 · 한국시간", "Date only · Korea time")}</option></CairnSelect></CairnField> : null}
      {editing && historyEvidence}
      {dateOnlyTrade ? null
        : (!tradeKind || fields.historyMode) ? label("기록 시각 · 기기 시간대", "Recorded at · Device time zone", "at", "datetime-local") : null}
      </details>}</>}
      {issue?.preceding && !voiding && <CairnField>{t("이 거래 직전의 기록","Immediately preceding record")}
        <CairnSelect value={fields.afterEventId ?? ""} required onChange={event=>edit("afterEventId",event.target.value)}>
          <option value="">{t("순서를 선택하세요","Choose the order")}</option>
          {issue.preceding.map(item=><option key={item.id} value={item.id}>{item.label}</option>)}
        </CairnSelect></CairnField>}
      </CairnFieldset>
      {entrySheet && snapshotStatus}
      {editing && reviewOpen && !voiding ? <>
        <section className={styles.changes} aria-live="polite">
          <h3 data-review-heading tabIndex={-1}>{t("수정 전 → 수정 후","Before → After")}</h3>
          <FactList rows={(changes ?? []).map(row => ({
            label: t(row.ko, row.en),
            value: <><del>{row.before}</del> → <strong>{row.after}</strong></>,
          }))}/>
          <p>{t(`${affectedFrom} 서비스일부터 보유 수량·원가와 평가를 다시 계산해요.`,
            `Holdings, costs and valuations will be recalculated from the ${affectedFrom} service day.`)}</p>
          <p>{t("변경 이유", "Reason for change")} · {fields.reason}</p>
        </section>
        {summary && <InfoDisclosure summary={t("수정 후 거래 전체 보기", "Full trade after correction")}>{summary}</InfoDisclosure>}
      </> : summary}
      {uncertain ? <p className={styles.note}>{t("저장 결과를 확인하지 못했어요. 같은 내용으로 다시 확인해 주세요.", "The save result is uncertain. Retry this same record to confirm it.")}</p> : null}</div><CairnFormActions hidden={photoOpen} className={styles.actions}>{(editing || entryReview) && <CairnButton type="button" variant="secondary" disabled={busy || uncertain} onClick={reviewOpen || entryReview ? returnToEntry : cancelCorrection}>{reviewOpen || entryReview ? t("다시 입력","Back to edit") : t("취소","Cancel")}</CairnButton>}<CairnButton variant="primary" className={`cairn-primary ${styles.primary}`} type="submit" disabled={photoOpen || recordLookupBusy || busy || loading || conflict || signedOut || blocked || editing && !uncertain && (!originalTrade || changes?.length === 0) || !!fields.historyMode && fields.assetId === "new"}>{busy ? (uncertain ? t("저장 여부 확인 중…","Checking save status…") : t("기록 중…", "Saving…")) : uncertain ? t("저장 여부 확인·재시도","Check save / retry") : editing ? reviewOpen ? voiding ? (error ? t("삭제 다시 시도","Retry deletion") : t("삭제 확정","Confirm deletion")) : t("수정 저장","Save correction") : voiding ? t("삭제할 거래 확인", "Review deletion") : t("변경 내용 확인","Review changes") : entrySheet && account.state && !entryReview ? reviewEntryLabel : account.state ? receiptKind ? fields.incomeVoid==="yes" ? t("무효화 확정","Confirm void") : fields.incomeReplaces ? t("수정 저장","Save correction") : cost ? t("비용 저장","Save expense") : t("수령액 저장","Save income") : kind === "buy" ? t("매수 기록 저장", "Save buy record") : kind === "sell" ? t("매도 기록 저장", "Save sell record") : t("기록하기", "Save record") : t("보유 수량 확인 후 계속", "Confirm holdings and continue")}</CairnButton>{!compact && !editing && !incomeSheet ? <Link href={accountContextHref(homeHref ?? "/beta?currency=KRW", account?.id ?? initialSelection.accountId, reportingCurrency)}>{t("나중에 하기", "Later")}</Link> : null}</CairnFormActions>
    </CairnForm></TradeEditSheet> : null}
    {!journalFirst && records}
  </section></div>;
}

function positionFor(account: Account, assetId: string) { return account.state?.positions.find(row => row.assetId === assetId); }

// Use only the validated ledger event. An unconfirmed cost is not an explicit zero.
function renderTradeSummary(trade: NativeTradeInput, name: string, date: string,
  intent: "create" | "edit" | "void", t: (ko: string, en: string) => string, dateOnly: boolean,
  quantityUnit: string,
  deletion?: { affectedFrom: string; reason: string }) {
  const resolved = resolveStoredNativeTrade(trade);
  const total = resolved.calculatedConsideration ?? resolved.settlement;
  const order = trade.fractionalOrder;
  const reportedFxRate = trade.reportedFxRate ?? order?.reportedFxRate;
  const money = (value?: { amount: string; currency: Currency } | null) => value
    ? nativeRecordNumber(value.amount) + " " + value.currency
    : t("미확인", "Unconfirmed");
  const amountLabel = trade.executionTotal ? t("입력한 체결금액", "Reported consideration")
    : resolved.calculatedConsideration ? t("계산한 체결금액", "Calculated consideration")
    : t("정산 기준금액", "Settlement before costs");
  const costs = [
    {label:t("수수료","Fee"), value:trade.fee},
    {label:t("세금","Tax"), value:trade.tax},
  ];
  const missing = [
    ...(trade.currency === "USD" && !reportedFxRate ? [t("적용환율","Exchange rate")] : []),
    ...(!resolved.settlement && !trade.netSettlementKrw ? [t("실제 결제 기준금액","Broker payment amount")] : []),
    ...costs.filter(row => !row.value).map(row => row.label),
  ];
  const showSettlement = trade.settlement && resolved.calculatedConsideration;
  return <section className={styles.reviewSummary} aria-live="polite">
    {intent !== "edit" && <h3 tabIndex={-1} data-entry-review={intent === "create" || undefined} data-review-heading={intent === "void" || undefined}>
      {intent === "create" ? t("기록 내용 확인","Review trade") : t("계산에서 제외할 거래","Review the trade to delete")}
    </h3>}
    <div className={styles.reviewIdentity}>
      <StatusPill tone={trade.type === "buy" ? "positive" : "negative"}>{trade.type === "buy" ? t("매수","Buy") : t("매도","Sell")}</StatusPill>
      {order && <StatusPill>{t("소수점", "Fractional")}</StatusPill>}
      <strong>{name}</strong>
    </div>
    {deletion && <>
      <p>{date} · {nativeRecordNumber(trade.quantity)} {quantityUnit}</p>
      <p className={styles.recordNote}>{t(
        `원본은 보존해요. 이 거래를 제외하고 ${deletion.affectedFrom} 서비스일부터 보유 수량·원가와 평가를 다시 계산해요.`,
        `The original is retained. Excluding this trade recalculates holdings, costs and valuations from the ${deletion.affectedFrom} service day.`,
      )}</p>
      <p className={styles.note}>{t("삭제 이유", "Reason for deletion")} · {deletion.reason}</p>
    </>}
    {resolved.legacyFxConflict && <CairnStatus as="p" tone="warning">{t("기존 적용환율과 정산 기준금액이 달라요. 원본을 확인해 주세요.", "The recorded FX and settlement disagree. Check the original statement.")}</CairnStatus>}
    <p className={styles.note}>{amountLabel} · {t("수수료·세금 제외","Excluding fees and taxes")}</p>
    {total && renderTradeAmount(total, t, total.currency === "USD" ? 2 : 0)}
    <div className={styles.reviewGroup}>
      <h4>{t("주문과 체결","Order and execution")}</h4>
      <FactList rows={[
        ...(order ? [{label:t("원화 주문금액","KRW order amount"), value:nativeRecordNumber(order.amountKrw) + " KRW"}] : []),
        {label:t("실제 체결수량","Executed quantity"), value:nativeRecordNumber(trade.quantity) + " " + quantityUnit},
        ...(resolved.executionUnitPrice ? [{label:t("체결 단가","Execution price"), value:money(resolved.executionUnitPrice)}] : []),
        ...(trade.orderUnitPrice ? [{label:t("주문 참고 단가","Order reference price"), value:money(trade.orderUnitPrice)}] : []),
        ...(reportedFxRate ? [{label:t("실제 적용환율","Reported exchange rate"), value:nativeRecordNumber(reportedFxRate) + " KRW/USD"}] : []),
        ...(resolved.grossKrw && (trade.executionGrossKrw || reportedFxRate) ? [{
          label:trade.executionGrossKrw ? t("원화 체결대금 · 비용 제외","Gross execution in KRW") : t("적용환율로 환산한 체결대금","Converted at reported FX"),
          value:nativeRecordNumber(resolved.grossKrw) + " KRW",
        }] : []),
        {label:t("체결일","Execution date"), value:date},
      ]}/>
    </div>
    {(showSettlement || trade.netSettlementKrw || trade.fee || trade.tax) && <div className={styles.reviewGroup}>
      <h4>{showSettlement || trade.netSettlementKrw ? t("결제 증빙과 비용","Payment and costs") : t("수수료와 세금","Fees and taxes")}</h4>
      <FactList rows={[
        ...(showSettlement ? [{label:t("정산 기준금액 · 비용 제외","Recorded settlement before costs"), value:money(trade.settlement)}] : []),
        ...(trade.netSettlementKrw ? [{label:trade.type === "buy" ? t("실제 순출금액","Net debit") : t("실제 순입금액","Net credit"), value:nativeRecordNumber(trade.netSettlementKrw) + " KRW"}] : []),
        ...costs.flatMap(({label,value}) => value ? [{label, value:money(value)}] : []),
      ]}/>
    </div>}
    {trade.memo && <div className={styles.reviewGroup}><h4>{t("메모","Memo")}</h4><p>{trade.memo}</p></div>}
    {(missing.length > 0 || dateOnly || !trade.memo) && <details className={`${styles.options} ${styles.reviewGroup}`}>
      <summary>{t("미입력 추가 정보","Unreported details")}</summary>
      <FactList rows={[
        ...(dateOnly ? [{label:t("체결 시각","Execution time"), value:t("날짜만 확인","Date only")}] : []),
        ...missing.map(label => ({label, value:t("미확인","Unconfirmed")})),
        ...(!trade.memo ? [{label:t("메모","Memo"), value:t("미입력","Not entered")}] : []),
      ]}/>
    </details>}
  </section>;
}
