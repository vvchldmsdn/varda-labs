"use client";

import { Button } from "@/components/cairn-ui";

import { useEffect, useRef, useState } from "react";
import { ChevronLeft, Moon, Plus, Sun, UserRound } from "lucide-react";
import { RecoveryBackLink } from "@/components/recovery/recovery-return";
import { BetaNavigationLink as Link } from "./beta-navigation-link";
import { useI18n } from "@/components/i18n/locale-provider";
import { V16QuoteButton } from "./v16-refresh";
import css from "./mobile-workspace.module.css";

export type MobileDestination = "home" | "lab" | "records" | "assets";
const places = [
  ["home", "홈", "Home"], ["lab", "투자 랩", "Investment lab"],
  ["records", "기록", "Records"], ["assets", "자산", "Assets"],
] as const;

const destinationGlyph = {
  home: <><rect x="3.5" y="3.5" width="6" height="6" rx="1.4"/><rect x="14.5" y="3.5" width="6" height="6" rx="1.4"/><rect x="3.5" y="14.5" width="6" height="6" rx="1.4"/><rect x="14.5" y="14.5" width="6" height="6" rx="1.4"/></>,
  lab: <path d="M9 3h6M10 3v6L5 17a2.4 2.4 0 0 0 2 4h10a2.4 2.4 0 0 0 2-4l-5-8V3M8 14h8M10 17h.01M14 18h.01"/>,
  records: <><circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3.5 2"/></>,
  assets: <path d="M19.5 7V5.5a2 2 0 0 0-2-2h-12a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h14a1 1 0 0 0 1-1V8a1 1 0 0 0-1-1H5.5a1.5 1.5 0 0 1 0-3M20.5 11h-5a2.5 2.5 0 0 0 0 5h5M16 13.5h.01"/>,
};

export function MobileWorkspaceHeader({ dark, onTheme, onMenu, expanded, mobile, screen, detail, demo }: { mobile: boolean;
  screen: MobileDestination; demo: boolean;
  detail?: {title: string; href: string; editing: boolean};
  dark: boolean; onTheme: () => void; onMenu: (trigger: HTMLButtonElement) => void; expanded: boolean;
}) {
  const {t} = useI18n();
  const [,ko,en] = places.find(([key])=>key===screen)!;
  const home = screen === "home" && !detail;
  return <header className={css.header} data-workspace-bar="">
    {detail && <RecoveryBackLink className={css.back} href={detail.href}>
      {detail.editing ? t("취소","Cancel") : <><ChevronLeft size={23} aria-hidden/><span className={css.srOnly}>{t("뒤로가기","Back")}</span></>}
    </RecoveryBackLink>}
    {home ? <span className={css.wordmark}>cairn labs</span> :
      <h1 tabIndex={-1}>{detail?.title ?? t(ko,en)}</h1>}
    <div className={css.headerTools}>
      {!detail && <Button variant="bare" type="button" className={css.theme} aria-label={dark ? t("라이트 모드로 전환","Use light mode") : t("다크 모드로 전환","Use dark mode")} aria-pressed={dark} onClick={onTheme}><Sun size={17} aria-hidden/><Moon size={17} aria-hidden/></Button>}
      {!detail && <V16QuoteButton/>}
      <Button variant="bare" type="button" className={css.space} data-home-focus-anchor={mobile || undefined} title={t("조회 범위와 메뉴", "Scope and menu")} aria-label={t("조회 범위와 메뉴", "Scope and menu")} aria-haspopup="dialog" aria-expanded={expanded} onClick={event => onMenu(event.currentTarget)}>
        {(!detail || demo) && <span>{demo?t("예시 공간","Demo"):t("내 공간","My space")}</span>}<UserRound size={19} aria-hidden/>
      </Button>
    </div>
  </header>;
}

export function MobileWorkspaceNavigation({ active, hrefs, tradeOpen, onTrade, onNavigate }: {
  active: MobileDestination; hrefs: Record<MobileDestination,string>;
  onNavigate?: (key: MobileDestination) => void; tradeOpen: boolean; onTrade: (trigger: HTMLElement) => void;
}) {
  const {t} = useI18n();
  const [folded, setFolded] = useState(false);
  const start = useRef<{x:number;y:number}|null>(null);
  const swiped = useRef(false);
  useEffect(() => {
    try { if(sessionStorage.getItem("cairn:nav-folded")==="1") queueMicrotask(()=>setFolded(true)); } catch {}
  },[]);
  function toggle(next:boolean) {
    if (document.querySelector("dialog[open]")) return;
    setFolded(next);
    try { sessionStorage.setItem("cairn:nav-folded",next?"1":"0"); } catch {}
  }
  const links = places.map(([key, ko, en]) =>
    <Link key={key} prefetch={false} href={hrefs[key]} onNavigate={()=>onNavigate?.(key)} aria-current={key === active ? "page" : undefined}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{destinationGlyph[key]}</svg><span>{t(ko,en)}</span>
    </Link>
  );
  return <>
    <Button type="button" variant="bare" className={css.grip} data-folded={folded} aria-expanded={!folded}
      aria-label={folded?t("메뉴 펼치기","Expand menu"):t("메뉴 접기","Collapse menu")}
      onPointerDown={e=>{swiped.current=false;start.current={x:e.clientX,y:e.clientY};e.currentTarget.setPointerCapture(e.pointerId);}}
      onPointerCancel={()=>{start.current=null;}}
      onPointerUp={e=>{
        if(!start.current)return;
        const dx=e.clientX-start.current.x,dy=e.clientY-start.current.y;
        start.current=null;
        swiped.current=Math.hypot(dx,dy)>10;
        if(folded ? dx < -18 : Math.max(dx,dy)>18) toggle(!folded);
      }}
      onKeyDown={e=>{
        if(["ArrowLeft","ArrowDown","ArrowRight"].includes(e.key)){e.preventDefault();toggle(e.key!=="ArrowLeft");}
      }}
      onClick={e=>{if(!swiped.current || !e.detail) toggle(!folded);}}><span aria-hidden/></Button>
    {!folded && <nav className={css.nav} aria-label={t("주요 화면", "Main screens")}>
    {links.slice(0,2)}
    <Button variant="bare" type="button" className={css.trade} aria-label={t("매수 또는 매도 기록 입력","Record a buy or sell")} aria-haspopup="dialog" aria-expanded={tradeOpen} onClick={event=>onTrade(event.currentTarget)}>
      <span className={css.pebble}><Plus size={22} aria-hidden/></span><span>{t("매수/매도","Buy / sell")}</span>
    </Button>
    {links.slice(2)}
  </nav>}</>;
}
