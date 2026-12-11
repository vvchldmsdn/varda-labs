"use client";

import { useCallback, useEffect, useRef, type MouseEvent, type PointerEvent } from "react";
import { useBetaPreferences } from "./beta-provider";
import "./v38-press.css";

type Gesture = { id: number; x: number; y: number; started: number; bounds: DOMRect; trigger: HTMLElement; surface: HTMLElement };
const ownSurface = (trigger: HTMLElement) => trigger;

export function useV38Press(scale = .964, rotation = 0, surfaceFor = ownSurface) {
  const { reduceEffects } = useBetaPreferences();
  const gesture = useRef<Gesture | null>(null);
  const released = useRef<{ rect: DOMRect; surface: HTMLElement } | null>(null);
  const resetTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const ignoreClicksUntil = useRef(0);
  const restore = useCallback((immediate = false) => {
    clearTimeout(resetTimer.current);
    const current = gesture.current;
    const surface = current?.surface ?? released.current?.surface;
    gesture.current = null;
    released.current = null;
    if (surface) {
      if (immediate) surface.dataset.v38PressReset = "";
      delete surface.dataset.v38Held;
      if (immediate) {
        surface.getBoundingClientRect();
        delete surface.dataset.v38PressReset;
      }
    }
    if (current?.trigger.hasPointerCapture(current.id)) current.trigger.releasePointerCapture(current.id);
  }, []);
  useEffect(() => {
    const reset = () => restore(true);
    window.addEventListener("blur", reset);
    document.addEventListener("visibilitychange", reset);
    return () => {window.removeEventListener("blur",reset); document.removeEventListener("visibilitychange",reset); reset();};
  }, [restore, reduceEffects]);
  function cancel() {
    if (gesture.current) ignoreClicksUntil.current = performance.now() + 600;
    restore();
  }
  function onPointerDown(e: PointerEvent<HTMLElement>) {
    if (!e.isPrimary || e.button !== 0) return;
    restore(); ignoreClicksUntil.current = 0;
    const trigger = e.currentTarget, surface = surfaceFor(trigger);
    gesture.current = {id:e.pointerId,x:e.clientX,y:e.clientY,started:performance.now(),bounds:trigger.getBoundingClientRect(),trigger,surface};
    surface.dataset.v38PressSurface = "";
    surface.style.setProperty("--v38-press-scale", String(scale));
    surface.style.setProperty("--v38-press-rotation", rotation + "deg");
    surface.dataset.v38Held = reduceEffects || matchMedia("(prefers-reduced-motion: reduce)").matches ? "reduced" : "true";
    trigger.setPointerCapture(e.pointerId);
  }
  function onPointerUp(e: PointerEvent<HTMLElement>) {
    const g = gesture.current;
    if (!g || g.id !== e.pointerId) return;
    const {left,right,top,bottom} = g.bounds;
    if (e.clientX < left-4 || e.clientX > right+4 || e.clientY < top-4 || e.clientY > bottom+4) {cancel(); return;}
    released.current = {rect:g.surface.getBoundingClientRect(),surface:g.surface};
    gesture.current = null;
    resetTimer.current = setTimeout(restore,400);
    if (e.pointerType === "touch" && performance.now()-g.started >= 330) {
      g.trigger.click();
      ignoreClicksUntil.current = performance.now() + 600;
    }
  }
  return {
    releaseRect(trigger: HTMLElement) {
      const rect = released.current?.rect ?? surfaceFor(trigger).getBoundingClientRect();
      restore(true); return rect;
    },
    pressProps: {
      "data-v38-press": "",
      onPointerDown, onPointerUp,
      onPointerMove(e: PointerEvent<HTMLElement>) {
        const g = gesture.current;
        if (g?.id === e.pointerId && Math.hypot(e.clientX-g.x,e.clientY-g.y)>12) cancel();
      },
      onPointerCancel: cancel,
      onLostPointerCapture() { if (gesture.current) cancel(); },
      onContextMenu(e: MouseEvent) {e.preventDefault();},
      onClickCapture(e: MouseEvent) {
        if (e.isTrusted && performance.now()<ignoreClicksUntil.current) {e.preventDefault(); e.stopPropagation();}
      },
    },
  };
}
