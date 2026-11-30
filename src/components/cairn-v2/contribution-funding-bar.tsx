"use client";

import { HOME_ALLOCATION_COLORS } from "@/components/portfolio/allocation-colors";
import { useI18n } from "@/components/i18n/locale-provider";
import { displayOrderNativeAmount, type ContributionOrderBasis } from "@/lib/cairn-v2/contribution-order-plan";
import type { ReadyContribution } from "@/lib/cairn-v2/planning-contract";
import { instrumentLabel } from "@/lib/instrument-display";
import { formatLiveValuationTime } from "@/lib/cairn-v2/history-date";
import { useContributionOrderResult } from "./contribution-order-context";
import { formatBuyQuantity, formatOrderUnitPrice } from "./contribution-order-display";
import styles from "./contribution-funding-bar.module.css";

const formatAmount = (value: number) => value.toLocaleString("ko-KR", { maximumFractionDigits: 0 });

export function ContributionFundingBar({ result, basis, showLeadingBuys = false }: {
  result: ReadyContribution;
  basis?: ContributionOrderBasis;
  showLeadingBuys?: boolean;
}) {
  const { t } = useI18n();
  const {
    rows, sizing: sized, orderBudgetKrw, remainingOrderBudgetKrw, newCashCoveredBySalesKrw,
    heldBackKrw, settlementPrincipalKrw, settlementFeesKrw, plannedPrincipalKrw, settlementRemainders, conversions,
  } = useContributionOrderResult(result, basis);
  const showSettlement = settlementPrincipalKrw > 0 && plannedPrincipalKrw !== null;
  const total = showSettlement ? plannedPrincipalKrw : sized ? result.cashAmountKrw : result.totalAvailableFundsKrw;
  const won = (value: number) => t(`${formatAmount(value)}원`, `₩${formatAmount(value)}`);
  const principal = sized?.principalKrw ?? result.totalAllocatedKrw;
  const remainder = remainingOrderBudgetKrw ?? result.residualCashKrw;
  const sections = showSettlement ? [
    {key: "buy", label: t("지금 매수", "Buy now"), amount: sized?.principalKrw ?? 0},
    {key: "settlement", label: t("매도 결제 후 매수", "Buy after settlement"), amount: settlementPrincipalKrw},
  ] : [
    { key: "buy", label: sized ? t("예상 매수 원금", "Estimated purchases") : t("목표 매수 배분", "Target buys"), amount: principal },
    { key: "fees", label: t("예상 비용", "Estimated fees"), amount: sized?.feesKrw ?? 0 },
    { key: "remaining", label: sized ? t("주문 후 잔액", "Unspent order budget") : t("남는 현금", "Remaining cash"), amount: remainder },
    { key: "reserve", label: t("전략 유보금", "Held back by strategy"), amount: heldBackKrw ?? 0 },
  ];
  const candidates = rows.filter(({row, plannedPrincipalKrw}) => row.allocationKrw > 0 || (plannedPrincipalKrw ?? 0) > 0).map(({row, order, conditional, quote, plannedPrincipalKrw}, index) => ({
    key: row.allocationKey, name: instrumentLabel(row), account: row.accountName, target: row.allocationKrw,
    buy: sized ? plannedPrincipalKrw ?? undefined : row.allocationKrw,
    order, conditional, quote, color: HOME_ALLOCATION_COLORS[index % HOME_ALLOCATION_COLORS.length],
  }));
  const valuationRate = basis?.usdKrw?.toLocaleString("en-US", {maximumFractionDigits:8});
  const hasUsdOrder = rows.some(({quote, plannedPrincipalKrw}) => quote?.currency === "USD" && (plannedPrincipalKrw ?? 0) > 0);
  const hasUnpricedUsd = basis?.usdKrw === null && result.rows.some(row =>
    row.currency === "USD" && (row.allocationKrw > 0 || row.trimAmountKrw > 0));
  const leading = showLeadingBuys ? candidates.slice(0, 2) : [];
  const segments = showSettlement ? sections.filter(section => section.amount > 0).map(section => ({
    ...section, tone: section.key, color: undefined,
  })) : [
    ...candidates.flatMap(row => row.buy && row.buy > 0 ? [{ key: row.key, label: row.name, amount: row.buy, color: row.color, tone: "buy" }] : []),
    ...sections.slice(1).filter(row => row.amount > 0).map(row => ({ ...row, tone: row.key, color: undefined })),
  ];
  const title = showSettlement ? t("예상 매수 원금 합계", "Total planned purchases") : sized || !result.totalTrimProceedsKrw ? t("새 투자금 배분", "New money allocation") : t("예상 매도대금 포함 배분", "Allocation including projected sales");
  return <figure className={styles.figure}>
    <figcaption><span>{title}</span><strong>{won(total)}</strong></figcaption>
    <div className={styles.bar} role="img" aria-label={[title, won(total), ...segments.map(row => row.label + " " + won(row.amount))].join(" · ")}>
      {segments.map(row => <span key={row.key} data-tone={row.tone} data-funding-amount={row.amount}
        style={{ width: (total > 0 ? row.amount / total * 100 : 0) + "%", backgroundColor: row.color }} />)}
    </div>
    <dl className={styles.legend}>
      {sections.filter(row => row.amount > 0 || row.key === "buy").map(row => <div key={row.key} data-tone={row.key}>
        <dt>{row.label}</dt><dd>{won(row.amount)}</dd>
      </div>)}
    </dl>
    {!sized && <p className={styles.note}>{t("예상 수량을 계산할 수 없어 목표 배분을 표시해요.", "Showing target allocations while estimated orders are unavailable.")}</p>}
    {valuationRate && (conversions.length > 0 || hasUsdOrder) && <div className={styles.conversions}>
      <header>
        <span>{conversions.length ? t("계획에 필요한 환전", "Currency conversion needed") : t("달러 주문 평가환율", "USD order valuation rate")}</span>
        <small>{conversions.length > 0 && t("평가환율 · ", "Reference rate · ")}$1 = {t(valuationRate + "원", "₩" + valuationRate)}
          {basis?.usdKrwObservedAt && <time dateTime={basis.usdKrwObservedAt}> · {formatLiveValuationTime(basis.usdKrwObservedAt)}</time>}
        </small>
      </header>
      {conversions.map(({phase, accountKey, accountName, from, krw, usdMinor}) => {
        const usd = "$" + displayOrderNativeAmount(usdMinor, "USD");
        return <p key={JSON.stringify([accountKey, phase, from])}><small>{accountName} · {phase === "immediate"
          ? t("지금", "Now") : t("매도 결제 후", "After sale settlement")}</small>
          <strong>{from === "KRW" ? won(krw) + " → " + usd : usd + " → " + won(krw)}</strong>
        </p>;
      })}
    </div>}
    {hasUnpricedUsd && <p className={styles.note}>{t("최신 평가환율이 확인되면 달러 주문 수량을 계산할 수 있어요.", "USD order quantities need a current reference rate.")}</p>}
    {showSettlement && sized && sized.feesKrw > 0 && <p className={styles.note}>{t("지금 매수 수수료", "Buy fees now")} {won(sized.feesKrw)}</p>}
    {settlementFeesKrw > 0 && <p className={styles.note}>{t("결제 후 매수 수수료", "Buy fees after settlement")} {won(settlementFeesKrw)}</p>}
    {settlementRemainders.map(wallet =>
      <p key={wallet.wallet} className={styles.note}>{t("결제 후 남는 매도대금", "Sale proceeds left after settlement")} · {wallet.accountName} · {wallet.currency === "KRW" ? won(wallet.minor) : displayOrderNativeAmount(wallet.minor, wallet.currency) + " " + wallet.currency}</p>)}
    {showSettlement && remainder > 0 && <p className={styles.note}>{t("주문 후 남는 새 투자금", "Unspent new-money order budget")} {won(remainder)}</p>}
    {newCashCoveredBySalesKrw > 0 && <p className={styles.note}>{t("매도대금으로 충당해 남는 새 투자금", "New funds left because sales cover the purchases")} {won(newCashCoveredBySalesKrw)}</p>}
    {showSettlement && (heldBackKrw ?? 0) > 0 && <p className={styles.note}>{t("새 투자금 중 전략 유보금", "New funds held back by strategy")} {won(heldBackKrw ?? 0)}</p>}
    {sized && !showSettlement && candidates.some(row => row.buy === undefined) && <p className={styles.note}>{t("주문 조건이 확인된 종목의 합계예요.", "Totals include holdings with verified order terms.")}</p>}
    {orderBudgetKrw !== null && <p className={styles.orderBudget}><span>{showSettlement ? t("결제 전 주문 예산", "Order budget before settlement") : t("주문 예산", "Order budget")}</span><strong>{won(orderBudgetKrw)}</strong></p>}
    {leading.length > 0 && <ul className={styles.leading} aria-label={t("주요 추가 매수", "Leading buy allocations")}>
      {leading.map(row => <li key={row.key}>
        <span className={styles.dot} data-empty={!row.buy || undefined} style={{ color: row.color }} aria-hidden="true" />
        <div><strong>{row.name}</strong><small>{row.account}{row.order && row.quote && " · " + formatOrderUnitPrice(row.quote, t)}</small></div>
        <div className={styles.amount}>
          <strong>{row.buy === undefined ? t("주문 기준 확인 필요", "Order basis needed") : won(row.buy)}</strong>
          <small>{row.conditional && row.quote ? <>
            {(row.order?.principalKrw ?? 0) > 0 && row.order && <>{t("지금", "Now")} {formatBuyQuantity(row.order, row.quote, t)} · </>}
            {t("결제 후", "After settlement")} {formatBuyQuantity(row.conditional, row.quote, t)}
          </> : sized && row.quote ? formatBuyQuantity(row.order, row.quote, t) :
            sized ? t(`목표 ${won(row.target)}`, `Target ${won(row.target)}`) : t("목표 배분", "Target allocation")}</small>
        </div>
      </li>)}
    </ul>}
  </figure>;
}
