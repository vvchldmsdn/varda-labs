"use client";

import { useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/cairn-ui";
import { useI18n } from "@/components/i18n/locale-provider";
import { useBetaPreferences } from "./beta-provider";
import styles from "./research-sheet.module.css";

export function ResearchSheet({ title, trigger, onClosed, children, completed }: {
  title: string; completed?: string | null; trigger: HTMLElement; onClosed: () => void; children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const requestClose = useRef<() => void>(() => {});
  const finish = useRef(onClosed);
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
  const titleId = useId();
  useLayoutEffect(() => { finish.current = onClosed; }, [onClosed]);
  useLayoutEffect(() => {
    const sheet = dialog.current!;
    const surface = trigger.closest<HTMLElement>("[data-research-dock]") ?? trigger;
    // A scoped class hides only the launch surface while the sheet is expanded.
    const root = document.documentElement;
    const { overflow, scrollbarGutter } = root.style;
    const preference = matchMedia("(prefers-reduced-motion: reduce)");
    let animation: Animation | undefined;
    let closing = false;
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
    surface.classList.add(styles.sourceHidden);
    if (!reduceEffects && !preference.matches) {
      sheet.dataset.phase = "enter";
      animation = sheet.animate([
        { transform:fit(), opacity:.7 },
        { transform:"translate(0,-3px) scale(1.008,1.012)", opacity:1, offset:.8 },
        { transform:"none", opacity:1 },
      ], { duration:560, easing:"cubic-bezier(.2,.78,.23,1)" });
      animation.onfinish = () => { delete sheet.dataset.phase; };
    }
    requestClose.current = () => {
      if (closing) return;
      closing = true;
      const transform = getComputedStyle(sheet).transform, opacity = getComputedStyle(sheet).opacity;
      animation?.cancel();
      sheet.dataset.phase = "return";
      unlock();
      surface.classList.remove(styles.sourceHidden);
      if (reduceEffects || preference.matches || !surface.isConnected) { finish.current(); return; }
      animation = sheet.animate([{ transform, opacity }, { transform:fit(), opacity:0 }],
        { duration:360, easing:"cubic-bezier(.4,0,.22,1)", fill:"forwards" });
      animation.onfinish = () => finish.current();
    };
    const reduce = () => {
      if (!preference.matches) return;
      animation?.cancel();
      delete sheet.dataset.phase;
      if (closing) finish.current();
    };
    preference.addEventListener("change", reduce);
    return () => {
      preference.removeEventListener("change", reduce);
      animation?.cancel();
      sheet.close();
      unlock();
      surface.classList.remove(styles.sourceHidden);
      if (trigger.isConnected) trigger.focus({ preventScroll:true });
    };
  }, [trigger, reduceEffects]);

  return <dialog ref={dialog} aria-labelledby={titleId} className={styles.sheet}
    onSubmitCapture={() => { submitted.current = { receipt: completed }; }}
    onChangeCapture={() => { submitted.current = null; }}
    onCancel={event => {
      if (event.target !== event.currentTarget) return;
      event.preventDefault();
      requestClose.current();
    }}
    onClick={event => {
      if (event.target !== event.currentTarget) return;
      const box = event.currentTarget.getBoundingClientRect();
      if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) requestClose.current();
    }}>
    <header><div><small>{t("투자 랩", "Investment lab")}</small><h2 id={titleId}>{title}</h2></div>
      <Button variant="bare" type="button" ref={closeButton} onClick={() => requestClose.current()} aria-label={t(title + " 닫기", "Close " + title)}><X size={19} strokeWidth={1.4}/></Button>
    </header>
    <div className={styles.body}>{children}</div>
  </dialog>;
}
