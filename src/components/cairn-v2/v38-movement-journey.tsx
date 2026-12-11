"use client";

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { ArrowLeft, ChartNoAxesColumn, Clock3, Grid2X2, X } from "lucide-react";
import { Button } from "@/components/cairn-ui";
import { useI18n } from "@/components/i18n/locale-provider";
import { RecoveryJourneyLink } from "@/components/recovery/recovery-return";
import { betaHref, type BetaContext } from "@/lib/cairn-v2/navigation";
import { todayChangeForHistory } from "@/lib/cairn-v2/history-current";
import { movementDisplay } from "@/lib/cairn-v2/read-display";
import { displayReadMoney, type BetaView } from "@/lib/cairn-v2/read-contract";
import { instrumentLabel } from "@/lib/instrument-display";
import type { ExpansionOrigin } from "./beta-dialog";
import { HomeFlow } from "./v16-home-flow";
import { rankedDailyMovements } from "./v16-home-summary";
import { formatPercent } from "./ui/format";
import { useMobileCardFlight } from "./use-mobile-card-flight";
import { useReducedEffects } from "./use-home-theme";
import css from "./v38-movement-journey.module.css";

type Page = "overview" | "heat" | "drivers";
type Props = {origin:ExpansionOrigin; view:BetaView; context:BetaContext; onClosed:()=>void};
const tone=(value:number|null)=>value===null||value===0?"neutral":value>0?"up":"down";
export function MovementJourney({origin,view,context,onClosed}:Props) {
  const sheet=useRef<HTMLDialogElement>(null);
  const viewport=useRef<HTMLDivElement>(null);
  const {t}=useI18n();
  const [steps,setSteps]=useState<Page[]>(["overview"]);
  const [current,setCurrent]=useState<Page>("overview");
  const [destination,setDestination]=useState<Page|null>(null);
  const [days,setDays]=useState<7|14>(7);
  const [reduced]=useReducedEffects();
  const close=useMobileCardFlight({dialog:sheet,source:origin.trigger,origin,kind:"movement",onClosed});
  function visit(page:Page){
    setSteps(prior=>prior.includes(page)?prior:[...prior,page]);
    setDestination(page);
  }
  useLayoutEffect(()=>{
    const scroll=viewport.current;
    const step=scroll?.querySelector<HTMLElement>('[data-step="'+destination+'"]');
    if(!scroll || !step || !destination)return;
    const target=step.offsetTop-parseFloat(getComputedStyle(scroll).paddingTop);
    const from=scroll.scrollTop,start=performance.now();
    let frame=0;
    scroll.dataset.scrolling="true";
    function finish() {
      scroll!.scrollTop=target;delete scroll!.dataset.scrolling;
      setCurrent(destination!);setDestination(null);step!.querySelector("h2")?.focus({preventScroll:true});
    }
    function tick(now:number) {
      const progress=Math.min(1,(now-start)/720);
      scroll!.scrollTop=from+(target-from)*(1-(1-progress)**4);
      if(progress<1)frame=requestAnimationFrame(tick);else finish();
    }
    if(reduced||matchMedia("(prefers-reduced-motion:reduce)").matches||Math.abs(from-target)<2)finish();
    else frame=requestAnimationFrame(tick);
    return ()=>{cancelAnimationFrame(frame);delete scroll.dataset.scrolling;};
  },[destination,reduced]);
  function paint() {
    const scroll=viewport.current;
    if(!scroll)return;
    const inset=parseFloat(getComputedStyle(scroll).paddingTop);
    let nearest:Page="overview",distance=Infinity;
    for(const step of scroll.querySelectorAll<HTMLElement>("[data-step]")){
      const p=(scroll.scrollTop-step.offsetTop+inset)/Math.max(1,step.offsetHeight);
      if(Math.abs(p)<distance){nearest=step.dataset.step as Page;distance=Math.abs(p);}
      const amount=Math.min(1,Math.abs(p));
      step.style.setProperty("--card-tilt",Math.max(-1,Math.min(1,p))*7+"deg");
      step.style.setProperty("--card-scale",String(1-amount*.09));
      step.style.setProperty("--card-opacity",String(1-amount*.16));
      step.style.setProperty("--action-opacity",String(Math.max(0,1-amount*3)));
      step.style.setProperty("--card-pivot",p>0?"100%":"0%");
    }
    setCurrent(nearest);
  }
  useEffect(()=>{
    const scroll=viewport.current;if(!scroll)return;
    const observer=new ResizeObserver(paint);observer.observe(scroll);
    return ()=>observer.disconnect();
  },[]);
  const labels={overview:t("종목별 변동","Holding changes"),heat:t("최근 흐름","Recent trend"),drivers:t("변동 기여","Contributions")};
  const ranked=rankedDailyMovements(view);
  // Movement rows and structure rows may use different keys. Only join a unique holding in the same account and market.
  const identity = (row: {account: string | null; market?: string | null; currency?: string | null; ticker?: string | null; name: string | null}) =>
    JSON.stringify([row.account, row.market, row.currency, row.ticker, row.name]);
  const currentValues = new Map<string, number | null>();
  for (const row of view.rows) {
    const key = identity(row);
    currentValues.set(key, currentValues.has(key) ? null : row.valueKrw);
  }
  const rows = ranked.map(row => ({
    row, value: "currentValueKrw" in row ? row.currentValueKrw ?? null : "valueKrw" in row ? row.valueKrw :
      row.identityStatus === "matched" ? currentValues.get(identity(row)) ?? null : null,
  })).sort((a, b) => (b.value ?? -1) - (a.value ?? -1));
  const peak=Math.max(1,...ranked.map(row=>Math.abs(row.changeKrw)));
  const rising=ranked.filter(row=>row.changeKrw>0),falling=ranked.filter(row=>row.changeKrw<0);
  const positive=rising.reduce((sum,row)=>sum+row.changeKrw,0),negative=falling.reduce((sum,row)=>sum+row.changeKrw,0);
  const review=todayChangeForHistory(view),market=view.domain?.currentHoldingMovement;
  const net=review?review.changeKrw??null:view.domain?market?.changeKrw??null:movementDisplay(view).value;
  const rate=review?review.returnPct:market?.returnPct??null;
  const unit=context.currency==="KRW"?t("원","KRW"):"USD";
  const money=(n:number|null,signed=true)=>displayReadMoney(view,n,context.currency,signed,"dashboard");
  const withUnit = (amount: number | null, signed = true) => {
    const formatted = money(amount, signed);
    return formatted === "—" ? formatted : formatted + " " + unit;
  };
  const amountWithUnit = (value: number | null) => {
    const formatted = money(value);
    return <>{formatted}{formatted !== "—" && <small>{unit}</small>}</>;
  };
  const dates = view.domain?.heatmap?.history?.dates.slice(-days) ?? [];
  const dateLabel = (date: string) => date.slice(5).replace("-", ".");
  const trendPeriod = dates.length > 1 ? dateLabel(dates[0]) + "–" + dateLabel(dates[dates.length - 1]) + " · KRW"
    : dates.length === 1 ? dateLabel(dates[0]) + " · KRW" : t("등락률 · KRW", "Returns · KRW");
  const caption=context.mode==="domain"?view.scopeLabel:t("예시","Demo");
  const header=(p:Page)=><header className={css.header}><div><h2 tabIndex={-1}>{labels[p]}</h2><span>{p==="overview"?ranked.length+t("종목"," holdings"):p==="heat"?t("종목별 등락률","Holding returns"):t("오늘의 평가액 변화","Today's change")} · {caption}</span></div><Button variant="bare" type="button" aria-label={labels[p]+" "+t("닫기","Close")} data-dialog-close onClick={close}><X size={15}/></Button></header>;
  const overview=<>{header("overview")}<div className={css.summary}>
    <span>{t("오늘의 변동","Today's change")}</span><strong data-tone={tone(net)}>{amountWithUnit(net)}</strong>{rate != null && <b data-tone={tone(rate)}>{formatPercent(rate,2,true)}</b>}
    {rows.length > 0 && <>
      <svg className={css.landscape} viewBox="0 0 320 72" preserveAspectRatio="none" role="img" aria-label={t("종목별 오늘의 평가액 기여","Daily valuation change by holding")}>
        <path d="M3 36H317" />
        {rows.map(({row}, index) => {
          const height = Math.max(2, Math.abs(row.changeKrw) / peak * 30);
          const spacing = 310 / rows.length;
          const width = spacing * 0.74;
          const y = row.changeKrw > 0 ? 34 - height : row.changeKrw < 0 ? 38 : 35;
          return <rect key={row.key} data-tone={tone(row.changeKrw)} x={5 + index * spacing + (spacing - width) / 2}
            y={y} width={width} height={height} rx={Math.min(width / 2, height / 2, 5)}>
            <title>{instrumentLabel(row)} {withUnit(row.changeKrw)}</title>
          </rect>;
        })}
      </svg>
      <div className={css.key}><span data-tone="up">{t("상승","Up")} {rising.length}</span><span data-tone="down">{t("하락","Down")} {falling.length}</span></div>
    </>}</div>
    <div className={css.listLabels}><span>{t("종목 · 평가액","Holding · value")}</span><span>{t("오늘의 변동","Today's change")}</span></div>
    <div className={css.list}>{rows.map(({row,value})=><div className={css.holding} key={row.key}><div><b>{instrumentLabel(row)}</b><small>{withUnit(value, false)}</small></div><div data-tone={tone(row.changeKrw)}><strong>{withUnit(row.changeKrw)}</strong><small>{formatPercent(row.returnPct,2,true)}</small></div></div>)}
    {!rows.length&&<p role="status">{t("비교할 종목 정보가 없어요.","No comparable holdings.")}</p>}</div></>;
  const drivers=<>{header("drivers")}<div className={css.net}><span>{t("오늘의 변동","Today's change")}</span><strong data-tone={tone(net)}>{amountWithUnit(net)}</strong></div><div className={css.totals}>
    {[[t("상승","Up"),rising.length,positive],[t("하락","Down"),falling.length,negative]].map(([label,count,value])=><div key={label}><span>{label} {count}{t("종목"," holdings")}</span><strong data-tone={tone(Number(value))}>{amountWithUnit(ranked.length ? Number(value) : null)}</strong></div>)}</div>
    <div className={css.split} aria-hidden="true"><i data-tone="up" style={{flex:positive}}/><i data-tone="down" style={{flex:-negative}}/></div>
    <div className={css.listLabels}><span>{t("기여가 큰 종목부터","Largest contributions first")}</span><span>{t("변동 금액","Change")}</span></div>
    <div className={css.list} role="list" aria-label={t("종목별 변동 기여 목록","Contributions by holding")}>{[...ranked].sort((a,b)=>Math.abs(b.changeKrw)-Math.abs(a.changeKrw)).map(row=><div key={row.key} role="listitem" className={css.driver}><span>{instrumentLabel(row)}</span><strong data-tone={tone(row.changeKrw)}>{amountWithUnit(row.changeKrw)}</strong><i data-tone={tone(row.changeKrw)} style={{"--strength":100*Math.abs(row.changeKrw)/peak+"%"} as CSSProperties}/></div>)}{!ranked.length&&<p>{t("비교할 종목 정보가 없어요.","No comparable holdings.")}</p>}</div></>;
  const heat=<>{header("heat")}<div className={css.period}><span>{trendPeriod}</span><div role="group" aria-label={t("종목 흐름 기간","Trend period")}>{([7,14] as const).map(n=><Button variant="bare" key={n} aria-pressed={days===n} onClick={()=>setDays(n)}>{n}{t("일","d")}</Button>)}</div></div><div className={css.heat}><HomeFlow view={view} maxDates={days} journey/></div><div className={css.legend}><span>−2%</span><i/><span>+2%</span><small>{t("비교 없음","Unavailable")}</small></div></>;
  function action(page:"heat"|"drivers"){return <Button variant="bare" type="button" onClick={()=>visit(page)}>{page==="heat"?<Grid2X2/>:<ChartNoAxesColumn/>}{labels[page]}</Button>;}
  return <dialog ref={sheet} className={css.dialog} data-v38-movement aria-label={labels[current]} tabIndex={-1} onCancel={e=>{e.preventDefault();close();}} onClick={e=>{if(e.target===e.currentTarget)close();}}>
    <div ref={viewport} className={css.viewport} data-flight-scene onScroll={paint} onClick={e=>{if((e.target as Element).matches('[data-step],[data-flight-scene]'))close();}} onWheel={()=>setDestination(null)} onTouchStart={()=>setDestination(null)}>
      {steps.map((p,i)=><section className={css.step} data-step={p} key={p}><div className={css.slot}><article className={css.card} inert={p!==current} data-flight-card data-current={p===current} data-beta-panel>{p==="overview"?overview:p==="heat"?heat:drivers}</article>
      {p!==current&&<Button variant="bare" className={css.peek} aria-label={labels[p]} onClick={()=>visit(p)}/>}</div>
      <nav className={css.actions} data-flight-actions inert={p!==current} aria-label={labels[p]}>{p==="overview"?<>{action("heat")}{action("drivers")}<RecoveryJourneyLink href={betaHref("/beta/history",context)}><Clock3/>{t("내 거래","Trades")}</RecoveryJourneyLink></>:<><Button variant="bare" onClick={()=>visit(steps[Math.max(i-1,0)])}><ArrowLeft/>{t("이전 카드","Previous card")}</Button>{action(p==="heat"?"drivers":"heat")}</>}</nav></section>)}
    </div>
  </dialog>;
}

