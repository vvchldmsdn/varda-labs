"use client";

import { InfoDisclosure } from "@/components/cairn-ui";
import { useMemo, type ReactNode } from "react";
import { useI18n } from "@/components/i18n/locale-provider";
import type { SimulationRead } from "@/lib/cairn-v2/simulation-contract";
import research from "./mobile-research.module.css";
import { ResearchHighlight } from "./research-summary";
import { ResearchDisclosure } from "./research-disclosure";
import { SimulationFanExplorer } from "./reused/simulation-fan-explorer";
import { SimulationPeriodSummary } from "./simulation-period-summary";
import { formatNumber, formatPercent } from "./ui/format";
import styles from "./simulation-result.module.css";

export function EconomicSimulationResult({ read, evidence, dirty, inspectPathAction }: {
  read: SimulationRead; evidence?: ReactNode; dirty: boolean;
  inspectPathAction?: import("@/lib/simulation-path-detail").InspectSimulationPath;
}) {
  const { t } = useI18n();
  const economic = read.economic;
  const chartName = t("경제지표", "Economic indicators");
  const chart = useMemo(() => economic?.result.status === "ready" && read.resultIdentity
    ? { ...economic.result, id: read.resultIdentity, name: chartName, marketDate: economic.source?.lastServiceDate } : null,
    [economic, read.resultIdentity, chartName]);
  if (!economic || !read.resultIdentity) return null;
  const { result, coverage, instruments, excludedFount } = economic;
  const ready = result.status === "ready";
  const gold = instruments.some(row => row.executionRole === "omitted_manual_history" && row.currentValueKrw > 0);
  return <section className={styles.result} data-economic-execution={result.status} data-home-simulation-state={read.state} data-result-identity={read.resultIdentity}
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
    {ready && chart && <>
      <section className={styles.chartSection} aria-label={t("경제지표 경로 차트", "Economic paths chart")}>
        <SimulationFanExplorer PointSheet={ResearchDisclosure} key={read.resultIdentity} execution={chart}
          large initialMode="band" mobileReading
          inspectPathAction={inspectPathAction} receipt={read.readReceipt} pathModel="economic" assetComparison={read.assetComparison}
          modeledCurrentValueKrw={economic.coverage.modeledCurrentValueKrw}
          pathDetail={economic.pathDetail} pathDetailNotice={economic.pathDetailNotice} />
      </section>
    </>}
    <ResearchDisclosure enabled={ready} title={t("결과와 기준","Results and assumptions")}>
      {dirty && ready &&  <p role="status">{t("이전 조건의 결과입니다.", "Results for the previous settings.")}</p>}
      {ready && <>
        <ResearchHighlight label={t("종료 수익률 중앙값","Median final return")}
          value={formatPercent(result.terminal.p50ReturnPct,2,true)}
          note={t(`경제지표 · 가상 ${result.assumptions.horizon}단계`,`Economic · ${result.assumptions.horizon} simulated steps`)} />
        <dl className={research.resultStats}>
        <div><dt>{t("손실로 끝난 경로","Paths ending in loss")}</dt><dd>{formatPercent(result.terminal.lossProbabilityPct,1)}</dd></div>
        <div><dt>{t("최대 낙폭 중앙값","Median maximum drawdown")}</dt><dd>{formatPercent(result.terminal.maxDrawdownP50Pct,1)}</dd><small>P90 {formatPercent(result.terminal.maxDrawdownP90Pct,1)}</small></div>
        <div><dt>{t("P5 종료수익률","P5 final return")}</dt><dd>{formatPercent(result.terminal.p5ReturnPct,2,true)}</dd></div>
        <div><dt>{t("종료수익률 하위 5% 평균","Bottom 5% mean return")}</dt><dd>{formatPercent(result.terminal.lowerTailMeanReturnPct,2,true)}</dd></div>
        </dl>
      </>}
      {ready ? <InfoDisclosure summary={t("조회 및 계산 기간","Record and simulation periods")}><SimulationPeriodSummary read={read} /></InfoDisclosure>
        : <SimulationPeriodSummary read={read} />}
      <InfoDisclosure className={styles.disclosure} summary={t("경제모형과 데이터", "Economic model and data")}>
        {ready && economic.source?.priceBasis === "provider_adjusted_close" &&
          <p>{t(`공급사 조정종가와 날짜별 환율로 계산한 원화 수익률 ${economic.source.returnStepCount}개를 사용해요. 조정종가의 배당 반영 여부는 확인되지 않았어요. 수수료와 세금은 제외해요.`,
            `The model uses ${economic.source.returnStepCount} KRW returns from provider-adjusted closes and dated exchange rates. Dividend treatment is unverified. Fees and taxes are excluded.`)}</p>}
        {ready && <dl className={styles.methodGrid}>{result.currentFactors.map(factor =>
          <div key={factor.factorKey}>
            <dt>{factor.factorKey === "usdkrw" ? t("원·달러 환율", "USD/KRW")
              : factor.factorKey === "us_10y_yield" ? t("미국 10년 국채금리", "US 10-year yield")
              : t("미국 10년−2년 금리차", "US 10Y−2Y spread")}</dt>
            <dd>{formatNumber(factor.value)}{factor.factorKey === "usdkrw" ? t("원", " KRW")
              : factor.factorKey === "us_10y_yield" ? "%" : t("%p", "pp")} · {factor.factorDate}</dd>
          </div>)}</dl>}
        {evidence}
      </InfoDisclosure>
      {instruments.length > 0 && <InfoDisclosure className={styles.disclosure} open={!ready} summary={t("포함 종목과 제외 사유", "Holdings and exclusions")}>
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
      </InfoDisclosure>}
    </ResearchDisclosure>
  </section>;
}
