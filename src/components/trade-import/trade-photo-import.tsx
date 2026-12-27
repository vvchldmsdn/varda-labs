"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { TradePhotoReview } from "./trade-photo-review";
import { TradeCsvIntake } from "./trade-csv-intake";
import { PhotoEvidence, PhotoIntake, useLocalPhotos, focusReviewError, type PhotoPage } from "./photo-intake";
import { parseTradePhoto, type TradePhotoCandidate } from "@/lib/trade-photo";
import { exactPhotoInstrument } from "@/lib/photo-instruments";
import { csvInstrument, TRADE_BATCH_LIMIT, type TradeCsvRow } from "@/lib/trade-csv";
import Link from "next/link";

import { useI18n } from "@/components/i18n/locale-provider";
import { Button, ChoiceGroup, PageTitle, Status } from "@/components/cairn-ui";
import { photoRecovery, readPhotoDraft, resolveExpiredPhotoBatch, savePhotoDraft, type ExpiredPhotoBatch } from "@/lib/trade-photo-draft";
import { tradeEntryStorage } from "@/lib/trade-entry-draft";
import { pendingTrade } from "@/lib/trade-operation-recovery";
import {
  importIssue,
  orderedFillIndices,
  photoCommands,
  type PhotoCommand,
  photoImportMessage,
  PhotoSaveError,
  savePhotoTrades,
  type ReviewedPhotoTrade,
  type TradeImportContext,
} from "@/lib/trade-photo-import";
import { resolveTradeRecordSelection, tradePhotoImportHref, tradeRecordHref, type TradeRecordHint } from "@/lib/trade-record-intent";
import styles from "./trade-photo-import.module.css";

