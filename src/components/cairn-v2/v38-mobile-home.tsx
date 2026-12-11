"use client";

import { Button } from "@/components/cairn-ui";
import { useId, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { Maximize } from "lucide-react";
import { useI18n } from "@/components/i18n/locale-provider";
import { instrumentLabel } from "@/lib/instrument-display";
import type { BetaContext } from "@/lib/cairn-v2/navigation";
import { displayReadMoney } from "@/lib/cairn-v2/read-contract";
import type { CardKind } from "./card-definition";
import { BetaDialog, type ExpansionOrigin } from "./beta-dialog";
import { rankedDailyMovements } from "./v16-home-summary";
import { useHoldingRead, type HoldingReadProps } from "./v16-holding-read";
import { useV16InvestmentDraft } from "./v16-investment-draft";
import { HomeFlow } from "./v16-home-flow";
import dynamic from "next/dynamic";
import type { DomainRead } from "@/lib/cairn-v2/read-contract";
import { HomeToday } from "./home-today";
import { V16RefreshStones, V16WealthRefresh } from "./v16-refresh";
import { formatPercent } from "./ui/format";
import { MobileAllocationDetail, MobileAllocationRing } from "./v38-mobile-allocation";
import s from "./v38-mobile-home.module.css";

const TodayDetail = dynamic(() => import("./today-detail").then(module => module.TodayDetail));

type Dialog = { kind: "movement" | "allocation" | "trend" | "drivers"; origin: ExpansionOrigin };
type Props = HoldingReadProps & {
  context: BetaContext; read?: DomainRead; amount: string; unit: string; balance: string | null; partial: boolean;
  history: ReactNode; open: (kind: CardKind, trigger: HTMLElement, entry?: "settings", amount?: string) => void;
  onAllHoldings: (trigger: HTMLElement) => void; onCalculate: (amount: string) => void;
};

export function MobileHome({ view, currency, composition, context, read, amount, unit, balance, partial, history, open, onAllHoldings, onCalculate }: Props) {
  const { t } = useI18n();
  const { rows, count, state } = useHoldingRead({view,currency,composition});
  const ranked = rankedDailyMovements(view);
  const preview = ranked.length > 1 ? [ranked[0], ranked[ranked.length-1]] : ranked;
  const ordered = ranked.map(row => ({ row, value: "currentValueKrw" in row ? row.currentValueKrw : "valueKrw" in row ? row.valueKrw : null }))
    .sort((a,b) => (b.value ?? -1) - (a.value ?? -1));
  const money = (n: number) => displayReadMoney(view,n,currency,true,"dashboard");
  const draft = useV16InvestmentDraft();
  const [sheet, setSheet] = useState<Dialog | null>(null);
  const [days, setDays] = useState<7 | 14>(7);
  const [slide, setSlide] = useState(0);
  const prefix = useId();
  const gesture = useRef<{id:number;x:number;y:number;start:number;chart:boolean;horizontal:boolean} | null>(null);
  const track = useRef<HTMLDivElement>(null);
  const swallowed = useRef(false);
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
  function show(kind: Dialog["kind"], trigger: HTMLElement) { setSheet({kind,origin:{trigger,rect:trigger.getBoundingClientRect()}}); }
  function follow(kind: CardKind | "holdings") {
    if (!sheet) return;
    const trigger=sheet.origin.trigger;
    setSheet(null);
    if (kind === "holdings") onAllHoldings(trigger); else open(kind,trigger);
  }
  function calculate(button: HTMLElement) {
    if (draft?.won == null || currency !== "KRW") {open("contribution",button,"settings");return;}
    onCalculate(draft.won); open("contribution",button,undefined,draft.won);
  }
  const tone = (change:number) => change === 0 ? "neutral" : change < 0 ? "negative" : "positive";
  const countText = count == null ? "—" : String(count);
  return <section data-v38-mobile-home className={s.home} aria-label={t("모바일 투자 홈","Mobile portfolio home")}>
    <section className={s.stage} aria-label={t("평가액과 자산 흐름","Value and history")}>
      <div className={s.window} tabIndex={0} aria-roledescription={t("캐러셀","carousel")} aria-label={t("자산 요약. 좌우로 넘겨 보세요.","Asset summary. Swipe to switch pages.")}
        onPointerDown={start} onPointerMove={move} onPointerUp={e=>finish(e,false)} onPointerCancel={e=>finish(e,true)}
        onClickCapture={e=>{if(swallowed.current){swallowed.current=false;e.stopPropagation();}}}
        onKeyDown={e=>{if (e.currentTarget!==e.target) return;
          if(["ArrowLeft","Home","ArrowRight","End"].includes(e.key)){e.preventDefault();setSlide(Number(e.key==="ArrowRight"||e.key==="End"));}}}>
        <div ref={track} className={s.track} data-page={slide}>
          <section id={prefix+"-balance"} inert={slide!==0} aria-hidden={slide!==0} className={s.balance}>
            <div className={s.balanceContent}>
              <div className={s.balanceLabel}><h1>{t("평가액","Value")}</h1>
                {context.mode!=="domain" && <span>{t("예시","Demo")}</span>}</div>
              <Button variant="bare" type="button" className={s.valuation} data-long={amount.length>13 || undefined} data-beta-card="value" aria-haspopup="dialog" onClick={e=>open("value",e.currentTarget)}>
                <strong>{amount}</strong><small>{unit}</small><V16RefreshStones/></Button>
              {(partial || !balance) && <small className={s.warning}>{partial ? t("확인된 평가 소계","Confirmed subtotal") : t("평가액 확인 전","Valuation unavailable")}</small>}
              <HomeToday view={view} currency={currency} onMobileDetail={button=>open("today",button)}/>
              <div className={s.refresh}><V16WealthRefresh/></div>
            </div>
          </section>
          <section id={prefix+"-history"} inert={slide!==1} aria-hidden={slide!==1} className={s.graph} data-beta-card="history">{history}</section>
        </div>
      </div>
      <nav className={s.pages} aria-label={t("홈 화면 선택","Home page selection")}>
        {[t("평가액 요약","Portfolio value"),t("자산 흐름 그래프","Value history graph")].map((label,index)=>
          <Button variant="bare" type="button" key={index} aria-label={label} aria-current={slide===index || undefined} aria-controls={prefix+(index ? "-history" : "-balance")} onClick={()=>setSlide(index)}><i/></Button>)}
      </nav>
    </section>
    <section className={s.dock} aria-label={t("내 포트폴리오","My portfolio")}>
      <Button variant="bare" type="button" className={s.movement} data-mobile-movement aria-haspopup="dialog" onClick={e=>show("movement",e.currentTarget)}>
        <span className={s.heading}>{t("종목별 변동","Holding changes")}<small>{ranked.length || (count===0 ? "0" : "—")} <Maximize size={14}/></small></span>
        <span className={s.previews}>{preview.map(row=><span key={row.key} className={s.preview} data-tone={tone(row.changeKrw)}>
          <span>{instrumentLabel(row)}</span><b>{formatPercent(row.returnPct,2,true)}</b><strong>{money(row.changeKrw)}<small>{unit}</small></strong></span>)}
          {!preview.length && <span className={s.empty}>{t("비교 근거 확인 전","No comparable holdings")}</span>}</span>
      </Button>
      <div className={s.actions}>
        <article className={s.invest} data-beta-card="contribution" id="beta-mobile-contribution">
          <Button variant="bare" className={s.setting} aria-haspopup="dialog" type="button" onClick={e=>open("contribution",e.currentTarget,"settings")}>
            <span>{t("추가 투자","Additional investment")}</span><strong>{draft?.won != null ? draft.text : "—"}<small>{t("만원","× ₩10k")}</small></strong>
          </Button>
          <Button variant="bare" className={s.calculate} type="button" data-mobile-calculate onClick={e=>calculate(e.currentTarget)}>{t("계산","Calculate")}</Button>
        </article>
        <Button variant="bare" type="button" className={s.allocation} data-mobile-structure aria-haspopup="dialog" onClick={e=>show("allocation",e.currentTarget)}>
          <MobileAllocationRing rows={rows} count={count}/>{state==="partial" && <small className={s.subtotal}>{t("확인 소계","Subtotal")}</small>}
        </Button>
      </div>
    </section>
    {sheet && <BetaDialog v16 homeMotion origin={sheet.origin} label={sheet.kind === "movement" ? t("종목별 변동","Holding changes") : sheet.kind === "trend" ? t("최근 흐름","Recent trend") : sheet.kind === "drivers" ? t("변동 기여","Contributions") : t("포트 구성","Allocation")}
      onBack={sheet.kind==="trend" || sheet.kind==="drivers" ? ()=>setSheet({...sheet,kind:"movement"}) : undefined} onClosed={()=>setSheet(null)}>
      {sheet.kind==="allocation" ? <MobileAllocationDetail rows={rows} count={count} state={state} balance={balance} onDrift={()=>follow("drift")} onHoldings={()=>follow("holdings")}/> :
        sheet.kind === "trend" ? <div className={s.detail}>
          <div className={s.detailActions} aria-label={t("종목 흐름 기간","Trend period")}>{([7,14] as const).map(n=><Button variant="bare" type="button" key={n} aria-pressed={days===n} onClick={()=>setDays(n)}>{n}{t("일"," days")}</Button>)}</div>
          <HomeFlow view={view} maxDates={days}/>
        </div> : sheet.kind==="drivers" ? <TodayDetail view={view} context={context} read={read} contributorsOnly/> : <div className={s.detail}>
          <small>{countText}{t("종목"," holdings")} · {view.scopeLabel}</small>
          <HomeToday view={view} currency={currency} onMobileDetail={()=>follow("today")}/>
          {ordered.length > 0 && <svg className={s.changePlot} viewBox="0 0 320 72" role="img" aria-label={t("종목별 일일 변동액","Daily change per holding")}>
            <path d="M4 36 H316" fill="none" stroke="currentColor" strokeDasharray="2 4" opacity=".3"/>
            {(() => { const maximum=Math.max(1,...ranked.map(row=>Math.abs(row.changeKrw)));
              return ordered.map(({row},i)=>{const x=(i+.5)*320/ordered.length,y=36-32*row.changeKrw/maximum;
                return <g key={row.key} data-tone={tone(row.changeKrw)}><title>{instrumentLabel(row)+" "+money(row.changeKrw)+" "+unit}</title><line x1={x} x2={x} y1="36" y2={y} stroke="currentColor" strokeWidth="2"/><circle cx={x} cy={y} r="3" fill="currentColor"/></g>;});
            })()}
          </svg>}
          <div className={s.detailActions}><Button variant="bare" type="button" onClick={()=>setSheet({...sheet,kind:"trend"})}>{t("최근 흐름","Recent trend")}</Button><Button variant="bare" type="button" onClick={()=>setSheet({...sheet,kind:"drivers"})}>{t("변동 기여","Contributions")}</Button></div>
          <div className={s.listHead}><span>{t("종목","Holding")}</span><span>{t("오늘의 변동","Today's change")}</span></div>
          {ordered.map(({row,value})=><div key={row.key} className={s.changeRow}><span><b>{instrumentLabel(row)}</b>{value !== null && <small>{displayReadMoney(view,value,currency,false,"dashboard")} {unit}</small>}</span><span data-tone={tone(row.changeKrw)}><b>{money(row.changeKrw)} {unit}</b><small>{formatPercent(row.returnPct,2,true)}</small></span></div>)}
          {!ordered.length && <p className={s.empty}>{t("비교할 종목 정보가 없어요.","No comparable holding data.")}</p>}
        </div>}
    </BetaDialog>}
  </section>;
}
