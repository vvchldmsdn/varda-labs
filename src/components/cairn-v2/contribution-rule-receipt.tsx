"use client";
import { useV42 } from "./v42/mobile";
import { Button } from "@/components/cairn-ui";

import { ChevronDown } from "lucide-react";
import mobile from "./v38-investment-sheet.module.css";
import { useI18n } from "@/components/i18n/locale-provider";
import type { ContributionEvidence } from "@/lib/additional-contribution-modifiers";
import type { ContributionOrderBasis } from "@/lib/cairn-v2/contribution-order-plan";
import type { ContributionOrderRow } from "@/lib/cairn-v2/contribution-order-result";
import type { ReadyContribution } from "@/lib/cairn-v2/planning-contract";
import { instrumentLabel } from "@/lib/instrument-display";
import { useContributionOrderResult } from "./contribution-order-context";
import { formatBuyQuantity, formatOrderUnitPrice } from "./contribution-order-display";
import styles from "./contribution-rule-receipt.module.css";

type Row = ReadyContribution["rows"][number];
type Rule = Row["ruleSteps"][number]["rule"];
type Translate = (ko: string, en: string) => string;
type Amount = (value: number) => string;
const ruleNames: Record<Rule | "performance" | "regime" | "event", [string, string]> = {
  regime: ["시장 국면", "Market conditions"],
  event: ["뉴스·이벤트", "News and events"],
  ma120: ["120일선 감액", "120-day MA adjustment"],
  fx: ["원·달러 환율", "USD/KRW"],
  rc: ["종목 위험 기여도", "Holding risk contribution"],
  performance: ["성과 점검", "Performance"],
  minimum: ["목표 여력 보충", "Allocation top-up"],
};
const movingAverageReasons: Record<Row["maAdjustmentReason"], [string, string]> = {
  above_or_at_ma120: ["현재가가 120일선 이상", "Price at or above the 120-day MA"],
  below_ma120_buffer: ["120일선 하회 · 3% 이내 완충 구간", "Below the MA within the 3% buffer"],
  below_ma120_full_adjustment: ["120일선보다 3% 이상 낮아 전체 감액 적용", "At least 3% below the MA, full reduction applied"],
  asset_class_exempt: ["이동평균 조정 제외 자산", "Asset exempt from the MA adjustment"],
  asset_rule_disabled: ["이동평균 조정 꺼짐", "MA adjustment switched off"],
  evidence_unavailable: ["비교 가능한 120일선 자료 부족", "Comparable 120-day MA data unavailable"],
};
const saleReasons: Record<Row["trimReason"], [string, string]> = {
  target_unset: ["목표 비중 미설정", "Target weight unset"],
  eligible_overweight: ["목표 대비 초과 비중 매도", "Trim above target weight"],
  eligible_zero_target_exit: ["목표 비중 0%로 매도", "Sell at a 0% target"],
  not_overweight: ["매도 기준 비중 미만", "Below the sale threshold"],
  loss_position: ["평가손실로 매도 제외", "Sale excluded due to a loss"],
  target_zero_but_loss: ["목표 비중 0% · 평가손실로 매도 제외", "0% target · sale excluded due to a loss"],
  cost_basis_unavailable: ["매입원가 미확인으로 매도 제외", "Sale excluded without a verified cost basis"],
  target_zero_cost_basis_unavailable: ["목표 비중 0% · 매입원가 미확인으로 매도 제외", "0% target · sale excluded without a verified cost basis"],
  user_sale_excluded: ["사용자가 매도 제외", "Excluded from sales for this calculation"],
};
const fxReasons: Record<string, [string, string]> = {
  portfolio_fx_exposure_unclassified: ["계좌 내 일부 자산의 환노출 분류 미확인", "Currency exposure unclassified for some holdings"],
  fx_less_than_60_observations: ["환율 관측 60회 미만", "Fewer than 60 FX observations"],
  fx_stale_or_missing: ["최근 환율 자료 부족", "Recent FX data unavailable"],
  funding_currency_policy_undefined: ["투자금의 환율 기준 미확인", "No FX basis for this funding currency"],
  no_new_conversion_required: ["같은 통화로 매수", "Funded in the same currency"],
  reverse_conversion_policy_unavailable: ["달러를 원화로 바꿀 때의 감액 기준 없음", "No reduction rule for converting USD to KRW"],
  exposure_unclassified: ["종목의 환노출 분류 미확인", "Holding currency exposure unclassified"],
};
const multiple = (n: number) => "×" + n.toLocaleString("ko-KR", {minimumFractionDigits: 2, maximumFractionDigits: 4});
const signedAmount = (n: number, format: Amount) => (n > 0 ? "+" : n < 0 ? "−" : "") + format(Math.abs(n));

