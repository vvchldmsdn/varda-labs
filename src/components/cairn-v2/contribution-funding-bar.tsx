"use client";

import { ChevronDown } from "lucide-react";
import { instrumentAllocationColor } from "@/components/portfolio/allocation-colors";
import { useI18n } from "@/components/i18n/locale-provider";
import { displayOrderNativeAmount, type ContributionOrderBasis } from "@/lib/cairn-v2/contribution-order-plan";
import { formatLiveValuationTime } from "@/lib/cairn-v2/history-date";
import type { ReadyContribution } from "@/lib/cairn-v2/planning-contract";
import { instrumentLabel } from "@/lib/instrument-display";
import { useContributionOrderResult } from "./contribution-order-context";
import { formatBuyQuantity, settlementCashNotes } from "./contribution-order-display";
import styles from "./contribution-funding-bar.module.css";

type OrderResult = ReturnType<typeof useContributionOrderResult>;
type Translate = (ko: string, en: string) => string;

function conversionAmount(item: OrderResult["conversions"][number], won: (amount: number) => string) {
  const usd = "$" + displayOrderNativeAmount(item.usdMinor, "USD");
  return item.from === "KRW" ? won(item.krw) + " → " + usd : usd + " → " + won(item.krw);
}

function ExchangeEstimate({ usdKrw, observedAt, conversions, mixed, won, t }: {
  usdKrw: number;
  observedAt?: string | null;
  conversions: OrderResult["conversions"];
  mixed: boolean;
  won: (amount: number) => string;
  t: Translate;
}) {
  const rate = usdKrw.toLocaleString("en-US", {maximumFractionDigits:8});
  const phaseName = (phase: "immediate" | "settlement") => phase === "immediate"
    ? t("지금", "Now") : t("매도 결제 후", "After settlement");
  const single = conversions.length === 1 ? conversions[0] : null;
  return <details className={styles.exchange}>
    <summary>
      <span>{conversions.length ? t("예상 환전", "Estimated exchange") : t("달러 주문 평가환율", "USD valuation rate")}</span>
      <span className={styles.exchangeAmounts}>{conversions.map(item =>
        <span key={item.accountKey + ":" + item.phase}>
          {(!single || mixed) && <small>{item.accountName} · {phaseName(item.phase)}</small>}
          <strong>{conversionAmount(item, won)}</strong>
        </span>)}</span>
      <ChevronDown size={16} aria-hidden="true" />
    </summary>
    <dl className={styles.facts}>
      {single && !mixed && <div><dt>{t("환전 시점", "Account and timing")}</dt><dd>{single.accountName} · {phaseName(single.phase)}</dd></div>}
      <div><dt>{t("평가환율", "Reference rate")}</dt><dd>$1 = {t(rate + "원", "₩" + rate)}</dd></div>
      {observedAt && <div><dt>{t("환율 기준 시각", "Rate observed")}</dt><dd><time dateTime={observedAt}>{formatLiveValuationTime(observedAt)}</time></dd></div>}
    </dl>
    {conversions.length > 0 && <p className={styles.note}>{t("예상 환전액에는 환전 수수료와 스프레드가 포함되지 않아요.", "The exchange estimate excludes conversion fees and spreads.")}</p>}
  </details>;
}

