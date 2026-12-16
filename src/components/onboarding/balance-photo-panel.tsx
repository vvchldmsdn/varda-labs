"use client";

import { useEffect, useState } from "react";
import { Button, Field, Input, Status } from "@/components/cairn-ui";
import { useI18n } from "@/components/i18n/locale-provider";
import { InstrumentSearch, type InstrumentChoice } from "./instrument-search";
import { balanceQuantity, parseBalancePhoto, type BalancePhotoRow } from "@/lib/balance-photo";
import { photoInstrumentHint } from "@/lib/photo-instruments";
import { tradePhotoNumber } from "@/lib/trade-photo";
import { MAX_BALANCE_PHOTO_ROWS, MAX_PHOTOS, PhotoIntake, PhotoEvidence, useLocalPhotos, focusReviewError, type PhotoPage } from "../trade-import/photo-intake";
import { MAX_HOLDING_BATCH, type HoldingDraft } from "@/lib/holding-batch";
import styles from "./balance-photo-panel.module.css";

export type BalanceReviewRow = BalancePhotoRow & {
  key: string;
  instrument?: InstrumentChoice;
  manualMatch?: boolean;
  searchQuery?: string;
  verified: boolean;
  sourceId?: string;
  manual?: boolean;
};
export function BalancePhotoPanel({
  onAdd,
  remaining,
  disabled,
  preview = false,
  guided = false,
  initialRows = [],
  onDraftChange,
  onReview,
  onProvide,
  onCancel,
  stage,
}: {
  onAdd: (rows: HoldingDraft[]) => boolean;
  remaining: number;
  disabled: boolean;
  preview?: boolean;
  guided?: boolean;
  initialRows?: BalanceReviewRow[];
  onDraftChange?: (rows: BalanceReviewRow[]) => void;
  onReview?: () => void;
  onProvide?: () => void;
  onCancel?: () => void;
  stage?: "provide" | "review";
}) {
  const { t } = useI18n();
  const [rows, setRows] = useState<BalanceReviewRow[]>(initialRows);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(initialRows.slice(0, 1).map((r) => r.key)));
  const [message, setMessage] = useState(""),
    [error, setError] = useState(""),
    [issueKey, setIssueKey] = useState("");
  const photos = useLocalPhotos(disabled);
  const busy = disabled || !!photos.progress;
  useEffect(() => {
    onDraftChange?.(rows);
  }, [rows, onDraftChange]);
  useEffect(() => {
    function forget() {
      setRows([]);
      setExpanded(new Set());
      setMessage("");
      setError("");
    }
    window.addEventListener("cairn:clear-private-data", forget);
    return () => window.removeEventListener("cairn:clear-private-data", forget);
  }, []);
  function update(key: string, patch: Partial<BalanceReviewRow>) {
    setRows((prev) => prev.map((row) => (row.key === key ? { ...row, verified: false, ...patch } : row)));
    setError("");
    if (issueKey === key) setIssueKey("");
  }
  function append(next: BalanceReviewRow[]) {
    if (!next.length) return;
    const all = [...rows, ...next];
    setRows(all);
    onDraftChange?.(all);
    setError("");
    setExpanded((old) => new Set([...old, next[0].key]));
    onReview?.();
  }
  function read(pages: PhotoPage[]) {
    const next: BalanceReviewRow[] = [];
    const accepted: string[] = [];
    let wrong = 0;
    for (const page of pages) {
      const result = parseBalancePhoto(page.lines, page.width, page.height);
      if (result.state === "not_balance") wrong++;
      if (!result.rows.length) continue;
      if (rows.length + next.length + result.rows.length > MAX_BALANCE_PHOTO_ROWS) {
        setError(
          t(
            `검토 목록이 ${MAX_BALANCE_PHOTO_ROWS}건을 넘어요. 이번 사진은 추가하지 않았어요. 사진을 나눠 읽어 주세요.`,
            `Over ${MAX_BALANCE_PHOTO_ROWS} rows. No new photos were added. Select a smaller batch.`,
          ),
        );
        return [];
      }
      accepted.push(page.id);
      next.push(...result.rows.map((row) => ({ ...row, key: crypto.randomUUID(), sourceId: page.id, verified: false })));
    }
    setError("");
    setMessage(
      wrong
        ? t("주문·체결 사진은 제외했어요. 잔고 화면을 선택해 주세요.", "Order or fill screenshots were excluded. Choose a balance screen.")
        : accepted.length < pages.length
          ? t(
              "읽지 못한 사진이 있어요. 원본을 확인하고 빠진 종목을 직접 추가해 주세요.",
              "Some photos were unreadable. Check the original and add missing holdings manually.",
            )
          : t("원본과 대조해 주세요. 빠진 종목은 직접 추가할 수 있어요.", "Compare with the original and add any missing holdings."),
    );
    append(next);
    return accepted;
  }
  function issue(row: BalanceReviewRow) {
    if (!row.instrument) return t("종목을 검색해 선택해 주세요.", "Search for and choose the holding.");
    if (
      rows.some(
        (other) =>
          other.key !== row.key && other.instrument?.market === row.instrument!.market && other.instrument.ticker === row.instrument!.ticker,
      )
    )
      return t("같은 종목이 있어요. 사진이 겹쳤다면 한 항목을 제외해 주세요.", "Duplicate holding. Remove any overlapping row.");
    if (!balanceQuantity(row.quantity))
      return t("보유 수량을 입력해 주세요. 소수점 8자리까지 지원해요.", "Enter quantity with up to eight decimal places.");
    if (row.averageCost && (!/^[\d,.]+$/.test(row.averageCost) || !tradePhotoNumber(row.averageCost, 4)))
      return t(
        "평균 매입단가는 소수점 4자리까지 입력하거나 비워 주세요.",
        "Enter up to four decimal places for average cost or leave it blank.",
      );
    if (!row.verified) return t("종목과 수량을 확인해 주세요.", "Verify this holding and quantity.");
    return "";
  }
  function submit() {
    const invalid = rows.find((row) => issue(row));
    if (invalid) {
      setIssueKey(invalid.key);
      setExpanded((old) => new Set([...old, invalid.key]));
      focusReviewError("balance-error-" + invalid.key);
      return;
    }
    const accepted = onAdd(
      rows.map((row) => ({
        key: row.key,
        instrumentId: row.instrument!.id,
        name: row.instrument!.name,
        ticker: row.instrument!.ticker,
        market: row.instrument!.market,
        assetType: row.instrument!.assetType,
        quantity: balanceQuantity(row.quantity)!,
        averageCost: row.averageCost ? tradePhotoNumber(row.averageCost, 4)! : "",
        currentPrice: "",
      })),
    );
    if (accepted) {
      setRows([]);
      onDraftChange?.([]);
      photos.clear();
      setExpanded(new Set());
      setMessage("");
      setError("");
    } else setError(t("기존 목록의 종목과 등록 한도를 확인해 주세요.", "Check existing holdings and available capacity."));
  }
  function exclude(row: BalanceReviewRow) {
    const next = rows.filter((r) => r.key !== row.key);
    setRows(next);
    setError("");
    if (row.sourceId && !next.some((r) => r.sourceId === row.sourceId)) {
      const photo = photos.photos.find((p) => p.id === row.sourceId);
      if (photo) photos.remove(photo);
    }
    if (!next.length) {
      setMessage(
        t("모든 항목을 제외했어요. 새 사진을 선택하거나 직접 입력해 주세요.", "All rows excluded. Choose photos or add a holding manually."),
      );
      onProvide?.();
    }
  }
  return (
    <section className={styles.panel} data-guided={guided || undefined} aria-label={t("잔고 사진으로 시작하기", "Start with balance photos")}>
      {stage !== "review" && (
        <>
          <p className={styles.note}>
            {t("종목명과 보유 수량이 보이는 잔고 화면을 선택해 주세요.", "Choose a balance screen showing holding names and quantities.")}
          </p>
          <p className={styles.capacity}>{t(
            `사진 최대 ${MAX_PHOTOS}장 · 한 번에 등록 ${MAX_HOLDING_BATCH}종목`,
            `Up to ${MAX_PHOTOS} photos · Register ${MAX_HOLDING_BATCH} holdings at a time`,
          )}</p>
          {remaining < MAX_HOLDING_BATCH && <p className={styles.note}>{remaining > 0
            ? t(`이번 목록에 ${remaining}종목을 더 담을 수 있어요.`, `Room for ${remaining} more holdings in this list.`)
            : t("확인 목록을 먼저 저장한 뒤 추가해 주세요.", "Save your review list before adding more holdings.")}</p>}
          <PhotoIntake balance source={photos} onRead={read} disabled={disabled || remaining < 1 || rows.length >= MAX_BALANCE_PHOTO_ROWS} />
          {!!rows.length && (
            <Button type="button" variant="secondary" onClick={onReview}>
              {t("읽어둔 내용 확인", "Review saved details")}
            </Button>
          )}
        </>
      )}
      {!!message && (
        <Status as="p" role="status">
          {message}
        </Status>
      )}
      {!!error && (
        <Status as="p" role="alert" tone="danger">
          {error}
        </Status>
      )}
      {stage !== "provide" && !!rows.length && (
        <div className={styles.review}>
          <div className={styles.reviewHeading}>
            <h2>{t("자산 확인", "Review holdings")}</h2>
            <span>
              {t("확인", "Verified")} {rows.filter((r) => r.verified).length}/{rows.length}
            </span>
          </div>
          {rows.length > remaining && (
            <Status as="p" tone="warning" role="status">
              {t(
                `이번에 담을 수 있는 종목은 ${remaining}개예요. ${rows.length - remaining}개를 제외하고 먼저 등록한 뒤, 제외한 종목은 사진을 다시 선택해 등록해 주세요.`,
                `Room for ${remaining} holdings. Exclude ${rows.length - remaining} now, register this batch, then select photos again for the rest.`,
              )}
            </Status>
          )}
          {rows.map((row, index) => {
            const open = expanded.has(row.key);
            const original = photos.photos.find((p) => p.id === row.sourceId);
            const hint = photoInstrumentHint(row.label);
            const errorMessage = issueKey === row.key ? issue(row) : "";
            return (
              <div key={row.key}>
                <div className={styles.row} data-active={open}>
                  <Button
                    type="button"
                    variant="ghost"
                    aria-expanded={open}
                    aria-controls={"balance-" + row.key}
                    onClick={() =>
                      setExpanded((old) => {
                        const next = new Set(old);
                        if (open) next.delete(row.key);
                        else next.add(row.key);
                        return next;
                      })
                    }
                  >
                    <strong>
                      {index + 1}. {row.instrument?.name || row.label || t("종목 선택", "Choose holding")}
                    </strong>
                    <small>
                      {row.quantity || "—"} · {row.verified ? t("확인 완료", "Verified") : t("확인 필요", "Review")} {open ? "−" : "+"}
                    </small>
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={busy}
                    aria-label={t(`${index + 1}번 종목 제외`, `Exclude holding ${index + 1}`)}
                    onClick={() => exclude(row)}
                  >
                    {t("제외", "Exclude")}
                  </Button>
                </div>
                <div id={"balance-" + row.key} hidden={!open}>
                  {open && (
                    <div className={styles.editor}>
                      {original ? (
                        <PhotoEvidence photo={original} />
                      ) : (
                        !row.manual && (
                          <p className={styles.note}>
                            {t(
                              "복구한 항목입니다. 기기에 있는 원본과 대조해 주세요.",
                              "Restored row. Compare with the original on your device.",
                            )}
                          </p>
                        )
                      )}
                      {row.instrument ? (
                        <div className={styles.actions}>
                          <strong>
                            {row.instrument.ticker} · {row.instrument.currency}
                          </strong>
                          <Button
                            type="button"
                            variant="ghost"
                            disabled={busy}
                            onClick={() =>
                              update(row.key, {
                                manualMatch: true,
                                instrument: undefined,
                                searchQuery: "",
                                costCurrency: row.instrument!.currency,
                              })
                            }
                          >
                            {t("종목 다시 선택", "Choose again")}
                          </Button>
                        </div>
                      ) : (
                        <>
                          {hint.ticker && (
                            <p className={styles.note}>
                              {t(
                                `후보 ${hint.ticker} · 상장 시장과 종목을 확인해 주세요.`,
                                `Candidate ${hint.ticker} · Confirm the listing and market.`,
                              )}
                            </p>
                          )}
                          <InstrumentSearch
                            queryValue={row.searchQuery ?? hint.ticker ?? (/^\d{6}$/.test(row.label) ? row.label : "")}
                            privateQuery
                            preview={preview}
                            disabled={busy}
                            manualEntryAvailable={false}
                            onQueryChange={(searchQuery) => update(row.key, { searchQuery })}
                            onSelect={(instrument) =>
                              update(row.key, {
                                instrument,
                                costCurrency: instrument.currency,
                                averageCost: row.costCurrency && row.costCurrency !== instrument.currency ? "" : row.averageCost,
                              })
                            }
                          />
                        </>
                      )}
                      <div className={styles.pair}>
                        <Field>
                          {t("보유 수량", "Quantity")}
                          <Input
                            inputMode="decimal"
                            value={row.quantity}
                            maxLength={24}
                            disabled={busy}
                            onChange={(e) => update(row.key, { quantity: e.target.value })}
                          />
                        </Field>
                        <Field>
                          {t("평균 매입단가 · 선택", "Average cost · optional")} {row.instrument?.currency}
                          <Input
                            inputMode="decimal"
                            value={row.averageCost ?? ""}
                            maxLength={24}
                            disabled={busy || !row.instrument}
                            onChange={(e) => update(row.key, { averageCost: e.target.value })}
                          />
                        </Field>
                      </div>
                      <Field className={styles.check}>
                        <Input
                          type="checkbox"
                          checked={row.verified}
                          disabled={busy}
                          onChange={(e) => update(row.key, { verified: e.target.checked })}
                        />
                        {row.manual
                          ? t("입력한 종목과 수량을 확인했어요.", "I checked my entries.")
                          : t("사진의 종목과 수량을 확인했어요.", "I checked the holding and quantity against the photo.")}
                      </Field>
                      {errorMessage && (
                        <p tabIndex={-1} id={"balance-error-" + row.key} role="alert" className={styles.error}>
                          {errorMessage}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
          <Button type="button" variant="primary" disabled={busy || rows.length > remaining} onClick={submit}>
            {t(`${rows.length}종목 확인 목록에 담기`, `Add ${rows.length} holdings to review`)}
          </Button>
        </div>
      )}
      {(stage !== "review" || !!rows.length) && (
        <div className={styles.actions}>
          <Button
            type="button"
            variant="ghost"
            disabled={busy || rows.length >= MAX_BALANCE_PHOTO_ROWS || remaining < 1}
            onClick={() => append([{ key: crypto.randomUUID(), label: "", manual: true, quantity: "", confidence: 0, verified: false }])}
          >
            {t("종목 직접 추가", "Add holding manually")}
          </Button>
          {stage === "review" && (
            <Button type="button" variant="ghost" disabled={busy} onClick={onProvide}>
              {t("사진 추가", "Add photos")}
            </Button>
          )}
          {onCancel && (
            <Button
              type="button"
              variant="ghost"
              disabled={disabled}
              onClick={() => {
                photos.clear();
                setRows([]);
                setError("");
                setMessage("");
                setExpanded(new Set());
                onCancel();
              }}
            >
              {t("사진 등록 취소", "Cancel photo import")}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