function evidenceForStep(step: Row["ruleSteps"][number], row: Row, result: ReadyContribution, t: Translate, risk?: ContributionEvidence<number>): string {
  const {rule, deltaKrw} = step;
  const breakdown = row.modifierBreakdown;
  switch (rule) {
    case "ma120": {
      const ma = row.ma120Evidence;
      const reason = movingAverageReasons[row.maAdjustmentReason];
      return [
        reason ? t(...reason) : "",
        ma?.distanceFromMaPct == null ? "" : t(`120일선 대비 ${ma.distanceFromMaPct.toFixed(2)}%`, `${ma.distanceFromMaPct.toFixed(2)}% vs MA`),
        Number.isFinite(row.maEffectiveMultiplier) ? t(`기본 배분에 ${multiple(row.maEffectiveMultiplier)} 적용`, `Base allocation ${multiple(row.maEffectiveMultiplier)}`) : "",
        ma?.ma120 == null ? "" : t(`120일선 ${ma.ma120.toLocaleString("ko-KR", {maximumFractionDigits:4})} ${row.currency ?? ""}`, `MA ${ma.ma120.toLocaleString("en-US", {maximumFractionDigits:4})} ${row.currency ?? ""}`),
        ma?.latestWindowPriceDate ?? "",
      ].filter(Boolean).join(" · ") || t("120일선 계산 근거 미확인", "MA details unavailable");
    }
    case "minimum":
      if (/_v(?:[89]|10)$/.test(result.calculationPolicy?.version ?? "")) return t("남은 목표 여력 안에서 보충해요. 감액이 적은 종목이 우선이고, 같은 배수면 남은 여력에 비례해요.", "Top up within target headroom. Smaller reductions go first, with peers sharing in proportion to remaining room.");
      if (deltaKrw > 0) {
        const pct = result.calculationParameters?.minimumExecutionRatioPct ?? result.effectiveMinimumRatioPct;
        return result.priorityProceedsKrw > 0
          ? t("재투자할 매도대금과 새 투자금의 최소 매수액을 채우도록 보충", "Top-up toward reinvesting the sale proceeds and the minimum share of new money")
          : Number.isFinite(pct) ? t(`최소 매수비율 ${pct}%에 맞춰 보충`, `Top-up toward the ${pct}% minimum buy ratio`) : t("최소 매수비율에 맞춰 보충", "Top-up toward the minimum buy ratio");
      }
      if (!result.modifierEvidence && !breakdown) return t("추가 배분 없음", "No top-up");
      if (breakdown?.topupEligible) return t("보충 대상 · 감액 비율이 낮은 순, 동률이면 남은 부족액 순", "Smaller percentage reductions first, then larger remaining gaps");
      return (breakdown?.topupBlockers ?? []).map(reason => {
        if (reason === "no_buy_allocation") return t("기본 매수 대상 아님", "No base buy allocation");
        if (reason === "target_gap_filled") return t("목표 부족액 소진", "Target gap filled");
        if (reason === "ma_not_eligible") return t("120일선 보충 조건 미달", "MA top-up condition unmet");
        if (reason === "penalty_below_threshold") return t("종합 매수 배수 0.85 미만", "Combined multiplier below 0.85");
        return t("보충 조건 미충족", "Top-up condition unmet");
      }).join(" · ") || t("추가 배분 없음", "No top-up");
  }
  const factor = breakdown?.multipliers?.[rule];
  if (factor?.status === "not_applicable") return t("적용 대상 아님", "Exempt");
  if (!factor || factor.status !== "ready") {
    const reason = rule === "fx" && factor?.reason && fxReasons[factor.reason];
    if (reason) return t(...reason);
    return deltaKrw === 0 ? t("자료 부족 · 배수 미적용", "Insufficient evidence · no adjustment") : t("적용 배수 미확인", "Multiplier details unavailable");
  }
  const fx = result.modifierEvidence?.fx;
  if (rule === "fx" && fx?.status === "ready") {
    return [multiple(factor.value),
      fx.value.trendMult == null ? "" : t(`환율 추세 ${multiple(fx.value.trendMult)}`, `FX trend ${multiple(fx.value.trendMult)}`),
      fx.value.percentile == null ? "" : t(`최근 ${fx.value.percentileLookback ?? fx.value.observationCount}개 환율 중 ${Math.round(fx.value.percentile)}백분위`, `Percentile ${Math.round(fx.value.percentile)} over ${fx.value.percentileLookback ?? fx.value.observationCount} FX observations`),
    ].filter(Boolean).join(" · ");
  }
  if (rule === "rc" && risk?.status === "ready") {
    const exposurePct = (risk.value * 100).toLocaleString("en-US", { maximumFractionDigits: 2 });
    return t(`위험 기여도 ${exposurePct}% · 목표 비중 ${row.targetWeightPct}% · ${multiple(factor.value)} 적용`, `Risk contribution ${exposurePct}% · target weight ${row.targetWeightPct}% · ${multiple(factor.value)}`);
  }
  return multiple(factor.value);
}

