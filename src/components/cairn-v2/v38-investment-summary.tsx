"use client";

import type { CSSProperties, Ref } from "react";
import { useV42 } from "./v42/mobile";
import { useI18n } from "@/components/i18n/locale-provider";
import type { ReadyContribution } from "@/lib/cairn-v2/planning-contract";
import type { ContributionOrderBasis } from "@/lib/cairn-v2/contribution-order-plan";
import { useContributionOrderResult } from "./contribution-order-context";
import { ContributionPlan } from "./contribution-plan";
import s from "./v38-investment-sheet.module.css";

export function MobileInvestmentSummary({result, basis, formatWon, headingRef, showAccount = false, canRecord = false, tracked = false}: {
  result: ReadyContribution; basis?: ContributionOrderBasis; headingRef: Ref<HTMLHeadingElement>; formatWon: (amount: number) => string;
  showAccount?: boolean; canRecord?: boolean; tracked?: boolean;
}) {
  const {t} = useI18n();
  const plan = useContributionOrderResult(result, basis);
  const tension = useV42();
  if (tension) return <ContributionPlan plan={plan} basis={basis} formatWon={formatWon} headingRef={headingRef}
    showAccount={showAccount} canRecord={canRecord} tracked={tracked}/>;
  const money = (value: number | null) => value === null ? "—" : formatWon(value);
  const now = plan.sizing?.principalKrw ?? null;
  const later = plan.sizing ? plan.settlementPrincipalKrw : null;
  const provisional = plan.plannedPrincipalKrw === null;
  const partial = plan.rows.some(({row, plannedPrincipalKrw}) => row.allocationKrw > 0 && plannedPrincipalKrw === null);
  const minimum = result.calculationParameters?.minimumExecutionRatioPct ?? result.effectiveMinimumRatioPct;
  const total = Math.round(plan.plannedPrincipalKrw ?? result.totalAllocatedKrw).toLocaleString("ko-KR");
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
