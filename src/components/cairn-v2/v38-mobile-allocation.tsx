"use client";

import { useV42 } from "./v42/mobile";
import { Corner } from "./v42/tension-effects";
import Link from "next/link";
import { betaHref, betaReadHref, type BetaContext } from "@/lib/cairn-v2/navigation";
import { Button, DismissButton } from "@/components/cairn-ui";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/components/i18n/locale-provider";
import { type HoldingSummary, HoldingReadStatus } from "./v16-holding-read";
import type { ReadState } from "@/lib/cairn-v2/read-contract";
import { useBetaPreferences, useBetaReadFreshness } from "./beta-provider";
import { startAllocationMotion } from "./v38-allocation-motion";
import { mobileAllocationColor } from "./mobile-allocation-palette";
import { useV38Press } from "./use-v38-press";
import type { ExpansionOrigin } from "./beta-dialog";
import s from "./v38-mobile-allocation.module.css";

const turn = Math.PI * 2;
function pebble(start: number, end: number) {
  const outer = 74, inner = 52, span = end - start;
  const sine = Math.sin(Math.min(Math.PI, span) / 2);
  const corner = .999 * Math.min(10, outer * sine / (1 + sine), sine < 1 ? inner * sine / (1 - sine) : Infinity);
  const outerInset = Math.asin(corner / (outer - corner)), innerInset = Math.asin(corner / (inner + corner));
  const outerWall = Math.sqrt(outer * outer - 2 * outer * corner), innerWall = Math.sqrt(inner * inner + 2 * inner * corner);
  const point = (r: number, angle: number) => (80 + r * Math.cos(angle)).toFixed(3) + " " + (80 + r * Math.sin(angle)).toFixed(3);
  const cap = "A " + corner + " " + corner + " 0 0 1 ";
  return [
    "M " + point(outer,start + outerInset), "A 74 74 0 " + Number(span - 2 * outerInset > Math.PI) + " 1 " + point(outer,end - outerInset),
    cap + point(outerWall,end), "L " + point(innerWall,end), cap + point(inner,end - innerInset),
    "A 52 52 0 " + Number(span - 2 * innerInset > Math.PI) + " 0 " + point(inner,start + innerInset),
    cap + point(innerWall,start), "L " + point(outerWall,start), cap + point(outer,start + outerInset), "Z",
  ].join(" ");
}

export function ringShapes(rows: HoldingSummary[], tension = true) {
  const parts = rows.map((row,index)=>({row,color:mobileAllocationColor(index, tension ? row.key : undefined, "paletteIndex" in row ? row.paletteIndex : undefined)})).filter(({row})=>row.weight!==null && row.weight>0);
  const sum = parts.reduce((total, {row}) => total + row.weight!, 0);
  const gap = Math.min(.05, Math.PI / Math.max(parts.length,1)), available = turn - parts.length * gap;
  let cursor = -Math.PI / 2 + gap / 2;
  return parts.map(part => {
    const end = cursor + available * part.row.weight! / sum;
    const d = pebble(cursor,end);
    cursor = end + gap;
    return { key:part.row.key,color:part.color,d };
  });
}

type Props = {
  context: BetaContext; rows: HoldingSummary[]; count: number | null; state: ReadState; balance: string | null; scopeLabel: string; unit: string;
  onDrift: (trigger: HTMLElement) => void; onHoldings: (trigger: HTMLElement) => void;
  onInvest: (trigger: HTMLElement) => void;
};
const valueText = (value: number|null, fixed = false) => value == null ? "—" : value.toLocaleString("ko-KR",{minimumFractionDigits:fixed?1:0,maximumFractionDigits:1});

function Ring({parts,count,selected,summary}: {summary?: {label:string; value:string; unit:string};parts: ReturnType<typeof ringShapes>;count: number|null;selected?: HoldingSummary}) {
  const {t} = useI18n();
  return <><svg data-allocation-ring="" viewBox="0 0 160 160" className={s.ring} aria-hidden="true">
    {!parts.length && <circle cx="80" cy="80" r="63" fill="none" stroke="currentColor" opacity=".12" strokeWidth="18"/>}
    {parts.map(part=><path key={part.key} d={part.d} fill={part.color} data-highlight={selected?(part.key===selected.key?"selected":"muted"):undefined}/>)}
  </svg><span className={s.center}><span>{selected?.name ?? summary?.label ?? t("포트 구성","Allocation")}</span>
    {summary && !selected ? <strong className={s.totalReading}>{summary.value}<small>{summary.unit}</small></strong> : <strong>{selected?valueText(selected.weight,true):count??"—"}<small>{selected ? (selected.weight!==null?"%":"") : t("종목","assets")}</small></strong>}
    {selected && <span className={s.targetReading}>{t("목표 ","Target ")}{valueText(selected.target)}{selected.target!==null && "%"}</span>}
  </span></>;
}

export function MobileAllocationControl({opening, onOpening, ...props}: Props & {
  opening: ExpansionOrigin | null; onOpening: (origin: ExpansionOrigin | null) => void;
}) {
  const {t} = useI18n();
  const press = useV38Press();
  const id = useId();
  const tension = useV42();
  const parts = useMemo(()=>ringShapes(props.rows,tension),[props.rows,tension]);
  return <>
    <Button variant="bare" type="button" className={s.trigger} {...press.pressProps} data-mobile-structure=""
      aria-haspopup="dialog" aria-controls={id} aria-label={t("종목 구성 상세 보기","View portfolio allocation")}
      onClick={event=>onOpening({rect:press.releaseRect(event.currentTarget),trigger:event.currentTarget})}>
      <Ring parts={parts} count={props.count}/>
      {props.state==="partial" && <small className={s.subtotal}>{t("확인 소계","Subtotal")}</small>}
    </Button>
    {opening && <AllocationSheet {...props} origin={opening.rect} trigger={opening.trigger} id={id} parts={parts} onClosed={()=>onOpening(null)}/>}
  </>;
}

