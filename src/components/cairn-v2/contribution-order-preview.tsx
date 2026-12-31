"use client";

import { MetricList } from "./ui/metric-list";
import { useId } from "react";
import { Status } from "@/components/cairn-ui";
import { useI18n } from "@/components/i18n/locale-provider";
import { instrumentLabel } from "@/lib/instrument-display";
import {
  contributionWalletAccount, displayOrderNativeAmount, type ContributionOrderBasis,
} from "@/lib/cairn-v2/contribution-order-plan";
import type { ReadyContribution } from "@/lib/cairn-v2/planning-contract";
import { useContributionOrderResult } from "./contribution-order-context";
import { formatBuyQuantity, formatOrderUnitPrice, settlementCashNotes } from "./contribution-order-display";
import styles from "./contribution-order-preview.module.css";

const constraintText = {
  plan_headroom: ["계획 기준 목표금액과 매수 제한 안에서 배분할 여력이 부족해요.", "Eligible room under the planned targets is limited."],
  soft_preference: ["이동평균선·환율 등 전략 신호에 따라 신규 예산 일부를 남겼어요.", "Strategy preferences held back part of the new budget."],
  order_increments: ["정수 단위로 주문하는 종목에 채우지 못한 계획 여력이 있어요.", "Whole-unit holdings have unfilled planned headroom."],
  account_funding: ["해당 계좌에서 재투자하지 못한 매도대금이 있어요.", "Some sale funds remain in their source account."],
  order_costs: ["주문 비용도 같은 예산에서 차감했어요.", "Estimated order costs use the same funding budget."],
  missing_order_data: ["가격·환율·주문 단위를 확인하기 어려운 종목이 있어요.", "Some holdings lack price, FX or order data."],
  buy_hold: ["추가매수 보류 종목은 배분에서 제외했어요.", "Holdings on buy hold were excluded from purchases."],
  purchase_cap: ["종목별 매수 한도를 적용해 목표 부족액의 일부만 배분할 수 있어요.", "A purchase limit restricts how much of a target gap can be filled."],
  sale_excluded: ["목표 0%와 매도 제외가 겹쳐 해당 보유분을 유지해요.", "A sale exclusion prevents a zero-target exit."],
  lot_or_target_cap: ["수량 검산에서 허용되는 매수 상한을 적용했어요.", "Purchase limits were applied during quantity checks."],
  partial_sale_deferred: ["재투자할 수 있는 범위까지 일반 부분매도를 줄였어요.", "Ordinary trims were limited to reinvestable proceeds."],
  quantity_search_limit: ["제한된 탐색에서 확인한 수량 조합이에요.", "Quantities were verified within a bounded search."],
  net_proceeds_unallocated: ["이번 매도대금 중 배분할 수 없는 금액이 있어요.", "Some sale proceeds could not be reinvested in this plan."],
  minimum_new_budget_unmet: ["예상 매수 원금이 최소 매수 목표에 미달했어요.", "Estimated purchase principal falls below the minimum purchase target."],
} satisfies Record<string, [string, string]>;

