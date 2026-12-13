"use client";

import { createContext, useContext, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Scan, RotateCcw, SlidersHorizontal } from "lucide-react";
import { Button } from "@/components/cairn-ui";
import { useI18n } from "@/components/i18n/locale-provider";
import { useBetaPreferences } from "./beta-provider";
import { ResearchSheet } from "./research-sheet";
import { useV38Mobile } from "./use-v38-mobile";
import styles from "./mobile-research.module.css";

const DockContext = createContext<{ conditions: HTMLElement | null; results: HTMLElement | null } | null>(null);

export function ResearchDock({ children, replayDisabled=false }: { children: ReactNode; replayDisabled?: boolean }) {
  const mobile = useV38Mobile();
  const [conditions, setConditions] = useState<HTMLDivElement | null>(null);
  const [results, setResults] = useState<HTMLDivElement | null>(null);
  const dock = useRef<HTMLDivElement>(null);
  const { t } = useI18n();
  const { reduceEffects } = useBetaPreferences();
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
  return <DockContext.Provider value={mobile ? { conditions, results } : null}>{children}
    {mobile && <div ref={dock} className={styles.combinedDock} data-research-dock>
      <div className={styles.dockFirst}><div ref={setConditions}/>
        <Button variant="bare" type="button" className={styles.replay} disabled={replayDisabled || reduceEffects} aria-label={t("그래프 다시 그리기","Replay chart")} onClick={replay}><RotateCcw size={17}/></Button>
      </div><div className={styles.dockLast} ref={setResults}/>
    </div>}
  </DockContext.Provider>;
}

export function ResearchPending({ message }: { message: string }) {
  return <div className={styles.researchPending} role="status">
    <p>{message}</p>
    <div aria-hidden="true" className={styles.pendingPlot} />
  </div>;
}

export function ResearchDisclosure({ title, caption, buttonLabel = title, sheetTitle = title, completed, children, conditions = false, enabled = true }: {
  title: string; caption?: string; buttonLabel?: string; sheetTitle?: string; completed?: string | null; children: ReactNode; conditions?: boolean; enabled?: boolean;
}) {
  const mobile = useV38Mobile();
  const targets = useContext(DockContext);
  const [origin, setOrigin] = useState<HTMLElement | null>(null);
  if (!mobile || !enabled) return <>{children}</>;
  const button = <Button variant="bare" type="button" className={conditions ? styles.conditionsOpen : styles.resultsOpen}
    aria-label={title} aria-haspopup="dialog" aria-expanded={!!origin} onClick={event => setOrigin(event.currentTarget)}>
    {conditions ? <><span><small>{caption}</small><b>{buttonLabel}</b></span><SlidersHorizontal size={19} /></>
      : <><span>{title}</span><small>{caption}</small><Scan size={14}/></>}
  </Button>;
  const slot = targets?.[conditions ? "conditions" : "results"];
  return <>{slot ? createPortal(button, slot) : !targets && button}
    {origin && <ResearchSheet completed={completed} title={sheetTitle} trigger={origin} onClosed={() => setOrigin(null)}>
      <div className={styles.sheetContent}>{children}</div>
    </ResearchSheet>}
  </>;
}
