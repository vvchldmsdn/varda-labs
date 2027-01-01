"use client";

import {useV42} from "./v42/mobile";
import { DockContext, type Slot } from "./research-dock-context";
import { useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronRight, RotateCcw, SlidersHorizontal } from "lucide-react";
import Link from "next/link";
import { targetEditorHref } from "@/lib/cairn-v2/target-editor-contract";
import type { BetaContext } from "@/lib/cairn-v2/navigation";
import { Button } from "@/components/cairn-ui";
import { useI18n } from "@/components/i18n/locale-provider";
import { useBetaPreferences } from "./beta-provider";
import { useV38Mobile } from "./use-v38-mobile";
import { PositionContext, type PathPosition } from "./research-position";
import { useVisitSlot } from "./visit-context";
import { ResearchSheet } from "./research-sheet";
import card from "./research-dock.module.css";
import styles from "./mobile-research.module.css";

const wideQuery = "(min-width:1024px)";
function subscribeWide(listener:()=>void) {
  const query = matchMedia(wideQuery);
  query.addEventListener("change",listener);
  return ()=>query.removeEventListener("change",listener);
}
const isWide = () => matchMedia(wideQuery).matches;
const compact = () => false;
export function ResearchDock({ children, future = false, replayDisabled=false, positionKey="" }: { children: ReactNode; positionKey?:string; future?: boolean; replayDisabled?: boolean }) {
  const mobile = useV38Mobile();
  const desktop = useSyncExternalStore(subscribeWide,isWide,compact) && !mobile;
  const [main, setMain] = useState<HTMLDivElement | null>(null);
  const [settings, setSettings] = useState<HTMLDivElement | null>(null);
  const [results, setResults] = useState<HTMLDivElement | null>(null);
  const [point, setPoint] = useState<HTMLDivElement | null>(null);
  const tension = useV42();
  const dock = useRef<HTMLDivElement>(null);
  const [inlineHost, setInlineHost] = useState<HTMLDivElement|null>(null);
  const { t } = useI18n();
  const { reduceEffects } = useBetaPreferences();
  const slot = useVisitSlot<PathPosition>("simulation-path", {coordinates:true});
  useEffect(() => {
    const surface=dock.current!;
    let press: {id:number; x:number; y:number} | undefined;
    const clear=()=>{press=undefined; delete surface.dataset.pressed;};
    function down(e:PointerEvent) {
      if(e.button || !e.isPrimary || !(e.target instanceof Element) || !e.target.closest("button:enabled"))return;
      press={id:e.pointerId,x:e.clientX,y:e.clientY};
      surface.dataset.pressed="true";
    }
    function move(e:PointerEvent) {
      if(press?.id===e.pointerId && (!e.buttons || Math.hypot(e.clientX-press.x,e.clientY-press.y)>12))clear();
    }
    function key(e:KeyboardEvent) {
      if((e.key===" "||e.key==="Enter") && e.target instanceof HTMLButtonElement) surface.dataset.pressed="true";
    }
    const controller=new AbortController();
    const opts={signal:controller.signal, passive:true};
    surface.addEventListener("pointerdown",down,opts);
    surface.addEventListener("keydown",key,opts);
    surface.addEventListener("focusout",clear,opts);
    window.addEventListener("pointermove",move,opts);
    for(const event of ["pointerup","pointercancel","keyup","blur","scroll","pagehide"]) window.addEventListener(event,clear,opts);
    document.addEventListener("visibilitychange",clear,opts);
    return ()=>{controller.abort();clear();};
  },[tension,future,inlineHost]);
  function replay() {
    const chart = dock.current?.parentElement?.querySelector<HTMLElement>("[data-research-plot], [data-fan-plot]");
    if (!chart || reduceEffects || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const future = chart.hasAttribute("data-fan-plot");
    const lines = chart.querySelector(future ? "[data-path-lines]" : "." + styles.pastLines);
    const markers = chart.querySelector(future ? "[data-path-markers]" : "." + styles.pastMarkers);
    for (const layer of [lines, markers]) {
      layer?.getAnimations().filter(effect => effect.id === "research-sweep").forEach(effect => effect.cancel());
    }
    lines?.animate([{ clipPath:"inset(0 100% 0 0)" }, { clipPath:"inset(0)" }],
      { id:"research-sweep", duration:future ? 1180 : 1020, easing:"cubic-bezier(.22,.7,.22,1)" });
    markers?.animate([{ opacity:0 }, { opacity:1 }],
      { id:"research-sweep", delay:future ? 860 : 700, duration:320, fill:"backwards" });
  }
  // Only move the tools. Keep the same content subtree (open details and loaded evidence) across breakpoints.
  const toolsFirst = tension && future;
  const tools = <div ref={dock} className="futureTools" role="group" aria-label={t("경로 모형과 조건","Path model and settings")}>
      <div ref={setMain}/><div ref={setSettings}/><div ref={setResults}/>
    </div>;
  return <DockContext.Provider value={{desktop,main,settings,point,results,future,setInlineHost}}>
    {toolsFirst && (inlineHost ? createPortal(tools, inlineHost) : tools)}
    <PositionContext.Provider value={future ? {key:positionKey,slot} : null}><div className={card.content}>{children}</div></PositionContext.Provider>
    {!toolsFirst && <div ref={dock} className={card.dock} data-panel={desktop || undefined} data-research-dock={future?"future":"past"} data-motion-off={reduceEffects || undefined}>
      <div className={card.top}><div ref={setMain}/>{future && <div ref={setSettings}/>}</div>
      <div className={card.bottom}>
        {future && <div ref={setPoint}/>}
        <div ref={setResults}/>
        {!future && <Button variant="bare" type="button" className={card.replay} disabled={replayDisabled || reduceEffects} aria-label={t("그래프 다시 그리기","Replay chart")} onClick={replay}><RotateCcw size={19}/></Button>}
      </div>
    </div>}
  </DockContext.Provider>;
}

export function ResearchAlternatives({ context, future = false, epoch }: {
  context: BetaContext; future?: boolean; epoch?: string | null;
}) {
  const {t} = useI18n();
  if (context.mode !== "domain") return null;
  return <nav className={card.alternatives} aria-label={t("지금 할 수 있는 일", "Available now")}>
    <Link prefetch={false} href={targetEditorHref(context,epoch)}>{t("목표 비중 설정", "Set targets")}</Link>
    <Link prefetch={false} href={future ? "/demo/simulation" : "/demo/lab"}>{t("예시 자료로 체험", "Explore sample data")}</Link>
  </nav>;
}

export function ResearchPending({ message }: { message: string }) {
  return <div className={styles.researchPending} role="status">
    <p>{message}</p>
    <div aria-hidden="true" className={styles.pendingPlot} />
  </div>;
}

export function ResearchDisclosure({ tools, title, caption, buttonLabel = title, sheetTitle = title, completed, children, slot = "results", enabled = true, cancel }: {
  tools?: ReactNode; title: string; caption?: string; buttonLabel?: string; sheetTitle?: string; completed?: string | null; children: ReactNode; slot?: Slot; enabled?: boolean; cancel?: () => void;
}) {
  const tension = useV42();
  const {t}=useI18n();
  const targets = useContext(DockContext);
  const [origin, setOrigin] = useState<HTMLElement | null>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  const focusLauncher = useCallback(() => launcher.current?.focus(), []);
  if (!targets || !enabled) return <>{children}</>;
  const target = targets[slot];
  const {future} = targets;
  if(tension && future && slot==="results"){title=buttonLabel=t("전체 결과","Results");sheetTitle=t("전체 경로의 종료 결과","All path outcomes")}
  if (targets.desktop && !origin && !future && slot==="main" && target)
    return createPortal(<section className={card.period} aria-label={title}><h2>{title}</h2>{children}</section>,target);
  const edit = <span className={card.edit}><SlidersHorizontal size={21} strokeWidth={1.4}/></span>;
  const button = <Button ref={launcher} variant="bare" type="button" className={slot==="results" ? (future ? card.info : card.result) : card[slot]} aria-haspopup="dialog"
    aria-label={[title,buttonLabel!==title && buttonLabel,caption].filter(Boolean).join(" · ")}
    aria-expanded={!!origin} onClick={event => setOrigin(event.currentTarget)}>
    {tension && future && slot==="main" ? <><span><b>{buttonLabel}</b><small>{caption}</small></span><ChevronRight size={14} aria-hidden="true"/></>
      : tension && future && slot==="settings" ? <><SlidersHorizontal size={16} strokeWidth={1.6} aria-hidden="true"/>{buttonLabel}</>
      : slot==="main" ? <><span className={card.copy}><small>{caption}</small><b>{buttonLabel}</b></span>{future ? <ChevronRight size={14}/> : edit}</>
      : slot==="settings" ? <>{edit}<span>{buttonLabel}</span></>
      : slot==="results" && future ? buttonLabel
      : <><span>{buttonLabel}</span>{caption && <b>{caption}</b>}<ChevronRight size={14}/></>}
  </Button>;
  return <>{target && createPortal(<>{targets.desktop && !origin && tools}{button}</>, target)}
    {origin && <ResearchSheet completed={completed} title={sheetTitle} trigger={origin} focusLauncher={focusLauncher} onClosed={() => setOrigin(null)} cancel={cancel}
      surface={slot==="main" && future ? "choice" : slot==="settings" || slot==="main" ? "conditions" : "page"}>
      <div className={styles.sheetContent}>{tools}{children}</div>
    </ResearchSheet>}
  </>;
}