function AllocationSheet({context,rows,count,state,balance,scopeLabel,unit,onDrift,onHoldings,onInvest,id,parts,trigger,origin,onClosed}: Props & {
  id: string; parts: ReturnType<typeof ringShapes>; trigger: HTMLElement; origin: DOMRect; onClosed: () => void;
}) {
  const {t}=useI18n(), {reduceEffects}=useBetaPreferences();
  const tension=useV42();
  const epoch=useBetaReadFreshness()?.store.pendingEpoch();
  const sheet=useRef<HTMLDialogElement>(null), hero=useRef<HTMLDivElement>(null), flight=useRef<HTMLDivElement>(null), detail=useRef<HTMLDivElement>(null);
  const motion=useRef<ReturnType<typeof startAllocationMotion>|null>(null);
  const closed=useRef(onClosed);
  useLayoutEffect(()=>{closed.current=onClosed;},[onClosed]);
  useLayoutEffect(()=>{
    const controller=startAllocationMotion({sheet:sheet.current!,hero:hero.current!,flight:flight.current!,detail:detail.current!,origin,trigger,reduceEffects,onClosed:()=>closed.current()});
    motion.current=controller;
    return ()=>{controller.dispose(); motion.current=null;};
  },[origin,trigger,reduceEffects]);
  const [selectedKey, select] = useState<string|null>(null);
  const selected=rows.find(row=>row.key===selectedKey);
  const total = balance?.endsWith(" "+unit) ? balance.slice(0,-unit.length-1) : balance;
  const summary = { label: state==="partial" ? t("확인된 평가 소계","Confirmed subtotal") : t("전체 평가액","Total value"), value: total ?? "—", unit: total ? unit : "" };
  return <dialog data-cairn-window="" id={id} ref={sheet} className={s.sheet} aria-labelledby={id+"-title"} tabIndex={-1}
    onCancel={e=>{e.preventDefault();motion.current?.close();}}
    onClick={e=>{if(e.target!==e.currentTarget)return; const r=e.currentTarget.getBoundingClientRect();if(tension||e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)motion.current?.close();}}>
    {tension && <Corner label={t("포트 구성 닫기","Close allocation")} action={()=>motion.current?.close()}/>}
    <div ref={detail} className={s.detail} data-beta-panel="">
      <header className={s.heading}><div><h2 id={id+"-title"}>{t("포트 구성","Allocation")}</h2><span>{count??"—"}{t("종목"," holdings")} · {scopeLabel}</span></div>
        {!tension && <DismissButton back className={s.close} label={t("포트 구성 닫기","Close allocation")} onClick={()=>motion.current?.close()}/>}
      </header>
      <div className={s.content} data-beta-panel-scroll="">
      <div ref={hero} className={s.hero} data-allocation-hero=""><Ring parts={parts} count={count} selected={selected} summary={summary}/></div>
      <div className={s.columns}><span>{t("종목 · 평가액","Holding · Value")}</span><span className={s.pair}><span>{t("현재","Current")}</span><span>{t("목표","Target")}</span></span></div>
      <div className={s.list}>
        {rows.map((row,index)=><Button key={row.key} variant="bare" type="button" className={s.row} aria-pressed={row.key===selectedKey} onClick={()=>select(row.key===selectedKey?null:row.key)}>
          <i aria-hidden="true" style={{background:mobileAllocationColor(index, tension ? row.key : undefined, "paletteIndex" in row ? row.paletteIndex : undefined)}}/>
          <span><b>{row.name}</b><small>{row.amount}</small>{row.account && <small className={s.account}>{row.account}</small>}</span>
          <span className={s.pair}><strong>{valueText(row.weight,true)}{row.weight!==null && <small>%</small>}</strong><span>{valueText(row.target)}{row.target!==null && <small>%</small>}</span></span>
        </Button>)}
        {!rows.length && <HoldingReadStatus state={state} className={s.note}/>}
        {state==="partial" && <p className={s.note}>{t("비중은 확인된 소계 기준이에요.","Weights use the confirmed subtotal.")}</p>}
        <div className={s.more}>
          <Button variant="bare" type="button" onClick={event=>onDrift(event.currentTarget)}>{t("목표 비중 편차","Target drift")}</Button>
          <Button variant="bare" type="button" onClick={event=>onHoldings(event.currentTarget)}>{t("보유 종목 상세","Holding details")}</Button>
          <Button variant="bare" type="button" aria-haspopup="dialog" onClick={event=>onInvest(event.currentTarget)}>{t("추가 투자 계획","Plan an investment")}</Button>
        </div>
      </div>
      <Link prefetch={false} className={s.assetsLink} href={betaReadHref(betaHref("/beta/portfolio/structure",context),epoch)} onNavigate={()=>motion.current?.close(true)}>{t("자산 자세히 보기","View assets")}</Link>
      </div>
    </div>
    <div ref={flight} className={s.flight} aria-hidden="true" hidden><Ring parts={parts} count={count}/></div>
  </dialog>;
}
