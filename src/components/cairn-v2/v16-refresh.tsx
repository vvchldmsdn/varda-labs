"use client";

import { Button as CairnButton } from "@/components/cairn-ui";

import { useBackStep, type BackStepRef } from "./use-transient-back";
import { createContext, useContext, useState, type ReactNode } from "react";
import { CairnMark } from "@/components/brand-logo";
import { useI18n } from "@/components/i18n/locale-provider";
import { translateHomeHistory } from "@/components/home/home-history-messages";
import { ChevronRight } from "lucide-react";
import { progressLabel, syncLabel, usePortfolioQuoteRefresh } from "@/components/home/portfolio-refresh-button";
import { BetaDialog, type ExpansionOrigin } from "./beta-dialog";
import css from "./v16-shell.module.css";

type Quote = ReturnType<typeof usePortfolioQuoteRefresh>;
const QuoteContext = createContext<{ live?: Quote; asOf: string | null }>({ asOf: null });

function LiveQuoteProvider({ children, asOf }: { children: ReactNode; asOf: string | null }) {
  const live = usePortfolioQuoteRefresh(false, true);
  return <QuoteContext.Provider value={{ live, asOf }}>{children}</QuoteContext.Provider>;
}

export function V16QuoteProvider({ children, enabled, asOf }: { children: ReactNode; enabled: boolean; asOf: string | null }) {
  return enabled ? <LiveQuoteProvider asOf={asOf}>{children}</LiveQuoteProvider>
    : <QuoteContext.Provider value={{ asOf }}>{children}</QuoteContext.Provider>;
}

function quoteStatus(live: Quote | undefined, t: ReturnType<typeof useI18n>["t"]) {
  if (!live) return t("시세 갱신 미연결", "Live refresh unavailable");
  if (live.displayState === "access") return t("시세 갱신 권한을 확인해 주세요", "Check price refresh access");
  if (live.displayState === "reconnecting") return t("연결 재시도 중", "Reconnecting");
  if (live.providerWaiting) return t("공급자 재시도 대기", "Waiting for the provider");
  if (live.displayState === "idle") return t("최근 가격 기준", "Latest prices");
  if (live.receipt?.state === "empty") return t("조회 대상 없음", "No quotes to refresh");
  if (live.receipt?.comparison?.failed && live.displayState === "fresh") return t("비교 기준 일부 미확인", "Some comparison prices unavailable");
  if (live.receipt?.comparison?.pending && live.displayState === "fresh") return t("비교 기준 확인 중", "Checking comparison prices");
  const label = syncLabel(live.displayState);
  return t(label, translateHomeHistory(label));
}

export function V16RefreshStones() {
  const { live } = useContext(QuoteContext);
  return <CairnMark className={css.stones}
    data-motion={live?.busy && !live.providerWaiting ? "stack" : live?.confirmed && live.showCheck ? "settle" : undefined} />;
}

export function HeaderQuoteStones({ className }: { className?: string }) {
  const { live, asOf } = useContext(QuoteContext);
  const { t } = useI18n();
  const title = t("시세 갱신", "Refresh prices");
  const waiting = !live || live.pending || live.busy || live.providerWaiting;
  return <CairnButton className={className} type="button" variant="bare"
    title={title + " · " + quoteStatus(live, t)} aria-label={title + " · " + quoteStatus(live, t) + (asOf ? " · " + formatQuoteTime(asOf) : "")} aria-busy={!!live?.busy} disabled={waiting}
    data-home-refresh={live?.busy ? "busy" : live?.confirmed && live.showCheck ? "done" : "idle"}
    onClick={() => { if (live && !waiting) void live.sync(); }}>
    <V16RefreshStones />
  </CairnButton>;
}

