"use client";
import { createContext, useContext, useEffectEvent, useImperativeHandle, useLayoutEffect, useRef, type ReactNode, type Ref } from "react";
import { acquireBodyScrollLock } from "@/lib/body-scroll-lock";
import { handleDialogEscape } from "../dialog-escape";
import { returnSurface } from "../card-return";
import { useBackStep, useTransientBack, type BackStepRef } from "../use-transient-back";
import { V38_MOBILE_QUERY } from "../use-v38-mobile";
import styles from "./native-ledger-view.module.css";

export type TradeEditSheetHandle = {
  cancel: () => void;
  back: () => void;
  leave: (afterClose: () => void) => void;
  acceptsSubmission: () => boolean;
};
const TradeBackStep = createContext<BackStepRef | undefined>(undefined);

// The form can mount after showModal. A long account name, a validation error
// or larger type can take up the remaining space even on a tall viewport.
export function observeTradeBody(body: HTMLDivElement | null) {
  const dialog = body?.closest("dialog");
  if (!body || !dialog || typeof ResizeObserver === "undefined") return;
  let frame = 0;
  const observer = new ResizeObserver(() => {
    cancelAnimationFrame(frame);
    if (!dialog.open || dialog.hasAttribute("data-scroll-whole") || body.clientHeight >= 104) return;
    frame = requestAnimationFrame(() => {
      if (!dialog.open || body.clientHeight >= 104) return;
      dialog.setAttribute("data-scroll-whole", "");
      const input = document.activeElement;
      if (input instanceof HTMLElement && body.contains(input)) input.scrollIntoView({ block:"nearest", behavior:"instant" });
    });
  });
  observer.observe(body);
  return () => { observer.disconnect(); cancelAnimationFrame(frame); };
}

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

