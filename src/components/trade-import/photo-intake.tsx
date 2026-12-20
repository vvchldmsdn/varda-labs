"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import Image from "next/image";
import { ImagePlus, X } from "lucide-react";
import { Button, Input, Status } from "@/components/cairn-ui";
import { useI18n } from "@/components/i18n/locale-provider";
import type { BalanceTextLine } from "@/lib/balance-photo";
import styles from "./photo-intake.module.css";

export const MAX_PHOTOS = 10;
export const MAX_BALANCE_PHOTO_ROWS = 50;

type Attachment = { id: string; file: File; url: string; text?: string; read?: boolean };
export type PhotoPage = { id: string; lines: BalanceTextLine[]; width: number; height: number; text: string };
export function useLocalPhotos(disabled: boolean, single = false) {
  const [photos, setPhotos] = useState<Attachment[]>([]);
  const [error, setError] = useState("");
  const [progress, setProgress] = useState("");
  const urls = useRef(new Set<string>());
  const task = useRef<AbortController | null>(null);
  const clear = useCallback(() => {
    task.current?.abort();
    task.current = null;
    urls.current.forEach((url) => URL.revokeObjectURL(url));
    urls.current.clear();
    setPhotos([]);
    setProgress("");
    setError("");
  }, []);
  useEffect(() => {
    window.addEventListener("pagehide", clear);
    window.addEventListener("cairn:clear-private-data", clear);
    return () => {
      window.removeEventListener("pagehide", clear);
      window.removeEventListener("cairn:clear-private-data", clear);
      clear();
    };
  }, [clear]);
  useEffect(() => {
    if (disabled) task.current?.abort();
  }, [disabled]);
  const { t } = useI18n();
  async function attach(files: File[]) {
    if (task.current || disabled || !files.length) return;
    if (single && files.length !== 1) return;
    if (single) clear();
    if (files.length + photos.length > MAX_PHOTOS) {
      setError(t(`사진은 한 번에 최대 ${MAX_PHOTOS}장까지 선택할 수 있어요.`, `Choose up to ${MAX_PHOTOS} photos at a time.`));
      return;
    }
    const controller = (task.current = new AbortController());
    setError("");
    setProgress(t("사진 확인 중…", "Checking photos…"));
    try {
      for (const file of files) {
        if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 12 * 1024 * 1024) throw new Error("format");
        const bitmap = await createImageBitmap(file);
        const valid = bitmap.width >= 250 && bitmap.height >= 250 && bitmap.width * bitmap.height <= 16_000_000;
        bitmap.close();
        if (controller.signal.aborted) return;
        if (!valid) throw new Error("dimensions");
      }
      const added = files.map((file) => {
        const url = URL.createObjectURL(file);
        urls.current.add(url);
        return { file, url, id: crypto.randomUUID() };
      });
      setPhotos((previous) => [...previous, ...added]);
    } catch {
      if (!controller.signal.aborted)
        setError(
          t(
            "추가하지 못했어요. JPG·PNG·WebP, 장당 12MB 이하, 가로·세로 250px 이상, 1,600만 화소 이하인지 확인해 주세요.",
            "No photos added. Use JPG, PNG or WebP, at least 250px per side, up to 12MB and 16MP per photo.",
          ),
        );
    } finally {
      if (task.current === controller) {
        task.current = null;
        setProgress("");
      }
    }
  }
  async function recognize(balance: boolean, accept: (pages: PhotoPage[]) => string[]) {
    const unread = photos.filter((p) => !p.read);
    if (!unread.length || task.current || disabled) return;
    const controller = (task.current = new AbortController());
    setProgress(t("인식 도구 준비 중…", "Preparing to read…"));
    setError("");
    let failed = 0;
    try {
      const { readBrokeragePhotoText } = await import("@/lib/balance-photo-reader");
      const pages: PhotoPage[] = [];
      for (const [index, p] of unread.entries()) {
        if (controller.signal.aborted) return;
        try {
          const page = await readBrokeragePhotoText(
            p.file,
            controller.signal,
            (value) => {
              if (!controller.signal.aborted)
                setProgress(
                  t(`사진 읽는 중 · ${index + 1}/${unread.length} · ${value}%`, `Reading · ${index + 1}/${unread.length} · ${value}%`),
                );
            },
            single ? { payment: true } : balance ? { holdingsNumbers: true } : { tradeNumbers: true },
          );
          if (controller.signal.aborted) return;
          pages.push({ ...page, id: p.id });
        } catch {
          failed++;
        }
      }
      if (controller.signal.aborted) return;
      const accepted = pages.length ? accept(pages) : [];
      setPhotos((previous) =>
        previous.map((photo) => {
          const page = pages.find((p) => p.id === photo.id);
          return page ? { ...photo, read: accepted.includes(photo.id), text: page.text } : photo;
        }),
      );
      if (failed)
        setError(
          t(`${failed}장은 읽지 못했어요. 다시 읽거나 직접 입력해 주세요.`, `Could not read ${failed} photo(s). Retry or enter manually.`),
        );
    } catch {
      if (!controller.signal.aborted)
        setError(t("사진을 읽지 못했어요. 다시 읽거나 직접 입력해 주세요.", "Could not read photos. Retry or enter manually."));
    } finally {
      if (task.current === controller) {
        task.current = null;
        setProgress("");
      }
    }
  }
  function remove(photo: Attachment) {
    if (task.current || disabled) return;
    URL.revokeObjectURL(photo.url);
    urls.current.delete(photo.url);
    setPhotos((old) => old.filter((p) => p.id !== photo.id));
    setError("");
  }
  return { photos, clear, progress, error, attach, recognize, remove, single, cancel: () => task.current?.abort() };
}

