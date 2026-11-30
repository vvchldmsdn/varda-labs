"use client";

import { useI18n } from "@/components/i18n/locale-provider";
import { instrumentLabel } from "@/lib/instrument-display";
import type { ReadyContribution } from "@/lib/cairn-v2/planning-contract";
import styles from "./allocation-list.module.css";

const rank = { buy: 0, trim: 1, hold: 2 };

export function AdditionalContributionAllocationTable({ preview }: { preview: ReadyContribution }) {
  const { t, locale } = useI18n();
  const won = new Intl.NumberFormat(locale === "en" ? "en-US" : "ko-KR", {
    style: "currency", currency: "KRW", maximumFractionDigits: 0,
  });
  const orderedRows = preview.rows.toSorted((left, right) =>
    rank[left.action] - rank[right.action] ||
    Math.max(right.allocationKrw, right.trimAmountKrw ?? 0) - Math.max(left.allocationKrw, left.trimAmountKrw ?? 0)
  );
  const maxAmount = Math.max(1, ...orderedRows.map(row => Math.max(row.allocationKrw, row.trimAmountKrw ?? 0)));
  return <div className={`${styles.surface} ${styles.allocationList}`}>
    <div className={styles.listHeading} aria-hidden="true">
      <span>{t("종목 / 계좌", "Holding / account")}</span>
      <span>{t("현재 → 투입 후", "Current → projected")}</span>
      <span>{t("계산 금액", "Plan amount")}</span>
    </div>
    <ul aria-label={t("종목별 배분 결과", "Allocation by holding")}>
      {orderedRows.map(row => {
        const amount = row.action === "trim" ? row.trimAmountKrw : row.allocationKrw;
        const key = row.allocationKey ?? [row.accountCode, row.market, row.currency, row.ticker ?? row.name].join(":");
        return <li key={key} className={styles.allocationRow}>
          <div className={styles.holdingName}>
            <strong>{instrumentLabel(row)}</strong>
            <span>{row.accountName}{row.ticker ? ` · ${row.ticker}` : ""}</span>
          </div>
          <div className={styles.weightChange}>
            <span>
              <span className="sr-only">{t("현재 비중 ", "Current weight ")}</span>{formatPercent(row.currentWeightPct)}
              <span aria-hidden="true">→</span>
              <span className="sr-only">{t("투입 후 비중 ", "Projected weight ")}</span><strong>{formatPercent(row.postTopupWeightPct)}</strong>
            </span>
            <span>{row.trimReason === "target_unset" ? t("목표 비중 미설정", "Target unset") : t("목표", "Target") + " " + formatPercent(row.targetWeightPct)}</span>
          </div>
          <div className={styles.tradeAmount} data-action={row.action}>
            <span>
              <small>{row.action === "buy" ? t("매수 계산", "Buy") : row.action === "trim" ? t("축소 계산", "Sell") : t("유지", "Hold")}</small>
              <strong>{Number.isFinite(amount) ? won.format(amount) : "—"}</strong>
            </span>
            <div className={styles.amountTrack} aria-hidden="true"><span style={{ width: `${(amount || 0) / maxAmount * 100}%` }} /></div>
          </div>
        </li>;
      })}
    </ul>
  </div>;
}

function formatPercent(value: number) {
  return Number.isFinite(value) ? `${value.toFixed(2)}%` : "—";
}
