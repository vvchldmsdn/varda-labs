"use client";

import { useEffect, useEffectEvent, useState, type ReactNode } from "react";
import { Button, FactList, Field, InfoDisclosure, Input, Status } from "@/components/cairn-ui";
import type { MonthlyValuation } from "@/lib/cairn-v2/monthly-valuation";
import type { summarizeIncome } from "@/lib/native-income";
import { nativeRecordNumber } from "@/lib/native-ledger-records";
import styles from "./ledger-month.module.css";

type Props = {
  journal?: boolean;
  accountId: string; accountName: string; sessionKey: string; sequence: number;
  today: string; locale: "ko" | "en"; importLink: ReactNode;
  selection: {month:string; open:boolean} | null;
  onSelect: (month: string, open:boolean) => void;
  onIdentityChange: () => void; onRefresh: () => void; onRecord?: (trigger: HTMLElement) => void;
};
type Report = {
  income: (ReturnType<typeof summarizeIncome> & {fxFailed: boolean}) | null;
  valuation: MonthlyValuation | null;
  incomeKrw: number | null;
};
type Translate = (ko: string, en: string) => string;

export function LedgerMonth(props: Props) {
  const t: Translate = (ko, en) => props.locale === "en" ? en : ko;
  const current = props.today.slice(0, 7);
  const month = props.selection?.month ?? current;
  const open = props.selection?.open ?? false;
  const setMonth = (value: string) => props.onSelect(value, true);
  const [retry, setRetry] = useState(0);
  function move(delta: number) {
    const date = new Date(month + "-01");
    date.setUTCMonth(date.getUTCMonth() + delta);
    setMonth(date.toISOString().slice(0, 7));
  }
  return <section className={styles.card} data-journal={props.journal || undefined} aria-label={t("계좌별 결산", "Account review")}>
    <InfoDisclosure open={open} onToggle={event => {
      if (event.currentTarget.open !== open) props.onSelect(month, event.currentTarget.open);
    }}
      summary={<span className={styles.summary}>{t("월간 결산", "Monthly review")}<small className={props.journal && !open ? "sr-only" : undefined}>{props.accountName}</small></span>}>
      {open && <>
        <div className={styles.calendar}>
          <Button type="button" variant="bare" disabled={month <= "1900-01"} aria-label={t("이전 달","Previous month")} onClick={()=>move(-1)}>‹</Button>
          <Field><span className="sr-only">{t("결산 월", "Report month")}</span>
            <Input type="month" min="1900-01" max={current} value={month} onChange={event => {
              const next = event.target.value;
              if (/^\d{4}-(0[1-9]|1[0-2])$/.test(next) && next >= "1900-01" && next <= current) setMonth(next);
            }}/>
          </Field>
          <Button type="button" variant="bare" disabled={month >= current} aria-label={t("다음 달","Next month")} onClick={()=>move(1)}>›</Button>
        </div>
        <MonthRead key={[props.accountId, props.sequence, month, retry].join(":")}
          {...props} month={month} retry={()=>setRetry(n=>n+1)} t={t}/>
      </>}
    </InfoDisclosure>
    {(props.onRecord || props.importLink) && <div className={styles.actions}>
      {props.onRecord && <Button type="button" variant="bare" onClick={event => props.onRecord?.(event.currentTarget)}>
        {t("배당 · 분배금 기록", "Record income")}</Button>}
      {props.importLink}
    </div>}
  </section>;
}

