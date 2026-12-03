"use client";

import { useI18n } from "@/components/i18n/locale-provider";
import { useContributionOrderResult } from "../contribution-order-context";
import type { ContributionOrderBasis } from "@/lib/cairn-v2/contribution-order-plan";
import { instrumentLabel } from "@/lib/instrument-display";
import type { ReadyContribution } from "@/lib/cairn-v2/planning-contract";
import styles from "./allocation-list.module.css";

const rank = { buy: 0, trim: 1, hold: 2 };

export function AdditionalContributionAllocationTable({ preview, basis }: { preview: ReadyContribution; basis?: ContributionOrderBasis }) {
  const { t, locale } = useI18n();
  const {rows, sales, revised, postOrderWeights, investedAfterOrdersKrw} = useContributionOrderResult(preview, basis);
  const afterLabel = revised || investedAfterOrdersKrw !== null ? t("주문 후", "After orders") : t("목표 배분 후", "After allocation");
  const won = new Intl.NumberFormat(locale === "en" ? "en-US" : "ko-KR", {
    style: "currency", currency: "KRW", maximumFractionDigits: 0,
  });
  const sells = new Map(sales.map(sale => [sale.key, sale.principalKrw]));
  const orderedRows = rows.map(({row, plannedPrincipalKrw}) => {
    if (!revised || investedAfterOrdersKrw === null) return row;
    const trimAmountKrw = sells.get(row.allocationKey) ?? 0;
    const allocationKrw = plannedPrincipalKrw ?? 0;
    const action = trimAmountKrw > 0 ? "trim" : allocationKrw > 0 ? "buy" : "hold";
    return { ...row, action: action as typeof row.action, allocationKrw, trimAmountKrw };
  }).toSorted((left, right) =>
    rank[left.action] - rank[right.action] ||
    Math.max(right.allocationKrw, right.trimAmountKrw ?? 0) - Math.max(left.allocationKrw, left.trimAmountKrw ?? 0)
  );
  const maxAmount = Math.max(1, ...orderedRows.map(row => Math.max(row.allocationKrw, row.trimAmountKrw ?? 0)));
  return <div className={`${styles.surface} ${styles.allocationList}`}>
    <div className={styles.listHeading} aria-hidden="true">
      <span>{t("종목 / 계좌", "Holding / account")}</span>
      <span>{t("현재", "Current")} → {afterLabel}</span>
      <span>{t("계산 금액", "Plan amount")}</span>
    </div>
    <ul aria-label={t("종목별 배분 결과", "Allocation by holding")}>
      {orderedRows.map(row => {
        const amount = row.action === "trim" ? row.trimAmountKrw : row.allocationKrw;
        const key = row.allocationKey ?? [row.accountCode, row.market, row.currency, row.ticker ?? row.name].join(":");
        const finalWeight = postOrderWeights?.get(row.allocationKey);
        const drift = finalWeight != null && row.trimReason !== "target_unset" && row.targetWeightPct != null ? finalWeight - row.targetWeightPct : null;
        return <li key={key} className={styles.allocationRow}>
          <div className={styles.holdingName}>
            <strong>{instrumentLabel(row)}</strong>
            <span>{row.accountName}{row.ticker ? ` · ${row.ticker}` : ""}</span>
          </div>
          <div className={styles.weightChange}>
            <span>
              <span className="sr-only">{t("현재 비중 ", "Current weight ")}</span>{formatPercent(row.currentWeightPct)}
              <span aria-hidden="true">→</span>
              <span className="sr-only">{afterLabel} </span><strong>{formatPercent(!revised && investedAfterOrdersKrw === null ? row.postTopupWeightPct : postOrderWeights?.get(row.allocationKey))}</strong>
            </span>
            <span>{row.trimReason === "target_unset" ? t("목표 비중 미설정", "Target unset") : t("목표", "Target") + " " + formatPercent(row.targetWeightPct)}{drift != null && drift !== 0 && <small> · {t("목표 대비", "vs target")} {new Intl.NumberFormat(locale, {signDisplay:"always", maximumFractionDigits:5}).format(drift)}%p</small>}</span>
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
    <p>{investedAfterOrdersKrw === null
      ? revised ? t("주문 수량을 확인할 수 없어 주문 후 비중을 표시할 수 없어요.", "Final weights are unavailable until order quantities are known.")
        : t("주문 수량을 모두 확인하면 주문 후 비중을 표시해요. 지금은 목표 매수·매도 금액 기준이에요.", "Weights use target trades until all order sizes are available.")
      : investedAfterOrdersKrw === 0
        ? t("주문 후 투자자산이 0원이어서 비중을 계산할 수 없어요.", "No invested holdings remain after these orders.")
        : t("주문 후 비중은 지금과 매도 결제 후의 예상 수량을 모두 반영해요. 현금은 비중에서 제외해요.", "Weights include estimated buys and sales in both phases and exclude cash.")}</p>
  </div>;
}

function formatPercent(value: number | null | undefined) {
  return value != null && Number.isFinite(value) ? `${value.toFixed(2)}%` : "—";
}
