"use client";

import { useEffect, useId, useMemo, useRef, type PointerEvent } from "react";
import { nearestLabDateIndex } from "@/components/investment-lab/investment-lab-chart-presentation";
import { useI18n } from "@/components/i18n/locale-provider";
import type { LabModel } from "@/lib/cairn-v2/lab-contract";
import styles from "./mobile-research.module.css";

type Rows = LabModel["comparison"]["rows"];
const dateTime = (value: string) => Date.parse(value + "T00:00:00Z");

export function ResearchComparisonPlot({ rows, at, onSelect, width, height, reading, mobileReading }: {
  rows: Rows; at: number; onSelect: (at: number) => void; width: number; height:number; reading:string; mobileReading?:boolean;
}) {
  const uid = useId();
  const { t } = useI18n();
  const gesture = useRef<{ x: number; y: number; id: number } | null>(null);
  const { dates, start, duration, left, right, top, bottom, x, y, series, lines }=useMemo(()=>{
    const dates = rows.map(row => row.serviceDate);
    const timestamps = dates.map(dateTime);
    const start = timestamps[0], duration = timestamps.at(-1)! - start;
    const left = 14, right = width - 14, top = 18, bottom = height - 30;
    const x = (i: number) => left + (right - left) * (duration ? (timestamps[i] - start) / duration : .5);
    let min = Infinity, max = -Infinity;
    for (const row of rows) {
      min = Math.min(min, row.actualMarketValueKrw, row.scenarioMarketValueKrw);
      max = Math.max(max, row.actualMarketValueKrw, row.scenarioMarketValueKrw);
    }
    const pad = Math.max((max - min) * .15, rows[0].actualMarketValueKrw * .025, 1), lo = Math.max(0, min - pad), hi = max + pad;
    const y = (value: number) => top + (hi - value) / (hi - lo) * (bottom - top);
    const series = [
      { key:"scenarioMarketValueKrw", color:"var(--mobile-down,#50778c)", opacity:.12 },
      { key:"actualMarketValueKrw", color:mobileReading ? "var(--mobile-ink)" : "var(--mobile-up,#996650)", opacity:.18 },
    ] as const;
    const lines=series.map(s=>rows.map((row,i)=>(i?"L":"M")+x(i)+","+y(row[s.key])).join(" "));
    return {dates,start,duration,left,right,top,bottom,x,y,series,lines};
  },[rows,width,height,mobileReading]);
  const dateX = Math.max(left + 36, Math.min(x(at),right - 36));
  const frame=useRef<number | null>(null);
  function cancelMove(){
    if(frame.current!==null) cancelAnimationFrame(frame.current);
    frame.current=null;
  }
  useEffect(()=>cancelMove,[rows]);
  function pointer(event: PointerEvent<SVGSVGElement>,commit=false) {
    const svg=event.currentTarget, clientX=event.clientX;
    cancelMove();
    function update(){
      frame.current=null;
      const bounds = svg.getBoundingClientRect();
      if(!bounds.width) return;
      const fraction = ((clientX - bounds.left) * width / bounds.width - left) / (right - left);
      const next=nearestLabDateIndex(dates, start + Math.max(0, Math.min(1, fraction)) * duration);
      if(next!==at) onSelect(next);
    }
    if(commit) update(); else frame.current=requestAnimationFrame(update);
  }
  return <svg viewBox={`0 0 ${width} ${height}`} className={styles.pastPlot} data-research-plot tabIndex={0}
    role="slider" aria-label={t("비교 날짜", "Comparison date")} aria-valuemin={0} aria-valuemax={rows.length - 1} aria-valuenow={at} aria-valuetext={reading}
    onKeyDown={e => {
      const next = e.key === "Home" ? 0 : e.key === "End" ? rows.length - 1 :
        e.key === "ArrowLeft" || e.key === "ArrowDown" ? at-1 :
        e.key === "ArrowRight" || e.key === "ArrowUp" ? at+1 : null;
      if (next !== null) { e.preventDefault(); onSelect(Math.max(0, Math.min(rows.length - 1, next))); }
    }}
    onPointerDown={e => { if(!e.isPrimary){cancelMove();gesture.current=null;return;} gesture.current={x:e.clientX,y:e.clientY,id:e.pointerId}; }}
    onPointerMove={e => {
      const g=gesture.current;
      if (e.pointerType === "mouse") { pointer(e); return; }
      if (!g || g.id !== e.pointerId) return;
      if (Math.abs(e.clientY-g.y)>8 && Math.abs(e.clientY-g.y)>Math.abs(e.clientX-g.x)) gesture.current=null;
      else if (Math.abs(e.clientX-g.x)>8) pointer(e);
    }}
    onPointerUp={e => { if (gesture.current?.id===e.pointerId) pointer(e,true); gesture.current=null; }}
    onPointerCancel={() => { cancelMove();gesture.current=null; }}>
    {!mobileReading && <defs>{series.map(s => <linearGradient key={s.key} id={uid+s.key} x1="0" y1="0" x2="0" y2="1">
      <stop stopColor={s.color} stopOpacity={s.opacity}/><stop offset="1" stopColor={s.color} stopOpacity="0"/>
    </linearGradient>)}</defs>}
    {mobileReading ? <line x1={left} x2={right} y1={bottom} y2={bottom} stroke="var(--mobile-line)" strokeDasharray="2 5"/>
      : [0,1,2].map(n => <line key={n} x1={left} x2={right} y1={top+n*(bottom-top)/2} y2={top+n*(bottom-top)/2} stroke="var(--mobile-line)" opacity=".45"/>)}
    <g className={styles.pastLines}>{series.map((s,index) => {
      const line = lines[index];
      return <g key={s.key}>
        {!mobileReading && <path d={line+`L${x(rows.length-1)},${bottom}H${x(0)}Z`} fill={"url(#"+uid+s.key+")"}/>}
        <path d={line} fill="none" stroke={s.color} strokeWidth={mobileReading && index === 1 ? 2.5 : 2.1}
          opacity={mobileReading && index === 0 ? .72 : 1} strokeLinejoin="round" strokeLinecap="round"/></g>;
    })}</g>
    <g className={styles.pastMarkers}><path d={`M${x(at)},${top}V${bottom}`} stroke="currentColor" strokeDasharray="2 5" opacity=".27"/>
    {series.map(s=><g key={s.key} fill={s.color}><circle cx={x(at)} cy={y(rows[at][s.key])} r={10} opacity=".12"/><circle cx={x(at)} cy={y(rows[at][s.key])} r={4.2} stroke="var(--mobile-solid)" strokeWidth={2.5}/></g>)}</g>
    <g data-plot-dates="" fill="var(--mobile-muted)" fontSize={12}>
      {(!mobileReading || dateX - left > 80) && <text x={left} y={height-6}>{dates[0].slice(5).replace("-",".")}</text>}
      {mobileReading && <text x={dateX} y={height-6} fill="currentColor" textAnchor="middle">{dates[at].replaceAll("-",".")}</text>}
      {(!mobileReading || right - dateX > 80) && <text x={right} y={height-6} textAnchor="end">{dates.at(-1)!.slice(5).replace("-",".")}</text>}
    </g>
  </svg>;
}
