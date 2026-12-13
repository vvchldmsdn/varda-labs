"use client";

import type { ReactNode } from "react";
import { useI18n } from "@/components/i18n/locale-provider";
import type { SimulationRead } from "@/lib/cairn-v2/simulation-contract";
import { SimulationTerminalRiskMetrics } from "@/components/simulation/simulation-terminal-risk-metrics";
import { ResearchDisclosure } from "./research-disclosure";
import { SimulationFanExplorer } from "./reused/simulation-fan-explorer";
import { SimulationPeriodSummary } from "./simulation-period-summary";
import { useV38Mobile } from "./use-v38-mobile";
import { formatNumber, formatPercent } from "./ui/format";
import { Metric, MetricGroup } from "./ui/molecules";
import styles from "./simulation-result.module.css";

export function EconomicSimulationResult({ read, evidence, dirty, inspectPathAction }: {
  read: SimulationRead; evidence?: ReactNode; dirty: boolean;
  inspectPathAction?: import("@/lib/simulation-path-detail").InspectSimulationPath;
}) {
  const { t } = useI18n();
  const mobile = useV38Mobile();
  const economic = read.economic;
  if (!economic || !read.resultIdentity) return null;
  const { result, coverage, instruments, excludedFount } = economic;
  const ready = result.status === "ready";
  const gold = instruments.some(row => row.executionRole === "omitted_manual_history" && row.currentValueKrw > 0);
  return <section className={styles.result} data-economic-execution={result.status} data-result-identity={read.resultIdentity}
    aria-label={t("경제지표 시뮬레이션", "Economic simulation")}>
    {!ready && <p role="status" data-economic-unavailable={result.reason}>
      {t("경제지표 경로를 아직 계산할 수 없습니다.", "Economic paths cannot be calculated yet.")}
    </p>}
    {ready && read.state === "partial" && <p role="status">
      {t("일부 종목만 포함", "Partial coverage")} · {formatPercent(coverage.modeledCurrentValuePct, 1)}
      {t("의 평가액을 100%로 환산했습니다.", " of eligible value is normalized to 100%.")}
    </p>}
    {gold && <p>{t("금현물은 경제지표 경로에서 제외됩니다. 과거 수익률 경로에서는 확인된 수동 평가액만 고정 반영합니다.",
      "Physical gold is excluded from economic paths. Historical paths support verified fixed manual valuations.")}</p>}
    {excludedFount > 0 && <p>{t(`FOUNT 보유 기록 ${excludedFount}건은 제외했습니다.`, `${excludedFount} FOUNT holding records excluded.`)}</p>}
    {ready && <>
      {!mobile && <MetricGroup className={styles.metrics}>
        <Metric label={t("종료 수익률 중앙값", "Median final return")} value={formatPercent(result.terminal.p50ReturnPct, 2, true)}
          tone={result.terminal.p50ReturnPct < 0 ? "negative" : "positive"} />
        <Metric label={t("손실로 끝난 경로", "Paths ending in loss")} value={formatPercent(result.terminal.lossProbabilityPct, 1)} />
        <Metric label={t("최대 낙폭 중앙값 · P50", "Median maximum drawdown")} value={formatPercent(result.terminal.maxDrawdownP50Pct, 1)}
          note={`P90 ${formatPercent(result.terminal.maxDrawdownP90Pct, 1)}`} />
      </MetricGroup>}
      <section className={styles.chartSection} aria-label={t("경제지표 경로 차트", "Economic paths chart")}>
        <SimulationFanExplorer key={read.resultIdentity} execution={{ ...result, id: read.resultIdentity, name: t("경제지표 경로", "Economic paths") }}
          large initialMode={mobile ? "band" : "paths"} mobileReading={mobile === true}
          inspectPathAction={inspectPathAction} receipt={read.readReceipt} pathModel="economic" assetComparison={read.assetComparison}
          modeledCurrentValueKrw={economic.coverage.modeledCurrentValueKrw}
          pathDetail={economic.pathDetail} pathDetailNotice={economic.pathDetailNotice} />
      </section>
    </>}
    <ResearchDisclosure enabled={ready} title={t("결과와 계산 가정", "Results and assumptions")}
      sheetTitle={t("경제모형과 데이터", "Economic model and data")}
      caption={ready ? t("손실 경로 ", "Loss paths ") + formatPercent(result.terminal.lossProbabilityPct, 1) : undefined}>
      {dirty && ready && mobile && <p role="status">{t("이전 조건의 결과입니다.", "Results for the previous settings.")}</p>}
      {ready && mobile && <SimulationTerminalRiskMetrics terminal={result.terminal} compact />}
      <SimulationPeriodSummary read={read} />
      <details className={styles.disclosure} open={!ready}>
        <summary>{t("경제모형과 데이터", "Economic model and data")}<span aria-hidden="true">＋</span></summary>
        {ready && <dl className={styles.methodGrid}>{result.currentFactors.map(factor =>
          <div key={factor.factorKey}>
            <dt>{factor.factorKey === "usdkrw" ? t("원·달러 환율", "USD/KRW")
              : factor.factorKey === "us_10y_yield" ? t("미국 10년 국채금리", "US 10-year yield")
              : t("미국 10년−2년 금리차", "US 10Y−2Y spread")}</dt>
            <dd>{formatNumber(factor.value)}{factor.factorKey === "usdkrw" ? t("원", " KRW")
              : factor.factorKey === "us_10y_yield" ? "%" : t("%p", "pp")} · {factor.factorDate}</dd>
          </div>)}</dl>}
        {evidence}
      </details>
      {instruments.length > 0 && <details className={styles.disclosure} open={!ready}>
        <summary>{t("포함 종목과 제외 사유", "Holdings and exclusions")}<span aria-hidden="true">＋</span></summary>
        <div className={styles.tableScroll} role="region" tabIndex={0} aria-label={t("종목별 준비 상태", "Holding readiness")}>
          <table><thead><tr>
            <th>{t("종목", "Holding")}</th><th>{t("현재 비중", "Current weight")}</th>
            <th>{t("경로 비중", "Path weight")}</th><th>{t("상태", "Status")}</th>
          </tr></thead><tbody>{instruments.map(row => {
            const weight = result.executionWeights.find(item => item.instrumentKey === row.instrumentKey);
            return <tr key={row.instrumentKey}>
              <th scope="row">{row.name}<small>{row.ticker} · {row.currency}</small></th>
              <td>{formatPercent(row.originalWeightBps === null ? null : row.originalWeightBps / 100)}</td>
              <td>{formatPercent(weight ? weight.weightBps / 100 : null)}</td>
              <td>{weight ? t("포함", "Included")
                : row.executionRole === "omitted_manual_history" ? t("수동 평가 종목 제외", "Manual valuation excluded")
                : row.originalWeightBps === null ? t("비중 미확정", "Weight unavailable")
                : row.executionRole === "omitted_zero_weight" ? t("비중 없음", "Zero weight")
                : row.historicalStatus === "provenance_ready_for_separate_review" ? t("가격 이력 확인 · 미실행", "Prices verified · not run")
                : t("가격·환율 이력 확인 필요", "Check price and FX history")}</td>
            </tr>;
          })}</tbody></table>
        </div>
      </details>}
    </ResearchDisclosure>
  </section>;
}
