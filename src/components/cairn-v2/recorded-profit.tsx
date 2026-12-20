"use client";

import { InfoDisclosure } from "@/components/cairn-ui";
import { useI18n } from "@/components/i18n/locale-provider";
import type { PerformancePoint } from "@/lib/cairn-v2/period-performance";
import styles from "./history-detail.module.css";

export function RecordedProfit({point,included}:{point:PerformancePoint;included:boolean}) {
  const {locale,t} = useI18n();
  const row = point.recorded;
  if (!row) return included ? <p className={styles.note}>{t("기초 평가와 거래 근거를 확인해 주세요.","Check the opening valuation and trades.")}</p> : null;
  const money = (amount:number|null) => amount === null ? "—" : amount.toLocaleString(locale,{maximumFractionDigits:0})+t("원"," KRW");
  const lines = [
    [t("기초 평가","Opening"),row.opening],[t("총매수","Gross buys"),row.buys],
    [t("총매도","Gross sells"),row.sells],[t("기말 평가","Closing"),row.closing],
    [t("기존 손익","Original profit"),row.profit],[t("세후 배당·분배금","Net income"),row.income],
    [t("확인된 비용·세금","Recorded costs & taxes"),row.costs],[t("포함 손익","With income & costs"),row.netProfit],
  ] as const;
  return <section className={styles.profit} aria-label={t("누적 투자손익","Cumulative investment gain")}>
    <div className={styles.daily}>
      <span>{t("누적 투자손익","Cumulative gain")}</span>
      <strong>{money(included ? row.netProfit : row.profit)}</strong>
    </div>
    <p className={styles.note}>{row.start} – {point.date} · {row.estimated ? t("추정 포함","Includes estimates") : t("원화","KRW")}</p>
    {included && <p className={styles.note} role="status">
      {t("기록된 내역 기준","Recorded entries only")}
      {row.missingCosts > 0 && t(" · 미확인 비용 제외"," · Unknown costs excluded")}
      {row.missingFx && t(" · 당시 환율 필요"," · Historical FX missing")}
      {row.uncertain && t(" · 지급 근거 확인 필요"," · Verify payment evidence")}
      {row.returnPct == null && !row.missingFx && !row.uncertain && t(" · 수익률 연결 불가"," · Cannot link returns")}
    </p>}
    <InfoDisclosure summary={t("투자손익 비교","Compare gains")}>
      <dl>{lines.map(([label,value])=><div key={label}><dt>{label}</dt><dd>{money(value)}</dd></div>)}</dl>
      <p className={styles.note}>{t("기초 평가 다음 날부터 선택일까지의 기록입니다. 미입력 금액은 포함하지 않아요.",
        "From the day after opening through the selected date. Unrecorded amounts are excluded.")}</p>
    </InfoDisclosure>
  </section>;
}
