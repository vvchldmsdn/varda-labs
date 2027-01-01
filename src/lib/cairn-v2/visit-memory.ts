import type { ReactElement } from "react";
import type { NativeLedgerRecordsRead } from "../native-ledger-records";

export const visitInvalidation = "cairn:invalidate-visits";
export function invalidateBetaVisits() {
  if (typeof window !== "undefined") window.dispatchEvent?.(new Event(visitInvalidation));
}

export type VisitPage = "/beta" | "/beta/history" | "/beta/investment-lab/portfolio" | "/beta/portfolio/structure" |
  "/beta/investment-lab" | "/beta/simulation";
export type PreviousScreen = {
  displayBinding?: string;
  readReceipt?: string;
  readEpoch?: string;
  serviceDate?: string | null;
  content: ReactElement;
};
export type Visit = {
  page: VisitPage;
  key: string;
  binding: string;
  serviceDate: string;
};
type Journal = Extract<NativeLedgerRecordsRead, {state:"ready"}>;
const lifetime = 120_000;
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

// One entry per screen, owned by the current mounted layout. Never persisted,
// sent to the server, used for a write, or substituted for a new server read.
export function createVisitMemory() {
  type Entry = { visit: Visit; locale: string; read: PreviousScreen; at: number };
  const screens = new Map<VisitPage, Entry>();
  let journal: {key: string; at: number; result: Journal} | null = null;
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  function current(entry: {at:number}, now: number) {
    return now >= entry.at && now - entry.at < lifetime;
  }
  // A stalled refresh must remove the preview even if React never receives
  // another server chunk. At most one timer, only while a view subscribes.
  function scheduleExpiry() {
    clearTimeout(timer);
    if (!listeners.size) return;
    const next = Math.min(journal?.at ?? Infinity, ...Array.from(screens.values(), entry => entry.at));
    if (!Number.isFinite(next)) return;
    timer = setTimeout(() => {
      const now = Date.now();
      if (journal && !current(journal, now)) journal = null;
      for (const [key, entry] of screens) if (!current(entry, now)) screens.delete(key);
      for (const notify of listeners) notify();
      scheduleExpiry();
    }, Math.max(0, next + lifetime - Date.now()));
  }
  function clear() {
    clearTimeout(timer);
    screens.clear();
    journal = null;
    for (const notify of listeners) notify();
  }
  return {
    clear,
    rememberJournal(key: string, result: Journal | null) {
      journal = result ? {key, at: Date.now(), result} : null;
      scheduleExpiry();
    },
    previousJournal(key: string) {
      if (journal?.key !== key) return null;
      return current(journal, Date.now()) ? journal.result : null;
    },
    subscribe(notify: () => void) {
      listeners.add(notify);
      scheduleExpiry();
      return () => { listeners.delete(notify); scheduleExpiry(); };
    },
    remember(visit: Visit | null, locale: string, read: PreviousScreen | null) {
      if (visit && !read) { screens.delete(visit.page); scheduleExpiry(); return; }
      if (!visit || !read?.readReceipt || !read.displayBinding || read.displayBinding !== visit.binding ||
          (read.serviceDate !== undefined && read.serviceDate !== visit.serviceDate)) {
        clear();
        return;
      }
      for (const entry of screens.values()) {
        if (entry.visit.binding !== visit.binding || entry.locale !== locale) { clear(); break; }
      }
      screens.set(visit.page, {visit, locale, read, at: Date.now()});
      scheduleExpiry();
    },
    previous(visit: Visit, locale: string) {
      const entry = screens.get(visit.page);
      if (!entry || entry.locale !== locale || entry.visit.key !== visit.key ||
          entry.visit.binding !== visit.binding || entry.visit.serviceDate !== visit.serviceDate) return null;
      return current(entry, Date.now()) ? entry.read : null;
    },
  };
}
