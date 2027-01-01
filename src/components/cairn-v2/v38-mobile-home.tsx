"use client";
import { useVisitChoice } from "./visit-context";

import { useV42 } from "./v42/mobile";
import { HomeActions } from "./daily/HomeActions";
import { DailyMovement } from "./daily/DailyMovement";
import { HomeSalesAmount } from "./realized-profit-section";
import { compactHomeWon } from "./daily/compact-won";
import { useBetaScopePicker } from "./beta-shell";
import { BetaNavigationLink } from "./beta-navigation-link";
import { useBetaExistingCrudAvailable, useBetaReadFreshness } from "./beta-provider";
import { contributionJourneyHref } from "@/lib/contribution-journey";
import type { ContributionBrief } from "@/lib/cairn-v2/contribution-brief";
import { useResearchNavigation } from "./use-research-navigation";
import { Positions } from "./v42/positions";
import { Button } from "@/components/cairn-ui";
import { useEffect, useId, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";
import { HomeTrace } from "./valuation-trace";
import { ChevronsLeftRight, ChevronDown, ChevronRight, Maximize } from "lucide-react";
import { useI18n } from "@/components/i18n/locale-provider";
import { instrumentLabel } from "@/lib/instrument-display";
import { betaReadHref, type BetaContext } from "@/lib/cairn-v2/navigation";
import { displayReadMoney } from "@/lib/cairn-v2/read-contract";
import type { CardKind } from "./card-definition";
import { BetaDialog, type ExpansionOrigin } from "./beta-dialog";
import { costMetrics, dailyMovements, rankedDailyMovements } from "./v16-home-summary";
import { HoldingDetailDialog, useHoldingRead, type HoldingReadProps } from "./v16-holding-read";
import { useV16InvestmentDraft } from "./v16-investment-draft";
import { MovementJourney } from "./v38-movement-journey";
import { useV38Press } from "./use-v38-press";
import type { DomainRead } from "@/lib/cairn-v2/read-contract";
import { HomeToday } from "./home-today";
import { V16RefreshStones, V16WealthRefresh } from "./v16-refresh";
import { formatPercent } from "./ui/format";
import { MobileAllocationControl } from "./v38-mobile-allocation";
import s from "./v38-mobile-home.module.css";

export type MobileOverlay =
  | {kind: "allocation" | "movement" | "realized"; origin: ExpansionOrigin}
  | {kind: "holding"; origin: ExpansionOrigin; key: string}
  | {kind: "brief"; origin: ExpansionOrigin; child?: {origin: ExpansionOrigin; drivers: boolean}};

type Props = HoldingReadProps & {
  context: BetaContext; read?: DomainRead; amount: string; unit: string; balance: string | null; partial: boolean;
  slide: number; selectSlide: (page: number) => void;
  history: ReactNode; open: (kind: CardKind, trigger: HTMLElement, entry?: "settings" | "calculate", amount?: string, rect?: DOMRect) => void;
  onAllHoldings: (trigger: HTMLElement) => void;
  overlay: MobileOverlay | null; onOverlay: (next: MobileOverlay | null) => void;
};

function SavedAllocationBrief({context, read}: {context: BetaContext; read: DomainRead}) {
  const {t} = useI18n();
  const [latest, setLatest] = useState<ContributionBrief | null | "error">();
  const binding = read.displayBinding;
  const {scope} = context;
  const group = scope.startsWith("portfolio:");
  useEffect(() => {
    if (!binding || group) return;
    const controller = new AbortController();
    const header = "X-Cairn-Display-Binding";
    async function load() {
      const response = await fetch("/beta/api/contribution-brief?" + new URLSearchParams({scope}), {
        credentials:"same-origin", cache:"no-store", headers:{[header]:binding!},
        signal:AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
      });
      if (!response.ok || response.headers.get(header) !== binding) throw Error("brief_unavailable");
      const {latest:result} = await response.json();
      if (result !== null && (!result || (scope !== "all" && result.scope !== scope) ||
          !read.view.domain?.scopes.some(account => account.key === result.scope))) throw Error("invalid_scope");
      if (!controller.signal.aborted) setLatest(result);
    }
    void load().catch(() => { if (!controller.signal.aborted) setLatest("error"); });
    return () => controller.abort();
  }, [scope, group, binding, read]);
  const saved = latest && latest !== "error" ? latest : null;
  const account = scope === "all" && saved ? read.view.domain?.scopes.find(item => item.key === saved.scope) : null;
  const amount = context.currency === "KRW" && typeof context.cashAmountKrw === "string" ? context.cashAmountKrw : undefined;
  const href = contributionJourneyHref("tracking", {scope:saved?.scope ?? scope, amount, currency:context.currency, beta:true}, saved?.effectId);
  return <BetaNavigationLink prefetch={false} href={href}>
    <span>{group ? t("계좌별 매수 기록을 확인해요.","Review recorded buys by account.")
      : latest === undefined ? t("최근 배분안을 확인하고 있어요.","Checking recent allocations…")
      : latest === null ? t("아직 저장한 배분안이 없어요.","No saved allocations yet.")
      : saved?.recorded == null ? t("최근 배분안의 매수 기록 미확인","Recorded buys unavailable")
      : <>{t("최근 배분안 ","Latest allocation · ")}<b>{saved.recorded}{saved.total != null && " / " + saved.total}{t("종목"," holdings")}</b>{t("을 기록했어요."," recorded.")}</>}
      <small>{t("저장한 배분안","Saved allocations")}{account && " · " + account.label}</small></span>
    <ChevronRight aria-hidden size={16} strokeWidth={1.5}/>
  </BetaNavigationLink>;
}

function BriefComparison({context,read}: {context: BetaContext; read?: DomainRead}) {
  const {t} = useI18n();
  const {past} = useResearchNavigation(context);
  const available = useBetaExistingCrudAvailable();
  const epoch = useBetaReadFreshness()?.store.pendingEpoch();
  return <>
    {available && read?.displayBinding && read.context.scope === context.scope &&
      <SavedAllocationBrief key={JSON.stringify([context.scope,read.displayBinding,read.readReceipt])} context={context} read={read}/>}
    <BetaNavigationLink prefetch={false} href={betaReadHref(past, epoch)}>
    <span>{t("과거 같은 기간에 ","Compare ")}<b>{t("내 포트와 기준","your portfolio with a benchmark")}</b>{t("을 비교해요.",".")}
      <small>{t("과거 비교 · 가상 실험","Past comparison · hypothetical")}</small></span>
    <ChevronRight aria-hidden size={16} strokeWidth={1.5}/>
    </BetaNavigationLink>
  </>;
}

export function MobileHome({ view, currency, composition, context, read, amount, unit, balance, partial, history, slide, selectSlide, open, onAllHoldings, overlay, onOverlay }: Props) {
  const { t } = useI18n();
  const { rows, count, state } = useHoldingRead({view,currency,composition});
  const tension=useV42();
  const ranked = tension ? dailyMovements(view) : rankedDailyMovements(view);
  const preview = ranked.length > 1 ? [ranked[0], ranked[ranked.length-1]] : ranked;
  const money = (n: number) => displayReadMoney(view,n,currency,true,"dashboard");
  const draft = useV16InvestmentDraft();
  const investmentText = draft?.won == null ? "—" : (Number(draft.won) / 10000).toLocaleString("ko-KR", {maximumFractionDigits:4});
  const investmentUnit = t("만원","× ₩10k");
  const separateUnit = investmentText.length > 5 || investmentUnit !== "만원";
  const settings = useRef<HTMLButtonElement>(null);
  const movementPress=useV38Press();
  const investPress=useV38Press(.96,0,button=>button.closest("article") ?? button);
  const chooseScope = useBetaScopePicker();
  const holdingPerformance = tension ? costMetrics(view, currency) : null;
  const pnl = holdingPerformance?.pnl;
  const [compact,setCompact] = useVisitChoice('compact',true);
  const shortAmount = tension && balance ? compactHomeWon(amount, unit) : null;
  const heroAmount = compact && shortAmount ? shortAmount : amount;
  const estimate = holdingPerformance && "estimated" in holdingPerformance && holdingPerformance.estimated ? "≈ " : "";
  const profitAmount = pnl != null && Number.isFinite(pnl)
    ? pnl.toLocaleString("ko-KR", {signDisplay: "exceptZero", maximumFractionDigits: currency === "USD" ? 2 : 0})
    : null;
  const profit = profitAmount == null ? "—" : estimate + profitAmount + " " + unit;
  const shortProfit = compact && profitAmount && compactHomeWon(profitAmount, unit);
  // Keep the plot mounted after first use to preserve the inspected date.
  const [historyOpened, setHistoryOpened] = useState(slide === 1);
  function setSlide(index: number) {
    if (index === 1) setHistoryOpened(true);
    selectSlide(index);
  }
  const prefix = useId();
  const gesture = useRef<{id:number;x:number;y:number;start:number;chart:boolean;horizontal:boolean} | null>(null);
  const track = useRef<HTMLDivElement>(null);
  const swallowed = useRef(false);
  useEffect(() => {
    const cancel = () => {
      gesture.current = null;
      swallowed.current = false;
      track.current?.removeAttribute("data-dragging");
      track.current?.style.removeProperty("--drag");
    };
    window.addEventListener("resize",cancel);
    window.addEventListener("blur",cancel);
    document.addEventListener("visibilitychange",cancel);
    return () => {
      window.removeEventListener("resize",cancel);
      window.removeEventListener("blur",cancel);
      document.removeEventListener("visibilitychange",cancel);
    };
  }, []);
  function start(event: PointerEvent<HTMLDivElement>) {
    swallowed.current = false;
    if (!event.isPrimary || event.button !== 0 || (event.target as Element).closest("button,a,summary")) return;
    gesture.current = {id:event.pointerId,x:event.clientX,y:event.clientY,start:performance.now(),chart:!!(event.target as Element).closest("[data-history-plot]"),horizontal:false};
  }
  function move(event: PointerEvent<HTMLDivElement>) {
    const drag = gesture.current;
    if (!drag || drag.id !== event.pointerId) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    if (!drag.horizontal) {
      if (Math.max(Math.abs(dx),Math.abs(dy)) <= 8) return;
      // A deliberate hold belongs to the chart's date inspector, a short swipe to the carousel.
      if (Math.abs(dy) >= Math.abs(dx) || drag.chart && performance.now()-drag.start >= 180) { gesture.current=null; return; }
      if (slide === 0 && dx < 0) setHistoryOpened(true);
      drag.horizontal=true; event.currentTarget.setPointerCapture(event.pointerId);
    }
    swallowed.current=true;
    track.current?.style.setProperty("--drag", ((slide === 0 && dx > 0 || slide === 1 && dx < 0) ? dx*.18 : dx) + "px");
    track.current?.setAttribute("data-dragging","");
  }
  function finish(event: PointerEvent<HTMLDivElement>, cancel: boolean) {
    const drag=gesture.current;
    if (!drag || drag.id !== event.pointerId) return;
    gesture.current=null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    track.current?.removeAttribute("data-dragging"); track.current?.style.removeProperty("--drag");
    if (cancel || !drag.horizontal) return;
    const dx=event.clientX-drag.x, distance=Math.abs(dx);
    if (distance > event.currentTarget.clientWidth*.18 || distance>30 && distance/Math.max(1,performance.now()-drag.start)>.4) setSlide(dx<0 ? 1 : 0);
  }
  function calculate(button: HTMLElement) {
    const rect = investPress.releaseRect(button);
    if (draft?.won == null || currency !== "KRW") {open("contribution",button,"settings",undefined,rect);return;}
    open("contribution",button,"calculate",draft.won,rect);
  }
  const tone = (change:number) => change === 0 ? "neutral" : change < 0 ? "negative" : "positive";
  function openToday(button: HTMLButtonElement) {
    if (tension) onOverlay({kind:"movement",origin:{trigger:button,rect:button.getBoundingClientRect()}});
    else open("today",button);
  }
  const hasEvidence = context.mode === "domain" && !!read?.displayBinding &&
    read.context.scope === context.scope && read.context.currency === currency &&
    (view.domain?.state === "ready" || view.domain?.state === "partial" || view.domain?.state === "empty");
  const movement = overlay?.kind === "movement" ? {origin: overlay.origin, drivers:false}
    : overlay?.kind === "brief" ? overlay.child : null;
  const firstScreen = <>
    <section className={s.stage} aria-label={t("평가액과 자산 흐름","Value and history")}>
      <div className={s.window} tabIndex={0} aria-roledescription={t("캐러셀","carousel")} aria-label={t("자산 요약. 좌우로 넘겨 보세요.","Asset summary. Swipe to switch pages.")}
        onPointerDown={start} onPointerMove={move} onPointerUp={e=>finish(e,false)} onPointerCancel={e=>finish(e,true)}
        onLostPointerCapture={e=>{if(e.target===e.currentTarget)finish(e,true);}}
        onClickCapture={e=>{if(swallowed.current && e.detail){swallowed.current=false;e.stopPropagation();}}}
        onKeyDown={e=>{if (e.currentTarget!==e.target) return;
          if(["ArrowLeft","Home","ArrowRight","End"].includes(e.key)){e.preventDefault();setSlide(Number(e.key==="ArrowRight"||e.key==="End"));}}}>
        <div ref={track} className={s.track} data-page={slide}>
          <section id={prefix+"-balance"} inert={slide!==0} aria-hidden={slide!==0} className={s.balance}>
            <div className={s.balanceContent}>
              <div className={s.balanceLabel}><h1>{tension ?
                <Button variant="bare" type="button" disabled={!chooseScope} aria-haspopup="dialog" onClick={event=>chooseScope?.(event.currentTarget)}>
                  {view.scopeLabel} <ChevronDown size={14} aria-hidden/>
                </Button> : t("평가액","Value")}</h1>
                {context.mode!=="domain" && <span>{t("예시","Demo")}</span>}
                {shortAmount && <Button variant="bare" type="button" className={s.toggleAmount} aria-label={compact ? t("원 단위로 보기","Show full amount") : t("단위 줄이기","Shorten amounts")} onClick={()=>setCompact(!compact)}>
                  <ChevronsLeftRight size={16} strokeWidth={1.5} aria-hidden/>
                </Button>}
              </div>
              <Button variant="bare" type="button" className={s.valuation} data-short={heroAmount !== amount} style={{"--digits":heroAmount.length} as CSSProperties} data-beta-card="value" aria-label={t("평가액 상세", "Value details") + " " + (balance ?? amount)} title={balance ?? undefined} aria-haspopup="dialog" onClick={e=>open("value",e.currentTarget)}>
                <strong aria-live="polite">{heroAmount}</strong>{balance && <small>{unit}</small>}{!tension && <V16RefreshStones/>}</Button>
              {(partial || !balance) && <small className={s.warning}>{partial ? t("확인된 평가 소계","Confirmed subtotal") : state === "empty" ? t("보유 종목 없음","No holdings") : t("평가액 확인 전","Valuation unavailable")}</small>}
              {(!tension || rows.length>0 || ranked.length>0 || state!=="empty") && <HomeToday view={view} currency={currency} context={context} onMobileDetail={openToday}/>}
              {tension && currency === "KRW" && !partial && balance && <HomeTrace view={view} open={()=>setSlide(1)}/>}
              {!tension && <div className={s.refresh}><V16WealthRefresh activeOnly/></div>}
            </div>
          </section>
          <section id={prefix+"-history"} inert={slide!==1} aria-hidden={slide!==1} className={s.graph} data-beta-card="history">{historyOpened && history}</section>
        </div>
      </div>
      {tension ? <>
        <div className={s.refresh}><V16WealthRefresh activeOnly/></div>
        {slide===0 && <div className={s.profit}>
          <Button variant="bare" type="button" aria-haspopup="dialog" title={profit}
            aria-label={t("보유손익","Unrealized") + " " + profit} onClick={e=>open("value",e.currentTarget)}>
            {t("보유손익","Unrealized")} <b data-tone={pnl != null ? tone(pnl) : undefined}>{shortProfit ? estimate + shortProfit : profit}</b>
          </Button>
          <Button variant="bare" type="button" aria-haspopup="dialog" onClick={e=>hasEvidence
            ? onOverlay({kind:"realized",origin:{trigger:e.currentTarget,rect:e.currentTarget.getBoundingClientRect()}})
            : open("today",e.currentTarget)}>
            {hasEvidence ? <HomeSalesAmount compact={compact} currency={currency}/> : t("오늘 상세","Day details")}
          </Button>
        </div>}
      </> : <nav className={s.pages} aria-label={t("홈 화면 선택","Home page selection")}>
        {[t("평가액 요약","Portfolio value"),t("자산 흐름 그래프","Value history graph")].map((label,index)=>
          <Button variant="bare" type="button" key={index} aria-label={label} aria-current={slide===index || undefined} aria-controls={prefix+(index ? "-history" : "-balance")} onClick={()=>setSlide(index)}><i/></Button>)}
      </nav>}
    </section>
    {tension ? <HomeActions historyVisible={slide === 1} onAction={(action, trigger) => {
      switch (action) {
        case "today": return openToday(trigger);
        case "brief": return onOverlay({kind:"brief",origin:{trigger,rect:trigger.getBoundingClientRect()}});
        case "trend": return setSlide(slide ? 0 : 1);
        case "contribution": return calculate(trigger);
      }
    }}/> : <section className={s.dock} aria-label={t("내 포트폴리오","My portfolio")}>
      <Button variant="bare" type="button" className={s.movement} data-mobile-movement aria-haspopup="dialog" {...movementPress.pressProps} onClick={e=>onOverlay({kind:"movement",origin:{trigger:e.currentTarget,rect:movementPress.releaseRect(e.currentTarget)}})}>
        <span className={s.heading}>{t("종목별 변동","Holding changes")}<small>{ranked.length || (count===0 ? "0" : "—")} <Maximize size={14}/></small></span>
        <span className={s.previews}>{preview.map(row => {
          const name = instrumentLabel(row);
          const change = money(row.changeKrw);
          return <span key={row.key} className={s.preview} data-tone={tone(row.changeKrw)}>
            <span title={name}>{name}</span><b>{formatPercent(row.returnPct,2,true)}</b>
            <strong style={{"--digits":change.length} as CSSProperties}>{change}{change !== "—" && <small>{unit}</small>}</strong>
          </span>;
        })}
          {!preview.length && <span className={s.empty}>{t("비교 근거 확인 전","No comparable holdings")}</span>}</span>
      </Button>
      <div className={s.actions}>
        <article className={s.invest} data-beta-card="contribution" id="beta-mobile-contribution"
          onClick={event => {if (event.target === event.currentTarget) settings.current?.click();}}>
          <Button ref={settings} variant="bare" className={s.setting} {...investPress.pressProps} aria-haspopup="dialog" type="button"
            aria-label={t("추가 투자 금액 설정", "Investment amount settings") + " · " + investmentText + " " + investmentUnit}
            onClick={e=>open("contribution",e.currentTarget,"settings",undefined,investPress.releaseRect(e.currentTarget))}>
            <span>{t("추가 투자","Additional investment")}{separateUnit && " · " + investmentUnit}</span>
            <strong style={{"--digits":investmentText.length} as CSSProperties}>{investmentText}{draft?.won != null && !separateUnit && <small>{investmentUnit}</small>}</strong>
          </Button>
          <Button variant="bare" className={s.calculate} {...investPress.pressProps} type="button" data-mobile-calculate aria-haspopup="dialog" onClick={e=>calculate(e.currentTarget)}>{t("계산","Calculate")}</Button>
        </article>
        <MobileAllocationControl context={context} rows={rows} count={count} state={state} balance={balance} scopeLabel={view.scopeLabel} unit={unit}
          opening={overlay?.kind==="allocation" ? overlay.origin : null}
          onOpening={origin=>onOverlay(origin ? {kind:"allocation",origin} : null)}
          onInvest={button=>open("contribution",button,"settings")} onDrift={button=>open("drift",button)} onHoldings={onAllHoldings}/>
      </div>
    </section>}
  </>;
  return <section data-v38-mobile-home className={s.home} aria-label={t("모바일 투자 홈","Mobile portfolio home")}>
    {tension ? <>
      <div className={"firstScreen " + s.summary} data-trend={slide === 1}>{firstScreen}</div>
      <Positions compact={compact} rows={rows} movements={ranked} money={money} amount={amount} unit={unit} state={state} partial={partial}
        onHolding={(key,trigger)=>onOverlay({kind:"holding",key,origin:{trigger,rect:trigger.getBoundingClientRect()}})}/>
    </> : firstScreen}
    {overlay?.kind==="holding" && <HoldingDetailDialog origin={overlay.origin} onClosed={()=>onOverlay(null)}
      selected={rows.find(row=>row.key === overlay.key)} view={view} composition={composition}/>}
    {overlay?.kind==="brief" && <BetaDialog v16 label={t("오늘의 브리핑", "Daily briefing")} origin={overlay.origin} onClosed={()=>onOverlay(null)}>
      <DailyMovement view={view} currency={currency} briefing open={open}
        comparison={context.mode==="domain" && <BriefComparison context={context} read={read}/>}
        onMovement={(trigger, drivers)=>onOverlay({...overlay,child:{origin:{trigger,rect:trigger.getBoundingClientRect()},drivers}})}/>
    </BetaDialog>}
    {movement && <MovementJourney view={view} context={context} origin={movement.origin}
      drivers={movement.drivers} hasEvidence={hasEvidence} fromBrief={overlay?.kind==="brief"} onEvidence={button=>open("today",button)}
      onClosed={()=>onOverlay(overlay?.kind==="brief" ? {...overlay,child:undefined} : null)}/>}
  </section>;
}
