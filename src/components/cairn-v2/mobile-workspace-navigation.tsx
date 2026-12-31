"use client";
import { useV42 } from "./v42/mobile";
import {useElasticTab} from "./v42/tension-effects";

import { Button } from "@/components/cairn-ui";
import { useEffect, useRef } from "react";

import { useSlidingNavigation } from "./use-sliding-navigation";
import { ChevronLeft, Moon, Plus, Sun, UserRound } from "lucide-react";
import { useSettingsBack } from "./profile-return";
import { RecoveryBackLink } from "@/components/recovery/recovery-return";
import { BetaNavigationLink as Link } from "./beta-navigation-link";
import { useI18n } from "@/components/i18n/locale-provider";
import { HeaderQuoteStones } from "./v16-refresh";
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

export function MobileWorkspaceHeader({ researchAction, pending, dark, onTheme, onMenu, expanded, mobile, screen, detail, demo, pageTitle, researchTitle }: { pending?: boolean; mobile: boolean;
  screen: MobileDestination; demo: boolean; pageTitle?: string; researchTitle?: React.ReactNode; researchAction?: React.ReactNode;
  detail?: {title: string; href: string; editing: boolean};
  dark: boolean; onTheme: () => void; onMenu: (trigger: HTMLButtonElement) => void; expanded: boolean;
}) {
  const {t} = useI18n();
  const settingsBack = useSettingsBack("editor");
  const [,ko,en] = places.find(([key])=>key===screen)!;
  const home = screen === "home" && !detail;
  return <header className={css.header} data-workspace-bar="">
    {detail && <RecoveryBackLink className={css.back} href={detail.href} onNavigate={settingsBack}>
      {detail.editing ? t("취소","Cancel") : <><ChevronLeft size={23} aria-hidden/><span className={css.srOnly}>{t("뒤로가기","Back")}</span></>}
    </RecoveryBackLink>}
    {home ? <span data-brand54="" className={css.wordmark}>cairn labs</span> :
      (researchTitle ?? <h1 tabIndex={-1}>{detail?.title ?? pageTitle ?? t(ko,en)}</h1>)}
    <div className={css.headerTools} data-tools54="">
      {researchAction}
      {!detail && <Button variant="bare" type="button" className={css.theme} aria-label={dark ? t("라이트 모드로 전환","Use light mode") : t("다크 모드로 전환","Use dark mode")} aria-pressed={dark} onClick={onTheme}><Sun size={17} aria-hidden/><Moon size={17} aria-hidden/></Button>}
      {home && <HeaderQuoteStones className="quote54"/>}
      <Button variant="bare" type="button" className={css.space} disabled={pending} data-home-focus-anchor={mobile || undefined} title={t("조회 범위와 메뉴", "Scope and menu")} aria-label={t("조회 범위와 메뉴", "Scope and menu")} aria-haspopup="dialog" aria-expanded={expanded} onClick={event => onMenu(event.currentTarget)}>
        {(!detail || demo) && <span>{demo?t("예시 공간","Demo"):t("내 공간","My space")}</span>}<UserRound size={19} aria-hidden/>
      </Button>
    </div>
  </header>;
}

