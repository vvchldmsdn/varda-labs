"use client";

import { Button, DismissButton, Field, Select } from "@/components/cairn-ui";

import { lazy, Suspense, useRef, useState } from "react";
import { useI18n } from "@/components/i18n/locale-provider";
import type { BetaContext } from "@/lib/cairn-v2/navigation";
import { tradePhotoImportHref, type TradeRecordHint } from "@/lib/trade-record-intent";
import { TradeEditSheet, type TradeEditSheetHandle } from "./reused/trade-edit-sheet";
import { betaLedgerNavigation } from "./reused/native-ledger-navigation";
import type { ParkedEntry } from "./reused/native-trade-switch";
import { useV42 } from "./v42/mobile";
import css from "./mobile-workspace.module.css";

const NativeTrade = lazy(() => import("./reused/native-ledger-view").then(module => ({default:module.NativeLedgerView})));

type Props = {
  origin: HTMLElement; context: BetaContext; hint?: TradeRecordHint; writable: boolean;
  scopes: readonly {key:string; label:string}[]; onClosed: () => void; onSaved: () => void;
};

export function MobileTradeEntry({origin, context, hint, writable, scopes, onClosed, onSaved}:Props) {
  const {t} = useI18n();
  const mobileBeta = useV42();
  const [direct,setDirect] = useState(!!hint);
  const [picked, setPicked] = useState("");
  const [busy, setBusy] = useState(false);

  const sheet = useRef<TradeEditSheetHandle>(null);
  // Back returns to the method picker and unmounts the form. Keep unfinished
  // instrument drafts only for the lifetime of this entry dialog.
  const parkedEntries = useRef<ParkedEntry[]>([]);
  const accountInput = useRef<HTMLSelectElement>(null);
  const manual = useRef<HTMLButtonElement>(null);
  const accounts = scopes.filter(scope => scope.key.startsWith("account:"));
  const scopedId = context.scope.startsWith("account:") ? context.scope.slice(8) : undefined;
  const onlyId = context.scope === "all" && accounts.length === 1 ? accounts[0].key.slice(8) : "";
  const requested = hint?.accountId ?? scopedId ?? (picked || onlyId);
  const selected = accounts.find(scope => scope.key === "account:" + requested && (!scopedId || requested === scopedId));
  const selection = { accountId: requested, assetId: hint?.assetId, action: hint?.action === "sell" ? "sell" : "buy" };
  const choosing = !writable || !selected || !direct;
  const hasPrevious = writable && !hint && !!selected && (direct || !!picked);
  const previous = hasPrevious ? () => {
    if (direct) setDirect(false);
    else setPicked("");
    requestAnimationFrame(() => (direct ? manual : accountInput).current?.focus({ preventScroll:true }));
  } : null;
  return <TradeEditSheet ref={sheet} backStep={previous} active transient choice={choosing} locked={busy} title={t("매수/매도 기록","Trade entry")} origin={origin} onCancel={onClosed}>
    <div className={css.entry} data-mobile-entry={mobileBeta || undefined}>
      <header data-trade-titlebar>
        {hasPrevious && <DismissButton back label={t("이전 화면","Back")} disabled={busy} onClick={()=>sheet.current?.back()}/>}
        <div><h2 data-edit-title tabIndex={-1}>{t("매수·매도 기록","Trade entry")}</h2></div>
        {choosing || mobileBeta ? <DismissButton label={choosing ? t("닫기","Close") : t("취소","Cancel")} disabled={busy} onClick={()=>sheet.current?.cancel()}/>
          : <Button variant="bare" type="button" disabled={busy} onClick={()=>sheet.current?.cancel()}>{t("취소","Cancel")}</Button>}
      </header>
      {selected && <p className={css.entryAccount}>{selected.label}</p>}
      {!writable ? <p role="status">{t("거래 기록은 기록 권한이 있는 실제 계좌에서 사용할 수 있어요.","Trade records are available in an authorized live account.")}</p>
        : selected && !direct ? <div className={css.methods}>
          <a href={tradePhotoImportHref({accountId:requested},context.currency,true)}>{t("사진 · CSV 가져오기","Photos · CSV")}</a>
          <Button ref={manual} variant="bare" type="button" onClick={e=>{e.currentTarget.closest("dialog")?.querySelector<HTMLElement>("[data-edit-title]")?.focus();setDirect(true);}}>{t("직접 입력","Enter manually")}</Button>
        </div>
        : selected ? <Suspense fallback={<p role="status">{t("기록 입력을 준비하고 있어요…","Preparing trade entry…")}</p>}>
          <NativeTrade key={selected.key} compact mobileEntry={mobileBeta} scopedAccountId={requested} initialSelection={selection} reportingCurrency={context.currency}
            {...betaLedgerNavigation(context, undefined, selection)} onBusyChange={setBusy} onSaved={onSaved} entrySheet={sheet} parkedEntries={parkedEntries}/>
        </Suspense>
        : requested || !accounts.length ? <p role="status">{t("거래를 기록할 수 있는 계좌를 확인하지 못했어요.","No eligible account is available for this trade.")}</p>
        : <Field>{t("계좌","Account")}
          <Select ref={accountInput} value="" onChange={e => {
            setPicked(e.target.value);
            requestAnimationFrame(() => manual.current?.focus({ preventScroll:true }));
          }}><option value="">{t("계좌 선택","Select account")}</option>{accounts.map(account => <option key={account.key} value={account.key.slice(8)}>{account.label}</option>)}</Select>
        </Field>}
    </div>
  </TradeEditSheet>;
}
