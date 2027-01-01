"use client";

import { createContext, useContext, useMemo, useState, useSyncExternalStore } from "react";
import { useI18n } from "@/components/i18n/locale-provider";
import type { Visit } from "@/lib/cairn-v2/visit-memory";
import { useBetaReadFreshness } from "./beta-provider";

export const VisitContext = createContext<Visit | null>(null);
const noSubscription = () => () => {};
const initial = () => 0;

// Only mounted around a server-admitted read. The unauthenticated loading
// shell, forms, modals with write authority and fixtures never get this slot.
export function useVisitSlot<T>(name:string, options?: {coordinates:true}) {
  const visit = useContext(VisitContext);
  const freshness = useBetaReadFreshness();
  const {locale} = useI18n();
  const memory = freshness?.store?.visits;
  const preview = !!freshness?.preview;
  const coordinates = options?.coordinates;
  useSyncExternalStore(visit && memory ? memory.subscribe : noSubscription, memory?.revision ?? initial, initial);
  return useMemo(() => {
    if (!visit || !memory) return null;
    // Coordinates alone survive browser traversal. Never drop the epoch
    // or run parameter for a financial response.
    if (coordinates) {
      const pairs = JSON.parse(visit.key) as [string,unknown][];
      const research = visit.page === "/beta/simulation" || visit.page === "/beta/investment-lab";
      const key = JSON.stringify(pairs.filter(([k,v]) => k !== "_betaRead" && !(research && k === "run" && v === "1")));
      return memory.slot<T>({...visit,key}, locale, name, preview, true);
    }
    return memory.slot<T>(visit, locale, name, preview);
  }, [visit,memory,locale,preview,name,coordinates]);
}

// Non-sensitive presentation choices only. A new scope can arrive without a
// component remount, so do not carry local state across slot identities.
export function useVisitChoice<T>(name:string, initial:T) {
  const slot = useVisitSlot<T>(name, {coordinates:true});
  const [local,setLocal] = useState(() => ({slot,value:slot?.read() ?? initial}));
  let value = local.value;
  if (local.slot !== slot) {
    value = slot?.read() ?? initial;
    setLocal({slot,value});
  }
  function choose(next:T) {
    slot?.save(next);
    setLocal({slot,value:next});
  }
  return [value,choose] as const;
}