const manualSignLabels: Record<"loss" | "gain" | "flat" | "nonnegative", [string, string]> = {
  loss: ["직접 선택 · 평가손실", "Manual selection · loss"],
  gain: ["직접 선택 · 평가수익", "Manual selection · gain"],
  flat: ["직접 선택 · 보합", "Manual selection · breakeven"],
  nonnegative: ["직접 선택 · 수익 또는 보합", "Manual selection · gain or flat"],
};

const orderIssues: Record<NonNullable<ContributionOrderRow["issue"]>, [string, string]> = {
  no_matching_sale_account: ["같은 계좌에 결제될 매도대금 없음", "No sale proceeds settling in this account"],
  no_sized_buy: ["예산·주문 단위 적용 후 매수 수량 없음", "No buy quantity under the budget and order terms"],
  basis_unavailable: ["주문 기준 미확인", "Order basis unavailable"],
  quote_unavailable: ["단가·환율·단위 확인 필요", "Check price, FX or unit"],
  check_terms: ["주문 조건 확인 필요", "Check order terms"],
};

type HoldingDrill = { asset: string | null; select: (key: string | null) => void };

function AllocationRow({holding, result, showAccount, showTiming, formatWon, risk, drill, maxBuy}: {
  maxBuy?: number;
  holding: ContributionOrderRow; result: ReadyContribution; showAccount: boolean; showTiming: boolean; formatWon: Amount;
  risk?: ContributionEvidence<number>;
  drill?: HoldingDrill;
}) {
  const { t } = useI18n();
  const {row, quote, order, conditional, issue, plannedPrincipalKrw} = holding;
  const steps = row.ruleSteps ?? [];
  const changes = steps.filter(step => step.deltaKrw !== 0);
  const unchanged = steps.filter(step => step.deltaKrw === 0);
  const hasPlan = row.strategicAllocationKrw > 0 || row.allocationKrw > 0 || (plannedPrincipalKrw ?? 0) > 0;
  const sizingDelta = plannedPrincipalKrw === null ? null : plannedPrincipalKrw - row.allocationKrw;
  const immediate = order && order.principalMinor > 0 ? order : undefined;
  const split = Boolean(immediate && conditional);
  const saleReason = saleReasons[row.trimReason];

  const label = <>
      <span className={styles.identity}><strong>{instrumentLabel(row)}</strong>{showAccount && <small>{row.accountName}</small>}</span>
      <span className={styles.final}>{hasPlan
        ? (plannedPrincipalKrw === null ? t("수량 미확정", "Sizing unavailable") : formatWon(plannedPrincipalKrw))
        : t("매수 배분 없음", "No buy allocation")}</span>
      {!drill?.asset && <ChevronDown className={styles.chevron} size={16} aria-hidden />}
      {(immediate || conditional || issue) && <span className={styles.orders} data-order-quantity>
        {quote && immediate && <span>{showTiming && t("지금 ", "Now ")}{formatBuyQuantity(immediate, quote, t)}{split && " · " + formatWon(immediate.principalKrw)}</span>}
        {quote && conditional && <span>{showTiming && t("결제 후 ", "After settlement ")}{formatBuyQuantity(conditional, quote, t)}{split && " · " + formatWon(conditional.principalKrw)}</span>}
        {issue && <span>{t(...orderIssues[issue])}</span>}
      </span>}
    </>;
  const contents = <div className={styles.body}>
      {quote && hasPlan && <p>{formatOrderUnitPrice(quote, t)}</p>}
      {hasPlan && <dl className={styles.amounts} aria-label={t("예상 원금 계산 내역","Principal calculation")}>
        {Number.isFinite(row.strategicAllocationKrw) && (changes.length > 0 || row.strategicAllocationKrw !== row.allocationKrw) &&
          <div><dt>{t("기본 배분액", "Base allocation")}</dt><dd>{formatWon(row.strategicAllocationKrw)}</dd></div>}
        {changes.map(step => <div key={step.rule}>
          <dt>{t(...ruleNames[step.rule])}</dt>
          <dd className={step.deltaKrw < 0 ? styles.cut : styles.extra}>{signedAmount(step.deltaKrw, formatWon)}</dd>
          <dd className={styles.evidence}>{drill?.asset
            ? <details><summary>{t("계산 근거", "Calculation details")}</summary>{evidenceForStep(step, row, result, t, risk)}</details>
            : evidenceForStep(step, row, result, t, risk)}</dd>
        </div>)}
        <div><dt>{t("수량 조정 전 배분액", "Allocation before sizing")}</dt><dd>{formatWon(row.allocationKrw)}</dd></div>
        {plannedPrincipalKrw !== null && sizingDelta !== null && sizingDelta !== 0 && <>
          <div><dt>{t("주문 수량 조정", "Order sizing adjustment")}</dt><dd>{signedAmount(sizingDelta, formatWon)}</dd></div>
          <div className={styles.sum}><dt>{t("예상 매수 원금", "Estimated buy principal")}</dt><dd>{formatWon(plannedPrincipalKrw)}</dd></div>
        </>}
      </dl>}
      {row.buyHold && <p>{t("추가매수 보류가 설정되어 있어요.", "Additional purchases are on hold for this holding.")}</p>}
      {!row.buyHold && row.buyExcluded && row.targetWeightPct > 0 && row.trimAmountKrw === 0 && <p>{t("이번 회차의 매수 대상에서 제외했어요.", "This holding is excluded from purchases in this plan.")}</p>}
      {row.manualPnlSign && manualSignLabels[row.manualPnlSign] && <p>{t(...manualSignLabels[row.manualPnlSign])}</p>}
      {row.saleBucket && <p>{row.saleBucket === "B"
        ? t("이 매도대금은 결제 후 현금으로 남겨요.", "These sale proceeds stay in cash after settlement.")
        : t("이 매도대금은 결제 후 재투자할 예산에 더해요.", "These sale proceeds fund purchases after settlement.")}</p>}
      {!row.manualPnlSign && row.saleBucket === "B" && row.unrealizedReturnPct === null && <p>{t("매입원가 미확인", "Cost basis unavailable")}</p>}
      {(row.trimAmountKrw > 0 || (saleReason && row.trimReason !== "not_overweight")) &&
        <p>{saleReason ? t(...saleReason) : t("매도 예정액", "Planned sale")} {row.trimAmountKrw > 0 && formatWon(row.trimAmountKrw)}</p>}
      {unchanged.length > 0 && <details className={styles.neutral}>
        <summary>{t("금액이 바뀌지 않은 규칙", "Rules with no change")}</summary>
        <dl>{unchanged.map(step => <div key={step.rule}>
          <dt>{t(...ruleNames[step.rule])}</dt><dd>{evidenceForStep(step, row, result, t, risk)}</dd>
        </div>)}</dl>
      </details>}
    </div>;
  if (drill && row.allocationKey) {
    const key = row.allocationKey;
    if (drill.asset === key) return <section className={styles.assetDetail} data-v16-asset-detail>
      <Button variant="bare" type="button" data-v16-back onClick={() => drill.select(null)}>← {t("계산 결과로 돌아가기", "Back to results")}</Button>
      <h3>{instrumentLabel(row)}</h3>
      {plannedPrincipalKrw !== null && <strong>{formatWon(plannedPrincipalKrw)}</strong>}
      {quote && immediate && <p>{t("지금 매수", "Buy now")} · {formatBuyQuantity(immediate, quote, t)}</p>}
      {quote && conditional && <p>{t("결제 후 매수", "Buy after settlement")} · {formatBuyQuantity(conditional, quote, t)}</p>}
      {contents}
    </section>;
    return <Button variant="bare" type="button" data-v16-asset-link data-holding-key={key} onClick={() => drill.select(key)}>{label}
      {maxBuy != null && maxBuy > 0 && plannedPrincipalKrw != null && <i aria-hidden className={mobile.allocationLine} style={{width: (plannedPrincipalKrw / maxBuy * 100) + "%"}}/>}
    </Button>;
  }
  return <details className={styles.holding}><summary data-holding-key={row.allocationKey}>{label}</summary>{contents}</details>;
}

