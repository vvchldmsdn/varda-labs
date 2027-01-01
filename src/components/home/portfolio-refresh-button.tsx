"use client";
import { T } from "@/components/i18n/localized-text";
import { translateHomeHistory } from "@/components/home/home-history-messages";
import { useI18n } from "@/components/i18n/locale-provider";


import { useRouter } from "next/navigation";
import { Check, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";

import { useMarketCollectionPolling } from "@/components/use-market-collection-polling";
import { invalidateBetaVisits } from "@/lib/cairn-v2/visit-memory";
import { Button as CairnButton } from "@/components/cairn-ui";
import type { QuoteRefreshResponse } from "@/lib/market-data/quote-refresh-progress";
import { readRefreshOperation, retainRefreshOperation, type QuoteRefreshOperation } from "@/lib/market-data/quote-refresh-operation";


type SyncState = "idle" | "syncing" | "fresh" | "partial" | "cooldown" | "queued" | "waiting" | "reconnecting" | "error" | "access";
type SyncResponse = QuoteRefreshResponse;

let activeSyncRequest: { promise: Promise<SyncResponse>; controller: AbortController } | null = null;
let mountedRefreshButtons = 0;
let manualGeneration = 0;

/** One collection lifecycle for the trigger, status, and progress receipt. */
export function usePortfolioQuoteRefresh(designPreview: boolean, homeToolbar: boolean) {
  const router = useRouter();
  const [refreshPending, startTransition] = useTransition();
  const [syncState, setSyncState] = useState<SyncState>("idle");
  const [collectionGeneration, setCollectionGeneration] = useState(0);
  const [receipt, setReceipt] = useState<SyncResponse | null>(null);
  const [startedAt, setStartedAt] = useState<string | undefined>();
  const [operation, setOperation] = useState<QuoteRefreshOperation>();
  const attempt = useRef(0);
  const mounted = useRef<{ active: boolean } | null>(null);
  useEffect(() => {
    if (designPreview) return;
    const lifetime = { active: true };
    mounted.current = lifetime;
    mountedRefreshButtons++;
    const resumeController = new AbortController();
    const resumeAttempt = attempt.current;
    const resumeGeneration = manualGeneration;
    let stored: QuoteRefreshOperation | null = null;
    try { stored = readRefreshOperation(sessionStorage); } catch {}
    if (stored) {
      invalidateBetaVisits();
      // No stored labels or amounts are rendered. The server must first check
      // the current owner and the frozen target set. This never admits new work.
      void requestLivePriceSync(stored, resumeController.signal).then(result => {
        if (!lifetime.active || attempt.current !== resumeAttempt || manualGeneration !== resumeGeneration) return;
        if (result.state === "operation_ended" || result.state === "access") {
          try { if (JSON.stringify(readRefreshOperation(sessionStorage)) === JSON.stringify(stored)) retainRefreshOperation(sessionStorage, null); } catch {}
          setReceipt(null);
          setOperation(undefined);
          setSyncState(result.state === "access" ? "access" : "waiting");
          return;
        }
        setReceipt(result); setStartedAt(result.startedAt); setOperation(result.operation);
        setSyncState(result.state === "queued" ? "queued" : result.state === "partial" ? "partial" : ["fresh", "synced", "empty"].includes(result.state ?? "") ? "fresh" : "error");
        startTransition(() => router.refresh());
      }).catch(() => { if (lifetime.active && attempt.current === resumeAttempt && manualGeneration === resumeGeneration) setSyncState("error"); });
    }
    return () => {
      lifetime.active = false;
      resumeController.abort();
      if (--mountedRefreshButtons === 0) {
        activeSyncRequest?.controller.abort();
        activeSyncRequest = null;
      }
    };
  }, [designPreview, router]);
  const progressChanged = useCallback((data: SyncResponse) => {
    invalidateBetaVisits();
    if (data.state === "operation_ended" || data.state === "access") {
      setReceipt(null);
      setOperation(undefined);
      setSyncState(data.state === "access" ? "access" : "waiting");
    }
    else setReceipt(data);
  }, []);
  const followCollection = syncState !== "waiting" && (syncState === "queued" || Boolean(receipt?.progress?.pending) || Boolean(receipt?.comparison?.pending));
  const collectionState = useMarketCollectionPolling(followCollection && !designPreview, collectionGeneration, false, startedAt, progressChanged, operation);
  const polledState = collectionState === "waiting" ? "waiting" : syncState === "queued" && collectionState === "partial" ? "partial" : syncState === "queued" && ["fresh", "empty"].includes(collectionState ?? "") ? "fresh" : syncState;
  // Shared work can become pending again while comparison prices are checked.
  // The latest item receipt outranks an earlier completion, but cannot reopen
  // a stopped polling window or replace an active manual request/error.
  const connectionLost = collectionState === "unavailable" || Boolean(receipt?.connectionUnavailable);
  const displayState: SyncState = ["syncing", "error", "access", "cooldown", "waiting"].includes(polledState) ? polledState
    : connectionLost && receipt?.progress?.pending ? "reconnecting" : !receipt?.progress ? polledState
    : receipt.progress.pending > 0 ? "queued" : receipt.progress.failed > 0 ? "partial" : "fresh";
  const providerWaiting = displayState === "queued" && receipt?.progress?.items.some(item => item.state === "delayed") && !receipt.progress.items.some(item => item.state === "running");
  const pending = syncState === "syncing" || displayState === "queued" || refreshPending;

  const sync = useCallback(
    async () => {
      const lifetime = mounted.current;
      if (!lifetime?.active) return;
      attempt.current++;
      manualGeneration++;
      invalidateBetaVisits();
      setSyncState("syncing");
      setReceipt(null);

      try {
        const result = await requestLivePriceSync();
        if (!lifetime.active) return;
        if (result.state === "access") {
          setSyncState("access");
          return;
        }
        setReceipt(result);
        setStartedAt(result.startedAt ?? new Date().toISOString());
        setOperation(result.operation);
        try { retainRefreshOperation(sessionStorage, result.operation ?? null); } catch {}

        if (result.state === "synced") setSyncState("fresh");
        else if (result.state === "queued") {
          // Each manual attempt owns a new bounded polling window,
          // including a fast response batched with the previous queued state.
          setCollectionGeneration(generation => generation + 1);
          setSyncState("queued");
        }
        else if (result.state === "partial") setSyncState("partial");
        else if (result.state === "fresh" || result.state === "empty") {
          setSyncState("fresh");
        } else if (result.state === "cooldown") {
          setSyncState("cooldown");
        } else {
          setSyncState("error");
        }

        if (
          result.state === "synced" ||
          result.state === "partial" ||
          result.state === "fresh" ||
          result.state === "empty" ||
          result.state === "cooldown"
        ) {
          startTransition(() => router.refresh());
        }
      } catch {
        if (lifetime.active) setSyncState("error");
      }
    },
    [router],
  );

  const confirmed = homeToolbar && displayState === "fresh" && !refreshPending && receipt && receipt.state !== "empty"
    && (receipt.progress ? receipt.progress.total > 0 && receipt.progress.completed === receipt.progress.total && !receipt.progress.failed : true)
    && !receipt.comparison?.pending && !receipt.comparison?.failed;
  const [showCheck, setShowCheck] = useState(false);
  useEffect(() => {
    if (!confirmed) return;
    const frame = requestAnimationFrame(() => setShowCheck(true));
    const timeout = window.setTimeout(() => setShowCheck(false), 1600);
    return () => { cancelAnimationFrame(frame); window.clearTimeout(timeout); };
  }, [confirmed]);
  const busy = displayState === "syncing" || displayState === "queued";
  return { busy, pending, displayState, confirmed, showCheck, receipt, providerWaiting, connectionLost, sync,
    refreshPreview: () => startTransition(() => router.refresh()) };
}

export function PortfolioRefreshButton({ compact = false, designPreview = false, homeQuoteAt }: {
  compact?: boolean;
  designPreview?: boolean;
  homeQuoteAt?: string | null;
}) {
  const { t } = useI18n();
  const homeToolbar = homeQuoteAt !== undefined;
  const { busy, pending, displayState, confirmed, showCheck, receipt, providerWaiting, connectionLost, sync, refreshPreview } =
    usePortfolioQuoteRefresh(designPreview, homeToolbar);
  return (
    <div className="relative inline-flex items-center gap-2" data-home-refresh={homeToolbar ? busy ? "busy" : confirmed && showCheck ? "done" : "idle" : undefined} data-home-progress={homeToolbar && !!receipt?.progress || undefined}>
    <CairnButton variant={homeToolbar ? "bare" : "secondary"}
      type="button"
      aria-label={t("실시간 시세 갱신", "Refresh live prices")}
      className={
        compact
          ? "grid h-9 w-9 place-items-center text-xl text-[var(--ink)] transition-colors hover:text-[var(--brand)] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--brand)] disabled:opacity-40"
          : "inline-flex min-h-11 items-center gap-3 px-1 text-sm font-medium text-[var(--ink)] transition-colors hover:text-[var(--brand)] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--brand)] disabled:opacity-40"
      }
      disabled={pending}
      aria-busy={pending}
      onClick={() => designPreview ? refreshPreview() : void sync()}
      title={t(designPreview ? "디자인 미리보기 새로고침" : syncTitle(displayState), translateHomeHistory(designPreview ? "디자인 미리보기 새로고침" : syncTitle(displayState)))}
    >
      <span aria-hidden="true" className={pending && !providerWaiting ? "animate-spin motion-reduce:animate-none" : undefined}>
        {confirmed && showCheck ? <Check size={15} strokeWidth={1.8} /> : <RefreshCw size={15} strokeWidth={1.5} />}
      </span>
      {homeToolbar && <span aria-live="polite">{busy ? t("조회 중", "Checking") : confirmed && showCheck ? t("반영됨", "Updated") : homeQuoteAt ? <time dateTime={homeQuoteAt} title={t("최근 가격 기준 · 한국시간", "Latest price as of · KST") + " " + formatTime(homeQuoteAt)}>{new Intl.DateTimeFormat("ko-KR", {month:"numeric", day:"numeric", hour:"2-digit", minute:"2-digit", hourCycle:"h23", timeZone:"Asia/Seoul"}).format(new Date(homeQuoteAt))}</time> : t("시세 갱신", "Refresh")}</span>}
      {compact ? null : <span aria-live="polite">{<T ko={syncLabel(displayState)} en={displayState === "access" ? "Check price refresh access" : displayState === "queued" ? "Refresh queued" : displayState === "waiting" ? "Pending · check again" : displayState === "reconnecting" ? "Connection lost · retrying" : translateHomeHistory(syncLabel(displayState))}/>}</span>}
    </CairnButton>
    {compact && !receipt?.progress && ["error", "access", "cooldown", "waiting"].includes(displayState) && <span role="status" className="text-xs">{displayState === "access" ? t(syncLabel(displayState), "Check price refresh access") : syncLabel(displayState)}</span>}
    {receipt?.progress && <details className="text-xs">
      <summary className="cursor-pointer whitespace-nowrap py-2" aria-live="polite">
        {receipt.progress.completed}/{receipt.progress.total}{!homeToolbar && <> {t("조회", "checked")}</>}
        {displayState === "reconnecting" ? t(" · 연결 재시도 중", " · reconnecting") : providerWaiting ? t(" · 재시도 대기", " · retry scheduled") : displayState === "queued" ? t(" · 진행 중", " · in progress") : displayState === "waiting" ? t(" · 확인 중단", " · paused") : receipt.progress.failed ? t(" · 일부 실패", " · incomplete") : t(" · 완료", " · complete")}
      </summary>
      <div className="absolute right-0 top-full z-50 mt-2 max-h-80 w-[min(340px,calc(100vw-32px))] overflow-y-auto border border-[var(--line)] bg-[var(--paper)] p-4 text-[var(--ink)] shadow-sm">
        <p className="mb-3">{t("종목·환율 조회 결과", "Quote and exchange-rate checks")}</p>
        {receipt.comparison && receipt.comparison.pending > 0 && <p role="status" className="mb-3">{t("시세는 먼저 반영해요. 오늘 변동의 비교 기준은 확인 대기 중이에요.", "Quotes update first. Comparison prices for today's change are awaiting verification.")}</p>}
        {receipt.comparison && receipt.comparison.failed > 0 && <p role="status" className="mb-3">{t("일부 종목의 비교 기준을 확인하지 못했어요.", "Some comparison prices could not be checked.")}</p>}
        {displayState === "waiting" && <p role="status" className="mb-3">{t("확인 시간이 길어져 멈췄어요. 완료되지 않은 항목은 다시 갱신할 수 있어요.", "Checking timed out. You can retry the remaining items.")}</p>}
        {connectionLost && <p role="status">{t("연결을 확인하지 못했어요. 확인된 결과는 유지돼요.", "Connection lost. Confirmed results are preserved.")}</p>}
        {providerWaiting && <p role="status" className="mb-3">{t("시세 제공처의 대기 시간 후 이어서 조회해요.", "Checks will continue after the provider's waiting period.")}</p>}
        <ul>{receipt.progress.items.map(item => <li key={item.id} className="border-t border-[var(--line)] py-2">
          <div className="flex justify-between gap-3"><span>{item.label} <small>{item.provider}</small></span><span>{t(...progressLabel(item.state))}</span></div>
          {item.priceAsOf && <p className="mt-1 text-[var(--muted)]">{t("가격 기준", "Price as of")} {formatTime(item.priceAsOf)}</p>}
          {item.priceCollectedAt && <p className="mt-1 text-[var(--muted)]">{t("시세 수집", "Quote collected")} {formatTime(item.priceCollectedAt)}</p>}
          {item.checkedAt && <p className="text-[var(--muted)]">{t("조회", "Checked")} {formatTime(item.checkedAt)}</p>}
          {item.retryAt && <p className="text-[var(--muted)]">{t("재시도 예정", "Next retry")} {formatTime(item.retryAt)}</p>}
        </li>)}</ul>
        <p className="mt-2 text-[var(--muted)]">{t("장 마감 후에는 조회가 끝나도 가격 기준 시각이 같을 수 있어요.", "After market close, a completed check can return the same price timestamp.")}</p>
      </div>
    </details>}
    </div>
  );
}

function requestLivePriceSync(operation?: QuoteRefreshOperation, signal?: AbortSignal) {
  if (!operation && activeSyncRequest) return activeSyncRequest.promise;

  const controller = new AbortController();
  const request = fetch("/api/portfolio/live-prices/sync", {
    method: "POST",
    cache: "no-store",
    credentials: "same-origin",
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000), ...(signal ? [signal] : [])]),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(operation ? { reason: "poll", startedAt: operation.startedAt, operation } : { reason: "manual" }),
  })
    .then(async (response) => {
      if (operation && [400, 409].includes(response.status)) return { state: "operation_ended" } as SyncResponse;
      if (response.status === 401 || response.status === 403) return { state: "access" } as SyncResponse;
      const body = (await response.json()) as SyncResponse;
      if (!response.ok && body.state !== "cooldown") {
        throw new Error("Live price sync failed");
      }
      return body;
    })
    .finally(() => {
      if (activeSyncRequest?.promise === request) activeSyncRequest = null;
    });

  if (!operation) activeSyncRequest = { promise: request, controller };
  return request;
}

