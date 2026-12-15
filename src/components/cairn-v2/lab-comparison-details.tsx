import { useMemo, useState } from "react";
import { Button } from "@/components/cairn-ui";
import { useI18n } from "@/components/i18n/locale-provider";
import type { LabModel } from "@/lib/cairn-v2/lab-contract";
import styles from "./lab-comparison-details.module.css";

type Comparison = LabModel["comparison"];

export function LabComparisonDetails({ current, comparison, periodLabel }: {
  current: Comparison["rows"][number];
  comparison: Comparison;
  periodLabel?: string;
}) {
  const { locale, t } = useI18n();
  const { schedule, rows, coverage } = comparison;
  const [expanded, setExpanded] = useState(false);
  const [all, setAll] = useState(false);
  const buys = useMemo(() => schedule?.filter(flow => flow.direction === "inflow").length, [schedule]);
  const difference = -current.differenceKrw;
  const money = (krw: number, signed = false, exact = false) => {
    const format = { signDisplay: signed ? "exceptZero" : "auto", maximumFractionDigits: exact || Math.abs(krw) < 1 ? 20 : 0 } as const;
    return krw.toLocaleString(locale, format) + t("원", " KRW");
  };
  const portfolio = t("포트 경로", "Portfolio");
  const scenario = t("KODEX 200 가상 경로", "KODEX 200 scenario");
  const label = t("포트 − KODEX 200", "Portfolio − KODEX 200");
  const scheduleTitle = t("KODEX 200 가상 매매 일정", "KODEX 200 simulated trade schedule");
  const buy = t("매수", "Buy");
  const sell = t("매도", "Sell");
  return <div className={styles.details}>
    <header>
      <span>{t("선택일 평가", "Selected date")} <time dateTime={current.serviceDate}>{current.serviceDate}</time></span>
      <strong>{money(difference, true)}</strong>
      <span>{label}</span>
    </header>
    <dl className={styles.values}>
      <div><dt>{portfolio}</dt><dd>{money(current.actualMarketValueKrw)}</dd></div>
      <div><dt>{scenario}</dt><dd>{money(current.scenarioMarketValueKrw)}</dd></div>
    </dl>
    <details>
      <summary>{t("선택일 상세 금액과 가격 기준", "Exact values and price date")}</summary>
      <dl className={styles.values}>
        <div><dt>{portfolio}</dt><dd>{money(current.actualMarketValueKrw, false, true)}</dd></div>
        <div><dt>{scenario}</dt><dd>{money(current.scenarioMarketValueKrw, false, true)}</dd></div>
        <div><dt>{label}</dt><dd>{money(difference, true, true)}</dd></div>
        <div><dt>{t("가격 관측일", "Price date")}</dt><dd>{current.valuationPriceDate}</dd></div>
        <div><dt>{t("가격 유지 일수", "Days carried")}</dt><dd>{current.valuationCarryDays}</dd></div>
      </dl>
    </details>
    {current.hasPendingExecution && <p>{t("선택일에 반영을 기다리는 매매가 있어요.", "Some trades were still pending on this date.")}</p>}
    <section className={styles.schedule} aria-label={scheduleTitle}>
      <h3>{scheduleTitle}</h3>
      <small>{periodLabel} · {rows.length}{t("개 관측 기록", " observations")}</small>
      {schedule && buys !== undefined ? schedule.length ?
        <details onToggle={event => setExpanded(event.currentTarget.open)}>
          <summary>{t(`총 ${schedule.length}건 · 매수 ${buys}건 · 매도 ${schedule.length - buys}건`,
            `${schedule.length} trades · ${buys} buys · ${schedule.length - buys} sells`)}</summary>
          {expanded && <>
            <p>{t("시작 평가액에 포함된 거래는 한 번만 반영해요. 매매일과 가상 반영일은 다를 수 있어요.",
              "Trades in the opening valuation are counted once. Trade and scenario dates may differ.")}</p>
            <ol aria-label={t("가상 매매 일정", "Simulated trade schedule")}>
              {(all ? schedule : schedule.slice(0, 3)).map((flow, i) =>
                <li key={i}>
                  <div>
                    <time dateTime={flow.eventDate}>{flow.eventDate}</time>
                    <b>{flow.direction === "inflow" ? buy : sell}</b>
                    <strong>{money(flow.amountKrw, false, true)}</strong>
                  </div>
                  <dl className={styles.values}>
                    <div><dt>{t("가격 관측일", "Price date")}</dt><dd>{flow.executionPriceDate}</dd></div>
                    <div><dt>{t("가상 반영일", "Scenario date")}</dt><dd>{flow.executionServiceDate}</dd></div>
                  </dl>
                </li>)}
            </ol>
            {schedule.length > 3 && <Button variant="bare" type="button" aria-expanded={all} onClick={() => setAll(!all)}>
              {all ? t("접기", "Show less") : t(`나머지 ${schedule.length - 3}건 보기`, `Show ${schedule.length - 3} more`)}
            </Button>}
          </>}
        </details>
        : <p>{t("이 기간에 반영된 가상 매매가 없습니다.", "No simulated trades were applied.")}</p>
        : <p>{t("개별 가상 매매 일정은 확인할 수 없습니다.", "The itemized simulated schedule is unavailable.")}</p>}
      {coverage.pendingAtEndRows > 0 && <p>{t("기간 말 반영 대기", "Pending at period end")} {coverage.pendingAtEndRows}</p>}
    </section>
  </div>;
}
