"use client";
import { useEffect, useImperativeHandle, useRef, type ReactNode, type Ref } from "react";
import { acquireBodyScrollLock } from "@/lib/body-scroll-lock";
import styles from "./native-ledger-view.module.css";

export type TradeEditSheetHandle = { cancel: () => void; acceptsSubmission: () => boolean };
function canAnimate(dialog: HTMLDialogElement) {
  return typeof dialog.animate === "function" && !window.matchMedia("(prefers-reduced-motion: reduce)").matches
    && !dialog.closest('[data-reduced="true"], [data-motion="reduced"]');
}
function originFrame(dialog: HTMLDialogElement, trigger: HTMLElement | null, opening: boolean) {
  const rect = dialog.getBoundingClientRect(), from = trigger?.getBoundingClientRect();
  if (!from?.width || !rect.width) return opening ? "translateY(35px) scale(.94)" : "translateY(26px) scale(.97)";
  const x = from.left + from.width / 2 - rect.left - rect.width / 2;
  const y = from.top + from.height / 2 - rect.top - rect.height / 2;
  const scale = Math.max(.12, opening ? Math.min(.75, from.width / rect.width) : from.width / rect.width);
  return `translate(${x}px,${y}px) scale(${scale})`;
}

export function TradeEditSheet({ active, title, children, onCancel, locked, origin, ref }: {
  active: boolean; title: string; children: ReactNode; onCancel: () => void; locked: boolean; origin: HTMLElement | null; ref?: Ref<TradeEditSheetHandle>;
}) {
  const panel = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const motion = useRef<Animation | null>(null);
  function cancel() {
    const dialog = panel.current;
    if (locked || !dialog?.open || dialog.inert) return;
    dialog.inert = true;
    motion.current?.cancel();
    if (!canAnimate(dialog)) { onCancel(); return; }
    const animation = dialog.animate([
      {transform:"none",opacity:1},
      {transform:originFrame(dialog,trigger.current,false),opacity:0}
    ],{duration:320,easing:"cubic-bezier(.38,0,.32,1)",fill:"both"});
    motion.current = animation;
    // Cleanup cancels this animation if another account or screen replaces the sheet.
    void animation.finished.then(() => { if (dialog.isConnected && dialog.open && motion.current === animation) onCancel(); }, () => {});
  }
  useImperativeHandle(ref, () => ({
    cancel, acceptsSubmission:() => !!panel.current?.open && !panel.current.inert
  }));
  useEffect(() => {
    const dialog = panel.current;
    if (!active || !dialog) return;
    const source = origin ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    trigger.current = source;
    const viewport = window.visualViewport;
    function syncViewport() {
      dialog?.style.setProperty("--visible-height", (viewport?.height ?? innerHeight) + "px");
      dialog?.style.setProperty("--visible-top", (viewport?.offsetTop ?? 0) + "px");
    }
    syncViewport();
    const unlock = acquireBodyScrollLock(document.body);
    viewport?.addEventListener("resize", syncViewport);
    viewport?.addEventListener("scroll", syncViewport);
    dialog.showModal();
    dialog.querySelector<HTMLElement>("[data-edit-title]")?.focus({preventScroll:true});
    dialog.querySelector<HTMLElement>("[data-trade-scroll]")?.scrollTo({ top: 0, behavior: "instant" });
    if (canAnimate(dialog)) motion.current = dialog.animate([
      {transform:originFrame(dialog,source,true), opacity:.25},
      {transform:"translateY(-5px) scale(1.012)",opacity:1,offset:.76},
      {transform:"none",opacity:1}
    ],{duration:530,easing:"cubic-bezier(.2,.75,.25,1)"});
    return () => {
      motion.current?.cancel(); motion.current = null;
      viewport?.removeEventListener("resize", syncViewport);
      viewport?.removeEventListener("scroll", syncViewport);
      dialog.close(); dialog.inert = false; unlock();
      queueMicrotask(() => { if (source?.isConnected && !dialog.open) source.focus({preventScroll:true}); });
    };
  }, [active,origin]);
  if (!active) return <>{children}</>;
  return <dialog aria-label={title} className={styles.editSheet} ref={panel} onCancel={event => { event.preventDefault(); event.stopPropagation(); cancel(); }} onClick={event => {
    if (event.target !== event.currentTarget) return;
    const box = event.currentTarget.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) cancel();
  }}>{children}</dialog>;
}
