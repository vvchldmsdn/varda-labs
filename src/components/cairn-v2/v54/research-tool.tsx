"use client";

import dynamic from "next/dynamic";
import { useState, useRef, useCallback, useLayoutEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTransientBack } from "../use-transient-back";
import { V38_MOBILE_QUERY } from "../use-v38-mobile";
import { ChartNoAxesColumn, CircleCheck, Orbit, X } from "lucide-react";
import { Button } from "@/components/cairn-ui";
import { useI18n } from "@/components/i18n/locale-provider";
import { ResearchSheet } from "../research-sheet";
import type { StructureProps } from "./structure";
import type { VerificationProps } from "./forecast";
import "./tool-panels.css";

function Loading() {
  const { t } = useI18n();
  return <p role="status">{t("준비 중…", "Loading…")}</p>;
}
const Structure = dynamic(() => import("./structure").then(m => m.Structure), {loading: Loading});
const Experiment = dynamic(() => import("./weight-experiment").then(m => m.WeightExperiment), {loading: Loading});
const Verification = dynamic(() => import("./forecast").then(m => m.Verification), {loading: Loading});

type Props = ({ kind: "structure" } & StructureProps) |
  ({ kind: "verify" } & VerificationProps) |
  { kind: "experiment"; receipt: string; scope: string; onBlocked: () => void; displayBinding?: string };

export function ResearchTool(props: Props & {anchor: HTMLElement | null}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const origin = useRef<HTMLElement | null>(null);
  const restore = useCallback(()=>{
    const target = origin.current?.isConnected && origin.current.getClientRects().length ? origin.current : triggerRef.current;
    const launcher = target?.isConnected ? target : document.querySelector<HTMLElement>('[data-launch54="'+props.kind+'"]');
    launcher?.focus({preventScroll:true});
  },[props.kind]);
  const { t } = useI18n();
  const [open, setOpen] = useState<{ trigger: HTMLElement; root: HTMLElement; desktop:boolean } | null>(null);
  const action = {
    structure: [t("별자리", "Relations"), Orbit],
    experiment: [t("비중 실험", "Weights"), ChartNoAxesColumn],
    verify: [t("예측 검증", "Validation"), CircleCheck],
  } as const;
  const [title, Icon] = action[props.kind];
  const sheetTitle = props.kind === "structure" ? t("포트 구성","Portfolio mix") : title;
  const contents = open && (<div className="labTool54" data-tool={props.kind}>
        {props.kind === "structure" ? <Structure {...props}/> :
          props.kind === "verify" ? <Verification {...props}/> :
          props.displayBinding ? <Experiment receipt={props.receipt} onBlocked={props.onBlocked} scope={props.scope} displayBinding={props.displayBinding}/> :
          <p role="status">{t("계좌 조회 후 실험할 수 있어요.", "Load your account to compare weights.")}</p>}
      </div>);
  return <>
    {props.anchor && createPortal(<Button ref={triggerRef} type="button" variant="bare" className="tool54" data-launch54={props.kind} aria-haspopup={props.anchor.closest("[data-workspace-bar]") ? "dialog" : undefined}
      aria-expanded={!!open} aria-label={title} onClick={event => {
        const source = document.activeElement;
        const trigger = source instanceof HTMLElement && source.matches("[data-launch-origin]") ? source : event.currentTarget;
        origin.current = trigger;
        const root = trigger.closest<HTMLElement>("[data-beta-root]");
        if (root && !open) setOpen({trigger, root, desktop: !matchMedia(V38_MOBILE_QUERY).matches});
      }}><Icon aria-hidden size={16} strokeWidth={1.45}/><span>{title}</span></Button>, props.anchor)}
    {open && (open.desktop ?
      <DesktopTool title={sheetTitle} onClosed={() => setOpen(null)} restore={restore}>{contents}</DesktopTool> :
      createPortal(<ResearchSheet localPreview focusLauncher={restore} trigger={open.trigger} title={sheetTitle} onClosed={() => setOpen(null)}>
        {contents}
      </ResearchSheet>, open.root))}
  </>;
}

function DesktopTool({title,children,onClosed,restore}:{
  title:string; children:ReactNode; onClosed:()=>void; restore:()=>void;
}) {
  const {t} = useI18n();
  const region = useRef<HTMLElement>(null);
  const back = useTransientBack(true, onClosed);
  function close(){ if(!back()) onClosed(); }
  useLayoutEffect(() => {
    const y = window.scrollY;
    window.scrollTo({top:0,behavior:"instant"});
    region.current?.focus({preventScroll:true});
    return () => {
      window.scrollTo({top:y,behavior:"instant"});
      requestAnimationFrame(restore);
    };
  }, [restore]);
  return <section className="desktopResearch54" tabIndex={-1} aria-label={title}
    ref={region} onKeyDown={e=>{if(e.key==="Escape"&&!e.defaultPrevented){e.preventDefault();close();}}}>
    <Button type="button" variant="bare" className="leave54" aria-label={t(title+" 닫기","Close "+title)} onClick={close}><X size={18}/></Button>
    {children}
  </section>;
}
