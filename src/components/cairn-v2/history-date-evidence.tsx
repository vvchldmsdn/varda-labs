"use client";

import { useState } from "react";
import { useI18n } from "@/components/i18n/locale-provider";
import { RecoveryJourneyLink as Link } from "@/components/recovery/recovery-return";
import { historyDisplayReturnHref, historyEventHref } from "@/lib/cairn-v2/history-return";
import { hasPartialValuation } from "@/lib/cairn-v2/history-observations";
import type { BetaContext } from "@/lib/cairn-v2/navigation";
import type { BetaView, DomainRead } from "@/lib/cairn-v2/read-contract";
import type { HistoryPeriod } from "@/lib/cairn-v2/read-presentation";
import { useBetaReadFreshness } from "./beta-provider";
import { SelectedDateAttribution } from "./period-attribution-panel";
import styles from "./v28-history.module.css";

export function HistoryDateEvidence({ date, row, live, basisDate, period, metric, context, read, scopeLabel }: {
  date?: string; row?: BetaView["history"][number]; live?: boolean; basisDate?: string | null;
  period: HistoryPeriod; metric: "value" | "return"; context: BetaContext;
  read?: DomainRead; scopeLabel: string;
}) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const freshness = useBetaReadFreshness();
  const epoch = freshness?.store.pendingEpoch();
  const binding = read?.context.scope === context.scope && read.context.currency === context.currency
    ? read.displayBinding : undefined;
  const accounts = row?.valuationAccounts ?? row?.includedAccounts ?? [];
  return <details className={styles.evidence} onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary>{t("선택 날짜의 근거와 가격·환율 영향", "Selected date evidence and price and FX impact")}</summary>
    {expanded && <>
      {date && <dl className={styles.evidenceFacts}>
        <div><dt>{t("선택 날짜", "Selected date")}</dt><dd>{date}</dd></div>
        <div><dt>{t("평가 포함 범위", "Valuation coverage")}</dt><dd>{row && hasPartialValuation(row)
          ? t("일부 평가 소계", "Partial valuation subtotal") + (accounts.length ? " · " + accounts.join(", ") : "")
          : accounts.length ? accounts.join(", ") : row ? scopeLabel : "—"}</dd></div>
        {row?.storageSnapshotDate && <div><dt>{t("저장 기준일", "Stored record date")}</dt><dd>{row.storageSnapshotDate}</dd></div>}
        {basisDate && <div><dt>{t("수익률 기준일", "Return baseline")}</dt><dd>{basisDate}</dd></div>}
      </dl>}
      {date && binding && (live ? <p>{t("현재 평가는 아직 마감되지 않았어요.", "The current valuation has not closed yet.")}</p>
        : <SelectedDateAttribution date={date} scope={context.scope} binding={binding} receipt={read?.readReceipt} />)}
      <div className={styles.evidenceLinks}>
        {date && binding && <Link prefetch={false} href={historyEventHref(context, date, epoch, { date, period, metric })}>{t("이날 거래 보기", "View trades on this date")}</Link>}
        <Link prefetch={false} href={historyDisplayReturnHref(context, { period, metric }, epoch)}>{t("히스토리 작업 화면", "Open history workspace")}</Link>
      </div>
    </>}
  </details>;
}
