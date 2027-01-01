"use client";
import { useVisitChoice } from "./visit-context";

import { T } from "@/components/i18n/localized-text";
import { useI18n } from "@/components/i18n/locale-provider";

import { instrumentLabel } from "@/lib/instrument-display";
import { Button as CairnButton, Status as CairnStatus } from "@/components/cairn-ui";
import { ChevronRight, Grid2X2, Wallet } from "lucide-react";
import { formatQuoteTime, V16RefreshStones, V16WealthRefresh } from "./v16-refresh";
import { V16InvestmentDraftProvider } from "./v16-investment-draft";
import {useV42} from "./v42/mobile";
import { DailySummary, ContributorCard, PerformanceStrip, StructureCard } from "./v16-home-summary";
import { HomeHoldings, MobileHomeHoldings, MobileHoldingsDialog } from "./v16-home-holdings";
import v16 from "./v16-home.module.css";
import { MobileHome, type MobileOverlay } from "./v38-mobile-home";
import { MobileInvestmentSheet } from "./v38-investment-sheet";
import { InvestmentTradeBack } from "./mobile-trade-entry-context";
import { useV38Mobile } from "./use-v38-mobile";
import { useTransientBack } from "./use-transient-back";
import { HomeFlow } from "./v16-home-flow";
import { DailyMovement } from "./daily/DailyMovement";
import daily from "./daily/daily.module.css";

import { V16InvestmentCard } from "./v16-investment-card";
import { ContributionOrderProvider } from "./contribution-order-context";

