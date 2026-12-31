"use client";
import {useV42} from "./v42/mobile";
import {Corner} from "./v42/tension-effects";
import { useCallback, useLayoutEffect, useRef, type ReactNode } from "react";
import styles from "./beta.module.css";
import { handleDialogEscape } from "./dialog-escape";
import tokens from "./ui/tokens.module.css";
import motionStyles from "./dialog-motion.module.css";
import drawer from "./v16-drawer.module.css";
import { Button } from "@/components/cairn-ui/forms";
import { DismissButton } from "@/components/cairn-ui/atoms";
import { Layers2 } from "lucide-react";
import { useI18n } from "@/components/i18n/locale-provider";
import { CairnMark } from "@/components/brand-logo";
import { dialogMotion, panelTransformAtRect } from "./dialog-motion";
import { useBetaPreferences } from "./beta-provider";
import type { CardKind } from "./card-definition";
import { cancelCardReturn, returnSurface } from "./card-return";
import { followDialogViewport } from "./mobile-dialog-viewport";
import { V38_MOBILE_QUERY } from "./use-v38-mobile";

export type ExpansionOrigin = { rect: DOMRect; trigger: HTMLElement };
let lockCount = 0;
let savedOverflow = "";
let savedPadding = "";
export function lockBackground() {
  if (lockCount++ === 0) {
    savedOverflow = document.body.style.overflow;
    savedPadding = document.body.style.paddingRight;
    const gutter = window.innerWidth - document.documentElement.clientWidth;
    document.body.style.overflow = "hidden";
    if (gutter) document.body.style.paddingRight = `${gutter}px`;
  }
  return () => {
    if (--lockCount === 0) {
      document.body.style.overflow = savedOverflow;
      document.body.style.paddingRight = savedPadding;
    }
  };
}

