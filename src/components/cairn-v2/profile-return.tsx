"use client";

import { usePathname, useRouter } from "next/navigation";
import { useLayoutEffect, type ReactNode } from "react";
import { BetaNavigationLink } from "./beta-navigation-link";
import { ownsTransientEntry } from "./use-transient-back";

// A settings popover replaces its temporary history entry with the profile.
// Keep only a same-tab navigation hint, never a caller-supplied return URL.
type Destination = "profile" | "welcome" | "editor";
let pending: Destination | undefined;
let editorPath: string | undefined;

export function markProfileEntry() {
  pending = ownsTransientEntry() ? "profile" : undefined;
}

export function markWelcomeEntry() {
  pending = "welcome";
}

export function markSettingsEditor(href: string) {
  const path = new URL(href,location.href).pathname;
  if (!path.startsWith("/beta/portfolio/")) return;
  pending = "editor";
  editorPath = path;
}

function previousBetaScreen(page: Destination) {
  const navigation = (window as Window & { navigation?: {
    currentEntry: { index: number } | null;
    entries(): { url: string | null }[];
  } }).navigation;
  if (!navigation?.currentEntry) return history.state?.cairnSettingsFrom === page;
  const previous = navigation.entries()[navigation.currentEntry.index - 1]?.url;
  if (!previous) return false;
  const url = new URL(previous);
  if (page === "editor") return url.origin === location.origin &&
    (url.pathname === "/beta/profile" || url.pathname === "/beta/welcome");
  return url.origin === location.origin && (page === "welcome"
    ? url.pathname === "/beta/profile"
    : /^\/beta(?:\/|$)/.test(url.pathname) && !["/beta/profile", "/beta/welcome"].includes(url.pathname));
}

export function useSettingsBack(page: Destination) {
  const router = useRouter();
  const path = usePathname();
  useLayoutEffect(() => {
    if (pending !== page || (page === "editor" && path !== editorPath)) return;
    pending = undefined;
    try { history.replaceState({...history.state, cairnSettingsFrom:page}, "", location.href); }
    catch { /* The explicit fallback is still available. */ }
  }, [page,path]);
  return (event: { preventDefault(): void }) => {
    if (!previousBetaScreen(page)) return;
    event.preventDefault();
    router.back();
  };
}

export function ProfileReturn({page, fallback, label, children}: {
  page: "profile" | "welcome"; fallback: string; label: string; children: ReactNode;
}) {
  const back = useSettingsBack(page);
  return <BetaNavigationLink prefetch={false} href={fallback} replace aria-label={label}
    onNavigate={back}>{children}</BetaNavigationLink>;
}
