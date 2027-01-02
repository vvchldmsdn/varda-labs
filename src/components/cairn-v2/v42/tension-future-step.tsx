"use client";
import { useI18n } from "@/components/i18n/locale-provider";
import { MetricList } from "../ui/metric-list";
import { formatNumber } from "../ui/format";
import styles from "../simulation-point-detail.module.css";
import type { SimulationPathDetail } from "@/lib/simulation-path-detail";

export function FutureEconomy({ factors, step }: {
  factors: Array<SimulationPathDetail["factors"][number] & { value: number }>; step: number;
}) {
  const { t } = useI18n();
  const labels: Record<string, string> = {
    usdkrw: t("원·달러", "USD/KRW"), fx: t("참고 환율", "Reference FX"),
    us_10y_yield: t("미국 10년물", "US 10Y"), us_10y2y_curve: t("10년−2년", "10Y−2Y"),
    usRate: t("미국 목표금리 중간값", "US target midpoint"), krRate: t("한국 기준금리", "BOK base rate"),
    inflation: t("미국 물가 전년비", "US CPI YoY"), production: t("미국 산업생산 전년비", "US production YoY"),
  };
  const number = (value: number) => formatNumber(value, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return <section className={`futureEconomy ${styles.indicators}`}>
    <h4>{t("경제지표", "Indicators")}<small>{step === 0 ? t("출발 시점", "At start") : t("가상 값 · 시작 대비", "Simulated · since start")}</small></h4>
    {!factors.length ? <p>— {t("제공된 지표가 없어요.", "No indicators supplied.")}</p> :
      <MetricList>{factors.map(({ key, label, unit, value, values }) => {
        const valid = Number.isFinite(value);
        const delta = step > 0 && valid && Number.isFinite(values[0]) ? Number((value - values[0]).toFixed(2)) : null;
        const suffix = unit === "KRW / USD" ? t("원", " KRW") : unit === "pp" ? t("%p", "pp") : unit;
        return <div key={key}>
          <dt>{unit === "KRW / USD" ? t("참고 환율 · 1달러", "Reference FX · 1 USD") : labels[key] ?? label}</dt>
          <dd>{valid ? <>{number(value)}<small>{suffix}</small></> : "—"}</dd>
          {step > 0 && <dd>{delta == null ? "—" : (delta > 0 ? "+" : "") + number(delta || 0) + (unit === "%" ? t("%p", "pp") : suffix)}</dd>}
        </div>;
      })}</MetricList>}
  </section>;
}