export function ContributionFundingBar({ result, basis, showLeadingBuys = false }: {
  result: ReadyContribution;
  basis?: ContributionOrderBasis;
  showLeadingBuys?: boolean;
}) {
  const { t } = useI18n();
  const {
    strategy, revised, unusedAmountKrw, rows, sizing, remainingOrderBudgetKrw, heldBackKrw, settlementPrincipalKrw,
    settlementFeesKrw, plannedPrincipalKrw, settlementRemainders, conversions, deferredSales, reservedKrw, minimumShortfallKrw, newFundingUsedKrw, netSaleProceedsKrw,
  } = useContributionOrderResult(result, basis);
  const won = (value: number) => t(Math.round(value).toLocaleString("ko-KR") + "원", "₩" + Math.round(value).toLocaleString("en-US"));
  const now = sizing?.principalKrw ?? 0;
  const hasSettlement = settlementPrincipalKrw > 0;
  const mixed = hasSettlement && now > 0;
  const candidates = rows.filter(({ row, plannedPrincipalKrw }) => row.allocationKrw > 0 || (plannedPrincipalKrw ?? 0) > 0);
  const buys = candidates.filter(item => (item.plannedPrincipalKrw ?? 0) > 0);
  const count = new Set(buys.map(({ row }) => row.ticker
    ? [row.market, row.currency, row.ticker].join(":") : row.allocationKey)).size;
  const amount = plannedPrincipalKrw ?? strategy.totalAllocatedKrw;
  const awaitingBasis = plannedPrincipalKrw === null;
  const title = awaitingBasis ? t("목표 매수액", "Target purchases") : t("예상 총매수 원금", "Total estimated purchase principal");
  const minRatio = strategy.calculationParameters?.minimumExecutionRatioPct ?? strategy.effectiveMinimumRatioPct;
  const fundingRate = newFundingUsedKrw !== null && strategy.cashAmountKrw > 0
    ? (100 * newFundingUsedKrw / strategy.cashAmountKrw).toLocaleString("ko-KR", {maximumFractionDigits:1}) + "%" : null;
  const knownSubtotal = !!sizing && candidates.some(item => item.plannedPrincipalKrw === null);
  const hasUnpricedUsd = basis?.usdKrw === null && result.rows.some(row =>
    row.currency === "USD" && (row.allocationKrw > 0 || row.trimAmountKrw > 0));
  const hasUsdOrder = buys.some(({ quote }) => quote?.currency === "USD");
  const noSaleAccount = candidates.some(item => item.issue === "no_matching_sale_account");
  const unspent = revised && unusedAmountKrw !== null ? unusedAmountKrw : remainingOrderBudgetKrw ?? strategy.residualCashKrw;
  const fees = sizing?.feesKrw ?? 0;
  const reserve = revised ? 0 : heldBackKrw ?? 0;

  const parts = hasSettlement ? [
    {key:"buy", label:t("지금 매수", "Buy now"), amount:now},
    {key:"settlement", label:t("매도 결제 후 매수", "Buy after settlement"), amount:settlementPrincipalKrw},
  ] : [
    {key:"buy", label:awaitingBasis ? t("목표 매수 배분", "Target purchases") : t("예상 매수 원금", "Estimated purchases"), amount},
    {key:"fees", label:t("예상 비용", "Estimated fees"), amount:fees},
    {key:"remaining", label:revised ? t("이번 미사용 금액", "Unused in this plan") : sizing ? t("주문 후 잔액", "Unspent order budget") : t("남는 현금", "Remaining cash"), amount:unspent},
    {key:"reserve", label:t("전략 유보금", "Held back by strategy"), amount:reserve},
  ];
  const positiveParts = parts.filter(part => part.amount > 0);
  const chartTotal = positiveParts.reduce((sum, part) => sum + part.amount, 0);
  const segments = hasSettlement
    ? positiveParts.map(part => ({...part, color:undefined, tone:part.key}))
    : [
      ...candidates.flatMap(({row, plannedPrincipalKrw}) => {
        const buy = awaitingBasis ? row.allocationKrw : plannedPrincipalKrw ?? 0;
        return buy > 0 ? [{key:row.allocationKey, label:instrumentLabel(row), amount:buy, color:instrumentAllocationColor(row), tone:"buy"}] : [];
      }),
      ...positiveParts.filter(part => part.key !== "buy").map(part => ({...part, color:undefined, tone:part.key})),
    ];
  // A single settlement phase is already the headline. Draw a bar only when it compares amounts.
  const showBar = segments.length > 1 && chartTotal > 0;
  const breakdown = hasSettlement ? mixed ? positiveParts : [] : positiveParts.filter(part => part.key !== "buy");
  const leading = showLeadingBuys ? candidates.slice(0, 2) : [];

  return <figure className={styles.figure}>
    <figcaption className={styles.headline}>
      <span>{title}</span>
      <strong>{won(amount)}</strong>
      {(netSaleProceedsKrw ?? 0) > 0 && hasSettlement && <small>{t("매도 결제 후 매수 포함", "Includes purchases after sale settlement")}</small>}
      {count > 0 && <small>{t(`${count}개 종목 매수 예정`, `Planned purchases across ${count} holding${count === 1 ? "" : "s"}`)}</small>}
    </figcaption>
    {strategy.cashAmountKrw > 0 && <div className={styles.facts} data-new-funding-summary>
      <p className={styles.note}>{t("입력 예산 사용 예정 · 비용 포함", "Planned use of entered cash · includes costs")}{" "}
        {newFundingUsedKrw === null ? t("확인 전", "Unavailable") : `${won(newFundingUsedKrw)} / ${won(strategy.cashAmountKrw)} (${fundingRate})`}</p>
      {Number.isFinite(minRatio) && <p className={styles.note}>{t(`최소 매수비율 ${minRatio}% · 매수 원금 기준`, `Minimum purchase ratio ${minRatio}% · principal only`)}
        {minimumShortfallKrw !== null && minimumShortfallKrw > 0 && t(` · 재투자 포함 목표에 ${won(minimumShortfallKrw)} 부족`, ` · ${won(minimumShortfallKrw)} below the target including reinvestment`)}</p>}
    </div>}
    {awaitingBasis && <p className={styles.note}>{candidates.some(item => item.issue === "check_terms")
      ? t("주문 단위와 수수료 설정을 확인해 주세요. 지금은 목표 매수액을 표시해요.", "Check order increments and fee settings. Showing target purchases for now.")
      : t("예상 수량을 계산할 수 없어 목표 배분을 표시해요.", "Showing target allocations while estimated orders are unavailable.")}</p>}
    {knownSubtotal && <p className={styles.note}>{t("주문 조건이 확인된 종목의 합계예요.", "This total includes only holdings with verified order terms.")}</p>}
    {hasUnpricedUsd && <p className={styles.note}>{t("최신 평가환율이 확인되면 달러 주문 수량을 계산할 수 있어요.", "USD order quantities need a current reference rate.")}</p>}
    {!hasUnpricedUsd && !!basis?.unavailable.length && <p className={styles.note}>{t("주문 가격·단위 확인 필요", "Price or order unit needed")} · {basis.unavailable.join(", ")}</p>}
    {!awaitingBasis && amount === 0 && !knownSubtotal && !noSaleAccount && <p className={styles.note}>{strategy.totalAllocatedKrw > 0
      ? t("예산과 비중 상한을 지키는 예상 매수 수량을 찾지 못했어요.", "No purchase quantities were found within the budget and target caps.")
      : t("이번 계획에서 매수에 배분한 금액이 없어요.", "This plan has no money allocated to purchases.")}</p>}
    {noSaleAccount && <p className={styles.note}>{t("일부 종목은 다른 계좌의 매도대금을 사용할 수 없어요.", "Some holdings cannot use proceeds from a different account.")}</p>}
    {deferredSales.map(({row, remainingKrw}) => <p key={row.allocationKey} className={styles.note}>
      {t("매도 보류", "Sale deferred")} · {instrumentLabel(row)} · {won(remainingKrw)}
    </p>)}

    {showBar && <div className={styles.bar} role="img" aria-label={segments.map(part => part.label + " " + won(part.amount)).join(" · ")}>
      {segments.map(part => <span key={part.key} data-tone={part.tone} data-funding-amount={part.amount}
        style={{width:(part.amount / chartTotal * 100) + "%", backgroundColor:part.color}} />)}
    </div>}
    {breakdown.length > 0 && <dl className={styles.legend}>
      {breakdown.map(part => <div key={part.key} data-tone={part.key}><dt>{part.label}</dt><dd>{won(part.amount)}</dd></div>)}
    </dl>}

    {!!basis?.usdKrw && (conversions.length > 0 || hasUsdOrder) && <ExchangeEstimate usdKrw={basis.usdKrw} observedAt={basis.usdKrwObservedAt} conversions={conversions} mixed={mixed} won={won} t={t} />}
    {hasSettlement && fees > 0 && <p className={styles.note}>{t("지금 매수 수수료", "Buy fees now")} {won(fees)}</p>}
    {settlementFeesKrw > 0 && <p className={styles.note}>{t("결제 후 매수 수수료", "Buy fees after settlement")} {won(settlementFeesKrw)}</p>}
    {settlementCashNotes(settlementRemainders, t).map(note => <p key={note.key} className={styles.note}>{note.text}</p>)}
    {reservedKrw > 0 && <p className={styles.note}>{t("결제 후 매수에 배정한 새 투자금", "New funds reserved for orders after settlement")} {won(reservedKrw)}</p>}
    {strategy.cashAmountKrw === 0 && minimumShortfallKrw !== null && minimumShortfallKrw > 0 && <p className={styles.note}>{t(`재투자 목표에 ${won(minimumShortfallKrw)} 부족해요.`, `Purchases fall ${won(minimumShortfallKrw)} short of the reinvestment target.`)}</p>}
    {hasSettlement && unspent > 0 && <p className={styles.note}>{revised ? t("이번 미사용 금액", "Unused in this plan") : t("주문 후 남는 새 투자금", "Unspent new-money order budget")} {won(unspent)}</p>}
    {hasSettlement && reserve > 0 && <p className={styles.note}>{t("새 투자금 중 전략 유보금", "New funds held back by strategy")} {won(reserve)}</p>}

    {leading.length > 0 && <ul className={styles.leading} aria-label={t("주요 추가 매수", "Leading buy allocations")}>
      {leading.map(({row, quote, order, conditional, plannedPrincipalKrw}) => <li key={row.allocationKey}>
        <span className={styles.dot} data-empty={!plannedPrincipalKrw || undefined} style={{color:instrumentAllocationColor(row)}} aria-hidden="true" />
        <div><strong>{instrumentLabel(row)}</strong><small>{row.accountName}</small></div>
        <div className={styles.amount}>
          <strong>{plannedPrincipalKrw === null ? (awaitingBasis ? won(row.allocationKrw) : t("주문 기준 확인 필요", "Order basis needed")) : won(plannedPrincipalKrw)}</strong>
          {awaitingBasis ? <small>{t("목표 배분", "Target allocation")}</small>
            : quote && <>
              {(order?.principalMinor ?? 0) > 0 && <small>{t("지금", "Now")} {formatBuyQuantity(order, quote, t)}</small>}
              {conditional && <small>{t("결제 후", "After settlement")} {formatBuyQuantity(conditional, quote, t)}</small>}
              {!conditional && !(order?.principalMinor ?? 0) && <small>{formatBuyQuantity(order, quote, t)}</small>}
            </>}
        </div>
      </li>)}
    </ul>}
  </figure>;
}
