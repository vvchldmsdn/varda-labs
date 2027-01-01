"use client";
import { ResearchTool } from "./v54/research-tool";
import { Button as CairnButton, InfoDisclosure } from "@/components/cairn-ui";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState, type CSSProperties } from "react";
import { useRouter } from "next/navigation";
import { Scan } from "lucide-react";
import { useI18n } from "@/components/i18n/locale-provider";
import { originalCurrentComposition } from "@/lib/cairn-v2/current-value-presentation";
import { betaHref, betaReadHref, type BetaContext } from "@/lib/cairn-v2/navigation";
import { researchAllocation, type Listing } from "@/lib/cairn-v2/research-allocation";
import { blankDomainView, type DomainRead } from "@/lib/cairn-v2/read-contract";
import { ResearchSheet } from "./research-sheet";
import { BetaShell } from "./beta-shell";
import { useBetaReadFreshness } from "./beta-provider";
import { useBetaContext } from "./use-beta-context";
import { useBetaView } from "./use-beta-view";
import { HoldingReadStatus, useHoldingRead } from "./v16-holding-read";
import { MobileResearchTabs } from "./mobile-research-tabs";
import { useV42 } from "./v42/mobile";
import { RiskReport, type RiskFilters, type PreviousRisk } from "./v42/tension-matrix";
import { useVisitSlot } from "@/components/cairn-v2/visit-context";
import { parseBetaRiskWindow } from "@/lib/beta-risk-window";
import { useBetaPreferences } from "./beta-provider";
import { useRiskRead, type RiskSessionProblem } from "./v42/risk-read";
import card from "./research-summary.module.css";
import styles from "./mobile-research.module.css";

const colors = ["#647fa3", "#98abcd", "#b0a0c2", "#9babc0"];
function arc(start: number, end: number) {
  const gap = Math.min(1.5, (end - start) / 12);
  const a = start + gap, b = end - gap, corner = Math.min(3, (b - a) / 5);
  const point = (radius: number, angle: number) => {
    const t = angle * Math.PI / 180;
    return [180 + radius * Math.cos(t), 166 + radius * Math.sin(t)].join(",");
  };
  const large = b - a - 2 * corner > 180 ? 1 : 0;
  return `M${point(145,a+corner)} A145,145 0 ${large} 1 ${point(145,b-corner)} Q${point(145,b)} ${point(138,b)} L${point(118,b)} Q${point(111,b)} ${point(111,b-corner)} A111,111 0 ${large} 0 ${point(111,a+corner)} Q${point(111,a)} ${point(118,a)} L${point(138,a)} Q${point(145,a)} ${point(145,a+corner)} Z`;
}

export function MobilePortfolioResearch({ initialContext, read }: { initialContext: BetaContext; read?: DomainRead }) {
  const [context, setContext] = useBetaContext(initialContext);
  const view = useBetaView(context, read);
  const source = view.domain?.currentValuePresentation;
  const composition = useMemo(() => source ? originalCurrentComposition(source, context.currency) : null, [source, context.currency]);
  const { rows, state } = useHoldingRead({ view, currency: context.currency, composition });
  const data = useMemo(() => researchAllocation(rows, state === "ready"), [rows, state]);
  const v42 = useV42();
  const epoch = useBetaReadFreshness()?.epoch;
  const router = useRouter();
  const { t } = useI18n();
  // Keep the rejected domain read hidden even if a resize or tab update remounts the chart.
  const receipt = JSON.stringify([read?.displayBinding, read?.readReceipt]);
  const [rejected, reject] = useState<{ receipt: string; reason: RiskSessionProblem } | null>(null);
  const slot = useVisitSlot<PreviousRisk>("risk");
  const filters = useVisitSlot<RiskFilters>("risk-filters", {coordinates:true});
  const onBlocked = useCallback((reason: RiskSessionProblem) => {
    reject({ receipt, reason });
  }, [receipt]);
  const blocked = rejected?.receipt === receipt ? rejected.reason : null;
  useEffect(() => {
    if (blocked) {
      slot?.save(null);
      filters?.save(null);
    }
  }, [blocked,slot,filters]);
  const message = blocked === "stale"
    ? t("기준일 또는 계좌 정보가 바뀌었어요.", "The service date or account has changed.")
    : t("로그인과 계좌 조회 권한을 확인해 주세요.", "Check your sign-in and account access.");
  const eligible = context.mode === "domain" && read?.view === view && read.context.scope === context.scope &&
    view.domain?.state !== "loading" && view.domain?.state !== "unauthorized" && !blocked;
  // Only the previous screen may lack a binding. It cannot issue a risk request.
  const visit = eligible && v42 && (read.displayBinding || slot?.preview) &&
    (view.domain?.state === "ready" || view.domain?.state === "partial") ? slot : null;
  const riskKey = JSON.stringify([read?.displayBinding, context.mode, context.scope, context.currency, read?.serviceDate, context.window]);
  return <RiskBoundary key={JSON.stringify([riskKey, read?.readReceipt, read?.readEpoch, epoch, eligible])}
    riskKey={riskKey} read={eligible && v42 ? read : undefined} onBlocked={onBlocked} window={context.window}
    filters={visit ? filters : null}>
    {query => <BetaShell workspace="lab" researchAction={anchor => !blocked && <ResearchTool anchor={anchor} kind="structure" rows={rows} state={state}
      read={eligible ? read : undefined} query={v42 ? query : undefined} onBlocked={onBlocked}/>} context={context} setContext={setContext} readView={blocked ? blankDomainView("unauthorized", message) : view} originalPath="/investment-lab">
    <MobileResearchTabs screen="allocation" context={context} />
    {blocked ? <section data-analysis-state="unauthorized"><p role="status">{message}</p>
      <CairnButton variant="secondary" type="button" onClick={() => router.refresh()}>{t("다시 조회", "Retry")}</CairnButton>
    </section> : v42 ? <RiskReport key={JSON.stringify([context.mode, context.fixture, context.scope, context.currency, context.window, read?.displayBinding,
      read?.serviceDate, read?.readEpoch, read?.readReceipt, epoch, view.domain?.state])}
      context={context} read={read} view={view} rows={rows} state={state} markets={data.markets} query={query}
      filters={visit ? filters : null} visit={visit}/>
      : <AllocationCanvas key={JSON.stringify([context.scope, context.currency, read?.displayBinding, state])} data={data} state={state} context={context}/>}
  </BetaShell>}
  </RiskBoundary>;
}

