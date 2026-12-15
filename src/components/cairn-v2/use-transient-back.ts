"use client";

import { useImperativeHandle, useLayoutEffect, useRef, type RefObject } from "react";

type BackStep = (() => void) | null;
export type BackStepRef = RefObject<BackStep>;

// A child can own the next Back without replacing the parent dialog or its scroll position.
export function useBackStep(ref: BackStepRef | undefined, step: BackStep) {
  useImperativeHandle<BackStep, BackStep>(ref, () => step, [step]);
}

type Close = (leaving?:boolean) => void | boolean;
type Layer = {
  token: string;
  base: string;
  fragment?: string;
  url: string;
  close: Close | null;
  paired: boolean;
  dismissal?: { afterLocal?: () => void };
};
let top: Layer | undefined;
const waiting = new Set<() => void>();

// A deep link belongs to the open dialog. Reload should reopen it, while
// Back should restore the exact same query without the consumed fragment.
function returnUrl(layer: Layer) {
  return layer.fragment && layer.url === layer.base + layer.fragment ? layer.base : layer.url;
}

function withoutDraft(href: string) {
  const url = new URL(href);
  if (url.pathname === "/beta/investment-lab") url.searchParams.delete("_labDraft");
  if (url.pathname === "/beta/simulation") url.searchParams.delete("_simDraft");
  return url.href;
}

function wake() {
  queueMicrotask(() => {
    if (!top) for (const register of waiting) register();
  });
}

// Replace the disposable entry on navigation instead of leaving a duplicate
// of the previous screen behind the newly requested result.
export function ownsTransientEntry() {
  return !!top && top.paired && history.state?.cairnLayer===top.token && location.href===top.url;
}

// A real route, owner change or history restoration must still go through the
// provider's read check. Only consume an in-document traversal we paired here.
export function closeTransientEntry(event: PopStateEvent, pending: boolean) {
  const layer = top;
  if (!layer || !event?.isTrusted) return false;
  top = undefined;
  const dismissal = layer.dismissal;
  layer.dismissal = undefined;
  if (event.state?.cairnReturn !== layer.token || location.href !== layer.base) {
    // A different destination won. Close the departing menu without
    // applying its selection or suppressing the provider's access check.
    if (dismissal) {
      layer.close?.(true);
      wake();
    }
    return false;
  }
  const local = !pending && layer.paired && document.visibilityState === "visible" &&
    withoutDraft(layer.base) === withoutDraft(returnUrl(layer));
  if (local) {
    const base = {...history.state};
    delete base.cairnReturn;
    const destination = returnUrl(layer);
    history.replaceState(base, "", destination);
    event.stopImmediatePropagation();
    // A synchronous router render can already have observed the return URL.
    // Resync the draft subscribers with the address restored above.
    if (destination !== layer.base) window.dispatchEvent(new Event("cairn:ui-draft"));
  }
  if (layer.close?.(!local || !!dismissal?.afterLocal) === false && local) {
    // A child view was dismissed or a pending trade retained its draft.
    try {
      layer.base = location.href;
      history.replaceState({...history.state, cairnReturn:layer.token}, "", layer.base);
      history.pushState({...history.state, cairnReturn:null, cairnLayer:layer.token}, "", layer.base);
      top = layer;
    } catch { /* Native close controls remain available. */ }
  } else if (local && layer.close) {
    // Never replay a scope switch across a pending session check or a
    // different route. The destination still performs its normal owned read.
    dismissal?.afterLocal?.();
  }
  wake();
  return local;
}

export function useTransientBack(active: boolean, onBack: Close, dialogFragment?: string) {
  const callback = useRef(onBack);
  const entry = useRef<Layer | undefined>(undefined);
  useLayoutEffect(() => {
    callback.current = onBack;
    const current = entry.current;
    // Next can synchronously commit a render on popstate before the provider
    // handles it. The paired destination must not overwrite the departure URL.
    if (current && top === current && history.state?.cairnReturn !== current.token) {
      current.url = location.href;
      if (history.state?.cairnLayer !== current.token) current.paired = false;
    }
  });
  useLayoutEffect(() => {
    if (!active) return;
    let live = true;
    function update() {
      if (entry.current && top === entry.current) entry.current.url = location.href;
    }
    function register() {
      if (!live || entry.current) return;
      if (top) {
        if (!top.close) waiting.add(register);
        return;
      }
      waiting.delete(register);
      try {
        const token = crypto.randomUUID();
        const url = location.href;
        const fragment = dialogFragment && location.hash === dialogFragment ? dialogFragment : undefined;
        const base = fragment ? url.slice(0, -fragment.length) : url;
        history.replaceState({ ...history.state, cairnReturn:token }, "", base);
        history.pushState({ ...history.state, cairnReturn:null, cairnLayer:token }, "", url);
        top = entry.current = {token, base, fragment, url, close:leaving => callback.current(leaving), paired:true};
        window.addEventListener("cairn:ui-draft", update);
      } catch { /* Browser history can be unavailable. */ }
    }
    // A native hash change starts with null state. Let the router attach its
    // history state before pairing, so Back does not force a document reload.
    let frame: number | undefined;
    const hasRoute = () => history.state && Object.keys(history.state).length > 0;
    if (hasRoute()) queueMicrotask(register);
    else frame = requestAnimationFrame(() => {
      if (hasRoute()) register();
    });
    return () => {
      live = false;
      if (frame !== undefined) cancelAnimationFrame(frame);
      waiting.delete(register);
      window.removeEventListener("cairn:ui-draft", update);
      const layer=entry.current;
      entry.current=undefined;
      if (!layer || layer !== top) return;
      layer.close = null;
      if (layer.dismissal) {
        // A Back is already in flight. Drop its action on unmount.
        layer.dismissal.afterLocal = undefined;
        return;
      }
      if (layer.paired && history.state?.cairnLayer === layer.token && location.href === layer.url &&
          withoutDraft(layer.base) === withoutDraft(returnUrl(layer))) {
        history.back();
      } else {
        // A submit or another screen already owns the current entry.
        top = undefined;
        wake();
      }
    };
  }, [active, dialogFragment]);

  // Keep the dialog modal until popstate. Returning focus first would let
  // the queued history.back() cancel an immediate follow-up navigation.
  return function dismissViaBack(afterLocal?: () => void) {
    const layer = entry.current;
    if (!layer) return false;
    if (layer.dismissal) return true;
    if (layer !== top || !ownsTransientEntry() ||
        withoutDraft(layer.base) !== withoutDraft(returnUrl(layer))) {
      if (!afterLocal) return false;
      // The originating menu no longer owns the current address.
      callback.current(true);
      return true;
    }
    try {
      layer.dismissal = { afterLocal };
      history.back();
      return true;
    } catch {
      layer.dismissal = undefined;
      layer.paired = false;
      return false;
    }
  };
}
