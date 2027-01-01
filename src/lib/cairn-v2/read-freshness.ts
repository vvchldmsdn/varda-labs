import { createVisitMemory } from "./visit-memory.ts";

// Receipts and epochs are freshness markers, never users, sessions, or authorization credentials.
export function createBetaReadFreshness() {
  const seen = new Set<string>();
  const visits = createVisitMemory();
  let barred: Set<string> | null = null;
  let expectedEpoch: string | null = null;
  return {
    visits,
    observe(receipt?: string) { if (receipt) seen.add(receipt); },
    begin(epoch: string, traversal = false) { if (traversal) visits.traverse(); else visits.clear(); barred = new Set(seen); expectedEpoch = epoch; },
    // Kept as pendingEpoch for href callers: the active generation persists after the pending read settles.
    // Every later domain navigation carries it, so a late response from an older generation stays hidden.
    pendingEpoch() { return expectedEpoch; },
    leaveDomain() { visits.clear(); barred = null; expectedEpoch = null; },
    blocked(receipt?: string, epoch?: string) { return expectedEpoch !== null && (!receipt || epoch !== expectedEpoch || barred?.has(receipt) === true); },
    accept(receipt?: string, epoch?: string) {
      if (!receipt) return false;
      seen.add(receipt);
      if (barred !== null && !barred.has(receipt) && epoch === expectedEpoch) { barred = null; return true; }
      return false;
    },
  };
}
export function canonicalBetaReadEpoch(raw: string | string[] | undefined) {
  return typeof raw === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(raw) ? raw : undefined;
}

// The global return bar lives outside the persistent beta layout. Announce
// only the client-initiated read, never an epoch taken from a response or hash.
const recoveryRead = "cairn:recovery-read";
export function freshRecoveryHref(href: string) {
  const url = new URL(href, location.origin);
  // The shared service adds mode=domain via redirect when mode is omitted.
  const mode = url.searchParams.get("mode");
  if ((url.pathname === "/beta" || url.pathname.startsWith("/beta/")) && (mode === null || mode === "domain")) {
    const epoch = crypto.randomUUID();
    url.searchParams.set("_betaRead", epoch);
    window.dispatchEvent(new CustomEvent(recoveryRead, { detail: epoch }));
  }
  return url.pathname + url.search + url.hash;
}
export function subscribeRecoveryRead(begin: (epoch: string) => void) {
  const onRead = (event: Event) => {
    const epoch = canonicalBetaReadEpoch((event as CustomEvent).detail);
    if (epoch) begin(epoch);
  };
  window.addEventListener(recoveryRead, onRead);
  return () => window.removeEventListener(recoveryRead, onRead);
}