function MonthRead({ month, accountId, sessionKey, sequence, onIdentityChange, onRefresh, retry, t, locale }:
  Props & { month: string; retry: () => void; t: Translate }) {
  const [report, setReport] = useState<Report | "changed" | "failed" | null>(null);
  const expire = useEffectEvent(onIdentityChange);
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]);
    const query = new URLSearchParams({ accountId, month, sequence: String(sequence) });
    async function read() {
      const response = await fetch("/api/portfolio/ledger/month?" + query, {
        cache: "no-store", credentials: "same-origin", headers: {"X-Cairn-Ledger": sessionKey}, signal,
      });
      if (response.status === 401 || response.status === 403 ||
          (response.status === 409 && (await response.json()).error === "account_changed")) {
        if (!controller.signal.aborted) expire();
        return "changed" as const;
      }
      if (response.status === 404 || response.status === 409) return "changed" as const;
      if (!response.ok) throw new Error("month_unavailable");
      const result = await response.json();
      if (result.accountId !== accountId || result.month !== month || result.sequence !== sequence) return "changed" as const;
      return result as Report;
    }
    const timer = setTimeout(() => {
      void read().then(result => { if (!controller.signal.aborted) setReport(result); })
        .catch(()=>{ if (!controller.signal.aborted) setReport("failed"); });
    }, 160);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [month, accountId, sessionKey, sequence]);
  if (!report) return <Status role="status">{t("결산을 확인하고 있어요…", "Loading review…")}</Status>;
  if (typeof report === "string") return <Status role="alert" tone="warning">
    {report === "changed" ? t("계좌나 기록이 바뀌었어요.", "The account or records changed.") : t("결산을 불러오지 못했어요.", "Could not load review.")}
    <Button type="button" variant="secondary" onClick={report === "changed" ? onRefresh : retry}>{t("다시 확인", "Retry")}</Button>
  </Status>;
  const { income, valuation: value, incomeKrw } = report;
  const krw = (n: number | null, signed = false) => n === null ? "—" :
    n.toLocaleString(locale, { maximumFractionDigits: 0, signDisplay: signed ? "exceptZero" : "auto" }) + t("원", " KRW");
  const pct = (n: number | null) => n === null ? "—" : n.toLocaleString(locale, {maximumFractionDigits: 2, signDisplay: "exceptZero"}) + "%";
  const reasons = {
    opening: t("전월 말 평가", "Previous close"), closing: t("월 마감 평가", "Closing valuation"),
    trade: t("체결·환율", "Trade / FX"), valuation: t("평가 내역", "Valuations"),
    coverage: t("배당 종목의 평가 포함 여부", "Payout coverage"),
    capital: t("수익률 기준 원금", "Return base"), scope: t("계좌 범위", "Account scope"),
  };
  const profit = value?.profitKrw != null && incomeKrw !== null ? value.profitKrw + incomeKrw : null;
  const converted = income?.items.some(r => r.rate && !r.reportedFxRate && value?.closingDate && r.paidOn <= value.closingDate);
  return <div className={styles.report} data-monthly-review={month}>
    {value ? <>
      <div className={styles.hero}>
        <span>{profit === null ? t("투자 손익 · 배당 제외", "Investment P&L excl. income") : t("투자 손익 · 세후 배당 포함", "P&L incl. net income")}</span>
        <strong>{krw(profit ?? value.profitKrw, true)}</strong>
        <span>{value.closingDate && value.closingDate + t(" 마감", " close")}
          {value.estimated && t(" · 추정 포함", " · estimates")}{converted && t(" · 평가환율", " · reference FX")}</span>
      </div>
      <FactList rows={[
        {label:t("순매수","Net purchases"),value:krw(value.netBuyKrw,true)},
        {label:t("마감 평가액","Closing value"),value:krw(value.closingValueKrw)},
        {label:t("배당 포함 수익률","Return incl. income"),value:pct(value.incomeReturnPct)},
      ]}/>
      {!!value.issues.length && <p role="status">{t("확인 필요 · ","Missing · ")}{value.issues.map(key=>reasons[key]).join(" · ")}</p>}
      <InfoDisclosure summary={t("손익 계산 내역","P&L breakdown")}>
        <FactList rows={[
          {label:value.openingDate,value:krw(value.openingValueKrw)},
          {label:t("매수","Buys"),value:krw(value.buysKrw)},
          {label:t("매도","Sells"),value:krw(value.sellsKrw)},
          {label:t("평가 변동 − 순매수","Change less net buys"),value:krw(value.profitKrw,true)},
          {label:t("마감까지 세후 배당","Net income to close"),value:krw(incomeKrw)},
          {label:t("배당 제외 수익률","Return excl. income"),value:pct(value.returnPct)},
        ]}/>
        <p>{t("확인된 마감 사이의 수익률을 연결해요. 배당은 기록한 세후 금액만 지급일에 반영하고, 예수금과 별도 매매 비용은 제외해요.", "Returns link confirmed closes. Only recorded net income is included on payment dates. Cash and separate trading costs are excluded.")}</p>
        {value.reviewed && <p>{t("검토된 과거 평가 포함","Includes reviewed historical valuations")}</p>}
      </InfoDisclosure>
    </> : <Status tone="warning">{t("평가 내역을 불러오지 못했어요.", "Valuations unavailable.")}
      <Button type="button" variant="bare" onClick={retry}>{t("다시 확인","Retry")}</Button></Status>}
    {!income ? <Status tone="warning">{t("월 500건을 초과해 배당 합계를 보류했어요.", "Over 500 payments. Total unavailable.")}</Status>
      : !income.items.length ? <p>{t("이달 기록한 배당이 없어요.", "No income recorded this month.")}</p>
      : <>
        <InfoDisclosure summary={<span className={styles.summary}>{t("세후 수령액", "Net income")}
          <small>{income.totals.map(row => nativeRecordNumber(row.net) + " " + row.currency).join(" · ") || "—"}</small></span>}>
          <ul className={styles.receipts}>{income.items.map((row, index) => <li key={index}>
            <span>{row.paidOn.slice(5)} · {row.asset || t("계좌", "Account")} · {row.kind === "distribution" ? t("분배금","Distribution") : t("배당","Dividend")}</span>
            <strong>{nativeRecordNumber(row.amount)} {row.currency}</strong>
            <small>{row.kind === "legacy" ? t("세후 여부 미확인 · 합계 제외", "Unknown basis · excluded")
              : t("원천징수 ", "Withholding ") + (row.withholding === null ? t("미확인","unknown") : nativeRecordNumber(row.withholding) + " " + row.currency)}
              {row.actualKrw ? " · " + t("실수령 ","Received ") + nativeRecordNumber(row.actualKrw) + " KRW"
                : row.rate && " · " + (row.reportedFxRate ? t("증빙 ","Reported ") : t("마감 ","Close ")) + nativeRecordNumber(row.rate) + " KRW/USD"}</small>
          </li>)}</ul>
          {converted && <p>{t("원화 수령액·환율 증빙이 없으면 지급일 다음 날 오전 7시 마감 평가환율로 추정해요.", "Without broker evidence, USD is estimated using the next 07:00 KST valuation fixing.")}</p>}
        </InfoDisclosure>
        {income.items.some(row=>row.kind==="legacy") && <p>{t("세후 여부가 불명확한 기존 배당은 별도로 표시해요.","Older amounts with unknown basis are shown separately.")}</p>}
        {income.fxFailed ? <Status tone="warning" role="alert">{t("마감 환율 조회 실패 · 외화 수령액은 그대로예요.", "FX read failed. Payments remain in the original currency.")}</Status>
          : income.items.some(row=>row.kind!=="legacy" && !row.netKrw) && <p>{t("마감 환율 확인 전에는 원화 환산을 보류해요.","KRW conversion awaits a closing rate.")}</p>}
        {!value?.closingDate ? <p>{t("마감 평가를 확인할 때까지 손익 반영을 보류해요.", "P&L awaits a verified closing value.")}</p>
          : income.items.some(row=>row.paidOn>value.closingDate!) && <p>{t("마감 이후 수령액은 아직 손익에 포함되지 않아요.","Receipts after the close are not yet included in P&L.")}</p>}
      </>}
    {value && <Button type="button" variant="bare" onClick={retry}>{t("결산 새로고침", "Refresh review")}</Button>}
  </div>;
}
