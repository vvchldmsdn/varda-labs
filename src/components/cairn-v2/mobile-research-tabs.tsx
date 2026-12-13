"use client";

import { useLayoutEffect, useRef, type CSSProperties } from "react";
import { useI18n } from "@/components/i18n/locale-provider";
import { RecoveryJourneyLink } from "@/components/recovery/recovery-return";
import { betaHref, betaReadHref, type BetaContext } from "@/lib/cairn-v2/navigation";
import { useBetaPreferences, useBetaReadFreshness } from "./beta-provider";
import styles from "./mobile-research.module.css";

type Screen = "allocation" | "past" | "future";
const order: Screen[] = ["allocation", "past", "future"];
let pendingTab: { from: Screen; to: string; focus: boolean } | null = null;

export function MobileResearchTabs({ context, screen, standalone = false }: {
  context: BetaContext; screen: Screen; standalone?: boolean;
}) {
  const { t } = useI18n();
  const { reduceEffects, researchTabs, setResearchTabs } = useBetaPreferences();
  const nav = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const transition = pendingTab;
    pendingTab = null;
    if (transition?.to !== screen) return;
    if (transition.focus) nav.current?.querySelector<HTMLAnchorElement>('[aria-current="page"]')?.focus({ preventScroll:true });
    if (reduceEffects || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const from = order.indexOf(transition.from), to = order.indexOf(screen);
    const slider = nav.current?.querySelector("i");
    const panel = nav.current?.parentElement?.nextElementSibling;
    const slide = slider?.animate([{ transform:"translateX("+from*100+"%)" },{ transform:"translateX("+to*100+"%)" }], { duration:440, easing:"cubic-bezier(.2,.8,.22,1.06)" });
    const pan = panel?.animate([{ opacity:.2, transform:"translateX("+Math.sign(to-from)*16+"px) scale(.985)" },{ opacity:1,transform:"none" }], { duration:360, easing:"cubic-bezier(.22,.8,.25,1)" });
    return () => { slide?.cancel(); pan?.cancel(); };
  }, [screen,reduceEffects]);
  const epoch = useBetaReadFreshness()?.store.pendingEpoch();
  const base = { mode: "domain" as const, scope: context.scope, currency: context.currency, fixture: context.fixture };
  const pastQuery = new URLSearchParams({ mode: base.mode, scope: base.scope, currency: base.currency });
  // Keep only inputs in the current Beta layout. Never replay a run or reuse results.
  function tabHref(screen: "past" | "future", href: string) {
    const saved = researchTabs[screen];
    return context.mode === "domain" && saved?.scope === base.scope && saved.currency === base.currency
      && saved.query ? href + "&" + saved.query : href;
  }
  function rememberInputs() {
    if (screen === "allocation" || context.mode !== "domain") return;
    const source = new URLSearchParams(location.search);
    if (source.get("mode") !== "domain" || (source.get("scope") ?? "all") !== base.scope ||
        (source.get("currency") ?? "KRW") !== base.currency) return;
    const fields = screen === "past" ? ["start","end","_labDraft"] :
      ["end","recordPeriod","marketSteps","horizon","_simDraft"];
    const query = new URLSearchParams();
    for (const field of fields) {
      const values = source.getAll(field);
      if (values.length > 1 || values[0]?.length > 1000) return;
      if (values.length) query.set(field, values[0]);
    }
    setResearchTabs({ ...researchTabs, [screen]: { scope:base.scope, currency:base.currency, query:query.toString() } });
  }
  const destinations = [
    { id: "allocation", label: t("포트 분석", "Portfolio"), href: betaHref("/beta/investment-lab/portfolio", context) },
    { id: "past", label: t("과거 비교", "Past comparison"), href: tabHref("past", "/beta/investment-lab?" + pastQuery) },
    { id: "future", label: t("미래 경로", "Future paths"), href: tabHref("future", betaHref("/beta/simulation", base)) },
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
        links[next]?.click();
      }}>
      {destinations.map(item => <RecoveryJourneyLink key={item.id} prefetch={false}
        href={betaReadHref(item.href, epoch)} onClick={event => { if (screen === item.id) event.preventDefault(); else if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) { rememberInputs(); pendingTab = { from:screen, to:item.id, focus:event.detail === 0 }; } }} aria-current={screen === item.id ? "page" : undefined}>
        {item.label}
      </RecoveryJourneyLink>)}
      <i aria-hidden="true" />
    </nav>
  </header>;
}
