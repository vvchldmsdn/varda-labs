"use client";
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { MANUAL_REFRESH_MAX_CHECKS, type QuoteRefreshResponse } from "@/lib/market-data/quote-refresh-progress";
import { quoteRefreshPollDelay } from "@/lib/market-data/quote-refresh-polling-policy";
import { createQuoteReadRefreshGate } from "@/lib/market-data/quote-read-refresh-gate";
import { readRefreshOperation, retainRefreshOperation, type QuoteRefreshOperation } from "@/lib/market-data/quote-refresh-operation";

type WakeOutcome = { state: string; signature: string; data?: QuoteRefreshResponse };
type PollingOutcome = { state: string; generation: unknown; startedAt?: string; keepCheckingHistory: boolean };
const waking = new Map<string, { promise: Promise<WakeOutcome>; controller: AbortController }>();
const subscribers = new Map<string, number>();
function wakeCollection(startedAt?: string, operation?: QuoteRefreshOperation): Promise<WakeOutcome> {
  const key = operation ? JSON.stringify(operation) : startedAt ?? "history";
  const existing = waking.get(key);
  if (existing) return existing.promise;
  const controller = new AbortController();
  const request = fetch("/api/portfolio/live-prices/sync", {
    method: "POST", cache: "no-store", credentials: "same-origin",
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reason: "poll", ...(startedAt ? { startedAt } : {}), ...(operation ? { operation } : {}) }),
  }).then(async response => {
    if (response.status === 401 || response.status === 403) return { state: "access", signature: "access" };
    if (operation && [400, 409].includes(response.status)) {
      return { state: "operation_ended", signature: "operation_ended", data: { state: "operation_ended" } };
    }
    if (!response.ok) return { state: "unavailable", signature: "unavailable" };
    const data = await response.json() as QuoteRefreshResponse;
    const state = data.state ?? "unavailable";
    return { state, data, signature: `${state}:${data.freshTargetCount ?? ""}:${data.targetCount ?? ""}:${data.readVersion ?? ""}` };
  }).catch(() => ({ state: "unavailable", signature: "unavailable" })).finally(() => {
    if (waking.get(key)?.promise === request) waking.delete(key);
  });
  waking.set(key, { promise: request, controller });
  return request;
}

/** Visible UI only. Explicit quote operations may finish a bounded slow queue;
 * history checks retain their shorter window. Neither creates new demand. */
export function useMarketCollectionPolling(active: boolean, generation?: unknown, keepCheckingHistory = false, startedAt?: string, onProgress?: (data: QuoteRefreshResponse) => void, operation?: QuoteRefreshOperation) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [outcome, setOutcome] = useState<PollingOutcome | null>(null);
  useEffect(() => {
    if (!active) return;
    const key = operation ? JSON.stringify(operation) : startedAt ?? "history";
    subscribers.set(key, (subscribers.get(key) ?? 0) + 1);
    let cancelled = false, count = 0, previousSignature = "", previousReadVersion = "", unchangedChecks = 0, lastState = "queued";
    let lastData: QuoteRefreshResponse | undefined;
    const maximum = startedAt && !keepCheckingHistory ? MANUAL_REFRESH_MAX_CHECKS : 12;
    const manual = Boolean(startedAt) && !keepCheckingHistory;
    const refreshGate = createQuoteReadRefreshGate();
    let timer: number;
    const recordOutcome = (state: string) => setOutcome({ state, generation, startedAt, keepCheckingHistory });
    const tick = async () => {
      if (cancelled || count >= maximum) return;
      if (startedAt && Date.now() - Date.parse(startedAt) > 30 * 60_000) {
        if (manual && refreshGate.take(Date.now(), true)) startTransition(() => router.refresh());
        recordOutcome(["fresh", "partial", "empty"].includes(lastState) ? lastState : "waiting"); return;
      }
      if (document.visibilityState !== "visible") { timer = window.setTimeout(tick, 10_000); return; }
      count++;
      const { state, signature, data } = await wakeCollection(startedAt, operation);
      if (cancelled) return;
      if (state === "operation_ended" || state === "access") {
        // A late response from an old operation must never clear a newer one.
        try { if (JSON.stringify(readRefreshOperation(sessionStorage)) === JSON.stringify(operation)) retainRefreshOperation(sessionStorage, null); } catch {}
        onProgress?.({ state }); recordOutcome(state === "access" ? "access" : "waiting"); return;
      }
      if (data) { lastData = data; onProgress?.(data); }
      else if (lastData) onProgress?.({ ...lastData, connectionUnavailable: true });
      // This endpoint reports current quotes only. History readiness remains a
      // server-read concern; continuing its refreshes must not relabel fresh quotes.
      const complete = ["fresh", "partial", "empty"].includes(state);
      // A lost follow-up connection cannot undo this operation's confirmed
      // quotes. Keep their result; report the connection problem separately.
      if (state !== "unavailable" || !["fresh", "partial", "empty"].includes(lastState)) lastState = state;
      recordOutcome(count >= maximum && !["fresh", "partial", "empty"].includes(lastState) ? "waiting" : lastState);
      // Refresh changed evidence too: equal ready counts can hide price/FX updates.
      // History progresses in separate 30s checks.
      const readVersion = data?.readVersion ?? signature;
      if (state !== "unavailable") refreshGate.observe(readVersion);
      const terminal = count >= maximum || complete && !data?.comparison?.pending;
      const refreshRead = manual ? refreshGate.take(Date.now(), terminal)
        : state !== "unavailable" && (readVersion !== previousReadVersion || keepCheckingHistory && (count % 3 === 1 || count === 12));
      if (refreshRead) {
        startTransition(() => router.refresh());
      }
      if (state !== "unavailable") previousReadVersion = readVersion;
      unchangedChecks = signature === previousSignature ? unchangedChecks + 1 : 0;
      previousSignature = signature;
      if (count < maximum && (keepCheckingHistory || !complete || Boolean(data?.comparison?.pending))) {
        timer = window.setTimeout(tick, manual && !complete ? quoteRefreshPollDelay(data, unchangedChecks) : 10_000);
      }
    };
    timer = window.setTimeout(tick, manual ? 2_000 : 10_000);
    return () => {
      cancelled = true; window.clearTimeout(timer);
      const remaining = (subscribers.get(key) ?? 1) - 1;
      if (remaining) subscribers.set(key, remaining);
      else {
        subscribers.delete(key);
        waking.get(key)?.controller.abort();
        waking.delete(key);
      }
    };
  }, [active, router, generation, keepCheckingHistory, startedAt, onProgress, operation]);
  // A new operation must not render the previous operation's terminal state,
  // even before its effects run or its first poll finishes.
  return active && outcome && Object.is(outcome.generation, generation) && outcome.startedAt === startedAt && outcome.keepCheckingHistory === keepCheckingHistory ? outcome.state : null;
}
