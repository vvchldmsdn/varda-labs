import { resolveSnapshotCycle } from "../snapshots/market-calendar.ts";
import type { ReactElement } from "react";
import type { NativeLedgerRecordsRead } from "../native-ledger-records";

export const visitInvalidation = "cairn:invalidate-visits";
// Only send an eviction signal. No account identifiers, data or URL leave the tab.
export function subscribeVisitInvalidation(clear: () => void) {
  let channel: BroadcastChannel | undefined;
  try {
    channel = new window.BroadcastChannel(visitInvalidation);
    channel.onmessage = event => { if (event.data === "clear") clear(); };
  } catch { /* browser storage partition unavailable */ }
  const local = () => {
    clear();
    channel?.postMessage("clear");
  };
  window.addEventListener(visitInvalidation, local);
  return () => {
    window.removeEventListener(visitInvalidation, local);
    channel?.close();
  };
}
export function invalidateBetaVisits() {
  if (typeof window !== "undefined") window.dispatchEvent?.(new Event(visitInvalidation));
}

export type VisitPage = "/beta" | "/beta/history" | "/beta/investment-lab/portfolio" | "/beta/portfolio/structure" |
  "/beta/investment-lab" | "/beta/simulation" | "/beta/analysis" | "/beta/etfs" |
  "/beta/portfolio/holdings" | "/beta/portfolio/accounts" | "/beta/history/events" | "/beta/history/snapshots" | "/beta/history/position-snapshots";
export type PreviousScreen = {
  displayBinding?: string;
  readReceipt?: string;
  readEpoch?: string;
  serviceDate?: string | null;
  content: ReactElement;
};
export type RequestTicket = { generation:number };
export type Visit = {
  ticket?: RequestTicket;
  page: VisitPage;
  key: string;
  binding: string;
  serviceDate: string;
};
type Journal = Extract<NativeLedgerRecordsRead, {state:"ready"}>;
const lifetime = 120_000;
function timeWindow() {
  const now = new Date();
  const {snapshotDate} = resolveSnapshotCycle(now);
  const cutoff = Date.parse(snapshotDate + "T07:00:00+09:00") + 86_400_000;
  return {at:now.getTime(), expires:Math.min(now.getTime()+lifetime,cutoff)};
}
export type JournalPosition = {month:string;day:string;side:"all"|"buy"|"sell"};
export type JournalVisit = {
  scopeKey: string;
  memory: ReturnType<typeof createVisitMemory>;
};

