"use client";

import { useTransientBack } from "../use-transient-back";
import { useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { X } from "./icons";
import { Button } from "@/components/cairn-ui";
import { useI18n } from "@/components/i18n/locale-provider";
import styles from "./simulation-landscape.module.css";

// Finish releasing an earlier orientation lock before another session can acquire it.
let orientationQueue = Promise.resolve();

export function SimulationLandscape({ children, inspector, reading, stepLabel, origin, onClose, onToggle, canInspect }: {
  children: ReactNode;
  inspector: ReactNode;
  reading: string;
  stepLabel: string;
  origin: HTMLButtonElement;
  onClose: () => void;
  onToggle: () => void;
  canInspect: boolean;
}) {
  const { t } = useI18n();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const requestClose = useRef(onClose);
  useTransientBack(true, () => requestClose.current());
  const titleId = useId();
  const inspectorId = useId();

  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    const viewport = viewportRef.current!;
    const root = document.documentElement;
    const { overflow, scrollbarGutter } = root.style;
    const x = window.scrollX, y = window.scrollY;
    // A reserved scrollbar gutter clips part of the sideways canvas on phones.
    root.style.scrollbarGutter = "auto";
    root.style.overflow = "hidden";
    dialog.showModal();
    closeRef.current?.focus({ preventScroll: true });

    let active = true;
    let closing = false;
    let enteredFullscreen = false;
    let locked = false;
    const orientation = screen.orientation as (ScreenOrientation & { lock?: (mode: "landscape") => Promise<void> }) | undefined;
    const fullscreenChanged = () => {
      if (document.fullscreenElement === viewport) enteredFullscreen = true;
      else if (active && enteredFullscreen && !closing) onClose();
    };
    requestClose.current = () => {
      if (closing) return;
      closing = true;
      if (document.fullscreenElement !== viewport) { onClose(); return; }
      // Exiting native fullscreen after removing the dialog resets focus to the body.
      // Finish the exit while the close button and the destination are still mounted.
      void document.exitFullscreen().catch(() => {}).then(() => { if (active) onClose(); });
    };
    document.addEventListener("fullscreenchange", fullscreenChanged);
    if (document.fullscreenEnabled && orientation?.lock && window.matchMedia("(max-width:760px), (pointer:coarse)").matches) {
      orientationQueue = orientationQueue.then(async () => {
        if (!active || closing || document.fullscreenElement) return;
        await viewport.requestFullscreen();
        if (!active || closing || document.fullscreenElement !== viewport) return;
        await orientation.lock!("landscape");
        locked = true;
      }).catch(() => { /* The responsive landscape layout also works without native rotation. */ });
    }
    return () => {
      active = false;
      document.removeEventListener("fullscreenchange", fullscreenChanged);
      orientationQueue = orientationQueue.then(async () => {
        if (locked) orientation?.unlock();
        if (document.fullscreenElement === viewport) await document.exitFullscreen();
      }).catch(() => {});
      dialog.close();
      root.style.overflow = overflow;
      root.style.scrollbarGutter = scrollbarGutter;
      window.scrollTo({ left: x, top: y, behavior: "instant" });
      if (origin.isConnected) origin.focus({ preventScroll: true });
      // React restores the mobile chart and point panel after this dialog cleanup.
      // A shorter intermediate document can clamp the synchronous scroll above.
      if (origin.closest("[data-cairn-v42]")) requestAnimationFrame(() => {
        if (origin.isConnected && origin.getAttribute("aria-expanded") === "false" &&
            document.activeElement === origin && window.scrollY !== y) {
          window.scrollTo({ left: x, top: y, behavior: "instant" });
        }
      });
    };
  }, [origin, onClose]);

  return <dialog ref={dialogRef} className={styles.dialog} aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); event.stopPropagation(); requestClose.current(); }}
    onKeyDown={event => {
      // The parent result may itself be a dialog with its own focus trap.
      event.stopPropagation();
      if (event.key === "Escape") { event.preventDefault(); requestClose.current(); }
    }}
    onClick={event => {
      if (event.target !== event.currentTarget) return;
      const bounds = event.currentTarget.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) requestClose.current();
    }}>
    <div ref={viewportRef} className={styles.viewport}><div className={styles.shell}>
      <header className={styles.header}>
        <div className={styles.heading}><p>{t("투자 랩","Investment Lab")}</p><h2 id={titleId}>{t("미래 경로","Future paths")}</h2></div>
        <div className={styles.reading}><strong>{reading}</strong><span>{stepLabel}</span></div>
        <div className={styles.actions}>
          <Button variant="bare" type="button" disabled={!canInspect} aria-controls={inspectorId} aria-expanded={!!inspector} onClick={onToggle}>{t("시점 정보","Point details")}</Button>
          <Button variant="bare" type="button" ref={closeRef} aria-label={t("확대 그래프 닫기","Close expanded chart")} onClick={() => requestClose.current()}><X size={19}/></Button>
        </div>
      </header>
      <div className={styles.layout} data-inspect={!!inspector}>
        <div className={styles.chart}>{children}</div>
        <aside className={styles.inspector} id={inspectorId} aria-label={t("선택 경로의 시점 정보","Selected path details")} hidden={!inspector}>{inspector}</aside>
      </div>
    </div></div>
  </dialog>;
}
