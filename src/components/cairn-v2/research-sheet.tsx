"use client";

import { useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { cancelCardReturn, returnSurface } from "./card-return";
import { followDialogViewport } from "./mobile-dialog-viewport";
import { V38_MOBILE_QUERY } from "./use-v38-mobile";
import { DismissButton } from "@/components/cairn-ui";
import { useI18n } from "@/components/i18n/locale-provider";
import { useBetaPreferences } from "./beta-provider";
import { useTransientBack } from "./use-transient-back";
import styles from "./research-sheet.module.css";

import {useV42} from "./v42/mobile";
export function ResearchSheet({ localPreview = false, title, trigger, focusLauncher, onClosed, children, completed, cancel, surface:kind="page" }: {
  localPreview?: boolean;
  focusLauncher?: () => void;
  surface?: "choice" | "conditions" | "page";
  cancel?: () => void; title: string; completed?: string | null; trigger: HTMLElement; onClosed: () => void; children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const requestClose = useRef<(discard?: boolean) => void>(() => {});
  useTransientBack(true, () => requestClose.current(true));
  const finish = useRef(onClosed);
  const discard = useRef(cancel);
  // A background refresh on focus also has a new receipt. Only dismiss a submitted sheet.
  const submitted = useRef<{ receipt: string | null | undefined } | null>(null);
  useLayoutEffect(() => {
    if (completed === null) submitted.current = null;
    if (!submitted.current || !completed || completed === submitted.current.receipt) return;
    submitted.current = null;
    requestClose.current();
  }, [completed]);
  const { reduceEffects } = useBetaPreferences();
  const { t } = useI18n();
  const tension=useV42();
  const titleId = useId();
  useLayoutEffect(() => { finish.current = onClosed; discard.current = cancel; }, [onClosed,cancel]);
  useLayoutEffect(() => {
    const sheet = dialog.current!;
    cancelCardReturn();
    const stopFollowing = followDialogViewport(sheet);
    const mobile = matchMedia(V38_MOBILE_QUERY);
    const surface = trigger.closest<HTMLElement>("[data-research-dock]") ?? trigger;
    // A scoped class hides only the launch surface while the sheet is expanded.
    const root = document.documentElement;
    const { overflow, scrollbarGutter } = root.style;
    const preference = matchMedia("(prefers-reduced-motion: reduce)");
    let animation: Animation | undefined;
    const x = window.scrollX, y = window.scrollY;
    const dock = surface !== trigger;
    let closing = false, done = false;
    function complete() {
      if (done) return;
      done=true;
      finish.current();
    }
    const resetAnimation = () => {
      animation?.cancel();
      animation=undefined;
      delete sheet.dataset.phase;
      if (closing) complete();
    };
    const unlock = () => { root.style.overflow = overflow; root.style.scrollbarGutter = scrollbarGutter; };
    const fit = () => {
      const source = surface.getBoundingClientRect(), target = sheet.getBoundingClientRect();
      if (!target.width || !target.height || !source.width || !source.height) return "none";
      const x = source.left + source.width / 2 - target.left - target.width / 2;
      const y = source.top + source.height / 2 - target.top - target.height / 2;
      return `translate(${x}px,${y}px) scale(${source.width / target.width},${source.height / target.height})`;
    };
    root.style.scrollbarGutter = "stable";
    root.style.overflow = "hidden";
    sheet.showModal();
    closeButton.current?.focus({ preventScroll:true });
    if (dock) sheet.dataset.dock="true";
    surface.classList.add(styles.sourceHidden);
    if (!reduceEffects && !preference.matches) {
      sheet.dataset.phase = "enter";
      animation = mobile.matches ? sheet.animate([{transform:"translateY(22px)",opacity:.35},{transform:"none",opacity:1}],
        {duration:200,easing:"cubic-bezier(.22,.8,.25,1)"}) : sheet.animate([
        { transform:fit(), opacity:.7 },
        { transform:"translate(0,-3px) scale(1.008,1.012)", opacity:1, offset:.8 },
        { transform:"none", opacity:1 },
      ], { duration:dock ? 480 : 560, easing:"cubic-bezier(.22,.8,.25,1)" });
      animation.onfinish = () => { delete sheet.dataset.phase; };
    }
    requestClose.current = (discardDraft) => {
      if (closing || done) return;
      closing = true;
      sheet.dispatchEvent(new Event("researchclosing"));
      if(discardDraft && !submitted.current) discard.current?.();
      if (mobile.matches) {
        animation?.cancel();
        if (!reduceEffects) returnSurface(sheet);
        complete();
        return;
      }
      const transform = getComputedStyle(sheet).transform, opacity = getComputedStyle(sheet).opacity;
      animation?.cancel();
      sheet.dataset.phase = "return";
      if (reduceEffects || preference.matches || !surface.isConnected || document.hidden) { complete(); return; }
      animation = sheet.animate([{ transform, opacity }, { transform:fit(), opacity:0 }],
        { duration:dock ? 320 : 360, easing:"cubic-bezier(.4,0,.22,1)", fill:"forwards" });
      animation.onfinish = complete;
    };
    const dismiss = () => requestClose.current();
    sheet.addEventListener("researchdismiss",dismiss);
    const hide = () => { if(document.hidden) resetAnimation(); };
    const nativeClose = () => { if(!sheet.open) complete(); };
    const controller = new AbortController();
    const opts={signal:controller.signal};
    preference.addEventListener("change", resetAnimation,opts);
    document.addEventListener("visibilitychange",hide,opts);
    window.addEventListener("resize",resetAnimation,opts);
    window.addEventListener("pagehide",complete,opts);
    sheet.addEventListener("close",nativeClose,opts);
    return () => {
      const path = location.pathname;
      if (localPreview && focusLauncher) requestAnimationFrame(() => {
        if (location.pathname === path && document.activeElement === document.body && !document.querySelector("dialog[open]")) focusLauncher();
      });
      sheet.removeEventListener("researchdismiss",dismiss);
      controller.abort();
      stopFollowing();
      done=true;
      animation?.cancel();
      sheet.close();
      unlock();
      surface.classList.remove(styles.sourceHidden);
      if (trigger.isConnected) {
        trigger.focus({ preventScroll:true });
        if(window.scrollX!==x || window.scrollY!==y) window.scrollTo({left:x,top:y,behavior:"instant"});
      } else {
        // The toolbar moved to a different portal. Reveal its new button in the resized layout.
        focusLauncher?.();
      }
    };
  }, [trigger, focusLauncher, reduceEffects, localPreview]);

  return <dialog ref={dialog} aria-labelledby={titleId} className={styles.sheet} data-mobile-surface={kind}
    onClickCapture={event => {
      if (event.currentTarget.dataset.phase === "return") { event.preventDefault();event.stopPropagation(); }
    }}
    onSubmitCapture={event => {
      if (event.currentTarget.dataset.phase === "return" || submitted.current) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (!localPreview) submitted.current = { receipt: completed };
    }}
    onChangeCapture={() => { submitted.current = null; }}
    onCancel={event => {
      if (event.target !== event.currentTarget) return;
      event.preventDefault();
      requestClose.current(true);
    }}
    onClick={event => {
      if (event.target instanceof Element && event.target.closest("[data-close-research]")) requestClose.current();
      if (event.target !== event.currentTarget) return;
      const box = event.currentTarget.getBoundingClientRect();
      if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) requestClose.current(true);
    }}>
    <header><div><small>{t("투자 랩", "Investment lab")}</small><h2 id={titleId}>{title}</h2></div>
      <DismissButton ref={closeButton} onClick={() => requestClose.current(true)} label={t(title + " 닫기", "Close " + title)}
        mobileBackClass={!tension && kind === "page" ? styles.back : undefined}/>
    </header>
    <div className={styles.body}>{children}</div>
  </dialog>;
}