// Compare actual inputs, including repeated items and the active read epoch.
// Omitted scope/currency on the first home visit mean all/KRW.
export function visitKey(params: Record<string, string | string[] | undefined>) {
  const query = { scope: "all", currency: "KRW", ...params };
  return JSON.stringify(Object.entries(query).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
}

// The layout owns every entry. Include all inputs even when two URLs render
// similar charts. Never keep a write capability or a response in web storage.
export function createVisitMemory() {
  type Timed<T> = {at: number; expires:number; value: T};
  const screens = new Map<string, Timed<PreviousScreen>>();
  const slots = new Map<string, Timed<unknown>>();
  let journal: Timed<Journal> & {key:string} | null = null;
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0, revision = 0;
  let owner: string | undefined;
  const boundary = (v: Visit, locale:string) => JSON.stringify([v.binding,v.serviceDate,locale]);
  const prefixOf = (v: Visit, locale:string) => JSON.stringify([boundary(v,locale),v.page]) + ":";
  const keyOf = (v: Visit, locale:string) => prefixOf(v,locale) + v.key;
  // Capture before Suspense. Replaying the same promise must not renew its lease.
  const requests = new WeakMap<object,RequestTicket>();
  function current(entry: {at:number;expires:number}, now: number) {
    return now >= entry.at && now < entry.expires;
  }
  function notify() {
    revision++;
    for (const listener of listeners) listener();
  }
  function scheduleExpiry() {
    clearTimeout(timer);
    if (!listeners.size) return;
    const next = Math.min(journal?.expires ?? Infinity, ...Array.from(screens.values(), e=>e.expires), ...Array.from(slots.values(), e=>e.expires));
    if (!Number.isFinite(next)) return;
    timer = setTimeout(() => {
      const now = Date.now();
      if (journal && !current(journal, now)) journal = null;
      for (const cache of [screens,slots]) {
        for (const [key, entry] of cache) if (!current(entry, now)) cache.delete(key);
      }
      notify();
      scheduleExpiry();
    }, Math.max(0, next - Date.now()));
  }
  function put<T>(cache:Map<string,Timed<T>>,key:string,value:T,limit:number) {
    cache.delete(key);
    cache.set(key,{value,...timeWindow()});
    if (cache.size > limit) cache.delete(cache.keys().next().value!);
    scheduleExpiry();
  }
  function reset(preservePositions: boolean) {
    generation++;
    clearTimeout(timer);
    screens.clear();
    if (preservePositions) {
      for (const key of slots.keys()) if (!key.startsWith("position:")) slots.delete(key);
    } else slots.clear();
    journal = null;
    if (!preservePositions) owner = undefined;
    notify();
    scheduleExpiry();
  }
  const clear = () => reset(false);
  function admit(visit: Visit, locale: string) {
    const identity = boundary(visit, locale);
    if (owner && owner !== identity) {
      clear();
      // Only the newly admitted read (including its already mounted slots)
      // may follow the change of day, language or scope catalog.
      if (visit.ticket) visit.ticket.generation = generation;
    }
    owner = identity;
  }
  return {
    clear,
    traverse: () => reset(true),
    generation: () => generation,
    revision: () => revision,
    ticket(request:object) {
      let ticket = requests.get(request);
      if (!ticket) {
        ticket = {generation};
        requests.set(request,ticket);
      }
      return ticket;
    },
    journalPosition(key:string) {
      const item = slots.get("position:journal:"+key);
      return item && current(item,Date.now()) ? item.value as JournalPosition : null;
    },
    saveJournalPosition(key:string, position:JournalPosition, sourceGeneration:number) {
      if (sourceGeneration === generation) put(slots,"position:journal:"+key,position,32);
    },
    rememberJournal(key: string, result: Journal | null) {
      journal = result ? {key, ...timeWindow(), value:result} : null;
      scheduleExpiry();
    },
    previousJournal(key: string) {
      if (journal?.key !== key) return null;
      return current(journal, Date.now()) ? journal.value : null;
    },
    subscribe(notify: () => void) {
      listeners.add(notify);
      scheduleExpiry();
      return () => { listeners.delete(notify); scheduleExpiry(); };
    },
    slot<T>(visit: Visit, locale: string, name: string, preview: boolean, position = false) {
      const id = (position ? "position:" : "") + keyOf(visit, locale) + ":" + name;
      const ticket = visit.ticket ?? { generation };
      return {
        preview,
        read(): T | null {
          const item = slots.get(id);
          return ticket.generation === generation && item && current(item,Date.now()) ? item.value as T : null;
        },
        save(value: T | null) {
          // A late effect from a prior account or pre-mutation render must not
          // bring its cached data back. Read-only previews never renew TTL.
          if (preview || ticket.generation !== generation || (owner && owner !== boundary(visit,locale))) return;
          if (value === null) { slots.delete(id); scheduleExpiry(); return; }
          admit(visit,locale);
          put(slots,id,value,32);
        },
      };
    },
    remember(visit: Visit | null, locale: string, read: PreviousScreen | null) {
      if (visit?.ticket && visit.ticket.generation !== generation) return;
      if (!visit || !read?.readReceipt || !read.displayBinding || read.displayBinding !== visit.binding ||
          (read.serviceDate !== undefined && read.serviceDate !== visit.serviceDate)) {
        if (visit && !read) {
          const key = keyOf(visit,locale);
          screens.delete(key);
          for (const id of slots.keys()) if (id.startsWith(key+":")) slots.delete(id);
          scheduleExpiry();
        } else clear();
        return;
      }
      admit(visit,locale);
      // Limit the number of large path payloads even after many parameter changes.
      const key = keyOf(visit,locale);
      const prefix = prefixOf(visit,locale);
      const others = Array.from(screens.keys()).filter(id => id !== key && id.startsWith(prefix));
      if (others.length >= 2) screens.delete(others[0]);
      put(screens,key,read,14);
    },
    previous(visit: Visit, locale: string) {
      const entry = screens.get(keyOf(visit,locale));
      return entry && current(entry, Date.now()) ? entry.value : null;
    },
  };
}
