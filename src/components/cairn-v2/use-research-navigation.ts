"use client";

import { betaHref, type BetaContext } from "@/lib/cairn-v2/navigation";
import { useBetaPreferences } from "./beta-provider";

export function useResearchNavigation(context: BetaContext) {
  const { researchTabs, setResearchTabs } = useBetaPreferences();
  const base = { mode: "domain" as const, scope: context.scope, currency: context.currency, fixture: context.fixture };
  const pastQuery = new URLSearchParams({ mode: base.mode, scope: base.scope, currency: base.currency });
  // Keep only inputs in the current Beta layout. Never replay a run or reuse results.
  function tabHref(screen: "past" | "future", href: string) {
    const saved = researchTabs?.[screen];
    return context.mode === "domain" && saved?.scope === base.scope && saved.currency === base.currency
      && saved.query ? href + "&" + saved.query : href;
  }
  function rememberInputs() {
    const screen = location.pathname === "/beta/investment-lab" ? "past"
      : location.pathname === "/beta/simulation" ? "future" : null;
    if (!screen || context.mode !== "domain") return;
    const source = new URLSearchParams(location.search);
    if (source.get("mode") !== "domain" || (source.get("scope") ?? "all") !== base.scope ||
        (source.get("currency") ?? "KRW") !== base.currency) return;
    const fields = screen === "past" ? ["start","end","_labDraft"] :
      ["model","end","recordPeriod","marketSteps","horizon","_simDraft"];
    const query = new URLSearchParams();
    for (const field of fields) {
      const values = source.getAll(field);
      if (values.length > 1 || values[0]?.length > 1000) return;
      if (values.length) query.set(field, values[0]);
    }
    setResearchTabs({ ...researchTabs, [screen]: { scope:base.scope, currency:base.currency, query:query.toString() } });
  }
  return {
    past: tabHref("past", "/beta/investment-lab?" + pastQuery),
    future: tabHref("future", betaHref("/beta/simulation", base)),
    rememberInputs,
  };
}
