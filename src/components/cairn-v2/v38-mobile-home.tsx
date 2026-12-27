"use client";

import { useV42 } from "./v42/mobile";
import { Invest, LiquidButton } from "./v42/tension-parts";
import { Positions } from "./v42/positions";
import { Button } from "@/components/cairn-ui";
import { useEffect, useId, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";
import { Maximize } from "lucide-react";
import { useI18n } from "@/components/i18n/locale-provider";
import { instrumentLabel } from "@/lib/instrument-display";
import type { BetaContext } from "@/lib/cairn-v2/navigation";
import { displayReadMoney } from "@/lib/cairn-v2/read-contract";
import type { CardKind } from "./card-definition";
import { type ExpansionOrigin } from "./beta-dialog";
import { dailyMovements, rankedDailyMovements } from "./v16-home-summary";
import { useHoldingRead, type HoldingReadProps } from "./v16-holding-read";
import { useV16InvestmentDraft } from "./v16-investment-draft";
import { MovementJourney } from "./v38-movement-journey";
import { useV38Press } from "./use-v38-press";
import type { DomainRead } from "@/lib/cairn-v2/read-contract";
import { HomeToday } from "./home-today";
import { V16RefreshStones, V16WealthRefresh } from "./v16-refresh";
import { formatPercent } from "./ui/format";
import { MobileAllocationControl } from "./v38-mobile-allocation";
import s from "./v38-mobile-home.module.css";

export type MobileOverlay = {kind: "allocation" | "movement"; origin: ExpansionOrigin & {focusBack?:HTMLElement}};

type Props = HoldingReadProps & {
  context: BetaContext; read?: DomainRead; amount: string; unit: string; balance: string | null; partial: boolean;
  history: ReactNode; open: (kind: CardKind, trigger: HTMLElement, entry?: "settings" | "calculate", amount?: string, rect?: DOMRect) => void;
  onAllHoldings: (trigger: HTMLElement) => void;
  overlay: MobileOverlay | null; onOverlay: (next: MobileOverlay | null) => void;
};

export function MobileHome({ view, currency, composition, context, amount, unit, balance, partial, history, open, onAllHoldings, overlay, onOverlay }: Props) {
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
  const [slide, selectSlide] = useState(0);
  // Keep the plot mounted after first use to preserve the inspected date.
  const [historyOpened, setHistoryOpened] = useState(false);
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
    // Live accounts need the dedicated daily detail, including realized profit.
    const trigger=tension && !view.domain && button.closest("[data-v38-mobile-home]")?.querySelector<HTMLElement>("[data-mobile-movement]");
    if(trigger) onOverlay({kind:"movement",origin:{trigger,focusBack:button,rect:trigger.getBoundingClientRect()}});
    else open("today",button);
  }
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
              <div className={s.balanceLabel}><h1>{t("평가액","Value")}</h1>
                {context.mode!=="domain" && <span>{t("예시","Demo")}</span>}</div>
              <Button variant="bare" type="button" className={s.valuation} style={{"--digits":amount.length} as CSSProperties} data-beta-card="value" aria-haspopup="dialog" onClick={e=>open("value",e.currentTarget)}>
                <strong>{amount}</strong>{balance && <small>{unit}</small>}<V16RefreshStones/></Button>
              {(partial || !balance) && <small className={s.warning}>{partial ? t("확인된 평가 소계","Confirmed subtotal") : state === "empty" ? t("보유 종목 없음","No holdings") : t("평가액 확인 전","Valuation unavailable")}</small>}
              {(!tension || rows.length>0 || ranked.length>0 || state!=="empty") && <HomeToday view={view} currency={currency} context={context} onMobileDetail={openToday}/>}
              <div className={s.refresh}><V16WealthRefresh activeOnly/></div>
            </div>
          </section>
          <section id={prefix+"-history"} inert={slide!==1} aria-hidden={slide!==1} className={s.graph} data-beta-card="history">{historyOpened && history}</section>
        </div>
      </div>
      <nav className={s.pages} aria-label={t("홈 화면 선택","Home page selection")}>
        {[t("평가액 요약","Portfolio value"),t("자산 흐름 그래프","Value history graph")].map((label,index)=>
          <Button variant="bare" type="button" key={index} aria-label={label} aria-current={slide===index || undefined} aria-controls={prefix+(index ? "-history" : "-balance")} onClick={()=>setSlide(index)}><i/></Button>)}
      </nav>
    </section>
    <section className={s.dock} aria-label={t("내 포트폴리오","My portfolio")}>
      {tension ? <LiquidButton rows={ranked} unit={unit} money={money} onOpen={trigger=>onOverlay({kind:"movement",origin:{trigger,rect:trigger.getBoundingClientRect()}})}/> :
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
      </Button>}
      <div className={s.actions}>
        {tension ? <Invest draft={draft} onEdit={button=>open("contribution",button,"settings")} onCalculate={calculate}/> :
        <article className={s.invest} data-beta-card="contribution" id="beta-mobile-contribution"
          onClick={event => {if (event.target === event.currentTarget) settings.current?.click();}}>
          <Button ref={settings} variant="bare" className={s.setting} {...investPress.pressProps} aria-haspopup="dialog" type="button"
            aria-label={t("추가 투자 금액 설정", "Investment amount settings") + " · " + investmentText + " " + investmentUnit}
            onClick={e=>open("contribution",e.currentTarget,"settings",undefined,investPress.releaseRect(e.currentTarget))}>
            <span>{t("추가 투자","Additional investment")}{separateUnit && " · " + investmentUnit}</span>
            <strong style={{"--digits":investmentText.length} as CSSProperties}>{investmentText}{draft?.won != null && !separateUnit && <small>{investmentUnit}</small>}</strong>
          </Button>
          <Button variant="bare" className={s.calculate} {...investPress.pressProps} type="button" data-mobile-calculate aria-haspopup="dialog" onClick={e=>calculate(e.currentTarget)}>{t("계산","Calculate")}</Button>
        </article>}
        <MobileAllocationControl context={context} rows={rows} count={count} state={state} balance={balance} scopeLabel={view.scopeLabel} unit={unit}
          opening={overlay?.kind==="allocation" ? overlay.origin : null}
          onOpening={origin=>onOverlay(origin ? {kind:"allocation",origin} : null)}
          onInvest={button=>open("contribution",button,"settings")} onDrift={button=>open("drift",button)} onHoldings={onAllHoldings}/>
      </div>
    </section>
  </>;
  return <section data-v38-mobile-home className={s.home} aria-label={t("모바일 투자 홈","Mobile portfolio home")}>
    {tension ? <>
      <div className="firstScreen" data-blank={state==="empty"&&!ranked.length}>{firstScreen}</div>
      <Positions rows={rows} movements={ranked} money={money} amount={amount} unit={unit} state={state} partial={partial}/>
    </> : firstScreen}
    {overlay?.kind==="movement" && <MovementJourney view={view} context={context} origin={overlay.origin} onClosed={()=>onOverlay(null)}/>}
  </section>;
}
