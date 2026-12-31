"use client";

import Link from "next/link";
import { useSyncExternalStore } from "react";
import { useI18n } from "@/components/i18n/locale-provider";
import { betaHref, betaReadHref, type BetaContext } from "@/lib/cairn-v2/navigation";
import { remainingWorkspaceHref } from "@/lib/cairn-v2/remaining-workspace-contract";
import type { TradeRecordHint } from "@/lib/trade-record-intent";
import { useBetaReadFreshness } from "./beta-provider";
import styles from "./journal.module.css";

const performanceFragment = "#journal-performance";

function subscribe(notify: () => void) {
  window.addEventListener("hashchange", notify);
  window.addEventListener("popstate", notify);
  return () => {
    window.removeEventListener("hashchange", notify);
    window.removeEventListener("popstate", notify);
  };
}

export function JournalTabs({ active, context, selection }: {
  active: "ledger" | "history" | "plans";
  context: BetaContext;
  selection?: TradeRecordHint;
}) {
  const { t } = useI18n();
  const epoch = useBetaReadFreshness()?.store?.pendingEpoch();
  // History is also opened from Home, valuation evidence and recovery links.
  // Only the journal's performance destination should show the journal tabs.
  const fromJournal = useSyncExternalStore(subscribe, () => location.hash === performanceFragment, () => false);
  if (active === "history" && !fromJournal) return null;
  const accountId = selection?.accountId ?? (context.scope.startsWith("account:") ? context.scope.slice(8) : undefined);
  const ledger = remainingWorkspaceHref("ledger", context, epoch, { ...selection, accountId });
  const tabs = [
    ["ledger", t("거래", "Trades"), accountId ? ledger : ledger.replace("#trade-ledger", "#choose-record-account")],
    ["history", t("성과", "Performance"), betaReadHref(betaHref("/beta/history", context), epoch) + performanceFragment],
    ["plans", t("배분안", "Plans"), remainingWorkspaceHref("plans", context, epoch)],
  ] as const;
  return <nav className={styles.tabs} aria-label={t("기록", "Records")}>
    {tabs.map(([kind, label, href]) => <Link key={kind} prefetch={false} href={href}
      aria-current={active === kind ? "page" : undefined}>{label}</Link>)}
  </nav>;
}