export function TradeEditSheet({ active, title, children, onCancel, locked, origin, returnScrollY, transient, choice, backStep, ref }: {
  active: boolean; title: string; children: ReactNode; onCancel: () => void; locked: boolean; origin: HTMLElement | null; ref?: Ref<TradeEditSheetHandle>;
  returnScrollY?: number; transient?: boolean; choice?: boolean;
  backStep?: (() => void) | null;
}) {
  // A compact entry renders inside the launcher's dialog. Its review owns Back first.
  const parent = useContext(TradeBackStep);
  const child = useRef<(() => void) | null>(null);
  useBackStep(!active ? parent : undefined, locked ? () => {} : backStep ?? null);
  const panel = useRef<HTMLDialogElement>(null);
  const restoreStep = useRef(false);
  const trigger = useRef<HTMLElement | null>(null);
  const motion = useRef<Animation | null>(null);
  const finishClose = useEffectEvent(() => onCancel());
  // For ledger edits, consume the matching Back entry before unmounting.
  // Traversing to #trade-ledger after cleanup would blur the restored row.
  function cancel() {
    if (locked) return false;
    if (trigger.current?.hasAttribute("data-record-edit") && dismissViaBack()) return;
    return closeSheet();
  }
  function closeSheet() {
    const dialog = panel.current;
    if (locked) return false;
    if (!dialog?.open || dialog.inert) return;
    dialog.inert = true;
    motion.current?.cancel();
    motion.current = null;
    if (window.matchMedia(V38_MOBILE_QUERY).matches) {
      try {
        if (canAnimate(dialog)) returnSurface(dialog);
      } finally {
        // Only the detached visual may remain while React restores the source.
        dialog.close();
        onCancel();
      }
      return;
    }
    if (!canAnimate(dialog)) { onCancel(); return; }
    const animation = dialog.animate([
      {transform:"none",opacity:1},
      {transform:originFrame(dialog,trigger.current,false),opacity:0}
    ],{duration:300,easing:"cubic-bezier(.38,0,.32,1)",fill:"both"});
    motion.current = animation;
    // Cleanup cancels this animation if another account or screen replaces the sheet.
    void animation.finished.then(() => {
      if (!dialog.isConnected || !dialog.open || motion.current !== animation) return;
      motion.current = null;
      onCancel();
    }, () => {});
  }
  function backFromSheet(traversed: boolean) {
    if (locked || panel.current?.inert) return false;
    const step = child.current ?? backStep;
    if (!step) return traversed ? closeSheet() : cancel();
    step();
    return false;
  }
  const back = () => backFromSheet(false);
  const dismissViaBack = useTransientBack(active && !!transient, leaving => leaving ? closeSheet() : backFromSheet(true));
  useImperativeHandle(ref, () => ({
    cancel, back,
    leave(afterClose) {
      if (locked || !panel.current?.open || panel.current.inert) return;
      if (!dismissViaBack(afterClose)) {
        closeSheet();
        afterClose();
      }
    },
    acceptsSubmission:() => !!panel.current?.open && !panel.current.inert
  }));
  useLayoutEffect(() => {
    const dialog = panel.current;
    if (!active || !dialog) return;
    const source = origin ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    const scrollY = returnScrollY ?? window.scrollY;
    const path = location.pathname;
    trigger.current = source;
    const viewport = window.visualViewport;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    const stopMotion = () => {
      if (!motion.current) return;
      motion.current.cancel();
      motion.current = null;
      if (dialog.inert && dialog.open) finishClose();
    };
    function syncTop() {
      dialog?.style.setProperty("--visible-top", (viewport?.offsetTop ?? 0) + "px");
    }
    function syncViewport() {
      const height = viewport?.height || innerHeight;
      dialog?.style.setProperty("--visible-height", height + "px");
      syncTop();
      // A landscape keyboard can leave less room than both fixed bars.
      // In that case scroll the entire dialog, including its submit buttons.
      dialog?.toggleAttribute("data-scroll-whole", height <= 340);
    }
    function revealField() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const input = document.activeElement;
        if (!dialog?.open || dialog.inert || !(input instanceof HTMLElement) || !dialog.contains(input)
          || !input.matches("input,select,textarea")) return;
        const owner = dialog.hasAttribute("data-scroll-whole") ? dialog : input.closest<HTMLElement>("[data-trade-scroll]");
        if (!owner) return;
        const bounds = owner.getBoundingClientRect(), rect = input.getBoundingClientRect();
        const label = input.closest("label")?.getBoundingClientRect();
        const top = label && rect.bottom - label.top <= bounds.height - 24 ? label.top : rect.top;
        if (rect.bottom > bounds.bottom - 12) owner.scrollTop += rect.bottom - bounds.bottom + 12;
        else if (top < bounds.top + 12) owner.scrollTop += top - bounds.top - 12;
      });
    }
    function resize() {
      if (!dialog?.open) return;
      stopMotion();
      const atReviewStart = dialog.hasAttribute("data-scroll-whole") && dialog.scrollTop <= 1 &&
        dialog.querySelector("[data-entry-review]:focus, [data-review-heading]:focus");
      syncViewport();
      // A whole-sheet review at the top must still start at its heading
      // when the input area's scroll container becomes active again.
      if (atReviewStart && !dialog.hasAttribute("data-scroll-whole")) {
        dialog.querySelector<HTMLElement>("[data-trade-scroll]")?.scrollTo({top:0, behavior:"instant"});
      }
      revealField();
    }
    syncViewport();
    const unlock = acquireBodyScrollLock(document.body);
    const unlockRoot = acquireBodyScrollLock(document.documentElement);
    window.addEventListener("resize", resize);
    dialog.addEventListener("focusin", revealField);
    document.addEventListener("visibilitychange", stopMotion);
    reduced.addEventListener("change", stopMotion);
    viewport?.addEventListener("resize", resize);
    viewport?.addEventListener("scroll", syncTop);
    dialog.showModal();
    const heading = dialog.querySelector<HTMLElement>("[data-edit-title]");
    heading?.focus({preventScroll:true});
    // The first render after the record lookup may drop title focus. Don't
    // override an input, another sheet or a deliberate keyboard transition.
    const restoreTitle = (event: FocusEvent) => {
      if (event.relatedTarget) return;
      requestAnimationFrame(() => {
        if (dialog.open && !dialog.inert && document.activeElement === document.body) {
          heading?.focus({preventScroll:true});
        }
      });
    };
    heading?.addEventListener("blur", restoreTitle, {once:true});
    dialog.querySelector<HTMLElement>("[data-trade-scroll]")?.scrollTo({ top: 0, behavior: "instant" });
    if (canAnimate(dialog) && window.matchMedia(V38_MOBILE_QUERY).matches) {
      motion.current = dialog.animate([
        {transform:"translateY(14px)",opacity:.65},
        {transform:"none",opacity:1}
      ],{duration:180,easing:"ease-out"});
    } else if (canAnimate(dialog)) motion.current = dialog.animate([
      {transform:originFrame(dialog,source,true), opacity:.25},
      {transform:"translateY(-5px) scale(1.012)",opacity:1,offset:.76},
      {transform:"none",opacity:1}
    ],{duration:480,easing:"cubic-bezier(.2,.75,.25,1)"});
    return () => {
      cancelAnimationFrame(frame);
      heading?.removeEventListener("blur", restoreTitle);
      motion.current?.cancel(); motion.current = null;
      window.removeEventListener("resize", resize);
      dialog.removeEventListener("focusin", revealField);
      document.removeEventListener("visibilitychange", stopMotion);
      reduced.removeEventListener("change", stopMotion);
      viewport?.removeEventListener("resize", resize);
      viewport?.removeEventListener("scroll", syncTop);
      dialog.close(); dialog.inert = false; unlock(); unlockRoot();
      const restore = () => {
        if (!source?.isConnected || dialog.open || location.pathname !== path) return;
        const parent = source.closest("dialog[open]");
        if (!parent && document.querySelector("dialog[open]")) return;
        if (!parent) window.scrollTo({ top:scrollY, behavior:"instant" });
        source.focus({preventScroll:true});
      };
      // Fragment focus and scroll run after popstate's microtasks. Wait until
      // paint for that traversal, without overriding another user selection.
      if (source?.hasAttribute("data-record-edit")) {
        requestAnimationFrame(() => {
          if (document.activeElement === document.body || document.activeElement === source) restore();
        });
      } else queueMicrotask(restore);
    };
  }, [active,origin,returnScrollY]);
  if (!active) return <>{children}</>;
  return <dialog aria-label={title} data-trade-choice={choice || undefined} className={styles.editSheet} ref={panel}
    onKeyDown={event => handleDialogEscape(event, back)}
    onCancel={event => {
      if (event.target !== event.currentTarget) return;
      event.preventDefault();
      event.stopPropagation();
      const staysOpen = back() === false;
      restoreStep.current = !event.cancelable && staysOpen;
    }}
    onClose={event => {
      // System close requests can bypass a cancelable event. Don't leave the
      // document locked behind a closed dialog, or abort an in-flight save.
      const dialog = event.currentTarget;
      if (event.target !== dialog || dialog.open || !dialog.isConnected || dialog.inert) return;
      if (locked || restoreStep.current) {
        restoreStep.current = false;
        dialog.showModal();
      } else onCancel();
    }}
    onClick={event => {
      if (event.target !== event.currentTarget) return;
      const box = event.currentTarget.getBoundingClientRect();
      if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) cancel();
    }}><TradeBackStep.Provider value={child}>{children}</TradeBackStep.Provider></dialog>;
}
