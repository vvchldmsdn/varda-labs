"use client";

import { useSyncExternalStore, useLayoutEffect } from "react";

function booleanPreference(key: string, enabled: string, disabled: string, media?: string) {
  let fallback: boolean | null = null;
  const changed = key + "-change";
  function read() {
    if (fallback !== null) return fallback;
    let stored: string | null = null;
    try { stored = window.localStorage.getItem(key); } catch { /* Storage can be disabled. */ }
    if (stored === enabled || stored === disabled) return stored === enabled;
    return !!media && (window.matchMedia?.(media).matches ?? false);
  }
  function subscribe(notify: () => void) {
    const onStorage = (event: StorageEvent) => {
      if (event.key === key || event.key === null) notify();
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener(changed, notify);
    const query = media ? window.matchMedia?.(media) : null;
    query?.addEventListener("change", notify);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(changed, notify);
      query?.removeEventListener("change", notify);
    };
  }
  function set(value: boolean) {
    try { window.localStorage.setItem(key, value ? enabled : disabled); fallback = null; }
    catch { fallback = value; }
    window.dispatchEvent(new Event(changed));
  }
  return { read, subscribe, set };
}

const theme = booleanPreference("cairn-theme", "dark", "light", "(prefers-color-scheme: dark)");
const motion = booleanPreference("cairn-reduce-effects", "reduced", "standard");
const serverDefault = () => false;

export function useReducedEffects() {
  const reduced = useSyncExternalStore(motion.subscribe, motion.read, serverDefault);
  return [reduced, motion.set] as const;
}

// Keep browser chrome in sync even when switching routes entirely on the client.
export function useBetaChrome() {
  useLayoutEffect(() => {
    const marker = document.getElementById("cairn-theme-init");
    const meta = document.querySelector<HTMLMetaElement>("#cairn-theme-color") ?? document.createElement("meta");
    meta.name = "theme-color";
    meta.id = "cairn-theme-color";
    const sync = () => {
      const dark = theme.read();
      if (marker) marker.dataset.dark = String(dark);
      meta.content = dark ? "#191f28" : "#e9f1f9";
    };
    sync();
    if (!meta.isConnected) document.head.appendChild(meta);
    const unsubscribe = theme.subscribe(sync);
    return () => { unsubscribe(); meta.remove(); };
  }, []);
}

export function useHomeTheme() {
  const dark = useSyncExternalStore(theme.subscribe, theme.read, serverDefault);
  return {
    dark,
    toggle: () => theme.set(!theme.read()),
  };
}