export function MobileWorkspaceNavigation({ active, hrefs, tradeOpen, onTrade, onNavigate }: {
  active: MobileDestination; hrefs: Record<MobileDestination,string>;
  onNavigate?: (key: MobileDestination) => void; tradeOpen: boolean; onTrade?: (trigger: HTMLElement) => void;
}) {
  const {t} = useI18n();
  const {nav,grip,gestures,edge,settle}=useSlidingNavigation();
  const launcher = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (tradeOpen || !onTrade) return;
    let observer: MutationObserver | undefined;
    let resumed = false;
    let frame = 0;
    const restore = () => {
      const button = launcher.current;
      if (!button || !history.state?.cairnImportReturn) return;
      // The sheet unmounts before location.assign leaves this document.
      // Leave the return marker intact until a history traversal.
      if (!resumed && history.state.cairnImportReturn === performance.timeOrigin) return;
      const root = button.closest("[data-beta-freshness-mask]");
      if (root) {
        observer ??= new MutationObserver(restore);
        observer.observe(root, {attributes:true,attributeFilter:["data-beta-freshness-mask"]});
        return;
      }
      observer?.disconnect();
      if (button.disabled || document.querySelector("dialog[open]")) return;
      button.focus({preventScroll:true});
      if (document.activeElement === button) {
        const state = {...history.state};
        delete state.cairnImportReturn;
        history.replaceState(state,"",location.href);
      }
    };
    const schedule = (event?: PageTransitionEvent) => {
      if (event?.persisted) resumed = true;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(restore);
    };
    schedule();
    window.addEventListener("pageshow", schedule);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener("pageshow",schedule);
    };
  }, [tradeOpen, onTrade]);
  useElasticTab(nav,active);
  const tension = useV42();
  const links = places.map(([key, ko, en]) =>
    <Link key={key} prefetch={false} href={hrefs[key]} onNavigate={()=>onNavigate?.(key)} aria-current={key === active ? "page" : undefined}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{destinationGlyph[key]}</svg><span>{t(ko,en)}</span>
    </Link>
  );
  return <>
    <Button type="button" variant="bare" className={css.grip} ref={grip} data-folded={!!edge} data-edge={edge??undefined}
      aria-expanded={!edge} {...gestures}
      aria-description={edge === "left" ? t("오른쪽으로 끌어 펼치기","Drag right to expand") : edge ? t("왼쪽으로 끌어 펼치기","Drag left to expand") : t("메뉴를 좌우로 밀어 접기","Swipe the menu sideways to collapse")}
      aria-label={edge?t("메뉴 펼치기","Expand menu"):t("메뉴 접기","Collapse menu")}
      onKeyDown={e=>{
        if(e.key==="ArrowLeft"||e.key==="ArrowRight"){e.preventDefault();settle(edge?null:e.key==="ArrowLeft"?"left":"right",true);}
      }}
      onClick={e=>{if(!e.detail)settle(edge?null:"right",true);}}><span aria-hidden/></Button>
    <nav data-nav54="" ref={nav} className={css.nav} aria-label={t("주요 화면", "Main screens")}
      data-edge={edge??undefined} inert={!!edge} {...gestures} onDragStart={e=>e.preventDefault()}>
    {links.slice(0,2)}
    <Button ref={launcher} data-trade-launcher="" variant="bare" type="button" className={css.trade} aria-label={t("매수 또는 매도 기록 입력","Record a buy or sell")} aria-haspopup="dialog" aria-expanded={tradeOpen} disabled={!onTrade} onClick={event=>onTrade?.(event.currentTarget)}>
      <span className={css.pebble}>{tension ? <CairnTradeMark43/> : <Plus size={22} aria-hidden/>}</span><span>{t("매수/매도","Buy / sell")}</span>
    </Button>
    {links.slice(2)}
  </nav></>;
}

function CairnTradeMark43() {
  return <svg className="cairnStack43" viewBox="0 0 52 44" width="52" height="44" aria-hidden="true" fill="none">
    <path className="csTop" d="M23.1 7.6c-2.5-.3-3.3-2.1-1.5-4C23.4 1.8 26 .8 29 1.2c2.5.3 5 2.4 4.6 4.6-.2 1.6-2.5 2.3-5 2.1Z"/>
    <path className="csMid" d="M15 17.8c-3-.4-4.1-2.6-2.1-5 2.9-3.2 7.9-3.8 12.6-3.6 5.3.2 11.8 3 11.7 6.8 0 2.5-3.2 2.7-6.2 2.5Z"/>
    <path className="csFoot" d="M4 34.6c.3-4.9 4.5-10.1 10.5-12.3 5-1.9 14.3-2.8 21.9-1.1 6.8 1.5 11.5 7.4 11.6 13.1.1 5.7-5.7 7.3-10.9 7.6-7.2.6-19.8 1-26.6-.4C6 40.6 3.8 38.3 4 34.6Z"/>
    <path className="csPlus" d="M20.5 31.5h11M26 26v11" strokeWidth="1.8" strokeLinecap="round" />
  </svg>
}