export function ContributionRuleReceipt({result, basis, showAccount, formatWon, drill, mobileSheet = false}: {
  mobileSheet?: boolean;
  result: ReadyContribution; basis?: ContributionOrderBasis; showAccount: boolean; formatWon: Amount;
  drill?: HoldingDrill;
}) {
  const { t } = useI18n();
  const compact = useV42() && mobileSheet;
  const {strategy, rows, sizing, sales, settlementPrincipalKrw} = useContributionOrderResult(result, basis);
  const showTiming = (sizing?.principalKrw ?? 0) > 0 && settlementPrincipalKrw > 0;
  const isActive = ({row, plannedPrincipalKrw}: ContributionOrderRow) =>
    row.strategicAllocationKrw > 0 || row.allocationKrw > 0 || (plannedPrincipalKrw ?? 0) > 0;
  const active = rows.filter(isActive);
  const maxBuy = mobileSheet ? Math.max(0,...active.map(holding => holding.plannedPrincipalKrw ?? 0)) : undefined;
  const other = rows.filter(row => !isActive(row));
  const riskByKey = new Map((basis?.executionPolicy?.rows ?? result.executionPolicy?.rows ?? [])
    .map(input => [input.allocationKey, input.riskContribution]));
  const renderHolding = (holding: ContributionOrderRow) => <AllocationRow key={holding.row.allocationKey} holding={holding} maxBuy={maxBuy}
    result={strategy} drill={drill} showAccount={showAccount} showTiming={showTiming} formatWon={formatWon} risk={riskByKey.get(holding.row.allocationKey)} />;
  const heading = t("종목별 예상 매수", "Estimated buys by holding");
  const selected = drill?.asset ? rows.find(({row}) => row.allocationKey === drill.asset) : undefined;
  if (selected) return renderHolding(selected);
  const saleQuotes = compact && sales.length ? new Map(basis?.rows.map(row => [row.key, row])) : null;
  return <>
    {saleQuotes && <section className="tiTrades">
      <h3>{t("매도", "Sales")} <small>{t("수수료 차감 전", "Before fees")}</small></h3>
      {sales.map(sale => {
        const quote = saleQuotes.get(sale.key);
        return <div className="tiLine" key={sale.key}>
          <b>{quote ? instrumentLabel(quote) : t("종목 미확인", "Unknown holding")}{showAccount && quote && <small>{quote.accountName}</small>}</b>
          <span>{!quote ? "—" : quote.unit === "gram" ? sale.quantity+"g" : sale.quantity+t("주"," shares")}</span>
          <b>{formatWon(sale.principalKrw)}</b>
        </div>;
      })}
    </section>}
    <section className={compact ? styles.receipt+" tiTrades" : styles.receipt} aria-label={heading}>
      <h3>{compact ? t("매수","Purchases") : heading}</h3>
      {strategy.minimumExecutionSatisfied === false &&
        <p className={styles.note}>{t("보충 가능한 종목의 매수 한도까지 배분했어요.", "Eligible holdings have reached their top-up capacity.")}</p>}
      <div className={styles.holdings}>{active.map(renderHolding)}</div>
      {other.length > 0 && <details className={styles.other}><summary>{t(`매수 배분이 없는 종목 ${other.length}개`, `Holdings without buys (${other.length})`)}</summary>{other.map(renderHolding)}</details>}
    </section>
  </>;
}