function RiskBoundary({ read, riskKey, onBlocked, window, filters, children }: {
  read?: DomainRead; riskKey: string; onBlocked: (issue: RiskSessionProblem) => void;
  window?: BetaContext["window"]; filters: ReturnType<typeof useVisitSlot<RiskFilters>>;
  children: (query: ReturnType<typeof useRiskRead>) => React.ReactNode;
}) {
  const { positions } = useBetaPreferences();
  const [initial] = useState(() => {
    const saved = filters ? filters.read() : positions.risk?.key === riskKey ? positions.risk : null;
    return saved?.period ?? (window === undefined ? 90 : parseBetaRiskWindow(window));
  });
  const query = useRiskRead(read, initial, onBlocked);
  return children(query);
}

function AllocationCanvas({ data, state, context }: {
  data: ReturnType<typeof researchAllocation>; state: ReturnType<typeof useHoldingRead>["state"]; context: BetaContext;
}) {
  const { t, locale } = useI18n();
  const epoch = useBetaReadFreshness()?.store.pendingEpoch();
  const [selected, setSelected] = useState<string | null>(null);
  const [origin, setOrigin] = useState<HTMLElement | null>(null);
  const current = data.top.find(item => item.key === selected);
  const percent = (value: number) => value.toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const delta = (value: number) => (value > 0 ? "+" : "") + percent(value) + "%p";
  const title = t("상위 " + data.top.length + "종목 비중", "Top " + data.top.length + " holdings");
  const listing: Record<Listing, string> = { domestic: t("국내 상장", "Korean listings"), overseas: t("해외 상장", "Overseas listings"), gold: t("금현물", "Spot gold"), unknown: t("시장 미확인", "Market unconfirmed") };
  const subtotal = state === "partial" ? t(" · 확인 소계 기준", " · Confirmed subtotal") : "";
  const largest = data.markets[0], drift = data.differences[0];
  const shares = data.top.map(item => item.share);
  if (data.remainder > 0) shares.push(data.remainder);
  const assets = betaReadHref(betaHref("/beta/portfolio/structure", context), epoch);
  const content = <div className={styles.detail}><section className={card.panel}><h3>{t("상장시장 구성", "Listing markets")}{subtotal}</h3>
        {data.markets.map(item => <div className={styles.market} key={item.key}><span>{listing[item.key]}</span><span className={styles.marketTrack} aria-hidden="true"><i data-market={item.key} style={{ width: item.share + "%" }}/></span><b>{percent(item.share)}%</b></div>)}
        <p className={styles.note}>{t("상장시장 기준 · 환율 노출과는 달라요", "Listing markets and currency exposure are measured separately.")}</p></section><section className={card.panel}><h3>{t("계좌별 목표와의 간격", "Target gaps by account")}</h3>
        {data.differences.map(item => <div key={item.key} className={styles.gap}><span>{item.name}<small>{item.account ?? t("계좌 확인 전","Unknown account")}</small></span><b data-under={item.difference === 0 ? undefined : item.difference < 0}>{delta(item.difference)}</b>
          <span className={styles.driftTrack} aria-hidden="true"><i data-under={item.difference < 0 || undefined} style={{ width: Math.abs(item.difference) / Math.max(1, Math.abs(drift?.difference ?? 0)) * 47 + "%", [item.difference < 0 ? "right" : "left"]: "50%" }} /></span>
          <small>{t("현재", "Current")} {percent(item.share)}% <span>{t("목표", "Target")} {percent(item.target)}%</span></small></div>)}
        {!drift && <p>{state === "partial" ? t("전체 평가액이 확인되면 목표와 비교할 수 있어요.", "Target gaps require a complete portfolio valuation.") : t("확인된 목표 비중이 없어요.", "No confirmed target weights.")}</p>}
        <Link prefetch={false} href={assets+"#targets"}>{t("목표 비중 보기", "View targets")}</Link></section>
        <InfoDisclosure summary={t("추가 분석", "More analysis")}>
          <Link prefetch={false} href={betaReadHref(betaHref("/beta/analysis", { ...context, mode: "domain", analysis: "risk" }), epoch)}>{t("위험·분산", "Risk and diversification")}</Link>
          <Link prefetch={false} href={betaReadHref(betaHref("/beta/analysis", { ...context, mode: "domain", analysis: "holdings" }), epoch)}>{t("집중·통화", "Concentration and currency")}</Link>
          <Link prefetch={false} href={betaReadHref("/beta/etfs?" + new URLSearchParams({ mode: "domain", scope: context.scope, currency: context.currency }), epoch)}>{t("ETF 구성", "ETF holdings")}</Link>
        </InfoDisclosure>
      </div>;
  return <section className={styles.canvas} aria-label={t("포트 분석", "Portfolio analysis")}>
    {data.top.length > 0 ? <>
      <div className={styles.stage}>
        <div className={styles.figure}>
          <svg viewBox="0 0 360 284" role="img" aria-label={title + " " + percent(data.topShare) + "%"}>
            {shares.map((share, index) => {
              const start = 150 + 2.4 * shares.slice(0, index).reduce((sum, item) => sum + item, 0);
              return <g key={index} style={{ "--arc-delay": index * 48 + "ms" } as CSSProperties}><path d={arc(start, start + share * 2.4)} fill={colors[index]} data-selectable={index < data.top.length || undefined}
                onClick={index < data.top.length ? () => setSelected(current?.key === data.top[index].key ? null : data.top[index].key) : undefined}
                data-selected={!!current && current.key === data.top[index]?.key || undefined}
                opacity={index === 3 ? .27 : current && current.key !== data.top[index]?.key ? .17 : 1} /></g>;
            })}
          </svg>
          <div className={styles.reading} aria-live="polite"><span>{current?.name ?? title}</span>
            <div><strong>{percent(current?.share ?? data.topShare)}</strong><small>%</small></div>
            <CairnButton variant="bare" type="button" onClick={() => setSelected(null)}>{state === "partial" ? t("확인 소계 기준", "Confirmed subtotal") : current ? title : context.scope.startsWith("account:") ? t("평가액 기준", "By holding value") : t("계좌 합산 · 평가액 기준", "Combined by value")}</CairnButton>
          </div>
        </div>
        <div className={styles.legend}>{data.top.map((item, index) => <CairnButton variant="bare" key={item.key} type="button"
          aria-pressed={item.key === selected} onClick={() => setSelected(item.key === selected ? null : item.key)}>
          <span title={item.name}><i style={{ background: colors[index] }} />{item.name}</span><b>{percent(item.share)}<small>%</small></b>
        </CairnButton>)}</div>
      </div>
      <CairnButton variant="bare" type="button" className={styles.dock} aria-haspopup="dialog" aria-expanded={!!origin} onClick={event => setOrigin(event.currentTarget)}>
        <b>{t("포트 들여다보기", "Explore portfolio")}<Scan size={16}/></b>
        <span className={styles.dockStats}><span><small>{t("상장시장", "Listing market")}{subtotal}</small>{largest && <><b>{listing[largest.key]}</b><em>{percent(largest.share)}%</em></>}</span>
        <span><small>{t("목표와 가장 큰 차이", "Largest target gap")}</small>{drift ? <><b>{drift.name} · {drift.account ?? t("계좌 확인 전","Unknown account")}</b><em>{delta(drift.difference)}</em></> : t("목표 확인 전", "Target unavailable")}</span></span>
      </CairnButton>
    </> : <div className={styles.empty}>{state === "ready" ? <p>{t("비중을 계산할 평가액이 없어요.", "No valued positions to compare.")}</p> :
      <HoldingReadStatus state={state} className={styles.note} />}<Link href={assets} prefetch={false}>{t("자산 보기", "View assets")}</Link></div>}
    {origin && <ResearchSheet trigger={origin} onClosed={() => setOrigin(null)} title={t("포트 들여다보기", "Explore portfolio")}>
      {content}
    </ResearchSheet>}
  </section>;
}
