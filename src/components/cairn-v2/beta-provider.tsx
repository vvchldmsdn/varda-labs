"use client";
import { createContext, useContext, useState, useEffect, useCallback, useRef, type ReactNode } from "react";
import { ResearchPosition } from "./research-position";
import { closeTransientEntry } from "./use-transient-back";
import { useRouter } from "next/navigation";
import { useBetaChrome, useReducedEffects } from "./use-home-theme";
import { createBetaReadFreshness, subscribeRecoveryRead } from "@/lib/cairn-v2/read-freshness";
import { subscribeVisitInvalidation } from "@/lib/cairn-v2/visit-memory";

import type { HistoryPeriod } from "@/lib/cairn-v2/read-presentation";
import { BetaLoadingScreen } from "./beta-loading-screen";

type ResearchTabs = Partial<Record<"past" | "future", { scope:string; currency:string; query:string }>>;
type Preferences = {
  positions: import("./research-position").ResearchPosition;
  researchTabs: ResearchTabs; setResearchTabs: (tabs: ResearchTabs) => void;
  metric: "value" | "return"; setMetric: (value: "value" | "return") => void;
  period: HistoryPeriod; setPeriod: (value: HistoryPeriod) => void;
  selected: string; setSelected: (value: string) => void;
  structureView: "ring" | "map"; setStructureView: (value: "ring" | "map") => void;
  reduceEffects: boolean; setReduceEffects: (value: boolean) => void;
  historyDate: string | null; setHistoryDate: (value: string | null) => void;
};
const BetaPreferences = createContext<Preferences | null>(null);
const BetaExistingCrud = createContext(false);
export function useBetaExistingCrudAvailable() { return useContext(BetaExistingCrud); }
type ReadFreshness = { preview?: boolean; epoch: number; store: ReturnType<typeof createBetaReadFreshness>; observed: (receipt?: string, readEpoch?: string, displayBinding?: string) => void };
const BetaReadFreshness = createContext<ReadFreshness | null>(null);
const domainRoots = () => document.querySelectorAll<HTMLElement>('[data-beta-root][data-read-mode="domain"]');
const isDomainLocation = () => {
  const url = new URL(window.location.href);
  return (url.pathname === "/beta" || url.pathname.startsWith("/beta/")) && url.searchParams.get("mode") === "domain";
};
function maskDomainRoots(masked: boolean) {
  const roots = masked ? domainRoots() : document.querySelectorAll<HTMLElement>("[data-beta-freshness-mask]");
  roots.forEach(root => {
    if (masked) { root.dataset.betaFreshnessMask = "true"; root.style.visibility = "hidden"; }
    else { delete root.dataset.betaFreshnessMask; root.style.removeProperty("visibility"); }
  });
}
export function useBetaReadFreshness() { return useContext(BetaReadFreshness); }
export function BetaVisitPreview({children}: {children: ReactNode}) {
  const current = useBetaReadFreshness();
  if (!current) return null;
  return <BetaReadFreshness.Provider value={{...current, preview:true, observed:()=>{}}}>{children}</BetaReadFreshness.Provider>;
}
function BetaThemeSync() { useBetaChrome(); return null; }
export function BetaProvider({ children, existingCrudAvailable = false }: { children: ReactNode; existingCrudAvailable?: boolean }) {
  const router = useRouter();
  const [positions] = useState(()=>new ResearchPosition());
  const [researchTabs, setResearchTabs] = useState<ResearchTabs>({});
  const [store] = useState(createBetaReadFreshness);
  const [epoch, setEpoch] = useState(0);
  const accessPending = useRef(false);
  const committedRead = useRef<string | undefined>(undefined);
  const committedBinding = useRef<string | undefined>(undefined);
  const observed = useCallback((receipt?: string, readEpoch?: string, displayBinding?: string) => {
    committedRead.current = receipt ? `${receipt}:${readEpoch ?? ""}` : undefined;
    committedBinding.current = displayBinding;
    if (store.accept(receipt, readEpoch)) setEpoch(value => value + 1);
    else store.observe(receipt);
    // Called after the new/blank view committed, never before a cached financial view is masked.
    // A late RSC response cannot reopen a financial view while the independent
    // session check is still pending (or while the tab is suspended).
    maskDomainRoots(accessPending.current);
  }, [store]);
  useEffect(() => {
    let suspended = false;
    let checkGeneration = 0;
    let refreshTimer: number | undefined;
    const recheck = (traversal = false) => {
      checkGeneration++;
      if (!isDomainLocation()) return;
      maskDomainRoots(true);
      const readEpoch = crypto.randomUUID();
      // A loading fallback may temporarily remove every financial root. Still
      // bar cached reads now, before the next financial view can commit.
      store.begin(readEpoch, traversal);
      accessPending.current = false;
      setEpoch(value => value + 1);
      if (refreshTimer !== undefined) window.clearTimeout(refreshTimer);
      // Let Next finish its popstate restoration before replacing that restored URL with a fresh read request.
      refreshTimer = window.setTimeout(() => {
        refreshTimer = undefined;
        const url = new URL(window.location.href);
        if (!(url.pathname === "/beta" || url.pathname.startsWith("/beta/")) || !url.searchParams.has("mode")) return;
        url.searchParams.set("_betaRead", readEpoch);
        // This echo is only a freshness marker. The server still resolves the real session and owned scope.
        router.replace(url.pathname + url.search + url.hash, { scroll: false });
      }, 0);
    };
    const resume = async () => {
      const displayBinding = committedBinding.current;
      if (!displayBinding || !domainRoots().length) { recheck(); return; }
      const generation = ++checkGeneration;
      const href = window.location.href;
      const roots = [...domainRoots()];
      const read = committedRead.current;
      try {
        const response = await fetch("/api/portfolio/read-session", { cache: "no-store", credentials: "same-origin", signal: AbortSignal.timeout(10_000) });
        const result = response.ok ? await response.json() : null;
        if (generation !== checkGeneration || document.visibilityState !== "visible") return;
        // Navigation can finish while the session request is pending. Its old
        // result cannot unmask the new view; require a new owned server read.
        if (window.location.href !== href || roots.some(root => !root.isConnected) || roots.length !== domainRoots().length) { recheck(); return; }
        if (read !== committedRead.current || displayBinding !== committedBinding.current) { recheck(); return; }
        if (result?.binding === displayBinding) { accessPending.current = false; maskDomainRoots(false); }
        // Reload all server layouts after an ownership/role change. The marker
        // belongs to the committed financial read, never to a cached layout.
        else if (response.ok) window.location.reload();
        else recheck();
      } catch {
        if (generation === checkGeneration && document.visibilityState === "visible") recheck();
      }
    };
    const suspend = () => { checkGeneration++; store.visits.clear(); if (domainRoots().length || isDomainLocation()) { suspended = true; accessPending.current = true; maskDomainRoots(true); } };
    const visible = () => { if (document.visibilityState === "hidden") suspend(); else if (suspended) { suspended = false; void resume(); } };
    const focus = () => { if (suspended && document.visibilityState === "visible") { suspended = false; void resume(); } };
    const restored = (event: PageTransitionEvent) => { if (event.persisted) { suspended = false; recheck(); } };
    // Capture before the router restores a cached page. Keep preferences mounted; only read data is withheld.
    const traverse = (event: PopStateEvent) => {
      if (!closeTransientEntry(event, suspended || accessPending.current)) recheck(true);
    };
    window.addEventListener("popstate", traverse, true);
    // Expire even while the current route has no cache consumers.
    const stopExpiry = store.visits.subscribe(() => {});
    const unsubscribeVisits = subscribeVisitInvalidation(store.visits.clear);
    const unsubscribeRecovery = subscribeRecoveryRead(store.begin);
    window.addEventListener("pagehide", suspend);
    window.addEventListener("pageshow", restored);
    window.addEventListener("blur", suspend);
    window.addEventListener("focus", focus);
    document.addEventListener("visibilitychange", visible);
    return () => {
      checkGeneration++;
      if (refreshTimer !== undefined) window.clearTimeout(refreshTimer);
      window.removeEventListener("popstate", traverse, true);
      stopExpiry();
      unsubscribeVisits();
      unsubscribeRecovery();
      window.removeEventListener("pagehide", suspend);
      window.removeEventListener("pageshow", restored);
      window.removeEventListener("blur", suspend);
      window.removeEventListener("focus", focus);
      document.removeEventListener("visibilitychange", visible);
      maskDomainRoots(false);
    };
  }, [router, store]);
  const [metric, setMetric] = useState<"value" | "return">("value");
  const [chosenPeriod, setPeriod] = useState<HistoryPeriod | null>(null);
  const period = chosenPeriod ?? "6M";
  const [selected, setSelected] = useState("VOO");
  const [structureView, setStructureView] = useState<"ring" | "map">("ring");
  const [reduceEffects, setReduceEffects] = useReducedEffects();
  const [historyDate, setHistoryDate] = useState<string | null>(null);
  return <BetaExistingCrud.Provider value={existingCrudAvailable}><BetaReadFreshness.Provider value={{epoch,store,observed}}><BetaPreferences.Provider value={{ positions, researchTabs, setResearchTabs, metric, setMetric, period, setPeriod, selected, setSelected, structureView, setStructureView, reduceEffects, setReduceEffects, historyDate, setHistoryDate }}><BetaThemeSync/>{children}<BetaLoadingScreen checkingAccess /></BetaPreferences.Provider></BetaReadFreshness.Provider></BetaExistingCrud.Provider>;
}
export function useBetaPreferences() {
  const value = useContext(BetaPreferences);
  if (!value) throw new Error("Beta preferences require the dedicated beta layout");
  return value;
}
