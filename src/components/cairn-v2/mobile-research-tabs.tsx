"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { Button } from "@/components/cairn-ui";
import { Check, ChevronDown } from "lucide-react";
import { workspaceScrollKey } from "./use-workspace-scroll";
import { useV42 } from "./v42/mobile";
import { useI18n } from "@/components/i18n/locale-provider";
import { BetaNavigationLink as Link } from "./beta-navigation-link";
import { betaHref, betaReadHref, type BetaContext } from "@/lib/cairn-v2/navigation";
import { useBetaPreferences, useBetaReadFreshness } from "./beta-provider";
import { useResearchNavigation } from "./use-research-navigation";
import styles from "./mobile-research.module.css";
import tabs from "./mobile-view-tabs.module.css";

type Screen = "allocation" | "past" | "future";
const order: Screen[] = ["allocation", "past", "future"];
let pendingTab: { from: Screen; to: string; focus: boolean } | null = null;

export function MobileResearchTabs({ context, screen, pending=false }: {
  context: BetaContext; screen: Screen; pending?:boolean;
}) {
  const titleMenu = useV42();
  const { reduceEffects } = useBetaPreferences();
  const nav = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (pending) return;
    const transition = pendingTab;
    if (transition?.to !== screen) return;
    pendingTab = null;
    if (titleMenu) {
      window.scrollTo({top:0,behavior:"instant"});
      if (transition.focus) document.querySelector<HTMLButtonElement>("[data-research-title]")?.focus({preventScroll:true});
      return;
    }
    // The document owns scrolling. Bring the next chart under the pinned tabs.
    if (nav.current && window.scrollY>0) nav.current.scrollIntoView({block:"start",behavior:"instant"});
    if (transition.focus) nav.current?.querySelector<HTMLAnchorElement>('[aria-current="page"]')?.focus({ preventScroll:true });
    if (reduceEffects || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const from = order.indexOf(transition.from), to = order.indexOf(screen);
    const slider = nav.current?.querySelector("i");
    const panel = nav.current?.parentElement?.nextElementSibling;
    const slide = slider?.animate([{ transform:"translateX("+from*100+"%)" },{ transform:"translateX("+to*100+"%)" }], { duration:300, easing:"cubic-bezier(.2,.8,.22,1.06)" });
    const pan = panel?.animate([{ opacity:.2, transform:"translateX("+Math.sign(to-from)*16+"px) scale(.985)" },{ opacity:1,transform:"none" }], { duration:360, easing:"cubic-bezier(.22,.8,.25,1)" });
    return () => { slide?.cancel(); pan?.cancel(); };
  }, [screen,reduceEffects,pending,titleMenu]);
  const { destinations, epoch, rememberInputs, t } = useLabDestinations(context);
  if (titleMenu) return null;
  return <header className={styles.heading}>
    <nav data-research-tabs="" ref={nav} className={`${tabs.strip} ${styles.tabs}`} style={{ "--research-index":order.indexOf(screen) } as CSSProperties} aria-label={t("투자 랩 화면", "Investment lab views")}
      onKeyDown={event => {
        const links = Array.from(event.currentTarget.querySelectorAll<HTMLAnchorElement>("a"));
        const index = links.indexOf(event.target as HTMLAnchorElement);
        if (index < 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        const next = event.key === "Home" ? 0 : event.key === "End" ? links.length - 1 :
          event.key === "ArrowLeft" ? (index + links.length - 1) % links.length :
          event.key === "ArrowRight" ? (index + 1) % links.length : null;
        if (next === null) return;
        event.preventDefault();
        if (!event.repeat && index!==next) links[next]?.click();
      }}>
      {destinations.map(item => <Link key={item.id} prefetch={false}
        href={betaReadHref(item.href, epoch)} onClick={event => { if (screen === item.id) event.preventDefault(); else if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) { rememberInputs(); pendingTab = { from:screen, to:item.id, focus:event.detail === 0 }; } }} aria-current={screen === item.id ? "page" : undefined}>
        {item.label}
      </Link>)}
      <i aria-hidden="true" />
    </nav>
  </header>;
}

function useLabDestinations(context: BetaContext) {
  const { t } = useI18n();
  const epoch = useBetaReadFreshness()?.store.pendingEpoch();
  const {past, future, rememberInputs} = useResearchNavigation(context);
  const destinations = [
    { id: "allocation", label: t("포트 분석", "Portfolio"), href: betaHref("/beta/investment-lab/portfolio", context) },
    { id: "past", label: t("과거 비교", "Past comparison"), href: past },
    { id: "future", label: t("미래 경로", "Future paths"), href: future },
  ];
  return { destinations, epoch, rememberInputs, t };
}

export function MobileResearchMenu({context, screen, pending=false}: {context:BetaContext; screen:Screen; pending?:boolean}) {
  const { destinations, epoch, rememberInputs, t } = useLabDestinations(context);
  const { positions } = useBetaPreferences();
  const [open, setOpen] = useState(false);
  const menu = useId();
  const host = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  function dismiss() {
    setOpen(false);
    button.current?.focus({preventScroll:true});
  }
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent | FocusEvent) => {
      if (event.target instanceof Node && !host.current?.contains(event.target)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.stopPropagation(); event.preventDefault(); dismiss(); }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape, true);
    };
  }, [open]);
  return <div ref={host} className="labPick45" onKeyDown={event => {
    // The loading shell is replaced on arrival, so its menu cannot stay open.
    if (pending || !["ArrowUp","ArrowDown","Home","End"].includes(event.key)) return;
    event.preventDefault();
    const links = Array.from(event.currentTarget.querySelectorAll("a"));
    const i = links.indexOf(event.target as HTMLAnchorElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? links.length-1 :
      i < 0 ? order.indexOf(screen) : (i + links.length + (event.key === "ArrowUp" ? -1 : 1)) % links.length;
    setOpen(true);
    requestAnimationFrame(() => links[next]?.focus({preventScroll:true}));
  }}>
    <h1 tabIndex={-1}><Button ref={button} variant="bare" data-research-title type="button" disabled={pending} aria-controls={menu} aria-expanded={open}
      onClick={()=>setOpen(!open)}>{destinations[order.indexOf(screen)].label}<ChevronDown size={17} aria-hidden/></Button></h1>
    <nav hidden={!open} id={menu} aria-label={t("투자 랩 화면", "Investment lab views")}>
      <small>{t("투자 랩","Investment lab")}</small>
      {destinations.map(item => <Link key={item.id} prefetch={false} href={betaReadHref(item.href, epoch)}
        aria-current={screen===item.id ? "page" : undefined} onClick={event => {
          if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
          if (screen === item.id) { event.preventDefault(); dismiss(); return; }
          // The menu starts a new visit at the chart. Leave the origin for browser Back.
          positions?.take(workspaceScrollKey(event.currentTarget.pathname, context));
          rememberInputs();
          pendingTab = {from:screen,to:item.id,focus:event.detail===0};
          setOpen(false);
        }}>{item.label}{screen===item.id && <Check size={17} aria-hidden/>}</Link>)}
    </nav>
  </div>;
}
