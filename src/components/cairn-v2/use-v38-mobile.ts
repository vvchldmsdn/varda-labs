"use client";

import { useSyncExternalStore } from "react";

export const V38_MOBILE_QUERY = "(max-width:760px), (max-width:1024px) and (max-height:500px) and (pointer:coarse)";
function subscribe(listener: () => void) {
  const query = window.matchMedia?.(V38_MOBILE_QUERY);
  query?.addEventListener("change", listener);
  return () => query?.removeEventListener("change", listener);
}
const browserSnapshot = () => window.matchMedia?.(V38_MOBILE_QUERY).matches ?? false;
const serverSnapshot = (): boolean | undefined => undefined;

export function useV38Mobile() {
  return useSyncExternalStore(subscribe, browserSnapshot, serverSnapshot);
}