import { useCallback, useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";
import dynamic from "next/dynamic";
import { HomeCard as Card } from "./home-card";
import { cardTitles, cardEnglishTitles, type CardKind } from "./card-definition";
import { HomeImpactProvider } from "./home-impact";
import { HomeSalesProvider, RealizedProfitSection } from "./realized-profit-section";
import { HomePerformanceProvider } from "./home-performance";
import { V28History } from "./v28-history";
import { initialHistorySeries, toggleHistorySeries, type HistorySeries } from "@/lib/cairn-v2/history-plot-geometry";
import { readStateText } from "@/lib/cairn-v2/read-presentation";
import { displayReadMoney, type DomainRead } from "@/lib/cairn-v2/read-contract";
import { originalCurrentComposition } from "@/lib/cairn-v2/current-value-presentation";
import { investmentDay } from "@/lib/cairn-v2/investment-day";
import { currentHistoryValuation } from "@/lib/cairn-v2/history-current";
import { useBetaView } from "./use-beta-view";
import { useHomeHistoryRead } from "./use-home-history-read";
import type { BetaContext } from "@/lib/cairn-v2/navigation";
import { parseContributionInput } from "@/lib/cairn-v2/planning-contract";
import { BetaShell } from "./beta-shell";
import { BetaDialog, type ExpansionOrigin } from "./beta-dialog";
const BetaDetail = dynamic(() => import("./beta-details").then((module) => module.BetaDetail), {
  loading: () => (
    <CairnStatus as="div" role="status" className={styles.detailLoading}>
      <T ko="상세 정보를 여는 중" en="Opening details"/>
    </CairnStatus>
  ),
});
import { useBetaPreferences } from "./beta-provider";
import { useBetaContext } from "./use-beta-context";
import styles from "./beta.module.css";
import { instrumentAllocationColor } from "@/components/portfolio/allocation-colors";

const historyKeys = { mobile: "cairn:mobile:history-series:v1", desktop: "cairn:desktop:history-series:v1" };
const returnOnly: HistorySeries = { value: false, return: true };
const bothSeries: HistorySeries = { value: true, return: true };
const noHistoryPreference = (): HistorySeries | null => null;

function readHistoryPreference(key: string): HistorySeries | null {
  try {
    const pair: unknown = JSON.parse(window.localStorage.getItem(key) ?? "null");
    if (!Array.isArray(pair) || pair.length !== 2 || !pair.every(v => typeof v === "boolean")) return null;
    return pair[0] ? (pair[1] ? bothSeries : initialHistorySeries) : pair[1] ? returnOnly : null;
  } catch { return null; }
}

function subscribeHistoryPreference(notify: () => void) {
  const changed = (event: StorageEvent) => {
    if (!event.key || Object.values(historyKeys).includes(event.key)) notify();
  };
  window.addEventListener("storage", changed);
  return () => window.removeEventListener("storage", changed);
}

function useHistorySelection(screen: keyof typeof historyKeys, base: HistorySeries) {
  const key = historyKeys[screen];
  const stored = useSyncExternalStore(subscribeHistoryPreference, () => readHistoryPreference(key), noHistoryPreference);
  const [local, setLocal] = useState<Partial<Record<keyof typeof historyKeys,HistorySeries>>>({});
  const series = local[screen] ?? stored ?? base;
  function toggle(name: keyof HistorySeries) {
    const next = toggleHistorySeries(series, name);
    if (next === series) return;
    setLocal(current => ({...current, [screen]: next}));
    try { window.localStorage.setItem(key, JSON.stringify([next.value, next.return])); }
    catch { /* Selection still works when device storage is unavailable. */ }
  }
  return [series, toggle] as const;
}

export function BetaHome({
  initialContext,
  read,
}: {
  initialContext: BetaContext;
  read?: DomainRead;
}) {
  const { t } = useI18n();
  const [context, setContext] = useBetaContext(initialContext);
  const mobile = useV38Mobile();
  const { selected, setSelected, period, metric } = useBetaPreferences();
  const tension = useV42();
  const [series, toggleSeries] = useHistorySelection(mobile === false ? "desktop" : "mobile", metric === "return" ? returnOnly : mobile === false ? bothSeries : initialHistorySeries);
  const [expanded, setExpanded] = useState<{ kind: CardKind; weighted?: boolean; fromStructure?:boolean; entry?: "settings"; investmentAmount?: string; origin: ExpansionOrigin } | null>(null);
  const [slide, selectSlide] = useVisitChoice('slide',0);
  const [mobileOverlay, setMobileOverlay] = useState<MobileOverlay | null>(null);
  const [investment, setInvestment] = useState<{origin: ExpansionOrigin; entry?: "settings" | "calculate"; amount?: string} | null>(null);
  const [holdingsOrigin, setHoldingsOrigin] = useState<ExpansionOrigin | null>(null);
  const binding = JSON.stringify([context.mode,context.scope,context.currency,read?.displayBinding]);
  const [overlayBinding,setOverlayBinding] = useState(binding);
  if (overlayBinding !== binding) {
    setOverlayBinding(binding);
    // The selected panel is scoped to the admitted visit.
    setInvestment(null);
    setMobileOverlay(null);
    if (expanded?.kind === "contribution") setExpanded(null);
    setHoldingsOrigin(null);
  }
  if (mobile === false && mobileOverlay) setMobileOverlay(null);
  const holdingsBack = useRef<(() => void) | null>(null);
  const investmentBack = useRef<(() => void) | null>(null);
  const tradeBack = useRef<(() => void) | null>(null);
  const parentCard = expanded?.kind === "heatmap" && mobile ? "history"
    : expanded?.kind === "drift" && expanded.fromStructure ? "structure" : null;
  const dismissHome = useTransientBack(!!(mobileOverlay || investment || holdingsOrigin || expanded), () => {
    if (investment && tradeBack.current) {
      tradeBack.current();
      return false;
    }
    if (investment && investmentBack.current) {
      investmentBack.current();
      return false;
    }
    if (investment && (mobileOverlay || expanded || holdingsOrigin)) {
      setInvestment(null);
      return false;
    }
    if (holdingsOrigin && holdingsBack.current) {
      holdingsBack.current();
      return false;
    }
    if (expanded && parentCard) {
      setExpanded({...expanded, kind:parentCard});
      return false;
    }
    if (mobileOverlay && (holdingsOrigin || expanded)) {
      const childTrigger = (holdingsOrigin ?? expanded?.origin)?.trigger;
      setHoldingsOrigin(null);
      setExpanded(null);
      requestAnimationFrame(() => childTrigger?.focus({preventScroll:true}));
      return false;
    }
    if (mobileOverlay?.kind === "brief" && mobileOverlay.child) {
      setMobileOverlay({...mobileOverlay, child: undefined});
      return false;
    }
    const trigger = (mobileOverlay?.origin ?? expanded?.origin ?? holdingsOrigin ?? investment?.origin)?.trigger;
    setInvestment(null);
    setMobileOverlay(null);
    setExpanded(null);
    setHoldingsOrigin(null);
    requestAnimationFrame(() => {
      if (document.querySelector("dialog[open]")) return;
      trigger?.focus({preventScroll:true});
    });
  }, "#beta-contribution");
  function openHoldings(trigger: HTMLElement) {
    setHoldingsOrigin({ trigger, rect: trigger.getBoundingClientRect() });
  }
  const longWindow = period === "ALL" || period === "1Y";
  const chartActive = mobile === false || slide === 1 || expanded?.kind === "history" || expanded?.kind === "heatmap";
  const needsFullHistory = chartActive && (longWindow || expanded?.kind === "history" ||
    (series.return || metric === "return") && !context.scope.startsWith("portfolio:"));
  const base = useBetaView(context, read, true);
  const history = useHomeHistoryRead(base, read, context, needsFullHistory);
  const view = history.view;
  // Keep the already-authorized recent plot while the evidence for a full return
  // curve is loading. An authorization failure must still hide it.
  const chartView = !longWindow && !history.error && view.domain?.historyState === "loading" ? base : view;
  const originalValue = currentHistoryValuation(view, context.currency);
  const composition = view.domain?.currentValuePresentation ? originalCurrentComposition(view.domain.currentValuePresentation, context.currency) : null;
  const compositionRequested = !!view.domain?.currentValuePresentation;
  const allocationEntries = compositionRequested ? composition?.positions.flatMap(row => row.displayWeightPct === null || row.displayWeightPct <= 0 ? [] : [{
    key: row.key, name: instrumentLabel(row), weightPct: row.displayWeightPct,
    color: instrumentAllocationColor(row),
  }]) ?? [] : view.rows.map(row => ({key:row.key,name:instrumentLabel(row),weightPct:row.weightPct,color:instrumentAllocationColor(row)}));
  const displayMoney = (value: number | null, currency: BetaContext["currency"], signed = false) =>
    displayReadMoney(view, value, currency, signed);
  const unit = context.currency === "KRW" ? t("원", "KRW") : "USD";
  function open(kind: CardKind, trigger: HTMLElement, entry?: "settings" | "calculate", investmentAmount?: string, rect?: DOMRect) {
    const card = trigger.closest<HTMLElement>("[data-beta-card]") ?? trigger;
    const origin = { rect: rect ?? card.getBoundingClientRect(), trigger };
    if (kind === "contribution" && mobile) {
      setInvestment({origin, entry, amount: investmentAmount});
      return;
    }
    setExpanded({ kind, entry:entry === "settings" ? entry : undefined, investmentAmount, origin });
  }

  const calculateContribution = useCallback((amount: string) => {
    if (amount !== context.cashAmountKrw || view.domain?.planning?.contribution?.state==="idle")
      setContext({ ...context, cashAmountKrw: amount }, { replace: true, previewOrders:true });
  }, [context, setContext, view.domain?.planning?.contribution?.state]);
  const previewDeferred = view.domain?.planning?.contribution?.state === "idle";
  const resumeFragment = useEffectEvent(() => {
    const fragment = location.hash;
    if (fragment === "#beta-today" || fragment === "#beta-contributors" || fragment === "#beta-movement") {
      const today = fragment === "#beta-today";
      const selector = tension ? '[data-home-action="today"]' : mobile
        ? today ? "[data-mobile-daily] > button" : "[data-mobile-movement]"
        : today ? '[data-beta-card="today"] [data-expand]' : '[data-beta-card="today-contributors"] h2 button';
      const trigger = document.querySelector<HTMLElement>(selector);
      if (trigger) {
        window.history.replaceState(window.history.state, "", location.pathname + location.search);
        trigger.focus({ preventScroll: true });
        if (mobile && (tension || !today)) setMobileOverlay({ kind: "movement", origin: { trigger, rect: trigger.getBoundingClientRect() } });
        else open(today ? "today" : "contributors", trigger);
      }
      return;
    }
    if (location.hash === '#beta-target-drift') {
      const trigger = Array.from(document.querySelectorAll<HTMLElement>('[data-beta-card="structure"] [data-expand], [data-mobile-structure], [data-home-action="contribution"]')).find(element => element.getClientRects().length);
      if (trigger) {
        window.history.replaceState(window.history.state, "", location.pathname + location.search);
        trigger.focus({ preventScroll: true });
        open("drift", trigger);
      }
      return;
    }
    if (location.hash !== '#beta-contribution' || investment || expanded) return;
    const saved = parseContributionInput(context.cashAmountKrw);
    // A contribution deep link explicitly requests the preview, including
    // blockers and their recovery actions. Resolve it before pairing Back.
    if (previewDeferred && context.mode === "domain" && context.currency === "KRW" &&
        saved.state === "ready" && new URLSearchParams(location.search).get("previewOrders") !== "1") {
      setContext(context, { replace:true, previewOrders:true, resumeContribution:true });
      return;
    }
    const card = tension ? document.querySelector<HTMLElement>('[data-home-action="contribution"]')
      : document.querySelector<HTMLElement>('[data-v38-mobile-home] [data-mobile-calculate]')?.getClientRects().length
      ? document.getElementById('beta-mobile-contribution') : document.getElementById('beta-contribution');
    if (!card) return;
    const trigger = card.querySelector<HTMLElement>('button[type="submit"]:enabled, [data-mobile-calculate]') ?? card;
    trigger.focus({ preventScroll: true });
    const preview = view.domain?.planning?.contribution;
    const showPreview = saved.state === "ready" && preview &&
      (preview.state === "ready" || preview.state === "blocked" || preview.state === "unavailable");
    open("contribution", trigger, showPreview ? undefined : "settings", showPreview ? String(saved.amount) : undefined);
  });
  const layoutReady = mobile !== undefined;
  useEffect(() => {
    if (!layoutReady) return;
    const resume = () => resumeFragment();
    resume(); window.addEventListener('hashchange', resume);
    return () => window.removeEventListener('hashchange', resume);
  }, [layoutReady, previewDeferred]);
  const active = allocationEntries.find((r) => r.key === selected) ?? allocationEntries[0];
  const formattedValue = originalValue
    ? originalValue.amount === null ? "—" : Number(originalValue.amount).toLocaleString("ko-KR", {maximumFractionDigits: context.currency === "USD" ? 2 : 0})
    : displayMoney(view.rows.length ? view.totalKrw : null, context.currency);
  const {returnPct:todayReturn, scope:dayScope,market:dayMarket} = investmentDay(view);
  const dayLabel = dayScope === "partial"
    ? dayMarket?.estimatedFx ? t("오늘 소계 · 추정", "Today subtotal · est.") : t("오늘 소계", "Today subtotal")
    : dayScope === "estimated" || dayMarket?.estimatedFx ? t("오늘 추정", "Today estimate") : t("오늘", "Today");
  const homeSummary = {
    count: originalValue?.coverage?.positions ?? (view.domain ? null : view.rows.length),
    balance: formattedValue === "—" ? null : `${originalValue && !originalValue.complete ? t("확인 소계 ", "Confirmed subtotal ") : ""}${formattedValue} ${unit}`,
    change: context.currency === "KRW" && todayReturn != null
      ? `${dayLabel} ${todayReturn > 0 ? "+" : ""}${todayReturn.toFixed(2)}%` : null,
  };
  const historyChart = (mobileHome: boolean) => <>
      <V28History evidence={mobileHome ? {context, read} : undefined} mobileHome={mobileHome} view={chartView} currency={context.currency} series={series} onToggle={toggleSeries} onExpand={button => open("history", button)} />
            {history.error && <CairnStatus as="div" role="status">
                <p>{history.error === 'session' ? t("계좌 연결이 바뀌었어요. 화면을 새로고침해 주세요.", "Account connection changed. Refresh to continue.") : t("전체 이력을 불러오지 못했어요.", "Could not load the full history.")}</p>
                <CairnButton type="button" variant="bare" onClick={() => history.error === 'session' ? window.location.reload() : history.retry()}>{history.error === 'session' ? t("새로고침", "Refresh") : t("다시 조회", "Try again")}</CairnButton>
            </CairnStatus>}
    </>;
  return (
    <InvestmentTradeBack.Provider value={tradeBack}>
    <BetaShell context={context} setContext={setContext} readView={view} homeSummary={homeSummary} onHomeDetail={open} onHomeHoldings={openHoldings}>
      <ContributionOrderProvider key={binding}
        owner={read?.orderOwner}
        binding={context.mode === "domain" && read?.context.scope === context.scope && read.context.currency === context.currency
          ? read.displayBinding : undefined} scope={context.scope} currency={context.currency}
        result={view.domain?.planning?.contribution?.result}
        options={view.domain?.planning?.contribution?.orderOptions} basis={view.domain?.planning?.contribution?.orderBasis}>
      <HomeImpactProvider read={view.domain?.heatmap} review={view.domain?.accountHistoryReview} reviewed={view.domain?.reviewedDailyImpact}>
      <HomeSalesProvider scope={context.scope} receipt={read?.readReceipt}
        binding={tension && mobile === true && context.mode==="domain" && read?.context.scope===context.scope && read.context.currency===context.currency &&
          (view.domain?.state==="ready" || view.domain?.state==="partial" || view.domain?.state==="empty") ? read.displayBinding ?? "" : ""}>
      <HomePerformanceProvider enabled={chartActive} view={view} context={context} read={read} showReturn={series.return || (expanded?.kind === "history" && expanded.weighted)}>

      <V16InvestmentDraftProvider key={context.scope + ":" + context.currency} committed={context.cashAmountKrw ?? (mobile && context.mode !== "domain" ? "1000000" : undefined)}>
      {mobile !== false && <MobileHome key={context.mode+":"+context.scope+":"+context.currency} view={view} currency={context.currency} composition={composition} context={context} read={read}
        amount={formattedValue} unit={unit} balance={homeSummary.balance}
        partial={!!originalValue && !originalValue.complete && originalValue.amount !== null || !originalValue && view.domain?.valueState==="partial"}
        slide={slide} selectSlide={selectSlide} history={historyChart(true)} open={open} onAllHoldings={openHoldings}
        overlay={mobileOverlay} onOverlay={setMobileOverlay}/>}
      {mobile !== true && <div className={v16.dashboard} data-desktop-home>
        <section className={daily.lead} aria-label={t("자산 추이와 오늘의 브리핑","Value history and daily briefing")}>
          <div className={v16.column} data-beta-card="history">{historyChart(false)}</div>
          <DailyMovement view={view} currency={context.currency} briefing open={open}
            summary={<DailySummary view={view} currency={context.currency} context={context} open={open}/>}/>
        </section>
        <DailyMovement key={binding} view={view} currency={context.currency} tableOnly/>
        <section className={v16.overview} aria-label={t("자산 요약", "Portfolio overview")}>
          <div className={v16.wealth}>
            <Card onOpen={open} kind="value" className={v16.value} controls={<Wallet aria-hidden/>}>
              <div className={v16.valueRow}><strong>{formattedValue}</strong><small>{unit}</small><V16RefreshStones/></div>
              <p className={v16.meta} data-show-mobile={formattedValue === "—" || !!originalValue && !originalValue.complete || view.domain?.valueState === "partial" || undefined}>{originalValue ? originalValue.coverage
                ? originalValue.complete
                  ? t(`보유 ${originalValue.coverage.positions}건`, `${originalValue.coverage.positions} holdings`)
                  : t(`평가 소계 · ${originalValue.coverage.valued}/${originalValue.coverage.positions}건 · 제외 ${originalValue.coverage.excludedPositions}건`, `Valued ${originalValue.coverage.valued}/${originalValue.coverage.positions} · ${originalValue.coverage.excludedPositions} excluded`)
                : originalValue.amount === null ? t("평가 조회 실패 · 다시 조회해 주세요", "Could not load the valuation. Try again.") : formatQuoteTime(originalValue.asOf)
                : view.domain
                ? (readStateText(view.domain.valueState, t("보유 자산 없음", "No holdings")) ??
                  (view.domain.valueState === "partial"
                    ? t("전체 합계 확인 전", "Total not confirmed")
                    : view.domain.valueState === "empty"
                      ? t("보유 자산 없음", "No holdings")
                      : view.domain.refreshedAt
                        ? t("조회 ", "Updated ") +
                          formatQuoteTime(view.domain.refreshedAt)
                        : t("확인 전", "Pending")))
                : t("예시 · 10.02 07:00", "Sample · Oct 2, 07:00")} · {view.scopeLabel}</p>
            </Card>
          </div>
          <ContributorCard view={view} currency={context.currency} open={open}/>
          <div className={v16.quote}><V16WealthRefresh/></div>
          <PerformanceStrip view={view} currency={context.currency} context={context}/>
        </section>
        <section aria-label={t("투자와 포트 구성", "Investment and allocation")}>
          <div className={v16.column}>
            <div className={v16.sectionHeading}><h2>{t("나의 포트폴리오", "My portfolio")} {homeSummary.count !== null && <small>{homeSummary.count}</small>}</h2></div>
            <div className={v16.features}>
              <V16InvestmentCard key={context.scope + ":" + context.currency} view={view} context={context}
                onView={(trigger, amount, entry) => {
                  if (amount !== undefined) calculateContribution(amount);
                  open("contribution", trigger, entry, amount);
                }}/>
              <StructureCard entries={allocationEntries} count={homeSummary.count} account={view.scopeLabel} active={active?.key} onSelect={setSelected} open={open}
                note={composition && !composition.complete ? t(`확인된 소계 내 비중 · 제외 ${composition.counts.excluded}건`, `Weights in confirmed subtotal · ${composition.counts.excluded} excluded`) :
                  compositionRequested && !composition ? t("현재 평가를 불러오지 못했어요.", "Could not load the current valuation.") :
                  !compositionRequested && view.domain?.excluded.length ? t(`소계 내 비중 · 제외 ${view.domain.excluded.length}건`, `Weights in subtotal · ${view.domain.excluded.length} excluded`) : null}/>
            </div>
          </div>
        </section>
        <section className={v16.flow} data-beta-card="heatmap" aria-label={t("홈 종목 흐름", "Holding performance preview")}>
          <div className={v16.sectionHeading}><h2><Grid2X2/>{t("종목 흐름", "Holding performance")}</h2><CairnButton variant="bare" type="button" data-expand onClick={e=>open("heatmap",e.currentTarget)} aria-label={t("종목 흐름 확대","View holding performance details")}>{t("전체 보기", "View all")} <ChevronRight/></CairnButton></div>
          <p>{view.domain ? <><span className={v16.desktopOnly}>{t("보유액 기준 · 최근 14일", "By holding value · 14 days")}</span><span className={v16.mobileOnly}>{t("보유액 기준 · 최근 7일", "By holding value · 7 days")}</span></> : t("가상 관측 · KRW", "Sample observations · KRW")}</p>
          <div className={v16.flowBody}><HomeFlow view={view} preview/></div>
        </section>
        <div className={v16.desktopHoldings}><HomeHoldings key={context.scope + ":" + context.currency} view={view} currency={context.currency} composition={composition}/></div>
        <div className={v16.mobileOnly}><MobileHomeHoldings key={context.scope + ":" + context.currency} view={view} currency={context.currency} composition={composition} onOpen={open} onAllHoldings={openHoldings}/></div>
      </div>}
      {holdingsOrigin && <MobileHoldingsDialog backStepRef={holdingsBack} key={context.scope + ":" + context.currency} view={view} currency={context.currency} composition={composition} origin={holdingsOrigin} onClosed={() => setHoldingsOrigin(null)}/>}
      {mobileOverlay?.kind === "realized" && read?.displayBinding && read.context.scope === context.scope &&
        read.context.currency === context.currency && <BetaDialog v16 homeMotion origin={mobileOverlay.origin}
          label={t("누적 실현손익", "Cumulative realized P&L")}
          onClosed={() => { if (!dismissHome()) setMobileOverlay(null); }}>
          <RealizedProfitSection scope={context.scope} currency={context.currency} binding={read.displayBinding} standalone/>
        </BetaDialog>}
      {expanded && <BetaDialog homeMotion v16 drawerKind={expanded.kind}
          onShowFlow={mobile && expanded.kind === "history" ? () => setExpanded({...expanded, kind:"heatmap"}) : undefined}
          onBack={parentCard ? () => setExpanded({...expanded, kind:parentCard}) : undefined}
          label={t(cardTitles[expanded.kind], cardEnglishTitles[expanded.kind])}
          origin={expanded.origin}
          onClosed={() => {
            if (!dismissHome()) setExpanded(null);
          }}
        >
          {mobile && expanded.kind==="value" && (!tension || view.domain) && <PerformanceStrip view={view} currency={context.currency} context={context}/>}
          {expanded.kind === "history" && history.error ? <CairnStatus as="div" role="status">
            <p>{history.error === 'session' ? t("계좌 연결이 바뀌었어요. 화면을 새로고침해 주세요.", "Account connection changed. Refresh to continue.") : t("전체 이력을 불러오지 못했어요.", "Could not load the full history.")}</p>
            <CairnButton type="button" variant="secondary" onClick={() => history.error === 'session' ? window.location.reload() : history.retry()}>{history.error === 'session' ? t("새로고침", "Refresh") : t("다시 조회", "Try again")}</CairnButton>
          </CairnStatus> : null}
          {expanded.kind === "history" ? <V28History view={chartView} currency={context.currency} series={series}
            onToggle={toggleSeries} detail evidence={{ context, read }}
            onRequestWeighted={() => setExpanded(current => current?.kind === "history" && !current.weighted ? {...current, weighted:true} : current)} /> : (
            <BetaDetail v16 initialInvestmentSettings={expanded.entry === "settings"} investmentAmount={expanded.investmentAmount}
              onTargetDrift={() =>
                setExpanded((current) => (current ? { ...current, kind: "drift", fromStructure:true } : null))
              }
              kind={expanded.kind}
              view={view}
              context={context}
              historyRead={read}
              onAllHistoryAccounts={() => setContext({ ...context, scope: "all" })}

              onContributionCalculate={(amount, keys, minBuyPct, pnl) =>
                setContext({
                  ...context,
                  cashAmountKrw: amount,
                  excludeSell: keys?.length ? keys : undefined,
                  minBuyPct, pnl,
                },{previewOrders:true})
              }
            />
          )}
          {mobile && tension && expanded.kind==="value" && context.mode==="domain" && read?.displayBinding &&
            read.context.scope===context.scope && read.context.currency===context.currency &&
            (view.domain?.state==="ready" || view.domain?.state==="partial" || view.domain?.state==="empty") &&
            <RealizedProfitSection scope={context.scope} currency={context.currency} binding={read.displayBinding}/>}
          {mobile && (expanded.kind === "structure" || expanded.kind === "drift") &&
            <CairnButton variant="secondary" type="button" aria-haspopup="dialog" onClick={event => open("contribution",event.currentTarget,"settings")}>
              {t("추가 투자 계획","Plan an investment")}
            </CairnButton>}
        </BetaDialog>}
      {investment && <MobileInvestmentSheet backStepRef={investmentBack} origin={investment.origin}
        onClosed={() => setInvestment(null)} view={view} context={context} initialSettings={investment.entry === "settings"}
        investmentAmount={investment.amount} calculateOnOpen={investment.entry === "calculate"}
        onCalculate={(amount, keys, minBuyPct, pnl) => {
          if (context.mode === "domain") setContext({...context, cashAmountKrw:amount, excludeSell:keys?.length ? keys : undefined, minBuyPct, pnl}, {replace:true,previewOrders:true});
        }}
      />}
      </V16InvestmentDraftProvider>
      </HomePerformanceProvider>
      </HomeSalesProvider>
      </HomeImpactProvider>
      </ContributionOrderProvider>
    </BetaShell>
    </InvestmentTradeBack.Provider>
  );
}
