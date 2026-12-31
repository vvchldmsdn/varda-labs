"use client";

import type { Ref } from "react";
import { Button } from "@/components/cairn-ui";
import { useI18n } from "@/components/i18n/locale-provider";
import { instrumentLabel } from "@/lib/instrument-display";
import { normalizeTradeRecordHint } from "@/lib/trade-record-intent";
import { defaultContributionOrderRule, type ContributionOrderBasis, type ContributionOrderRule } from "@/lib/cairn-v2/contribution-order-plan";
import type { ContributionOrderRow } from "@/lib/cairn-v2/contribution-order-result";
import { useContributionOrderPlan, type useContributionOrderResult } from "./contribution-order-context";
import { formatBuyQuantity, formatOrderUnitPrice } from "./contribution-order-display";
import { useMobileTradeEntry } from "./mobile-trade-entry-context";
import { mobileAllocationColor } from "./mobile-allocation-palette";
import s from "./contribution-plan.module.css";

type Plan = ReturnType<typeof useContributionOrderResult>;
type Line = {
  holding: ContributionOrderRow;
  sale?: Plan["sales"][number];
  amount: number;
  key: string;
};
type Props = {
  plan: Plan;
  basis?: ContributionOrderBasis;
  headingRef: Ref<HTMLHeadingElement>;
  formatWon: (amount: number) => string;
  showAccount: boolean;
  canRecord: boolean;
  tracked?: boolean;
};