export function syncLabel(state: SyncState) {
  if (state === "access") return "시세 갱신 권한을 확인해 주세요";
  if (state === "queued") return "시세 갱신 대기 중";
  if (state === "waiting") return "대기 중 · 다시 확인";
  if (state === "reconnecting") return "연결 재시도 중";
  if (state === "syncing") return "시세 확인 중";
  if (state === "fresh") return "시세 조회 완료";
  if (state === "partial") return "일부 시세 반영됨";
  if (state === "cooldown") return "잠시 후 다시 시도";
  if (state === "error") return "갱신 실패 · 다시 시도";
  return "실시간 시세 갱신";
}

export function progressLabel(state: string): [string, string] {
  if (state === "ready") return ["확인 완료", "Checked"];
  if (state === "pending") return ["대기", "Queued"];
  if (state === "running") return ["조회 중", "Checking"];
  if (state === "delayed") return ["재시도 대기", "Retry scheduled"];
  if (state === "failed") return ["조회 실패", "Failed"];
  return ["확인 불가", "Unavailable"];
}
function formatTime(value: string) {
  return new Date(value).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }) + " KST";
}

function syncTitle(state: SyncState) {
  if (state === "reconnecting") return "연결을 다시 확인하고 있습니다. 누르면 새로 시도합니다";
  if (state === "cooldown") return "공급자 보호 시간 후 다시 시도할 수 있습니다";
  if (state === "error") return "시세 갱신에 실패했습니다. 다시 누르면 재시도합니다";
  return "소유한 보유 종목의 최신 시세를 확인합니다";
}
