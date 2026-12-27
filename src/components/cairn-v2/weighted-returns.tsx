"use client";

import { useEffect, useState } from "react";
import { Button, ChoiceGroup, InfoDisclosure } from "@/components/cairn-ui";
import { useI18n } from "@/components/i18n/locale-provider";
import { formatLiveValuationTime } from "@/lib/cairn-v2/history-date";
import type { MoneyWeighted } from "@/lib/cairn-v2/money-weighted";
import { PerformanceStatus, requestPerformance, type usePeriodPerformance } from "./home-performance";
import styles from "./history-detail.module.css";

export function performancePercent(value: number | null | undefined, locale: string) {
  return value == null ? "—" : value.toLocaleString(locale, {
    minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: "exceptZero",
  }) + "%";
}

type PerformanceRead = NonNullable<ReturnType<typeof usePeriodPerformance>>;

export function WeightedReturns({ performance, included, onRequest }: {
  performance: PerformanceRead | null; included?: boolean; onRequest?: () => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [payments, setPayments] = useState(false);
  const data = performance?.data;
  return <InfoDisclosure className={styles.profit} summary={t("금액가중수익률 · XIRR", "Money-weighted return · XIRR")}
    onToggle={event => {
      setOpen(event.currentTarget.open);
      if (event.currentTarget.open) onRequest?.();
    }}>
    {performance && data?.basis === "invested_assets_excluding_cash" ? <>
      {included === undefined && <ChoiceGroup appearance="segmented" label={t("금액가중수익률 기준","Money-weighted basis")}>
        <Button variant="bare" type="button" aria-pressed={!payments} onClick={() => setPayments(false)}>{t("기존 기준","Original")}</Button>
        <Button variant="bare" type="button" aria-pressed={payments} onClick={() => setPayments(true)}>{t("배당·비용 포함","With income & costs")}</Button>
      </ChoiceGroup>}
      <WeightedValues key={data.range.start + data.range.end} performance={performance} included={included ?? payments} open={open}/>
    </> : data ? <p>{t("투자자산 계좌를 선택해 주세요.","Select an invested assets account.")}</p>
      : <PerformanceStatus empty={performance?.status === "empty"}/>}
  </InfoDisclosure>;
}

function WeightedValues({ performance, included, open }: { performance: PerformanceRead; included: boolean; open: boolean }) {
  const { t, locale } = useI18n();
  const [loaded, setLoaded] = useState<MoneyWeighted | "account" | "error" | "unavailable">();
  const { scope, binding } = performance.windowRead ?? {};
  const { start, end } = performance.data!.range;
  useEffect(() => {
    if (!open || !scope || !binding || loaded) return;
    let active = true;
    const request = requestPerformance({ scope, binding }, { start, end });
    void request.promise.then(read => {
      if (active) setLoaded(read.status === "ready" ? read.data?.moneyWeighted ?? "unavailable" : "account");
    }, () => { if (active) setLoaded("error"); });
    return () => { active = false; request.cancel(); };
  }, [scope, binding, start, end, open, loaded]);
  const value = scope ? loaded : performance.data?.moneyWeighted ?? "unavailable";
  const report = typeof value === "object" ? value : undefined;
  const result = included ? report?.withIncomeAndCosts : report?.standard;
  const quality = report?.quality;
  function display(status: MoneyWeighted["standard"]["status"], amount: number | null, annual = false) {
    switch (status) {
      case "ready": return performancePercent(amount, locale);
      case "short_period": return annual ? t("365일부터", "365 days required") : t("30일부터", "30 days required");
      case "missing_fx": return t("환율 확인 필요", "Missing FX");
      case "missing_valuation": return t("평가액 확인 필요", "Missing valuation");
      case "incomplete_history": return t("거래 확인 필요", "Check records");
      case "insufficient_data": return t("투자 기록 부족", "Insufficient flows");
      case "multiple_roots": return t("수익률이 여러 개예요", "Multiple solutions");
      case "no_solution": return t("산출 불가", "No solution");
      default: return t("계산 보류", "Unresolved");
    }
  }
  const flags = [quality?.provisional && [t("잠정", "Provisional"), report?.asOf && formatLiveValuationTime(report.asOf)].filter(Boolean).join(" "),
    quality?.estimated && t("추정 자료 있음","Includes estimates"),
    included && quality?.missingCosts && t("일부 비용 내역 미확인","Some costs unverified")].filter(Boolean);
  return <div aria-live="polite">
      {result ? <>
        <p className={styles.note}>{result.startDate ?? start} – {result.endDate ?? end} · {t("원화 기준","KRW basis")}</p>
        <dl>
          <div><dt>{t("누적 MWR","Cumulative MWR")}</dt><dd>{display(result.status,result.cumulativeReturnPct)}</dd></div>
          <div><dt>{t("연환산 XIRR","Annualized XIRR")}</dt><dd>{display(result.annualizedStatus,result.annualizedReturnPct,true)}</dd></div>
        </dl>
        {flags.length > 0 && <p className={styles.note}>{flags.join(" · ")}</p>}
      </> : value === "error" || value === "account" ? <>
        <p className={styles.note}>{value === "account" ? t("현재 계좌를 다시 확인해 주세요.", "Please check the selected account.")
          : t("수익률을 불러오지 못했어요.", "Could not load returns.")}</p>
        <Button type="button" variant="bare" onClick={() => setLoaded(undefined)}>{t("다시 시도","Retry")}</Button>
      </>
        : <p className={styles.note}>{value ? t("현재 제공되지 않아요.","Unavailable") : t("계산 결과를 불러오는 중","Loading returns")}</p>}
    </div>;
}