function OrderCard({line, rule, plan, basis, showAccount, canRecord, tracked, formatWon, marked, toggle}: Omit<Props, "headingRef"> & {
  line: Line; rule: ContributionOrderRule; marked: boolean; toggle: () => void;
}) {
  const {t} = useI18n();
  const openTrade = useMobileTradeEntry();
  const {sale, holding, amount} = line;
  const {row, quote, order, conditional} = holding;
  const current = row.currentWeightPct;
  const target = row.targetWeightPct;
  const comparable = Number.isFinite(current) && Number.isFinite(target) && row.trimReason !== "target_unset";
  const after = plan.postOrderWeights?.get(row.allocationKey);
  const scale = Math.max(current, target, after ?? 0, .01) * 1.08;
  const gap = current - target;
  const key = row.allocationKey;
  const [accountId, assetId] = key.split(":");
  const colorKey = tracked && assetId ? assetId : JSON.stringify([row.accountCode, row.market, row.currency, row.ticker, row.name]);
  const hint = normalizeTradeRecordHint({accountId, assetId, action:sale ? "sell" : "buy"});
  // A planned-only asset may have a target row ID, not an actual ledger asset.
  const recordable = canRecord && openTrade && hint.accountId && hint.assetId && quote?.quantity != null &&
    key === hint.accountId + ":" + hint.assetId &&
    (!plan.strategy.scopeKey.startsWith("account:") || plan.strategy.scopeKey === "account:" + hint.accountId);
  const threshold = plan.strategy.calculationParameters?.trimDriftThresholdPct;
  const immediate = order && order.principalMinor > 0 ? order : undefined;
  const shares = (buy: NonNullable<typeof order>) => !quote || buy.quantity === null
    ? t("수량 미확정", "Quantity unknown") : formatBuyQuantity(buy, quote, t);
  const quantity = !quote ? t("수량 미확정", "Quantity unknown") : sale
    ? sale.quantity.toLocaleString("ko-KR",{maximumFractionDigits:8}) + (quote.unit === "gram" ? "g" : t("주", sale.quantity === 1 ? " share" : " shares"))
    : <>
      {immediate && <span>{conditional && t("지금 ", "Now ")}{shares(immediate)}</span>}
      {conditional && <span>{t("결제 후 ", "After settlement ")}{shares(conditional)}</span>}
    </>;
  const title = instrumentLabel(row);
  const action = sale ? t("매도 기록","Record sale") : t("매수 기록","Record buy");
  const orders = sale ? [{phase:"sale" as const, quantity:sale.quantity, principalMinor:undefined}] : [
    ...(immediate ? [{phase:"immediate" as const, ...immediate}] : []),
    ...(conditional && conditional.principalMinor > 0 ? [{phase:"settlement" as const, ...conditional}] : []),
  ];
  return <article className={s.order} data-side={sale ? "sell" : "buy"} data-marked={marked} aria-label={title}>
    <header>
      <i aria-hidden style={{background:mobileAllocationColor(0, colorKey)}}/>
      <div>
        <h4 title={row.name}>{title}</h4>
        {showAccount && <small>{row.accountName}</small>}
        <small>{quantity}{comparable && <> · <em>{gap > 0 ? t("비중 초과","Overweight")
          : gap < 0 ? t("비중 부족","Underweight") : t("목표 비중","At target")}</em></>}</small>
      </div>
      <div>
        <strong>{formatWon(amount)}</strong>
        <small>{Number.isFinite(current) ? current.toFixed(1)+"%" : "—"} / {t("목표","Target")} {comparable ? Number(target.toFixed(1))+"%" : "—"}</small>
      </div>
    </header>
    {comparable && <div className={s.weight} aria-hidden>
      <i style={{width:100 * current / scale + "%"}}/><span style={{left:100 * target / scale + "%"}}/>
    </div>}
    <p>
      {comparable ? gap === 0 ? t("목표 비중과 같아요.", "At the target weight.") : <>
        {t("목표보다 ","")}<b>{Math.abs(gap).toFixed(1)}%p {gap > 0 ? t("높아요.", "above target.") : t("낮아요.", "below target.")}</b>
      </> : t("목표와 비교할 수 없어요.","Weight comparison unavailable.")}
      <span>{sale ? t("매도 후 예상 비중은 ","Weight after selling ") : t("매수 후 예상 비중은 ","Weight after buying ")}
        <strong>{after == null ? t("미확인","unknown") : after.toFixed(1)+t("%예요.","%")}</strong></span>
    </p>
    <details>
      <summary>{t("계산 근거","Calculation details")}</summary>
      {title !== row.name && <div><span>{t("종목명","Holding")}</span><b>{row.name}</b></div>}
      <div><span>{t("배분 기준 단가","Reference price")}</span><b>{quote ? formatOrderUnitPrice(quote, t) : "—"}</b></div>
      <div><span>{t("거래 단위","Order unit")}</span><b>{!quote ? "—" : quote.unit === "gram" ? "1g" : rule.kind === "whole"
        ? t("1주 단위","Whole shares") : rule.kind === "fractional-amount" && !sale ? t("금액 주문 · 수량 미확정","Amount order · quantity unknown") : t("소수점 허용","Fractional shares")}</b></div>
      {comparable && (sale && target > 0
        ? <div><span>{t("추가금 반영 후 상대 초과율","Relative excess after deposit")}</span><b>{row.driftRatioPct != null && Number.isFinite(row.driftRatioPct) ? row.driftRatioPct.toFixed(1)+"%" : "—"}
          {threshold != null && <> · {t("기준","Threshold")} {threshold}%</>}</b></div>
        : <div><span>{t("목표까지 필요한 비중","Gap to target")}</span><b>{Math.abs(gap).toFixed(1)}%p</b></div>)}
      {row.currency === "USD" && <div><span>{t("평가환율","Valuation rate")}</span><b>{basis?.usdKrw == null ? "—" : "$1 = "+basis.usdKrw.toLocaleString("en-US",{maximumFractionDigits:8})+t("원"," KRW")}</b></div>}
      {canRecord && !recordable && <div>{t("기록할 계좌와 보유 종목을 확인해 주세요.","Check the account and holding before recording a trade.")}</div>}
      {!sale && immediate && conditional && <div><span>{t("지금 매수","Buy now")}</span><b>{formatWon(immediate.principalKrw)}</b></div>}
      {!sale && conditional && <div><span>{t("결제 후 매수","Buy after settlement")}</span><b>{formatWon(conditional.principalKrw)}</b></div>}
    </details>
    <div className={s.actions}>
      {recordable && openTrade && quote && orders.map(({phase, quantity, principalMinor}) =>
        <Button key={phase} variant="bare" type="button" aria-haspopup="dialog" onClick={e => openTrade(e.currentTarget, {
          ...hint, orderDraft:{key, phase, quantity, principalMinor, currency:quote.currency, unit:quote.unit, rule:rule.kind},
        })}>{phase === "settlement" ? t("결제 후 매수 기록","Record later buy")
          : orders.length > 1 ? t("지금 매수 기록","Record immediate buy") : action}</Button>)}
      <Button variant="bare" type="button" aria-pressed={marked} onClick={toggle}>
        {marked ? t("✓ 주문 표시됨", "✓ Marked") : t("주문 표시", "Mark order")}
      </Button>
    </div>
  </article>;
}