export function ContributionOrderPreview({basis, preview, formatWon}: {
  basis: ContributionOrderBasis;
  preview: ReadyContribution;
  formatWon: (value: number) => string;
}) {
  const {t} = useI18n();
  const {
    strategy, constraints, unusedAmountKrw, newBudgetTargetKrw, netSaleProceedsKrw, rows, sizing: result, orderBudgetKrw, remainingOrderBudgetKrw,
    sales: saleRows, deferredSales, saleFees, conditionalBuys, settlementPrincipalKrw, settlementFeesKrw, settlementRemainders,
    approximateReinvestment, reservedKrw, relaxed, conversions, minimumShortfallKrw,
  } = useContributionOrderResult(preview, basis);
  const id = useId();
  const orders = rows.flatMap(({order}) => order && order.principalMinor > 0 ? [order] : []);
  const cappedOrders = rows.flatMap(({order}) => order?.nextWholeOverCap ? [order] : []);
  const rowsByKey = new Map(basis.rows.map(row => [row.key, row]));

  function saleLimitReason(row: ReadyContribution["rows"][number]) {
    if (row.trimReason === "eligible_zero_target_exit") return t("청산할 수량·거래 단위·비용 확인 필요", "Check available exit quantity, increments and fees");
    if (row.saleBucket === "A" && row.requestedTrimKrw > row.trimAmountKrw) return t("매수 가능한 목표 부족액 부족", "Insufficient eligible target gaps");
    const seller = rowsByKey.get(row.allocationKey);
    if (!seller || seller.quantity == null) return t("매도 수량·가격·환율 미확인", "Missing sale quantity, price or FX");
    if (row.saleBucket === "B") return t("매도 단위·보유 수량·수수료를 적용한 결과", "After applying sell increments, available holdings and fees");
    if (!basis.rows.some(buy => contributionWalletAccount(buy.walletKey) === contributionWalletAccount(seller.walletKey) && buy.targetKrw > 0)) {
      return t("같은 계좌에 가격이 확인된 재투자 대상 없음", "No priced reinvestment in this account");
    }
    return t("주문 단위·비용·예산을 지키며 남은 매도대금을 재투자할 조합을 찾지 못했어요.", "No combination was found to reinvest the rest within the order increments, fees and budget.");
  }

  function saleClassification(row: ReadyContribution["rows"][number]) {
    const exit = row.trimReason === "eligible_zero_target_exit";
    const reason = exit ? t("목표 0% 전량매도", "0% target exit") : t("초과 비중 부분매도", "Overweight trim");
    let evidence: string;
    if (row.manualPnlSign) {
      const labels = {gain: t("수익", "gain"), loss: t("손실", "loss"), flat: t("보합", "breakeven"), nonnegative: t("수익·보합", "gain or breakeven")};
      evidence = t("직접 선택 · ", "Manual · ") + labels[row.manualPnlSign];
    } else if (row.unrealizedReturnPct != null && Number.isFinite(row.unrealizedReturnPct)) {
      const pct = row.unrealizedReturnPct;
      const sign = pct > 0 ? "+" : "";
      evidence = t(`평가수익률 ${sign}${pct.toLocaleString("ko-KR", {maximumFractionDigits: 2})}%`, `Unrealized return ${sign}${pct.toLocaleString("en-US", {maximumFractionDigits: 2})}%`);
    } else {
      evidence = t("평가수익률 미확인", "Unverified unrealized return");
    }
    return [reason, evidence].join(" · ");
  }

  function quantityText(quantity: string | number, unit: "share" | "gram") {
    if (unit === "gram") return `${quantity}g`;
    return t(`${quantity}주`, `${quantity} shares`);
  }
  return <section className={styles.orderPanel} aria-labelledby={id}>
    <div className={styles.head}>
      <h3 id={id}>{t("예상 주문", "Estimated order quantities")}</h3>
      <span>{t("수량 기준 · 결제 전", "Based on entered funding")}</span>
    </div>
    {strategy.priorityProceedsKrw != null && (strategy.totalTrimProceedsKrw > 0 || strategy.rows.some(row => row.requestedTrimKrw > 0)) && <>
      <details className={styles.sales}><summary>{t("매도대금과 배분","Sales and allocations")}</summary>
      <MetricList>
        <div><dt>{t("신규 투자금", "New contribution")}</dt><dd>{formatWon(strategy.cashAmountKrw)}</dd></div>
        <div><dt>{t("예상 순매도대금", "Estimated net proceeds")}</dt><dd>{netSaleProceedsKrw === null ? "—" : formatWon(netSaleProceedsKrw)}</dd></div>
        <div><dt>{t("총 매도 계획", "Planned sales")}</dt><dd>{formatWon(strategy.totalTrimProceedsKrw)}</dd></div>
        <div><dt>{t("수량 검증 후 매도", "Sales after order checks")}</dt><dd>{formatWon(saleRows.reduce((sum,sale) => sum + sale.principalKrw, 0))}</dd></div>
        {(saleFees.KRW > 0 || saleFees.USD > 0) && <div><dt>{t("매도 수수료", "Sale fees")}</dt><dd>{[
          saleFees.KRW > 0 && formatWon(saleFees.KRW),
          saleFees.USD > 0 && "USD " + displayOrderNativeAmount(saleFees.USD, "USD"),
        ].filter(Boolean).join(" · ")}</dd></div>}
        <div><dt>{t("총 매수 배분", "Planned buys")}</dt><dd>{formatWon(strategy.totalAllocatedKrw)}</dd></div>
      </MetricList>
      <ul className={styles.orderList} aria-label={t("종목별 매도대금 분류", "Sale proceeds by holding")}>
        {rows.map(item => item.row).filter(row => row.saleBucket && row.trimAmountKrw > 0).map(row =>
          <li key={row.allocationKey}><span>{instrumentLabel(row)}<small>{row.accountName} · {saleClassification(row)}</small></span>
            <span>{formatWon(row.trimAmountKrw)}</span></li>)}
      </ul></details>
      {deferredSales.map(({row, remainingKrw}) =>
        <p key={row.allocationKey}>{instrumentLabel(row)} · {t("매도 목표", "Sale target")} {formatWon(row.requestedTrimKrw)} · {t("실행 보류", "Deferred")} {formatWon(remainingKrw)} · {saleLimitReason(row)}</p>)}
    </>}
    {result ? <>
      <MetricList>
        <div><dt>{t("결제 전 주문 예산", "Order budget before settlement")}</dt><dd>{orderBudgetKrw === null ? "—" : formatWon(orderBudgetKrw)}</dd></div>
        <div><dt>{t("결제 전 예상 매수 원금", "Estimated buy principal before settlement")}</dt><dd>{formatWon(result.principalKrw)}</dd></div>
        <div><dt>{t("지금 주문 예상 비용", "Estimated fees now")}</dt><dd>{formatWon(result.feesKrw)}</dd></div>
        <div data-emphasis=""><dt>{t("주문 후 잔액", "Unspent order budget")}</dt><dd>{remainingOrderBudgetKrw === null ? "—" : formatWon(remainingOrderBudgetKrw)}</dd></div>
      </MetricList>
      {(newBudgetTargetKrw !== null || settlementPrincipalKrw > 0 || settlementFeesKrw > 0 || reservedKrw > 0 ||
        unusedAmountKrw !== null || strategy.minimumExecutionTargetKrw > 0) &&
        <details className={styles.sales}>
          <summary>{t("투입 목표와 결제 후 내역", "Target and settlement details")}
            {minimumShortfallKrw != null && minimumShortfallKrw > 0 && <b>{t("부족 ", "Shortfall ")}{formatWon(minimumShortfallKrw)}</b>}
          </summary>
          <MetricList>
            {newBudgetTargetKrw !== null && <div><dt>{t("신규 자금 투입 목표", "Planned new funds")}</dt><dd>{formatWon(newBudgetTargetKrw)}</dd></div>}
            {reservedKrw > 0 && <div><dt>{t("결제 후 매수에 배정한 새 투자금", "New funds reserved for orders after settlement")}</dt><dd>{formatWon(reservedKrw)}</dd></div>}
            {settlementPrincipalKrw > 0 && <div><dt>{t("매도 결제 후 매수 원금", "Buy principal after settlement")}</dt><dd>{formatWon(settlementPrincipalKrw)}</dd></div>}
            {settlementFeesKrw > 0 && <div><dt>{t("결제 후 매수 수수료", "Buy fees after settlement")}</dt><dd>{formatWon(settlementFeesKrw)}</dd></div>}
            {unusedAmountKrw !== null && <div><dt>{t("이번 미사용 금액", "Unused in this plan")}</dt><dd>{formatWon(unusedAmountKrw)}</dd></div>}
            {Number.isFinite(strategy.minimumExecutionTargetKrw) && strategy.minimumExecutionTargetKrw > 0 && <>
              <div><dt>{t("처음 계획한 최소 매수액", "Original minimum purchase target")}</dt><dd>{formatWon(strategy.minimumExecutionTargetKrw)}</dd></div>
              <div><dt>{t("결제 후 주문까지 반영한 부족액", "Shortfall including settlement orders")}</dt><dd>{minimumShortfallKrw == null ? "—" : formatWon(minimumShortfallKrw)}</dd></div>
            </>}
          </MetricList>
        </details>}
      {orders.length ? <ul className={styles.orderList}>{orders.map(order => {
        const row = rowsByKey.get(order.key)!;
        return <li key={row.key}><span>{instrumentLabel(row)}<small>{row.accountName} · {formatOrderUnitPrice(row, t)}</small></span>
          <span>{formatBuyQuantity(order, row, t)}
            <small>{order.currency === "KRW" ? formatWon(order.principalKrw) : `USD ${displayOrderNativeAmount(order.principalMinor, "USD")} · ${formatWon(order.principalKrw)}`}</small></span></li>;
      })}</ul> : conditionalBuys.length === 0 && <p>{t("현재 주문 예산과 조건에서 산출된 매수 수량이 없어요.", "No immediate buy size was selected within the current budget and terms.")}</p>}
      {(remainingOrderBudgetKrw ?? 0) > 0 && cappedOrders.length > 0 && <details className={styles.sales}>
        <summary>{t("한 단위 더 사면 상한을 넘는 종목", "Holdings where the next unit exceeds the cap")}</summary>
        <ul className={styles.orderList}>{cappedOrders.map(order => {
          const row = rowsByKey.get(order.key)!;
          const next = order.nextWholeOverCap!;
          return <li key={row.key}><span>{instrumentLabel(row)}<small>{row.accountName}</small></span>
            <span>{quantityText(next.quantity, row.unit)} · {formatWon(next.principalKrw)}
              <small>{t("매수 상한", "Buy cap")} {formatWon(next.maxPrincipalKrw)}</small></span></li>;
        })}</ul>
      </details>}
      {result.status === "approximate" && <Status as="p" role="status">{t("탐색 한도 안에서 찾은 주문 조합이에요.", "Best order combination found within the search limit.")}</Status>}
      {relaxed && <p>{t("예산과 잔액에 맞는 더 적은 정수 수량도 비교했어요.", "Smaller whole-unit orders were also considered to meet the cash limits.")}</p>}
    </> : <Status as="p" role="status">{t("예상 주문 수량을 확인할 수 없어요.", "Order quantities are unavailable.")}</Status>}
    {settlementCashNotes(settlementRemainders, t).map(note => <p key={note.key}>{note.text}</p>)}
    {approximateReinvestment && <p>{t("재투자 금액은 탐색 한도 안에서 찾은 조합 기준이에요.", "Reinvestment uses the best combination found within the search limit.")}</p>}
    {conditionalBuys.length > 0 && <details className={styles.sales}><summary>{t("매도 결제 후 재투자 주문", "Reinvestment orders after settlement")}</summary>
      <ul className={styles.orderList}>{conditionalBuys.map(order => {
        const row = rowsByKey.get(order.key)!;
        const next = order.nextWholeOverCap;
        const hasRemainder = settlementRemainders.some(remainder => remainder.aMinor > 0 && contributionWalletAccount(remainder.wallet) === contributionWalletAccount(row.walletKey));
        return <li key={row.key}><span>{instrumentLabel(row)}<small>{row.accountName} · {row.currency}</small></span>
          <span>{formatBuyQuantity(order,row,t)}<small>{formatWon(order.principalKrw)}</small>
            {next && hasRemainder && <small>{quantityText(next.quantity,row.unit)} · {formatWon(next.principalKrw)}<br/>{t("매수 상한", "Buy cap")} {formatWon(next.maxPrincipalKrw)}</small>}
          </span></li>;
      })}</ul>
    </details>}
    {saleRows.length > 0 && <details className={styles.sales}><summary>{t("예상 매도 수량", "Estimated sale quantities")}</summary>
      <ul className={styles.orderList}>{saleRows.map(sale => {
        const row = rowsByKey.get(sale.key)!;
        return <li key={sale.key}><span>{instrumentLabel(row)}<small>{row.accountName}</small></span>
          <span>{quantityText(sale.quantity,row.unit)}<small>{formatWon(sale.principalKrw)}</small></span></li>;
      })}</ul><p>{t("설정한 매도 단위와 보유 수량을 적용했어요.", "Estimated sales use your sell increments and available holdings.")}</p>
    </details>}
    {constraints.length > 0 && <details className={styles.sales}><summary>{t("배분 제한","Allocation limits")} · {constraints.length}</summary><ul>{constraints.map(reason => <li key={reason}>{t(...constraintText[reason])}</li>)}</ul></details>}
    {basis.unavailable.length > 0 && <p>{t("주문 단가·단위 확인 필요", "Order prices or increments needed")} · {basis.unavailable.join(", ")}</p>}
    <p className={styles.basis}>{t("평가 단가·환율 기준 추정 · 미입력 수수료는 0원 가정 · 세금 미반영", "At valuation prices and FX · blank fees assumed zero · taxes excluded")}{conversions.length > 0 && t(" · 환전 수수료·스프레드 미포함", " · excludes FX fees and spread")}</p>
  </section>;
}