type PhotoRow = ReviewedPhotoTrade & { sourceId?: string };
async function request(url: string, body?: object) {
  const response = await fetch(url, {
    cache: "no-store",
    credentials: "same-origin",
    signal: AbortSignal.timeout(30_000),
    ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw PhotoSaveError.fromResponse(response.status, data?.error, data?.index);
  if (!data) throw new PhotoSaveError("unavailable");
  return data;
}
export function TradePhotoImport({
  initial,
  preview = false,
  initialSelection = {},
  reportingCurrency = "KRW",
  returnToBeta = false,
}: {
  returnToBeta?: boolean;
  initial: TradeImportContext;
  preview?: boolean;
  initialSelection?: TradeRecordHint;
  reportingCurrency?: "KRW" | "USD";
}) {
  const { t } = useI18n();
  const [rows, setRows] = useState<PhotoRow[]>([]);
  const [method, setMethod] = useState<"csv" | "photo">("csv");
  const [csvPending, setCsvPending] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [active, setActive] = useState("");
  const [busy, setBusy] = useState(false),
    [restored, setRestored] = useState(false);
  const [message, setMessage] = useState(""),
    [error, setError] = useState("");
  const [resumed, setResumed] = useState(false);
  const [storageFailed, setStorageFailed] = useState(false),
    [checking, setChecking] = useState(false);
  const [rowError, setRowError] = useState<{ key: string; code: string }>();
  const [uncertain, setUncertain] = useState<PhotoCommand[] | null>(null);
  const [expired, setExpired] = useState<ExpiredPhotoBatch | null>(null);
  const [mayCancel, setMayCancel] = useState(false);
  const [contexts, setContexts] = useState<Record<string, TradeImportContext>>({});
  const [revoked, setRevoked] = useState(false);
  const mounted = useRef(true),
    saving = useRef(false),
    blocked = useRef(false);
  const requested = useRef(new Set<string>()),
    loading = useRef(new Set<string>());
  const sessionKey = initial.sessionKey;
  const photos = useLocalPhotos(busy || revoked || !!uncertain || !!expired || csvPending);
  const clearPhotos = photos.clear;
  const revoke = useCallback(() => {
    blocked.current = true;
    setRevoked(true);
    setRestored(false);
    setRows([]);
    setCsvPending(false);
    setContexts({});
    setUncertain(null);
    setExpired(null);
    clearPhotos();
    setMessage("");
    setError(t("로그인 상태가 바뀌었어요. 다시 로그인해 주세요.", "Session changed. Sign in again."));
  }, [clearPhotos, t]);
  const checkHistory = useCallback(
    async (accountId: string) => {
      if (!accountId || preview || blocked.current || loading.current.has(accountId)) return;
      requested.current.add(accountId);
      loading.current.add(accountId);
      setChecking(true);
      setError("");
      try {
        const fresh = (await request("/api/portfolio/ledger?view=import&accountId=" + encodeURIComponent(accountId))) as TradeImportContext;
        if (blocked.current || !mounted.current) return;
        if (fresh.sessionKey !== sessionKey) throw new Error("account_changed");
        if (fresh.scopeAccountId !== accountId) throw new Error("history_not_loaded");
        setContexts((old) => ({ ...old, [accountId]: fresh }));
      } catch (cause) {
        if (!mounted.current || blocked.current) return;
        if (cause instanceof Error && ["account_changed", "sign_in_required", "account_unavailable"].includes(cause.message)) revoke();
        else setError(t("계좌 이력을 불러오지 못했어요. 다시 확인해 주세요.", "Account history unavailable. Retry."));
      } finally {
        loading.current.delete(accountId);
        if (mounted.current) setChecking(!!loading.current.size);
      }
    },
    [preview, revoke, sessionKey, t],
  );
  const contextFor = (id: string) =>
    contexts[id] ??
    (!initial.scopeAccountId || initial.scopeAccountId === id ? initial : { ...initial, entries: [], complete: false, scopeAccountId: id });

  useEffect(() => {
    mounted.current = true;
    window.addEventListener("cairn:clear-private-data", revoke);
    return () => {
      mounted.current = false;
      window.removeEventListener("cairn:clear-private-data", revoke);
    };
  }, [revoke]);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (blocked.current) return;
      if (!preview) {
        const saved = readPhotoDraft(tradeEntryStorage(), sessionKey);
        if (saved) {
          setRows(saved.rows);
          setActive(saved.active);
          setExpanded(new Set([saved.active]));
          if (saved.rows.some((r) => !r.source && !r.manual)) setMethod("photo");
          setResumed(true);
        }
        try {
          const pending = photoRecovery(localStorage, sessionKey).read();
          if (pending && !Array.isArray(pending)) {
            setExpired(pending);
            setRows((prev) => prev.filter((r) => !pending.operationIds.includes(r.operationId)));
            setResumed(false);
          } else if (pending) {
            setUncertain(pending);
            // Show exactly the retained values we may retransmit, even if a
            // user edited another tab's draft after this operation started.
            setRows(
              pending.map((c) => ({
                ...c,
                key: c.operationId,
                label: "",
                gross: c.gross ?? "",
                priceSource: "reported",
                fractional: !!c.orderKrw,
                manual: c.source === "manual",
                status: "review",
                afterEventId: pending.some((p) => p.operationId === c.afterEventId) ? "queue:" + c.afterEventId : c.afterEventId,
              })),
            );
            setActive(pending[0].operationId);
            setExpanded(new Set([pending[0].operationId]));
          }
        } catch {
          setStorageFailed(true);
        }
      }
      setRestored(true);
    });
    return () => cancelAnimationFrame(frame);
  }, [preview, sessionKey]);
  useEffect(() => {
    if (restored && !preview && !blocked.current) setStorageFailed(!savePhotoDraft(tradeEntryStorage(), sessionKey, rows, active));
  }, [rows, active, restored, preview, sessionKey]);
  useEffect(() => {
    for (const id of new Set(rows.filter((row) => row.status === "review").map((row) => row.accountId))) {
      if (id && !requested.current.has(id) && (!initial.complete || (!!initial.scopeAccountId && initial.scopeAccountId !== id)))
        void checkHistory(id);
    }
  }, [rows, checkHistory, initial]);
  const warnOnLeave = csvPending || busy || !!uncertain || rows.some((r) => r.status === "review");
  useEffect(() => {
    if (!warnOnLeave) return;
    // The app header is outside this form. Catch its client-side links as
    // well, without persisting the original CSV or rewriting history.
    let approved = false;
    const warn = (event: BeforeUnloadEvent) => {
      if (!blocked.current && !approved) event.preventDefault();
    };
    const message = t(
      "검토 목록에 추가하지 않은 표가 사라져요. 이동할까요?",
      "The unreviewed table will be lost. Leave this page?",
    );
    const confirmLeave = (event: Event, url: URL) => {
      if (blocked.current || event.defaultPrevented || url.origin !== location.origin ||
          (url.pathname === location.pathname && url.search === location.search)) return;
      if (window.confirm(message)) {
        approved = true;
        // A plain link may also trigger beforeunload in the same turn.
        window.setTimeout(() => { approved = false; }, 0);
      } else {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    const click = (event: MouseEvent) => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
      if (!link || link.hasAttribute("download") || (link.target && link.target !== "_self")) return;
      confirmLeave(event, new URL(link.href, location.href));
    };
    const navigate = (event: Event) => {
      const { navigationType, destination } = event as Event & {
        navigationType: string; destination: { sameDocument: boolean; url: string };
      };
      if (event.cancelable && navigationType === "traverse" && destination.sameDocument) {
        confirmLeave(event, new URL(destination.url));
      }
    };
    const navigation = (window as Window & { navigation?: EventTarget }).navigation;
    window.addEventListener("beforeunload", warn);
    if (csvPending) {
      document.addEventListener("click", click, true);
      navigation?.addEventListener("navigate", navigate);
    }
    return () => {
      window.removeEventListener("beforeunload", warn);
      document.removeEventListener("click", click, true);
      navigation?.removeEventListener("navigate", navigate);
    };
  }, [warnOnLeave, csvPending, t]);

  const defaults = resolveTradeRecordSelection(initial.accounts, initialSelection);
  const accounts = initial.accounts.filter(row=>row.active !== false);
  const [accountId, setAccountId] = useState(defaults.accountId || (!initialSelection.accountId && accounts.length === 1 ? accounts[0].id : ""));
  const selection = accountId === defaults.accountId ? defaults : resolveTradeRecordSelection(initial.accounts, { accountId });
  const current = rows.find((r) => r.key === active);
  const manualHref = tradeRecordHref(
    current
      ? resolveTradeRecordSelection(initial.accounts, { accountId: current.accountId, assetId: current.assetId, action: current.side })
      : selection,
    reportingCurrency,
    returnToBeta,
  );
  const editable = restored && !busy && !revoked && !uncertain && !expired && !photos.progress;
  const pending = rows.filter((r) => r.status === "review");
  const saved = rows.filter((r) => r.status === "saved");
  function change(key: string, patch: Partial<PhotoRow>) {
    setActive(key);
    setError("");
    setRowError(undefined);
    setRows((prev) =>
      prev.map((r) =>
        r.key === key
          ? { ...r, verified: false, ...patch }
          : r.afterEventId === "queue:" + key && !("verified" in patch)
            ? { ...r, afterEventId: "", verified: false }
            : r,
      ),
    );
  }
  function candidate(row: TradePhotoCandidate, sourceId?: string): PhotoRow {
    const holdings = contextFor(accountId).accounts.find((a) => a.id === accountId)?.assets ?? [];
    return {
      ...row,
      sourceId,
      manual: !sourceId,
      accountId,
      assetId: exactPhotoInstrument(row.label, holdings),
      key: crypto.randomUUID(),
      operationId: crypto.randomUUID(),
      afterEventId: "",
      verified: false,
      status: "review",
    };
  }
  function append(next: PhotoRow[]) {
    if (!next.length) return;
    setActive(next[0].key);
    setExpanded((old) => new Set([...old, next[0].key]));
    setRows((prev) => [...prev, ...next]);
    setRowError(undefined);
  }
  function readTable(input: TradeCsvRow[], target: string) {
    const assets = contextFor(target).accounts.find((a) => a.id === target)?.assets ?? [];
    const next = orderedFillIndices(input).map((i): PhotoRow => {
      const fill = input[i];
      return {
        ...fill,
        accountId: target,
        assetId: csvInstrument(fill, assets),
        key: crypto.randomUUID(),
        operationId: crypto.randomUUID(),
        verified: false,
        afterEventId: "",
        status: "review",
      };
    });
    append(next);
    setError("");
    const unmatched = next.filter((r) => !r.assetId).length;
    setMessage(t(`${next.length}건을 검토 목록에 추가했어요.`, `Added ${next.length} fills to review.`) +
      (unmatched ? t(` 종목을 확인할 거래가 ${unmatched}건 있어요.`, ` Choose the holding for ${unmatched} fills.`) : ""));
    requestAnimationFrame(() => document.getElementById("trade-row-" + next[0].key)?.focus());
  }
  function read(pages: PhotoPage[]) {
    const accepted: string[] = [],
      next: PhotoRow[] = [];
    let excluded = 0,
      wrong = false;
    setError("");
    for (const page of pages) {
      const result = parseTradePhoto(page.lines, page.width, page.height);
      excluded += result.excluded;
      if (!result.rows.length) {
        wrong ||= /보유수량|잔고수량|보유잔고|평가금액|[\d,.]+주.*수익률/.test(
          page.lines
            .map((l) => l.text)
            .join("")
            .replace(/\s/g, ""),
        );
        continue;
      }
      if (rows.length + next.length + result.rows.length > TRADE_BATCH_LIMIT) {
        setError(
          t(
            "50건을 넘어서 이번 사진은 추가하지 않았어요. 사진을 나눠 읽어 주세요.",
            "Over 50 trades. No new photos were added. Choose a smaller batch.",
          ),
        );
        return [];
      }
      accepted.push(page.id);
      next.push(...result.rows.map((row) => candidate(row, page.id)));
    }
    append(next.sort((a, b) => a.date.localeCompare(b.date)));
    setMessage(
      t(
        `${next.length}건을 읽었어요. 미체결·취소 등 ${excluded}건을 제외했어요. 빠진 내역은 직접 추가해 주세요.`,
        `Read ${next.length} trade(s), excluding ${excluded} unfilled or cancelled orders. Add any missing fills manually.`,
      ),
    );
    if (wrong)
      setError(
        t(
          "보유 잔고 화면은 초기 자산 등록에서 사용할 수 있어요. 거래는 종목별 체결 화면을 선택해 주세요.",
          "Use balance screenshots for opening holdings. Choose per-instrument fills here.",
        ),
      );
    else if (accepted.length < pages.length)
      setError(
        t(
          "체결 내역이 확인되지 않은 사진이 있어요. 원본을 확인하거나 직접 입력해 주세요.",
          "Some photos show no confirmed fills. Check the original or enter manually.",
        ),
      );
    return accepted;
  }
  function failRow(row: PhotoRow, code: string) {
    setActive(row.key);
    setExpanded((old) => new Set([...old, row.key]));
    setRowError({ key: row.key, code });
    focusReviewError("trade-error-" + row.key);
  }
  async function recoverExpired(cancel = false) {
    if (!expired || blocked.current || saving.current || busy || preview) return;
    if (!navigator.locks) {
      setError(photoImportMessage("recovery_storage_unavailable", t));
      return;
    }
    saving.current = true;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const status = await navigator.locks.request("cairn:trade:" + sessionKey, async () => {
        function requireSession() {
          if (blocked.current || !mounted.current) throw new Error("account_changed");
        }
        requireSession();
        return resolveExpiredPhotoBatch(
          photoRecovery(localStorage, sessionKey),
          expired,
          async (operationIds) => {
            requireSession();
            const result = await request("/api/portfolio/ledger/photo", { sessionKey, operationIds, checkOnly: true });
            if (!["existing", "unconfirmed"].includes(result.status)) throw new Error("unavailable");
            return result.status;
          },
          cancel
            ? async (operationId) => {
                requireSession();
                const result = await request("/api/portfolio/ledger", { sessionKey, operationId, action: "cancel" });
                if (!["committed", "cancelled"].includes(result.status)) throw new Error("unavailable");
                return result.status;
              }
            : undefined,
        );
      });
      if (!mounted.current || blocked.current) return;
      if (status === "unconfirmed") {
        setMayCancel(true);
        setMessage(
          t(
            "저장된 기록을 찾지 못했어요. 다시 확인하거나 요청을 종료해 주세요.",
            "No commit found. Check again or close the outstanding request.",
          ),
        );
      } else {
        setExpired(null);
        setMayCancel(false);
        setMessage(
          status === "existing"
            ? t("거래가 모두 저장된 것을 확인했어요.", "All trades were saved.")
            : t("저장되지 않은 요청을 종료했어요. 새로 입력할 수 있어요.", "The uncommitted request is closed. You can start again."),
        );
      }
    } catch (cause) {
      if (!mounted.current || blocked.current) return;
      const code = cause instanceof Error ? cause.message : "unavailable";
      if (["account_changed", "sign_in_required", "account_unavailable"].includes(code)) {
        revoke();
        return;
      }
      setError(photoImportMessage(code, t));
      if (code === "recovery_pending") setExpired(null);
    } finally {
      saving.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  async function save() {
    if (blocked.current || saving.current || busy || checking || expired || csvPending) return;
    setError("");
    setMessage("");
    setRowError(undefined);
    if (!uncertain)
      for (const row of pending) {
        const issue = importIssue(row, contextFor(row.accountId), rows);
        if (issue) {
          failRow(row, issue);
          return;
        }
      }
    if (preview || !navigator.locks) {
      setError(
        preview
          ? t("예시 계좌에는 저장하지 않아요.", "Preview accounts do not save trades.")
          : t("안전한 저장을 위해 최신 브라우저를 사용해 주세요.", "Use a modern browser for safe saving."),
      );
      return;
    }
    saving.current = true;
    setBusy(true);
    try {
      await navigator.locks.request("cairn:trade:" + sessionKey, async () => {
        function requireSession() {
          if (blocked.current || !mounted.current) throw new Error("account_changed");
        }
        requireSession();
        if (pendingTrade(localStorage, sessionKey)) throw new Error("recovery_pending");
        const commands = uncertain ?? photoCommands(rows, contextFor);
        async function send(checkOnly: boolean) {
          requireSession();
          const result = await request("/api/portfolio/ledger/photo", { sessionKey, commands, checkOnly });
          if (!(checkOnly ? ["existing", "unconfirmed"] : ["created", "existing"]).includes(result.status)) throw new Error("unavailable");
          return result.status;
        }
        await savePhotoTrades(commands, {
          ...photoRecovery(localStorage, sessionKey),
          lookup: () => send(true),
          post: async () => {
            await send(false);
          },
        });
      });
      if (!mounted.current || blocked.current) return;
      photos.clear();
      setUncertain(null);
      setExpanded(new Set());
      setResumed(false);
      setRows((prev) => prev.filter((r) => r.status !== "excluded").map((r) => ({ ...r, status: "saved" })));
      setMessage(
        t("검토한 거래를 모두 저장했어요. 평가 내역은 다시 계산 중이에요.", "All reviewed trades saved. Valuations are being recalculated."),
      );
      for (const id of new Set(pending.map((r) => r.accountId))) void checkHistory(id);
    } catch (cause) {
      if (!mounted.current || blocked.current) return;
      const code = cause instanceof Error ? cause.message : "unavailable";
      if (["account_changed", "sign_in_required", "account_unavailable"].includes(code)) {
        revoke();
        return;
      }
      const row = cause instanceof PhotoSaveError && cause.index !== undefined ? pending[cause.index] : undefined;
      if (row) failRow(row, code);
      else setError(photoImportMessage(code, t));
      try {
        const retained = photoRecovery(localStorage, sessionKey).read();
        if (retained && !Array.isArray(retained)) {
          setExpired(retained);
          setUncertain(null);
          setError("");
          setRows((prev) => prev.filter((r) => !retained.operationIds.includes(r.operationId)));
        } else if (!retained || retained.every((c) => pending.some((p) => p.operationId === c.operationId))) setUncertain(retained);
      } catch {
        setStorageFailed(true);
      }
    } finally {
      saving.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  return (
    <div id="varda-main-content" className={styles.content} data-cairn-mobile-form>
      <header className={styles.heading}>
        <PageTitle>{pending.length ? t("체결 내역 확인", "Review fills") : t("거래 일괄 등록", "Import trades")}</PageTitle>
        <Link href={manualHref} prefetch={false}>
          {t("직접 입력 ↗", "Enter manually ↗")}
        </Link>
      </header>
      {preview && (
        <Status as="p">
          {t("예시 계좌입니다. 검토까지만 가능하며 저장하지 않아요.", "Example account. You can review fills without saving them.")}
        </Status>
      )}
      {expired && (
        <Status as="div" role="status" tone="warning">
          <p>
            {t(
              "저장 요청 후 24시간이 지나 거래 입력값은 지웠어요. 새 거래를 기록하기 전에 저장 여부를 확인해 주세요.",
              "The 24-hour draft expired. Check whether the trades were saved before recording another one.",
            )}
          </p>
          <Button type="button" variant="primary" disabled={busy} onClick={() => void recoverExpired()}>
            {t("일괄 등록 저장 확인", "Check batch import")}
          </Button>
          {mayCancel && (
            <Button type="button" variant="secondary" disabled={busy} onClick={() => void recoverExpired(true)}>
              {t("미저장 요청 종료", "Close uncommitted request")}
            </Button>
          )}
        </Status>
      )}
      {!revoked && !expired && !uncertain && (!saved.length || !!pending.length) && (
        <section className={styles.upload}>
          <ChoiceGroup appearance="segmented" label={t("가져오기 방식", "Import method")}>
            <Button type="button" aria-pressed={method === "csv"} disabled={!editable} onClick={() => setMethod("csv")}>
              {t("CSV · 붙여넣기", "CSV · Paste")}
            </Button>
            <Button type="button" aria-pressed={method === "photo"} disabled={!editable || csvPending} onClick={() => setMethod("photo")}>
              {t("사진", "Photos")}
            </Button>
          </ChoiceGroup>
          {method === "csv" ? (
            <TradeCsvIntake accounts={initial.accounts} accountId={accountId} onAccountChange={setAccountId} remaining={TRADE_BATCH_LIMIT - rows.length}
              disabled={!editable || rows.length >= TRADE_BATCH_LIMIT} onPending={setCsvPending} onAdd={readTable} />
          ) : (
            <>
              <p>
                {t(
                  "종목별 주문·체결 내역에서 체결일, 수량과 단가가 보이는 화면을 선택해 주세요.",
                  "Choose a screenshot for each instrument showing fill date, quantity and price.",
                )}
              </p>
              <PhotoIntake source={photos} disabled={!restored || busy || rows.length >= TRADE_BATCH_LIMIT} onRead={read} />
            </>
          )}
        </section>
      )}
      {resumed && !revoked && !message && (
        <Status as="p" role="status">
          {t("검토 내용을 복구했어요. 기기에 있는 원본과 대조해 주세요.", "Review restored. Check against the original on your device.")}
        </Status>
      )}
      {message && (
        <Status as="p" role="status">
          {message}
        </Status>
      )}
      {error && (
        <Status as="p" tone="danger" role="alert">
          {error}
          {revoked && <> <Link prefetch={false} href={"/auth/sign-in?returnTo=" +
            encodeURIComponent(tradePhotoImportHref(initialSelection, reportingCurrency, returnToBeta))}>{t("다시 로그인", "Sign in again")}</Link></>}
        </Status>
      )}
      {storageFailed && (
        <Status as="p" tone="warning">
          {t("입력을 임시 보관하지 못했어요. 브라우저 저장 권한을 확인해 주세요.", "Draft storage failed. Check browser permissions.")}
        </Status>
      )}
      {!revoked && (
        <div className={styles.toolbar}>
          {!!current?.accountId && (
            <Button type="button" variant="ghost" disabled={busy || checking} onClick={() => void checkHistory(current.accountId)}>
              {checking ? t("확인 중…", "Checking…") : t("계좌 이력 다시 확인", "Refresh history")}
            </Button>
          )}
          <Link href={"/portfolio/holdings/new" + (accountId ? "?accountId=" + encodeURIComponent(accountId) : "")} prefetch={false}>
            {t("초기 자산 등록", "Opening holdings")}
          </Link>
        </div>
      )}
      {!!pending.length && !expired && (
        <p className={styles.counter}>
          {t("확인", "Verified")} {pending.filter((r) => r.verified).length}/{pending.length}
        </p>
      )}
      {rows.map((row, i) => {
        const open = expanded.has(row.key),
          context = contextFor(row.accountId);
        const photo = photos.photos.find((p) => p.id === row.sourceId);
        const asset = context.accounts.find((a) => a.id === row.accountId)?.assets.find((a) => a.id === row.assetId);
        return (
          <section key={row.key} className={styles.record}>
            <div className={styles.row}>
              <Button
                type="button"
                variant="bare"
                id={"trade-row-" + row.key}
                className={styles.choose}
                aria-expanded={open}
                aria-controls={"review-" + row.key}
                onClick={() => {
                  setActive(row.key);
                  setExpanded((old) => {
                    const next = new Set(old);
                    if (open) next.delete(row.key);
                    else next.add(row.key);
                    return next;
                  });
                }}
              >
                <strong>
                  {i + 1}. {asset?.name || row.label || t("종목 선택", "Choose holding")} {open ? "−" : "+"}
                </strong>
                <span>
                  {row.date || t("날짜 확인", "Check date")} {row.time} · {row.side === "buy" ? t("매수", "Buy") : t("매도", "Sell")} ·{" "}
                  {row.quantity || "—"} × {row.price || "—"} {row.currency}
                </span>
                <small>
                  {row.csvLine && t(`표 ${row.csvLine}행 · `, `Row ${row.csvLine} · `)}
                  {row.status === "review" && !row.assetId && t("종목 선택 필요 · ", "Choose holding · ")}
                  {row.status === "saved"
                    ? t("저장 완료", "Saved")
                    : row.status === "excluded"
                      ? t("제외됨", "Excluded")
                      : row.verified
                        ? t("확인함", "Verified")
                        : t("확인 필요", "Review")}
                </small>
              </Button>
              {row.status === "review" && i > 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={!editable}
                  aria-label={t(`${i + 1}번 거래 위로`, `Move trade ${i + 1} up`)}
                  onClick={() => {
                    const next = [...rows];
                    [next[i - 1], next[i]] = [next[i], next[i - 1]];
                    setRows(next.map((r) => ({ ...r, afterEventId: "", verified: false })));
                    setRowError(undefined);
                  }}
                >
                  ↑
                </Button>
              )}
              {row.status !== "saved" && (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={!editable}
                  onClick={() => change(row.key, { status: row.status === "review" ? "excluded" : "review", afterEventId: "" })}
                >
                  {row.status === "review" ? t("제외", "Exclude") : t("복원", "Restore")}
                </Button>
              )}
            </div>
            <div id={"review-" + row.key} hidden={!open}>
              {open && row.status === "review" && (
                <>
                  {photo ? (
                    <PhotoEvidence photo={photo} />
                  ) : (
                    !row.manual && !row.source && (
                      <p className={styles.hint}>
                        {t("복구한 내역은 기기에 있는 원본과 대조해 주세요.", "Check restored trades against the original on your device.")}
                      </p>
                    )
                  )}
                  <TradePhotoReview
                    row={row}
                    queue={rows}
                    context={context}
                    disabled={!editable}
                    error={rowError?.key === row.key ? rowError.code : undefined}
                    change={(patch) => change(row.key, patch)}
                  />
                  {row.verified && pending.some((r) => !r.verified) && (
                    <Button type="button" disabled={!editable} onClick={() => {
                      const issue = importIssue(row, context, rows);
                      if (issue) return failRow(row, issue);
                      const next = [...rows.slice(i + 1), ...rows.slice(0, i)].find((r) => r.status === "review" && !r.verified)!;
                      setActive(next.key);
                      setExpanded(new Set([next.key]));
                      requestAnimationFrame(() => document.getElementById("trade-row-" + next.key)?.focus());
                    }}>
                      {t("다음 미확인 거래", "Next unverified fill")}
                    </Button>
                  )}
                </>
              )}
            </div>
          </section>
        );
      })}
      {!revoked && !saved.length && (
        <Button
          type="button"
          variant="ghost"
          disabled={!editable || csvPending || rows.length >= TRADE_BATCH_LIMIT}
          onClick={() =>
            append([
              candidate({
                label: "",
                quantity: "",
                price: "",
                priceSource: "missing",
                side: selection.action === "sell" ? "sell" : "buy",
                gross: "",
                date: "",
                currency: "",
              }),
            ])
          }
        >
          {t("체결 내역 직접 추가", "Add fill manually")}
        </Button>
      )}
      {!!rows.length && !pending.length && (
        <div className={styles.empty}>
          {!saved.length && (
            <p>{t("모든 항목을 제외했어요. 항목을 복원하거나 새로 시작하세요.", "All rows excluded. Restore rows or start over.")}</p>
          )}
          <Button
            type="button"
            variant="secondary"
            disabled={!editable}
            onClick={() => {
              photos.clear();
              setRows([]);
              setActive("");
              setMessage("");
              setError("");
              setExpanded(new Set());
            }}
          >
            {t("새 목록으로 시작", "Start a new batch")}
          </Button>
        </div>
      )}
      {!!pending.length && !expired && (
        <footer className={styles.footer}>
          <span>
            {t("확인", "Verified")} {pending.filter((r) => r.verified).length}/{pending.length}
          </span>
          {csvPending && <p className={styles.hint}>{t("위에서 입력한 표를 검토 목록에 추가하거나 입력을 지워 주세요.", "Add or clear the pending table above.")}</p>}
          <Button type="button" variant="primary" size="lg" disabled={busy || !!photos.progress || checking || csvPending} onClick={() => void save()}>
            {busy
              ? t("저장 중…", "Saving…")
              : uncertain
                ? t("저장 여부 확인 후 계속", "Check save and continue")
                : t(`${pending.length}건 기록 저장`, `Save ${pending.length} trades`)}
          </Button>
        </footer>
      )}
    </div>
  );
}