export function ContributionPlan({headingRef, ...props}: Props) {
  const {plan, formatWon} = props;
  const {strategy, sizing, plannedPrincipalKrw, settlementPrincipalKrw, minimumShortfallKrw} = plan;
  const {t} = useI18n();
  const {settings, marks, setMarks} = useContributionOrderPlan();
  const byKey = new Map(plan.rows.map(item => [item.row.allocationKey, item]));
  const sales = new Map(plan.sales.map(sale => [sale.key, sale]));
  const deferredSales = new Set(plan.deferredSales.map(({row}) => row.allocationKey));
  const selling: Line[] = [], buying: Line[] = [];
  const unsized: ContributionOrderRow[] = [];
  for (const row of strategy.rows) {
    const holding = byKey.get(row.allocationKey);
    if (!holding) continue;
    const sale = sales.get(row.allocationKey);
    if (sale) selling.push({sale, holding, amount:sale.principalKrw, key:"sell:" + sale.key});
    if (holding.plannedPrincipalKrw !== null && holding.plannedPrincipalKrw > 0) {
      buying.push({holding, amount:holding.plannedPrincipalKrw, key:"buy:" + row.allocationKey});
    } else if (row.allocationKrw > 0 || (!sale && (row.trimAmountKrw > 0 || deferredSales.has(row.allocationKey)))) unsized.push(holding);
  }
  const count = selling.length + buying.length;
  const minimum = strategy.calculationParameters?.minimumExecutionRatioPct ?? strategy.effectiveMinimumRatioPct;
  const signature = JSON.stringify([strategy.scopeKey, strategy.serviceDate, strategy.policyVersion, strategy.cashAmountKrw,
    minimum, props.basis?.executionPolicy?.excludedSellKeys, settings.rules,
    [...selling, ...buying].map(({key, amount, sale, holding}) => [key, amount, sale?.quantity, holding.order?.quantity, holding.conditional?.quantity, holding.conditional?.principalMinor])]);
  function toggle(key: string) {
    setMarks(previous => {
      const lines = new Set(previous?.plan === signature ? previous.lines : []);
      if (lines.has(key)) lines.delete(key); else lines.add(key);
      return {plan:signature, lines};
    });
  }
  const partial = unsized.some(({row, plannedPrincipalKrw}) => row.allocationKrw > 0 && plannedPrincipalKrw === null);
  const money = (n: number | null) => n == null ? "—" : formatWon(n);
  const buyLabel = plannedPrincipalKrw === null ? t("목표 매수액", "Buy target") : partial ? t("매수 소계", "Buy subtotal") : t("매수 합계", "Total buys");
  return <section className={s.plan}>
    <header>
      <h3 tabIndex={-1} ref={headingRef}>{t("추가 투자금","New investment")}</h3>
      <strong>{formatWon(strategy.cashAmountKrw)}</strong>
      <div className={s.funding}>
        <span>{plan.netSaleProceedsKrw ? t("예상 순매도대금","Net sale proceeds") : t("매도 후 재투자","Reinvest sales")}<b>{money(plan.netSaleProceedsKrw)}</b></span>
        <span>{buyLabel}<b>{formatWon(plannedPrincipalKrw ?? strategy.totalAllocatedKrw)}</b></span>
        <span>{t("남는 현금","Cash left")}<b>{money(plan.unusedAmountKrw)}</b></span>
      </div>
      <div className={s.ratio}>
        <span>{t("최소 매수","Minimum buy")} {Number.isFinite(minimum) ? minimum+"%" : "—"}</span>
        <span>{t("체결 완료","Filled")} <b>{count ? t("미확인","Unknown") : "—"} / {count}</b></span>
      </div>
      {sizing && settlementPrincipalKrw > 0 && <p>{t("지금 매수","Buy now")} {formatWon(sizing.principalKrw)} · {t("결제 후 매수","After settlement")} {formatWon(settlementPrincipalKrw)}</p>}
      {(partial || plannedPrincipalKrw === null) && <p>{t("수량 미확정 · 주문 기준을 확인해 주세요.", "Sizing incomplete · check order details.")}</p>}
      {minimumShortfallKrw !== null && minimumShortfallKrw >= 1 && <p>{t("최소 매수액까지 ","Below the minimum by ")}<b>{formatWon(minimumShortfallKrw)}</b>{t(" 부족해요.",".")}</p>}
    </header>
    {!count && !unsized.length && <p>{t("현재 금액과 거래 단위에 맞는 종목이 없어요. 금액이나 소수점 거래 설정을 바꿔 보세요.","No trades fit the amount and increments. Try another amount or adjust fractional trading.")}</p>}
    {[selling, buying].map((lines, i) => lines.length > 0 && <section key={i}>
      <h3>{i === 0 ? t("먼저 줄일 종목","Reduce first") : t("추가 매수 배분","Additional buys")}
        <span>{formatWon(lines.reduce((sum, line) => sum + line.amount, 0))}</span></h3>
      {lines.map(line => <OrderCard {...props} key={line.key} line={line}
        rule={settings.rules[line.holding.row.allocationKey] ?? defaultContributionOrderRule}
        marked={marks?.plan === signature && marks.lines.has(line.key)} toggle={() => toggle(line.key)}/>)}
    </section>)}
    {unsized.map(({row, quote, plannedPrincipalKrw}) => {
      const sale = row.trimAmountKrw > 0 || deferredSales.has(row.allocationKey);
      return <p key={row.allocationKey}>
        {instrumentLabel(row)}{props.showAccount && " · " + row.accountName} · {sale ? t("매도","Sell") : t("매수","Buy")}{" "}
        {plannedPrincipalKrw === null || !quote || (sale && quote.quantity == null)
          ? t("수량 미확정","Quantity unknown") : quote.unit === "gram" ? "0g" : t("0주","0 shares")}
      </p>;
    })}
    <p>{plan.approximateReinvestment && t("근사 계산 · ", "Approximate · ")}{t("배분 기준 단가 · 매매 금액은 수수료 제외", "Reference prices · fees excluded from principal")}<br/>
      {t("주문 표시는 이 화면의 메모예요. 실제 주문을 전송하지 않아요. 체결 기록은 배분안에 자동 연결되지 않아요.",
        "Marks are temporary notes. No orders are sent. Trade records are not linked to this plan.")}</p>
  </section>;
}