export function PhotoEvidence({ photo }: { photo: Attachment }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className={styles.evidence}>
      <Button type="button" variant="ghost" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        {open ? t("원본 접기", "Hide original") : t("원본과 읽힌 글자 보기", "View original and recognized text")}
      </Button>
      <div id={id} hidden={!open}>
        {open && (
          <>
            <Image unoptimized src={photo.url} alt={t("확인용 원본 사진", "Original for comparison")} width={945} height={2048} />
            {photo.text !== undefined && (
              <details>
                <summary>{t("읽힌 글자", "Recognized text")}</summary>
                <pre>{photo.text || t("읽힌 글자가 없어요.", "No text found.")}</pre>
              </details>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export function PhotoIntake({
  source,
  disabled,
  balance = false,
  onRead,
}: {
  source: ReturnType<typeof useLocalPhotos>;
  disabled: boolean;
  balance?: boolean;
  onRead: (pages: PhotoPage[]) => string[];
}) {
  const input = useRef<HTMLInputElement>(null);
  const { t } = useI18n();
  const busy = !!source.progress || disabled;
  const pending = source.photos.filter((p) => !p.read);
  return (
    <div className={styles.intake}>
      <Input
        ref={input}
        type="file"
        hidden
        multiple={!source.single}
        accept="image/jpeg,image/png,image/webp"
        disabled={busy}
        aria-label={source.single ? t("지급 사진 파일","Payment photo") : balance ? t("잔고 사진 파일", "Balance photo files") : t("거래 사진 파일", "Trade photo files")}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          void source.attach(files);
        }}
      />
      {!!source.photos.length && (
        <div className={styles.strip}>
          {source.photos.map((p, index) => (
            <div className={styles.thumb} key={p.id}>
              <Image unoptimized src={p.url} width={96} height={116} alt={t(`선택한 사진 ${index + 1}`, `Selected photo ${index + 1}`)} />
              {p.read && !source.single ? (
                <span>{t("읽음", "Read")}</span>
              ) : (
                <Button variant="bare"
                  type="button"
                  disabled={busy}
                  aria-label={t(`${index + 1}번 사진 제거`, `Remove photo ${index + 1}`)}
                  onClick={() => source.remove(p)}
                >
                  <X size={18} />
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
      {pending
        .filter((p) => p.text !== undefined)
        .map((p) => (
          <PhotoEvidence key={p.id} photo={p} />
        ))}
      {balance && pending.length > 0 && <p>{t(
        `사진에서 최대 ${MAX_BALANCE_PHOTO_ROWS}건을 읽고, 이번에 등록할 종목을 골라요.`,
        `Read up to ${MAX_BALANCE_PHOTO_ROWS} rows, then choose which holdings to register now.`,
      )}</p>}
      <div className={styles.buttons}>
        <Button
          type="button"
          variant={pending.length ? "secondary" : "primary"}
          disabled={busy || source.photos.length >= MAX_PHOTOS}
          onClick={() => input.current?.click()}
        >
          <ImagePlus size={19} aria-hidden="true" />
          {source.photos.length
            ? source.single ? t("사진 교체","Replace photo") : t("사진 추가", "Add photos")
            : balance
              ? t("잔고 사진 선택", "Choose balance photos")
              : t("사진 선택", "Choose photos")}
        </Button>
        {!!pending.length && (
          <Button type="button" variant="primary" disabled={busy} onClick={() => void source.recognize(balance, onRead)}>
            {t(`사진 ${pending.length}장 읽기`, `Read ${pending.length} photo(s)`)}
          </Button>
        )}
      </div>
      <p>{source.single ? t("이 기기에서 지급내역 한 건씩 읽어요.", "Read one payment at a time on this device.")
        : balance ? t("사진은 이 기기에서만 읽어요.", "Photos are read only on this device.")
        : t(`이 기기에서만 읽어요. 최대 ${MAX_PHOTOS}장 · 50건`, `Read only on this device. Up to ${MAX_PHOTOS} photos and 50 rows.`)}</p>
      {source.progress && (
        <div role="status">
          {source.progress}
          <Button type="button" variant="ghost" onClick={source.cancel}>
            {t("인식 취소", "Cancel reading")}
          </Button>
        </div>
      )}
      {source.error && (
        <Status as="p" tone="danger" role="alert">
          {source.error}
        </Status>
      )}
    </div>
  );
}

export function focusReviewError(id: string) {
  requestAnimationFrame(() => {
    const error = document.getElementById(id);
    if (!error) return;
    error.focus({ preventScroll: true });
    error.scrollIntoView({ block: "center" });
  });
}