export function V16QuoteButton() {
  const { live } = useContext(QuoteContext);
  const { t } = useI18n();
  return <CairnButton variant="bare" className={css.refreshButton} type="button" aria-label={t("실시간 시세 갱신", "Refresh live prices")}
    data-home-refresh={live?.busy ? "busy" : live?.confirmed && live.showCheck ? "done" : "idle"}
    disabled={!live || live.pending} aria-busy={!!live?.busy} onClick={() => void live?.sync()}>
    <V16RefreshStones />{live?.busy ? t("조회 중","Checking") : live?.confirmed && live.showCheck ? t("반영됨","Updated") : t("시세 갱신","Refresh")}
  </CairnButton>;
}

const kst = new Intl.DateTimeFormat("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Seoul", hourCycle: "h23" });
export function formatQuoteTime(value: string | null) {
  return value && Number.isFinite(Date.parse(value)) ? kst.format(new Date(value)) + " KST" : "—";
}

export function V16WealthRefresh({ activeOnly=false, backStepRef }: {activeOnly?:boolean; backStepRef?:BackStepRef} = {}) {
  const { live, asOf } = useContext(QuoteContext);
  const [origin, setOrigin] = useState<ExpansionOrigin | null>(null);
  useBackStep(backStepRef, origin ? () => setOrigin(null) : null);
  const { t } = useI18n();
  const status = quoteStatus(live, t);
  const progress = live?.receipt?.progress;
  const fx = progress?.items.find(item => item.label === "USD/KRW");
  const quotes = progress?.items.filter(item => item !== fx) ?? [];
  const completed = quotes.filter(item => item.state === "ready").length;
  if (activeOnly && !origin && (!live || live.displayState==="idle")) return null;
  return <>
    <CairnButton variant="bare" className={css.quoteStatus} type="button" aria-haspopup="dialog" onClick={e =>
      setOrigin({ trigger: e.currentTarget, rect: e.currentTarget.getBoundingClientRect() })}>
      <span aria-live="polite">{status}{progress && quotes.length > 0 ? ` · ${completed}/${quotes.length}` : ""}{asOf && live?.displayState === "idle" ? " · " + formatQuoteTime(asOf) : ""}</span><ChevronRight size={12} />
    </CairnButton>
    {origin && <BetaDialog v16 label={t("시세 갱신","Price refresh")} origin={origin} onClosed={() => setOrigin(null)}>
      <section className={css.receipt}><p role="status">{status}</p>
        <dl><dt>{t("최근 가격 기준","Latest price as of")}</dt><dd>{formatQuoteTime(asOf)}</dd>
        {progress && <><dt>{t("종목 시세 완료","Quotes completed")}</dt><dd>{completed} / {quotes.length}</dd></>}
        {fx && <><dt>{t("USD/KRW 환율","USD/KRW rate")}</dt><dd>{t(...progressLabel(fx.state))}{fx.priceAsOf && " · " + formatQuoteTime(fx.priceAsOf)}</dd></>}</dl>
        {!!live?.receipt?.comparison?.pending && <p>{t("일부 변동 비교 기준을 확인하고 있어요.","Some comparison prices are still being checked.")}</p>}
        {!!live?.receipt?.comparison?.failed && <p>{t("일부 종목의 변동 비교 기준을 확인하지 못했어요.","Some comparison prices could not be confirmed.")}</p>}
        {live?.connectionLost && <p>{t("연결을 확인하지 못했어요. 마지막으로 확인한 가격을 표시해요.","Connection unavailable. Showing the last confirmed prices.")}</p>}
        {quotes.length > 0 && <ul>{quotes.map(item => <li key={item.id}><strong>{item.label}</strong>
          <span>{t(...progressLabel(item.state))}</span>
          {item.priceAsOf && <small>{t("가격 기준","Price as of")} {formatQuoteTime(item.priceAsOf)}</small>}
          {item.checkedAt && <small>{t("조회","Checked")} {formatQuoteTime(item.checkedAt)}</small>}
          {item.retryAt && <small>{t("다음 조회","Next retry")} {formatQuoteTime(item.retryAt)}</small>}
        </li>)}</ul>}
        {live && <V16QuoteButton />}
      </section>
    </BetaDialog>}
  </>;
}
