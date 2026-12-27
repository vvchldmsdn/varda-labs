"use client";

import type { CSSProperties, Ref } from "react";
import { useV42 } from "./v42/mobile";
import { useI18n } from "@/components/i18n/locale-provider";
import type { ReadyContribution } from "@/lib/cairn-v2/planning-contract";
import type { ContributionOrderBasis } from "@/lib/cairn-v2/contribution-order-plan";
import { useContributionOrderResult } from "./contribution-order-context";
import s from "./v38-investment-sheet.module.css";

export function MobileInvestmentSummary({result, basis, formatWon, headingRef}: {
  result: ReadyContribution; basis?: ContributionOrderBasis; headingRef: Ref<HTMLHeadingElement>; formatWon: (amount: number) => string;
}) {
  const {t} = useI18n();
  const plan = useContributionOrderResult(result, basis);
  const money = (value: number | null) => value === null ? "—" : formatWon(value);
  const now = plan.sizing?.principalKrw ?? null;
  const later = plan.sizing ? plan.settlementPrincipalKrw : null;
  const provisional = plan.plannedPrincipalKrw === null;
  const partial = plan.rows.some(({row, plannedPrincipalKrw}) => row.allocationKrw > 0 && plannedPrincipalKrw === null);
  const minimum = result.calculationParameters?.minimumExecutionRatioPct ?? result.effectiveMinimumRatioPct;
  const total = Math.round(plan.plannedPrincipalKrw ?? result.totalAllocatedKrw).toLocaleString("ko-KR");
  const tension=useV42();
  if (tension) return <section className="tiGlass tiSummary">
    <h3 ref={headingRef} tabIndex={-1}>{t("추가 투자금", "New investment")}</h3>
    <strong>{formatWon(result.cashAmountKrw)}</strong>
    <div className="tiLine"><span>{t("최소 매수 비율", "Minimum buy")}</span><b>{Number.isFinite(minimum)?minimum+"%":"—"}</b></div>
    <div className="tiLine"><span>{t("매도 후 순수입", "Net sale proceeds")}</span><b>{money(plan.netSaleProceedsKrw)}</b></div>
    <div className="tiLine" data-total><span>{provisional ? t("배분 목표 · 수량 미확정","Target · sizing unavailable") : partial ? t("예상 매수 원금 소계","Planned purchase subtotal") : t("예상 매수 원금","Planned purchases")}</span><b>{formatWon(plan.plannedPrincipalKrw??result.totalAllocatedKrw)}</b></div>
    <div className="tiLine"><span>{t("지금 매수", "Buy now")}</span><b>{money(now)}</b></div>
    <div className="tiLine"><span>{t("결제 후 매수", "After settlement")}</span><b>{money(later)}</b></div>
    <div className="tiLine"><span>{t("이번 미사용","Unused this time")}</span><b>{money(plan.unusedAmountKrw)}</b></div>
    {!!plan.minimumShortfallKrw && <p>{t("최소 매수 목표까지", "Below the minimum by")} {formatWon(plan.minimumShortfallKrw)}{t(" 부족해요.", ".")}</p>}
    <p>{t("배분 계산 결과예요. 주문이나 매매 기록은 생성되지 않아요.","This plan does not place orders or record trades.")}</p>
  </section>;
  return <div className={s.result}>
    <h3 ref={headingRef} tabIndex={-1}>{provisional ? t("배분 목표 · 수량 미확정", "Target purchases") : partial ? t("예상 매수 원금 소계", "Confirmed purchase subtotal") : t("예상 매수 원금", "Planned purchases")}</h3>
    <strong className={s.total} style={{"--digits":total.length} as CSSProperties}>{total}<small>{t("원","KRW")}</small></strong>
    <p className={s.basis}><span>{t("추가", "Budget")} {formatWon(result.cashAmountKrw)}</span>{Number.isFinite(minimum) && <span>{t("최소 매수", "Minimum buy")} {minimum}%</span>}</p>
    <dl className={s.funding}><div><dt>{t("지금 매수", "Buy now")}</dt><dd>{money(now)}</dd></div><div><dt>{t("결제 후 매수", "After settlement")}</dt><dd>{money(later)}</dd></div></dl>
    <div className={s.line} aria-hidden>{!!now && <i style={{flex:now}}/>}{!!later && <b style={{flex:later}}/>}</div>
    <div className={s.unused}><span>{t("이번 미사용","Unused this time")}</span><strong>{money(plan.unusedAmountKrw)}</strong></div>
    {!!plan.minimumShortfallKrw && <p className={s.note}>{t("최소 매수 목표까지", "Below the minimum by")} {formatWon(plan.minimumShortfallKrw)}{t(" 부족해요.", ".")}</p>}
  </div>;
}
