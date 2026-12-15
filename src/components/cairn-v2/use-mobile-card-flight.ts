"use client";

import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";
import { lockBackground, type ExpansionOrigin } from "./beta-dialog";
import { cancelCardReturn, returnSurface } from "./card-return";
import { useReducedEffects } from "./use-home-theme";

type Options = {
  dialog: RefObject<HTMLDialogElement | null>;
  origin: ExpansionOrigin;
  ready?: boolean;
  onClosed: () => void;
};

// The page itself is interactive from the first frame. Only the decorative
// return uses a detached, inert copy after native modal ownership is released.
export function useMobileCardFlight({dialog, origin, ready = true, onClosed}: Options) {
  const [reduced] = useReducedEffects();
  const controller = useRef<{close: () => void; settle: () => void} | null>(null);
  const latest = useRef(onClosed);
  useLayoutEffect(() => { latest.current = onClosed; }, [onClosed]);

  useLayoutEffect(() => {
    const host = dialog.current;
    if (!host || !ready) return;
    const {trigger} = origin;
    const preference = matchMedia("(prefers-reduced-motion:reduce)");
    const canMove = () => !preference.matches && !document.hidden &&
      !host.closest("[data-reduced=true]") && document.documentElement.dataset.motion !== "reduced";
    cancelCardReturn();
    const unlock = lockBackground();
    host.showModal();
    const surface = host.querySelector<HTMLElement>("[data-flight-card]");
    host.querySelector<HTMLElement>("[data-dialog-close]")?.focus({preventScroll:true});
    const enter = canMove() && surface?.animate?.(
      [{transform:"translateY(18px)"}, {transform:"none"}],
      {duration:240, easing:"cubic-bezier(.22,.8,.25,1)"},
    );
    const settle = () => { if (enter) enter.cancel(); };
    let released = false;
    function release() {
      if (released) return;
      released = true;
      settle();
      host!.close();
      unlock();
      if (trigger.isConnected && trigger.getClientRects().length) trigger.focus({preventScroll:true});
    }
    function close() {
      if (released) return;
      settle();
      try {
        // A full page can contain hundreds of hidden heatmap cells or a private draft.
        if (surface && trigger.isConnected && canMove()) returnSurface(surface);
      } finally {
        release();
        latest.current();
      }
    }
    controller.current = {close, settle};
    window.addEventListener("resize", settle);
    window.visualViewport?.addEventListener("resize", settle);
    preference.addEventListener("change", settle);
    document.addEventListener("visibilitychange", settle);
    return () => {
      controller.current = null;
      window.removeEventListener("resize", settle);
      window.visualViewport?.removeEventListener("resize", settle);
      preference.removeEventListener("change", settle);
      document.removeEventListener("visibilitychange", settle);
      release();
    };
  }, [dialog, origin, ready]);
  useLayoutEffect(() => { if (reduced) controller.current?.settle(); }, [reduced]);
  return useCallback(() => controller.current?.close(), []);
}
