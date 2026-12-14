"use client";

import { useLayoutEffect, useRef, type CSSProperties } from "react";
import { useI18n } from "@/components/i18n/locale-provider";
import { BetaNavigationLink as Link } from "./beta-navigation-link";
import { betaHref, betaReadHref, type BetaContext } from "@/lib/cairn-v2/navigation";
import { useBetaPreferences, useBetaReadFreshness } from "./beta-provider";
import { useResearchNavigation } from "./use-research-navigation";
import styles from "./mobile-research.module.css";

type Screen = "allocation" | "past" | "future";
const order: Screen[] = ["allocation", "past", "future"];
let pendingTab: { from: Screen; to: string; focus: boolean } | null = null;

export function MobileResearchTabs({ context, screen, standalone = false }: {
  context: BetaContext; screen: Screen; standalone?: boolean;
}) {
  const { t } = useI18n();
  const { reduceEffects } = useBetaPreferences();
  const nav = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const transition = pendingTab;
    pendingTab = null;
    if (transition?.to !== screen) return;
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
  }, [screen,reduceEffects]);
  const epoch = useBetaReadFreshness()?.store.pendingEpoch();
  const {past, future, rememberInputs} = useResearchNavigation(context);
  const destinations = [
    { id: "allocation", label: t("포트 분석", "Portfolio"), href: betaHref("/beta/investment-lab/portfolio", context) },
    { id: "past", label: t("과거 비교", "Past comparison"), href: past },
    { id: "future", label: t("미래 경로", "Future paths"), href: future },
  ];
  return <header className={styles.heading} data-standalone={standalone || undefined}>
    <div className={styles.headingRow}><h1>{t("투자 랩", "Investment lab")}</h1>{context.mode !== "domain" && <small>{t("예시", "Example")}</small>}</div>
    <nav ref={nav} className={styles.tabs} style={{ "--research-index":order.indexOf(screen) } as CSSProperties} aria-label={t("투자 랩 화면", "Investment lab views")}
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
