"use client";

import { Button, Field, Select } from "@/components/cairn-ui";

import { lazy, Suspense, useRef, useState } from "react";
import { X } from "lucide-react";
import { useI18n } from "@/components/i18n/locale-provider";
import type { BetaContext } from "@/lib/cairn-v2/navigation";
import type { TradeRecordHint } from "@/lib/trade-record-intent";
import { TradeEditSheet, type TradeEditSheetHandle } from "./reused/trade-edit-sheet";
import { betaLedgerNavigation } from "./reused/native-ledger-navigation";
import { LocaleProvider } from "./reused/native-locale";
import css from "./mobile-workspace.module.css";

const NativeTrade = lazy(() => import("./reused/native-ledger-view").then(module => ({default:module.NativeLedgerView})));

type Props = {
  origin: HTMLElement; context: BetaContext; hint?: TradeRecordHint; writable: boolean;
  scopes: readonly {key:string; label:string}[]; onClosed: () => void; onSaved: () => void;
};

export function MobileTradeEntry({origin, context, hint, writable, scopes, onClosed, onSaved}:Props) {
  const {t, locale} = useI18n();
  const [picked, setPicked] = useState("");
  const [busy, setBusy] = useState(false);

  const sheet = useRef<TradeEditSheetHandle>(null);
  const accounts = scopes.filter(scope => scope.key.startsWith("account:"));
  const scopedId = context.scope.startsWith("account:") ? context.scope.slice(8) : undefined;
  const requested = hint?.accountId ?? scopedId ?? picked;
  const selected = accounts.find(scope => scope.key === "account:" + requested && (!scopedId || requested === scopedId));
  const selection = { accountId: requested, assetId: hint?.assetId, action: hint?.action === "sell" ? "sell" : "buy" };
  return <TradeEditSheet ref={sheet} active locked={busy} title={t("매수/매도 기록","Trade entry")} origin={origin} onCancel={onClosed}>
    <div className={css.entry}>
      <header>
        <div><p>{selected?.label ?? t("거래 기록","Trade records")}</p><h2 data-edit-title tabIndex={-1}>{t("매수·매도 기록","Trade entry")}</h2></div>
        <Button variant="bare" type="button" aria-label={t("닫기","Close")} disabled={busy} onClick={()=>sheet.current?.cancel()}><X size={16} strokeWidth={1.5} aria-hidden/></Button>
      </header>
      {!writable ? <p role="status">{t("거래 기록은 기록 권한이 있는 실제 계좌에서 사용할 수 있어요.","Trade records are available in an authorized live account.")}</p>
        : selected ? <Suspense fallback={<p role="status">{t("기록 입력을 준비하고 있어요…","Preparing trade entry…")}</p>}>
          <LocaleProvider initialLocale={locale}><NativeTrade key={selected.key} compact scopedAccountId={requested} initialSelection={selection} reportingCurrency={context.currency}
            {...betaLedgerNavigation(context, undefined, selection)} onBusyChange={setBusy} onSaved={onSaved} entrySheet={sheet}/></LocaleProvider>
        </Suspense>
        : requested || !accounts.length ? <p role="status">{t("거래를 기록할 수 있는 계좌를 확인하지 못했어요.","No eligible account is available for this trade.")}</p>
        : <Field>{t("어느 계좌의 거래인가요?","Choose the account for this trade")}
          <Select value="" onChange={e => setPicked(e.target.value)}><option value="">{t("계좌 선택","Select account")}</option>{accounts.map(account => <option key={account.key} value={account.key.slice(8)}>{account.label}</option>)}</Select>
        </Field>}
    </div>
  </TradeEditSheet>;
}