export function BetaDialog({
  children,
  label,
  origin,
  onClosed,
  popover = false,
  homeMotion = false,
  compactScope = false,
  v16 = false,
  drawerKind,
  mobilePage = !!drawerKind,
  onBack,
  onShowFlow,
}: {
  children: ReactNode;
  label: string;
  origin: ExpansionOrigin;
  onClosed: () => void;
  popover?: boolean;
  homeMotion?: boolean;
  compactScope?: boolean;
  v16?: boolean;
  drawerKind?: CardKind;
  mobilePage?: boolean;
  onBack?: () => void;
  onShowFlow?: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const scrimRef = useRef<HTMLDivElement>(null);
  const animationsRef = useRef<Animation[]>([]);
  const closingRef = useRef(false);
  const closedRef = useRef(false);
  const closeRef = useRef(onClosed);
  const previousKind = useRef(drawerKind);
  useLayoutEffect(() => {
    const before = previousKind.current;
    previousKind.current = drawerKind;
    if (before === "history" && drawerKind === "heatmap") {
      panelRef.current?.querySelector<HTMLElement>("[data-flow-back]")?.focus({ preventScroll:true });
    } else if (before === "heatmap" && drawerKind === "history") {
      panelRef.current?.querySelector<HTMLElement>("[data-show-flow]")?.focus({ preventScroll:true });
    }
  }, [drawerKind]);
  const finishCloseRef = useRef<(() => void) | null>(null);
  const { reduceEffects } = useBetaPreferences();
  const { t } = useI18n();
  const corner = useV42() && v16 && mobilePage;
  const graph = v16 && (drawerKind === "history" || drawerKind === "heatmap");
  const cancelAnimations = useCallback(() => {
    for (const animation of animationsRef.current) {
      animation.onfinish = null;
      animation.cancel();
    }
    animationsRef.current = [];
    if (panelRef.current) panelRef.current.style.willChange = "";
  }, []);
  useLayoutEffect(() => {
    closeRef.current = onClosed;
  }, [onClosed]);
  const close = useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    const panel = panelRef.current;
    const dialog = dialogRef.current;
    const scrim = scrimRef.current;
    if (!panel || !dialog || !scrim) return;
    const finish = () => {
      if (closedRef.current) return;
      closedRef.current = true;
      // Hide before cancel/unmount so no frame can reveal the full-size panel again.
      dialog.style.visibility = "hidden";
      // The layout cleanup closes the native dialog and restores focus
      // once its owner has finished any pending Back traversal.
      closeRef.current();
    };
    finishCloseRef.current = finish;
    if (matchMedia(V38_MOBILE_QUERY).matches) {
      cancelAnimations();
      if (!reduceEffects) returnSurface(panel);
      return finish();
    }
    const current = {
      transform: getComputedStyle(panel).transform,
      opacity: getComputedStyle(panel).opacity,
    };
    const currentScrimOpacity = getComputedStyle(scrim).opacity;
    cancelAnimations();
    if (reduceEffects || window.matchMedia("(prefers-reduced-motion: reduce)").matches)
      return finish();
    const target = panel.getBoundingClientRect();
    const rect = origin.trigger.isConnected
      ? (origin.trigger.closest("[data-beta-card]")?.getBoundingClientRect() ?? origin.rect)
      : origin.rect;
    const timing = graph ? dialogMotion.graphClose : v16 ? dialogMotion.drawerClose
      : homeMotion && CSS.supports("animation-timing-function", dialogMotion.homeClose.easing) ? dialogMotion.homeClose
      : popover ? dialogMotion.popoverClose : dialogMotion.close;
    panel.style.willChange = v16 && !graph ? "transform" : "transform, opacity";
    const panelAnimation = panel.animate(
      [current, { transform: graph ? "translateY(14px) scale(.985)" : v16 ? "translateX(calc(100% + 16px))" : homeMotion ? `translateY(${popover ? -6 : 10}px) scale(.98)` : panelTransformAtRect(target, rect), opacity: v16 && !graph ? 1 : 0 }],
      { ...timing, fill: "forwards" },
    );
    const scrimAnimation = scrim.animate([{ opacity: currentScrimOpacity }, { opacity: 0 }], {
      ...timing,
      fill: "forwards",
    });
    animationsRef.current = [panelAnimation, scrimAnimation];
    panelAnimation.onfinish = finish;
  }, [cancelAnimations, graph, homeMotion, origin, popover, reduceEffects, v16]);

  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    const panel = panelRef.current!;
    const scrim = scrimRef.current!;
    closingRef.current = false;
    closedRef.current = false;
    if (homeMotion) panel.style.transformOrigin = popover ? "center top" : "center";
    const atOpen = location.href;
    const historyTrigger = origin.trigger.closest('[data-beta-card="history"]') && origin.trigger.matches("[data-expand]");
    const sourceCardId = origin.trigger.closest<HTMLElement>("[data-beta-card][id]")?.id;
    const sourceControl = origin.trigger.matches('button[type="submit"]') ? 'button[type="submit"]:enabled' : origin.trigger.matches("[data-expand]") ? "[data-expand]" : null;
    const unlock = lockBackground();
    cancelCardReturn();
    const stopFollowing = followDialogViewport(dialog);
    dialog.style.visibility = "hidden";
    dialog.showModal();
    const measure = () => {
      if (v16) return; // The drawer follows the dynamic viewport and its content width in CSS.
      const mobile = window.innerWidth < 700;
      const width = popover
        ? Math.min(compactScope ? 256 : 362, window.innerWidth - 24)
        : Math.min(label === "히스토리" ? 1248 : 1200, window.innerWidth - (mobile ? 24 : 192));
      const scopeContent = compactScope ? panel.querySelector<HTMLElement>("[data-scope-content]") : null;
      if (scopeContent) panel.style.setProperty("--cairn-v2-content-width", `${width}px`);
      const height = popover
        ? Math.min(scopeContent ? scopeContent.offsetHeight + 2 : 415, 415, window.innerHeight - 24)
        : Math.min(744, window.innerHeight - (mobile ? 24 : 100));
      const left = popover
        ? Math.max(12, Math.min(origin.rect.left, window.innerWidth - width - 12))
        : (window.innerWidth - width + (mobile || homeMotion ? 0 : 80)) / 2;
      const top = popover
        ? Math.max(12, Math.min(origin.rect.bottom + 10, window.innerHeight - height - 12))
        : (window.innerHeight - height) / 2;
      Object.assign(panel.style, {
        left: `${left}px`,
        top: `${top}px`,
        width: `${width}px`,
        height: `${height}px`,
      });
      panel.style.setProperty("--cairn-v2-content-width", `${width}px`);
      panel.style.setProperty("--cairn-v2-content-height", `${height}px`);
    };
    measure();
    const content = compactScope ? panel.querySelector("[data-scope-content]") : null;
    const observer = content ? new ResizeObserver(measure) : null;
    if (content) observer?.observe(content);
    const target = panel.getBoundingClientRect();
    if (!reduceEffects && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const mobile = matchMedia(V38_MOBILE_QUERY).matches;
      const timing = mobile ? {duration:200, easing:"cubic-bezier(.22,.8,.25,1)"} : graph ? dialogMotion.graphOpen : v16 ? dialogMotion.drawerOpen
        : homeMotion && CSS.supports("animation-timing-function", dialogMotion.homeOpen.easing) ? dialogMotion.homeOpen
        : popover ? dialogMotion.popoverOpen : dialogMotion.open;
      panel.style.willChange = v16 && !graph ? "transform" : "transform, opacity";
      const panelAnimation = panel.animate(
        [
          mobile ? {transform:"translateY(22px)", opacity:.35} : { transform: graph ? "translateY(22px) scale(.975)" : v16 ? "translateX(calc(100% + 16px))" : homeMotion ? `translateY(${popover ? -6 : 18}px) scale(${popover ? .98 : .97})` : panelTransformAtRect(target, origin.rect), opacity: graph ? .72 : v16 ? 1 : homeMotion ? 0 : 0.3 },
          { transform: "none", opacity: 1 },
        ],
        timing,
      );
      const scrimAnimation = scrim.animate([{ opacity: 0 }, { opacity: 1 }], v16 ? { duration: 280, easing: "cubic-bezier(.2,0,.38,.9)" } : timing);
      animationsRef.current = [panelAnimation, scrimAnimation];
      panelAnimation.onfinish = () => {
        panel.style.willChange = "";
      };
    }
    dialog.style.visibility = "";
    const firstFocus = v16 ? panel.querySelector<HTMLElement>("[data-v16-initial-focus]") : null;
    (firstFocus ?? panel.querySelector<HTMLElement>("[data-dialog-close]"))?.focus({ preventScroll: true });
    const resize = () => {
      cancelAnimations();
      if (closingRef.current) finishCloseRef.current?.();
      else measure();
    };
    window.addEventListener("resize", resize);
    return () => {
      // React can clean up during navigation as well as after the closing animation.
      dialog.style.visibility = "hidden";
      cancelAnimations();
      window.removeEventListener("resize", resize);
      observer?.disconnect();
      stopFollowing();
      dialog.close();
      unlock();
      const restoreFocus = () => {
        const card = sourceCardId ? document.getElementById(sourceCardId) : null;
        const target = origin.trigger.isConnected && origin.trigger.getClientRects().length ? origin.trigger :
          historyTrigger ? Array.from(document.querySelectorAll<HTMLElement>('[data-beta-card="history"] [data-expand]')).find(button=>button.getClientRects().length && !button.closest("[inert]")) :
          card && sourceControl ? card.querySelector<HTMLElement>(sourceControl) : null;
        (target ?? (v16 ? document.querySelector<HTMLElement>("[data-home-focus-anchor]") : null))?.focus({preventScroll:true});
      };
      restoreFocus();
      // Initial fragment navigation can focus the card itself after the dialog closes.
      if (closedRef.current && sourceCardId) requestAnimationFrame(() => {
        const active = document.activeElement;
        if (location.href === atOpen && !document.querySelector("dialog[open]") &&
            (active === document.body || active?.id === sourceCardId)) restoreFocus();
      });
    };
    // Mount once per dialog. Scope and selection can change without restarting motion.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useLayoutEffect(() => {
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    const apply = () => {
      if (!reduceEffects && !preference.matches) return;
      if (closingRef.current) finishCloseRef.current?.();
      cancelAnimations();
    };
    apply();
    preference.addEventListener("change", apply);
    return () => preference.removeEventListener("change", apply);
  }, [cancelAnimations, reduceEffects]);

  return (
    <dialog
      ref={dialogRef}
      className={`${styles.dialog} ${styles.scope} ${tokens.scope} ${motionStyles.motionDialog} ${v16 ? drawer.root : ""}`}
      data-compact-scope={compactScope || undefined}
      data-home-motion={v16 ? "drawer" : homeMotion ? popover ? "popover" : "modal" : undefined}
      data-drawer-kind={v16 ? drawerKind : undefined}
      data-mobile-surface={mobilePage ? "page" : "sheet"}
      data-graph-panel={graph || undefined}
      data-reduced={reduceEffects}
      aria-label={label}
      onCancel={(event) => {
        // React propagates a nested dialog's cancel to its parent.
        if (event.target !== event.currentTarget) return;
        event.stopPropagation();
        event.preventDefault();
        (onBack ?? close)();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
      onKeyDown={(event) => {
        if ((event.target as Element).closest("dialog") !== event.currentTarget) return;
        handleDialogEscape(event, onBack ?? close);
        if (event.key !== "Tab") return;
        const items = Array.from(
          event.currentTarget.querySelectorAll<HTMLElement>(
            "a[href],button,input,select,textarea,summary,[tabindex]",
          ),
        ).filter(
          (item) =>
            !item.matches(':disabled,[hidden],[tabindex="-1"]') &&
            !item.closest("[inert]") &&
            item.getClientRects().length > 0,
        );
        const first = items[0];
        const last = items.at(-1);
        if (!first || !last) return;
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }}
    >
      <div ref={scrimRef} className={`${motionStyles.scrim} ${v16 ? drawer.scrim : ""}`} aria-hidden="true" />
      <div
        ref={panelRef} onClick={e=>{if(corner && e.target===e.currentTarget)close()}}
        data-cairn-window={v16 && mobilePage ? "" : undefined}
        className={`${popover ? styles.glassPanel : styles.paperPanel} ${motionStyles.panel}`}
        data-beta-panel
      >
        {corner && <Corner label={t(label+" 닫기","Close "+label)} action={close}/>}
        <div data-history-sheet={onShowFlow ? "" : undefined} className={`${styles.panelClip} ${v16 ? drawer.clip : ""}`}>
          {v16 && <header className={drawer.header}>
            {onBack ? <DismissButton back data-flow-back="" label={t("이전 화면","Back")} onClick={onBack}/>
              : drawerKind === "structure" ? <CairnMark width={24} height={24} data-structure-panel-stones />
              : <Layers2 size={17} aria-hidden />}
            {onShowFlow ? <div className={drawer.historyTitle}><h2>{t("자산의 흐름", "Value history")}</h2></div> : <h2>{label}</h2>}
          </header>}
          {!corner && <DismissButton className={styles.close} data-dialog-close label={t(label + " 닫기","Close " + label)}
            mobileBackClass={v16 && mobilePage && !onBack ? drawer.mobileBack : undefined} onClick={onBack ?? close}/>}
          <div data-beta-panel-scroll className={`${styles.panelScroll} ${v16 ? drawer.scroll : ""}`}>{children}</div>
          {onShowFlow && <footer className={drawer.historyActions}><Button variant="bare" type="button" data-show-flow="" onClick={onShowFlow}>{t("종목 흐름 보기", "View holding movements")}</Button></footer>}
        </div>
      </div>
    </dialog>
  );
}
