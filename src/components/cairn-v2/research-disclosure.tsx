"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronRight, RotateCcw, SlidersHorizontal } from "lucide-react";
import { Button } from "@/components/cairn-ui";
import { useI18n } from "@/components/i18n/locale-provider";
import { useBetaPreferences } from "./beta-provider";
import { ResearchSheet } from "./research-sheet";
import card from "./research-dock.module.css";
import styles from "./mobile-research.module.css";

type Slot = "main" | "settings" | "point" | "results";
const DockContext = createContext<Record<Slot, HTMLElement | null> | null>(null);

export function ResearchDock({ children, future = false, replayDisabled=false }: { children: ReactNode; future?: boolean; replayDisabled?: boolean }) {
  const [main, setMain] = useState<HTMLDivElement | null>(null);
  const [settings, setSettings] = useState<HTMLDivElement | null>(null);
  const [results, setResults] = useState<HTMLDivElement | null>(null);
  const [point, setPoint] = useState<HTMLDivElement | null>(null);
  const dock = useRef<HTMLDivElement>(null);
  const { t } = useI18n();
  const { reduceEffects } = useBetaPreferences();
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
  },[]);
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
  return <DockContext.Provider value={{main,settings,point,results}}>{children}
    <div ref={dock} className={card.dock} data-research-dock={future?"future":"past"} data-motion-off={reduceEffects || undefined}>
      <div className={card.top}><div ref={setMain}/>{future && <div ref={setSettings}/>}</div>
      <div className={card.bottom}>
        {future && <div ref={setPoint}/>}
        <div ref={setResults}/>
        {!future && <Button variant="bare" type="button" className={card.replay} disabled={replayDisabled || reduceEffects} aria-label={t("그래프 다시 그리기","Replay chart")} onClick={replay}><RotateCcw size={19}/></Button>}
      </div>
    </div>
  </DockContext.Provider>;
}

export function ResearchPending({ message }: { message: string }) {
  return <div className={styles.researchPending} role="status">
    <p>{message}</p>
    <div aria-hidden="true" className={styles.pendingPlot} />
  </div>;
}

export function ResearchDisclosure({ title, caption, buttonLabel = title, sheetTitle = title, completed, children, slot = "results", enabled = true, cancel }: {
  title: string; caption?: string; buttonLabel?: string; sheetTitle?: string; completed?: string | null; children: ReactNode; slot?: Slot; enabled?: boolean; cancel?: () => void;
}) {
  const targets = useContext(DockContext);
  const [origin, setOrigin] = useState<HTMLElement | null>(null);
  if (!targets || !enabled) return <>{children}</>;
  const target = targets[slot];
  const future = !!targets.settings;
  const edit = <span className={card.edit}><SlidersHorizontal size={21} strokeWidth={1.4}/></span>;
  const button = <Button variant="bare" type="button" className={slot==="results" ? (future ? card.info : card.result) : card[slot]} aria-haspopup="dialog"
    aria-label={[title,buttonLabel!==title && buttonLabel,caption].filter(Boolean).join(" · ")}
    aria-expanded={!!origin} onClick={event => setOrigin(event.currentTarget)}>
    {slot==="main" ? <><span className={card.copy}><small>{caption}</small><b>{buttonLabel}</b></span>{future ? <ChevronRight size={14}/> : edit}</>
      : slot==="settings" ? <>{edit}<span>{buttonLabel}</span></>
      : slot==="results" && future ? buttonLabel
      : <><span>{buttonLabel}</span>{caption && <b>{caption}</b>}<ChevronRight size={14}/></>}
  </Button>;
  return <>{target && createPortal(button, target)}
    {origin && <ResearchSheet completed={completed} title={sheetTitle} trigger={origin} onClosed={() => setOrigin(null)} cancel={cancel}>
      <div className={styles.sheetContent}>{children}</div>
    </ResearchSheet>}
  </>;
}
