"use client";
import { useMemo } from "react";
import { instrumentLabel } from "@/lib/instrument-display";
import { ActionGroup, ActionContent, InfoDisclosure, Status } from "@/components/cairn-ui";
import { ChartNoAxesCombined } from "lucide-react";

import type { BetaContext } from "@/lib/cairn-v2/navigation";
import { originalHref } from "@/lib/cairn-v2/navigation";
import type { OwnerSimulationModel, SimulationRead } from "@/lib/cairn-v2/simulation-contract";
import type { SimulationFixedValuation } from "@/lib/cairn-v2/simulation-fixed-valuation";
import { useI18n } from "@/components/i18n/locale-provider";
import { SimulationFanExplorer } from "./reused/simulation-fan-explorer";
import { prepareFanChart, simulationFanPathCount } from "./reused/simulation-presentation";
import { StatusPill } from "./ui/atoms";
import { DetailHeader, Metric, MetricGroup, SectionHeading } from "./ui/molecules";
import { formatNumber, formatPercent } from "./ui/format";
import styles from "./simulation-result.module.css";
import { ResearchHighlight } from "./research-summary";
import { ResearchDisclosure } from "./research-disclosure";
import research from "./mobile-research.module.css";
import { SimulationPeriodSummary } from "./simulation-period-summary";

export function ownerResearchChart(model: OwnerSimulationModel, identity: string, name = "현재 보유") {
  const execution = model.execution;
  if (!execution.assumptions) return null;
  return {
    id: identity, name, assumptions: execution.assumptions, marketDate: execution.source?.lastServiceDate,
    bands: execution.bands, samplePaths: execution.samplePaths, displayPaths: execution.displayPaths,
  };
}

function FixedValuationSummary({ fixed }: { fixed: NonNullable<SimulationFixedValuation> }) {
  const { t } = useI18n();
  const krw = (value: number) => formatNumber(value, { maximumFractionDigits: 0 }) + t("원", " KRW");
  const mixed = fixed.kind === "mixed";
  const title = mixed ? t("수동 평가액 포함 · 종료 평가액과 수익률", "Ending value and return including fixed valuation")
    : t("수동 평가액 고정", "Fixed manual valuation");
  return <section className={styles.fixedSummary} aria-label={title}>
    {mixed ? <>
      <h3>{t("종료 평가액과 수익률", "Ending value and return")}<small>{t("수동 평가액 포함", "Includes fixed valuation")}</small></h3>
      <p>{t("시작", "Start")} {krw(fixed.startKrw)} · {instrumentLabel(fixed.instrument)} {krw(fixed.fixedKrw)} {t("고정", "fixed")}</p>
      <dl>{fixed.outcomes.map((outcome, index) =>
        <div key={index}>
          <dt>{["P10", "P50", "P90"][index]}{index === 1 && <span>{t("중앙값","Median")}</span>}</dt>
          <dd>{krw(outcome.endKrw)}</dd>
          <dd>{formatPercent(outcome.returnPct, 2, true)}</dd>
        </div>)}</dl>
    </> : <h3>{title}</h3>}
    {!mixed && <p>{instrumentLabel(fixed.instrument)} {krw(fixed.fixedKrw)} {t("고정", "held constant")}</p>}
    {!mixed && <p>{t("수동 평가 종목만 있어 시작과 종료 평가액이 같습니다. 변동 경로는 생성하지 않았습니다.",
      "Only manually valued holdings qualify. Their starting and ending values are equal. No variable paths were generated.")}</p>}
    <p>{t("현금 제외", "Cash excluded")}
      {fixed.fountExcluded > 0 && t(` · FOUNT ${fixed.fountExcluded}건 제외`, ` · ${fixed.fountExcluded} FOUNT positions excluded`)}
      {mixed && fixed.excludedCount > 0 && t(` · 기타 ${fixed.excludedCount}종목 제외`, ` · ${fixed.excludedCount} other holdings excluded`)}
    </p>
  </section>;
}

/** One result composition for the home dialog and the dedicated research page. */
export default function SimulationResultDetail({ read, context, fixed, heading = true, dirty = false, inspectPathAction }: {
  read: SimulationRead; context: BetaContext; fixed: SimulationFixedValuation; heading?: boolean; dirty?: boolean;
  inspectPathAction?: import("@/lib/simulation-path-detail").InspectSimulationPath;
}) {
  const { t } = useI18n();
  const compact = !heading;
  const model = read.model;
  const modelName = read.scenario?.mode === "policy" ? t("정책금리 연동","Policy rates")
    : read.scenario?.mode === "adjusted" ? t("변동성 조정","Volatility adjusted")
    : t("과거 수익률","Historical returns");
  const chartName = compact ? modelName : fixed ? t("변동 종목", "Variable holdings") : undefined;
  const prepared = useMemo(() => {
    const chart = model && read.resultIdentity ? ownerResearchChart(model, read.resultIdentity, chartName) : null;
    return chart && prepareFanChart(chart);
  }, [model, read.resultIdentity, chartName]);
  if (!model || !read.resultIdentity) return null;
  const scopeLabel = read.scopes.find(scope => scope.key === context.scope)?.label ?? "현재 선택 범위";
  if (fixed?.kind === "fixed-only") return <section className={styles.result} data-home-simulation-state={read.state} data-result-identity={read.resultIdentity}>
    {heading && <DetailHeader title="시뮬레이션" description={scopeLabel + " · KRW"} />}
    <FixedValuationSummary fixed={fixed} />
    <SimulationPeriodSummary read={read} fixedOnly />
  </section>;
  if (model.execution.status !== "ready") return null;
  const execution = model.execution;
  if (!prepared || !execution.terminal) return null;
  const { execution: chart, source } = prepared;
  const terminal = execution.terminal;
  const lastBand = chart.bands.at(-1);
  const pathCount = simulationFanPathCount(source);
  const coverage = fixed?.coveragePct ?? Math.max(0, Math.min(100, execution.coverage.modeledCurrentValuePct));
  const partial = fixed ? fixed.excludedCount > 0 || fixed.fountExcluded > 0 : read.state === "partial";
  const historicalLink = originalHref("/simulation", {
    ...context, currency: "KRW",
    ...(execution.source?.lastServiceDate ? { end: execution.source.lastServiceDate } : {}),
    horizon: String(chart.assumptions.horizon),
    model: "bootstrap",
  });

  const sourceInformation = <>
    {model.priceFrontier&&<Status role="note" className={styles.priceEvidence} data-price-frontier={model.priceFrontier.status}>
      <p><strong>{execution.endSelection.source==='latest_common_stored'?'최신 확인 종가':'사용한 확인 종가'}</strong><span>{model.priceFrontier.usTradeDate&&'미국 거래일 '+model.priceFrontier.usTradeDate+' · '}관측 기준 {model.priceFrontier.serviceDate}</span></p>
      {model.priceFrontier.status==='provider_pending'&&model.priceFrontier.pendingUsTradeDate&&<InfoDisclosure summary="최근 종가 갱신 안내"><p>{model.priceFrontier.pendingUsTradeDate} 미국 일봉은 공급자에서 갱신 중이어서 제외했습니다. 확정된 종가가 수집되면 최신 기준에 반영합니다.</p></InfoDisclosure>}
    </Status>}
    <div className={styles.context}>
      <StatusPill>{modelName}</StatusPill>

      <span>{formatNumber(pathCount, { maximumFractionDigits: 0 })}개 경로 {source.kind === "all" ? "전체 표시" : "표본 표시"}</span>

      <span>미래 예측 아님</span>
      {partial && <StatusPill>일부 종목만 포함</StatusPill>}
      {context.currency === "USD" && <span>분석 통화 KRW</span>}
    </div>
  </>;

  return <section className={styles.result} aria-label="현재 보유 연구 상세"
    data-home-simulation-state={read.state} data-result-identity={read.resultIdentity}>
    {heading && <DetailHeader title="시뮬레이션" description={scopeLabel + " · KRW"} />}

    {!compact && <SimulationPeriodSummary read={read} />}
    {!compact && fixed && <>
      <FixedValuationSummary fixed={fixed} />
      <h3 className={styles.variableHeading}>{t("변동 종목만 반영한 지표와 경로", "Metrics and paths for variable holdings only")}</h3>
    </>}
    {!compact && sourceInformation}
    {compact && partial && <StatusPill>일부 종목만 포함</StatusPill>}
    {!compact && <MetricGroup className={styles.metrics}>
      <Metric label="종료 수익률 중앙값" value={formatPercent(terminal.p50ReturnPct, 2, true)}
        tone={terminal.p50ReturnPct < 0 ? "negative" : "positive"} />
      <Metric label="손실로 끝난 경로" value={formatPercent(terminal.lossProbabilityPct, 1)}
 />
      <Metric label="최대 낙폭 중앙값 · P50" value={formatPercent(terminal.maxDrawdownP50Pct, 1)}
        note={`P90 ${formatPercent(terminal.maxDrawdownP90Pct, 1)} · 약 10% 경로는 이보다 더 하락`} />
    </MetricGroup>}

    <section className={styles.chartSection} aria-label={fixed ? t("변동 종목 경로", "Variable holdings paths") : "전체 계산 경로"}>
      <SimulationFanExplorer PointSheet={compact ? ResearchDisclosure : undefined} key={read.resultIdentity} execution={chart} prepared={prepared} large initialMode={compact ? "band" : "paths"}
        inspectPathAction={inspectPathAction} receipt={read.readReceipt} assetComparison={read.assetComparison}
        modeledCurrentValueKrw={execution.coverage.modeledCurrentValueKrw}
        fixedHolding={fixed ? { label: instrumentLabel(fixed.instrument), valueKrw: fixed.fixedKrw } : undefined}
        mobileReading={compact} pathDetail={model.pathDetail} pathDetailNotice={model.pathDetailNotice} />
    </section>

    <ResearchDisclosure enabled={!heading} title={t("결과와 기준","Results and assumptions")}>
    {compact && dirty && <p role="status">{t("이전 조건의 결과입니다.", "Results for the previous settings.")}</p>}
    {compact && <>
      <ResearchHighlight label={fixed ? t("변동 종목 · 종료 수익률 중앙값","Variable holdings · median final return") : t("종료 수익률 중앙값","Median final return")} value={formatPercent(terminal.p50ReturnPct,2,true)}
        note={<>
          {modelName} · {t(`가상 ${chart.assumptions.horizon}단계`,`${chart.assumptions.horizon} simulated steps`)}
          {lastBand && <span className={styles.bounds}>
            <span>P10 {formatPercent(lastBand.p10-100,2,true)}</span>
            <span>P90 {formatPercent(lastBand.p90-100,2,true)}</span>
          </span>}
        </>} />
      <dl className={research.resultStats}>
        <div><dt>손실로 끝난 경로</dt><dd>{formatPercent(terminal.lossProbabilityPct,1)}</dd></div>
        <div><dt>최대 낙폭 중앙값</dt><dd>{formatPercent(terminal.maxDrawdownP50Pct,1)}</dd><small>P90 {formatPercent(terminal.maxDrawdownP90Pct,1)}</small></div>
      </dl>
      {fixed && <InfoDisclosure summary={<span className={styles.combined}>
        {t("수동 평가액 포함 · 종료 중앙값","Median ending value incl. fixed holdings")}
        <b>{formatNumber(fixed.outcomes[1].endKrw,{maximumFractionDigits:0})}{t("원"," KRW")}</b>
      </span>}>
        <FixedValuationSummary fixed={fixed} />
      </InfoDisclosure>}
      <InfoDisclosure summary={t("기간과 시세 기준","Dates and prices")}>
        <SimulationPeriodSummary read={read} />
        {sourceInformation}
      </InfoDisclosure>
    </>}
    {read.scenario && <InfoDisclosure className={styles.disclosure} data-scenario-comparison={read.scenario.mode} summary={t("같은 조건으로 기존 경로와 비교", "Compare with historical paths")}>
      <p>{t("같은 보유 비중과 시장 자료로 계산한 가상 결과입니다. 수동 평가액은 비교에서 제외합니다.", "Both simulations use the same weights and data, excluding fixed valuations.")}</p>
      <div className={styles.tableScroll}><table><thead><tr><th>{t("지표","Metric")}</th><th>{t("과거 수익률","Historical")}</th><th>{modelName}</th></tr></thead>
      <tbody>{([[t("종료 수익률 중앙값","Median return"),read.scenario.reference.median,terminal.p50ReturnPct],
        [t("손실로 끝난 경로","Loss probability"),read.scenario.reference.loss,terminal.lossProbabilityPct],
        [t("최대 낙폭 중앙값","Median drawdown"),read.scenario.reference.drawdown,terminal.maxDrawdownP50Pct]] as const)
        .map(([label,ref,value])=><tr key={label}><th scope="row">{label}</th><td>{formatPercent(ref,2)}</td><td>{formatPercent(value,2)}</td></tr>)}</tbody></table></div>
      {read.scenario.observed!==null && <p>{t("경제지표 변화 확인","Observed transitions")} {read.scenario.observed} · {t("시작 시점 유효 표본","Initial effective sample")} {Math.round(read.scenario.effectiveCount!)}</p>}
      <p>{t("과거 검증에는 이후 수정된 지표가 포함될 수 있습니다.","Historical comparisons may include later data revisions.")}</p>
    </InfoDisclosure>}
    <section className={styles.coverage} aria-label="연구에 포함된 보유 범위">
      <div>
        <SectionHeading title="어디까지 포함했나요?"
          actions={<StatusPill>{execution.coverage.modeledInstrumentCount + (fixed ? 1 : 0)}/{execution.coverage.candidateInstrumentCount}종목</StatusPill>} />
        <div className={styles.coverageBar} role="img" aria-label={"후보 평가액의 " + formatPercent(coverage, 1) + " 포함"}>
          <span style={{ width: coverage + "%" }} />
        </div>
        <p className={styles.coverageCaption}><strong>후보 평가액의 {formatPercent(coverage, 1)} 포함</strong>{coverage < 100 && <span>{formatPercent(100 - coverage, 1)} 제외</span>}</p>
      </div>
    </section>

    <InfoDisclosure className={styles.disclosure} summary="포함 종목과 제외 사유">
      <p className={styles.coverageCopy}>{fixed
        ? t("후보 평가액 중 변동 종목과 고정 평가액을 합친 비중입니다. 그래프와 경로 상세는 변동 종목을 100%로 환산합니다.",
          "Coverage combines variable and fixed valuations within eligible holdings. Charts and path details normalize variable holdings to 100%.")
        : read.state === "partial"
        ? "포함 종목만 100%로 환산한 부분 결과입니다."
        : "현재 비중으로 시작하며 이후 매매·추가 투입은 가정하지 않습니다."}</p>
      <div className={styles.tableScroll} role="region" aria-label="시뮬레이션 포함 종목" tabIndex={0}>
        <table>
          <caption>{fixed ? t("현재 후보 비중과 변동 종목 경로 내 비중", "Current weights and weights in variable paths") : "현재 후보 비중과 계산에 사용한 비중"}</caption>
          <thead><tr><th>종목</th><th>현재 비중</th><th>{fixed ? t("경로 비중", "Path weight") : "계산 비중"}</th><th>포함 상태</th></tr></thead>
          <tbody>{model.candidate.instruments.map(instrument => {
            const weight = execution.executionWeights.find(row => row.instrumentKey === instrument.instrumentKey);
            const included = weight != null && weight.weightBps > 0;
            const heldFixed = fixed?.instrument.instrumentKey === instrument.instrumentKey;
            return <tr key={instrument.instrumentKey}>
              <th scope="row">{instrumentLabel(instrument)}<small>{instrument.ticker} · {instrument.accounts.join(" / ")}</small></th>
              <td>{formatPercent(instrument.weightBps == null ? null : instrument.weightBps / 100)}</td>
              <td>{formatPercent(weight == null ? null : weight.weightBps / 100)}</td>
              <td><StatusPill tone={included || heldFixed ? "neutral" : "muted"}>{heldFixed ? t("고정 합산", "Fixed") : included ? "포함" : "제외"}</StatusPill>
                {!included && !heldFixed && <small>{instrument.weightBps === 0 ? t("계산 비중 0%", "Zero weight") :
                  instrument.classification === "physical_commodity_position" ? "연속 가격 이력 부족" : "가격·환율 또는 포함 근거 부족"}</small>}
              </td>
            </tr>;
          })}</tbody>
        </table>
      </div>
      {model.candidate.summary.fountExcludedHoldingCount > 0 && <p>FOUNT 보유 {model.candidate.summary.fountExcludedHoldingCount}개는 연구 정책상 제외했습니다.</p>}
      {model.candidate.summary.fountExcludedValuationGapCount > 0 && <p>평가 근거가 부족한 FOUNT 보유 {model.candidate.summary.fountExcludedValuationGapCount}개는 제외했습니다.</p>}
    </InfoDisclosure>

    <InfoDisclosure className={styles.disclosure} summary="계산 방식과 결과 읽는 법">
      <dl className={styles.methodGrid}>
        {fixed && <div><dt>{t("고정 평가액 합산", "Fixed valuation")}</dt>
          <dd>{t("선택한 기준일은 수익률 관측에만 적용합니다. 각 경로의 시작과 종료에 현재 수동 평가액을 같은 금액으로 더하고, 합산 시작액 기준으로 수익률을 계산합니다.",
            "The selected date applies only to return observations. Each path starts and ends with the same manual valuation added. Returns use the combined starting value.")}</dd></div>}
        <div><dt>경로 계산</dt><dd>과거 수익률을 평균 {chart.assumptions.expectedBlockLength}단계 블록으로 재표본 추출</dd><dd>초기 비중으로 시작 · 중간 리밸런싱 없음</dd></div>
        <div><dt>분포 읽기</dt><dd>P50은 시점별 중앙값이며 특정 경로 하나가 아닙니다. P10–P90는 모형 안의 80% 구간입니다.</dd></div>
        <div><dt>{t("계산 범위", "Calculation basis")}</dt><dd>{execution.source?.priceBasis === 'provider_adjusted_close'
          ? t("공급사 조정종가와 날짜별 환율로 원화 수익률을 계산해요. 조정종가의 배당 반영 여부는 확인되지 않았어요. 수수료와 세금은 제외해요.",
            "KRW returns use provider-adjusted closes and dated exchange rates. Dividend treatment is unverified. Fees and taxes are excluded.")
          : execution.source?.priceBasis === 'raw_price_return'
            ? t("원종가 기준 원화 수익률입니다. 배당, 분할 조정, 수수료와 세금은 제외합니다.", "KRW price returns use raw closes without dividend or split adjustments, fees or taxes.")
            : t("과거 가격 기준을 확인할 수 없어요.", "Historical price basis unavailable.")}</dd></div>
      </dl>
      <p>{read.scenario?.mode==="policy"?t("한미 금리와 원·달러 참고환율, 미국 물가·산업생산의 변화와 종목별 수익률을 함께 뽑습니다. 다음 블록은 바뀐 경제 상태와 비슷한 구간에 더 높은 확률을 줍니다.","Each new block favors dates with economic conditions similar to the evolving state."):read.scenario?.mode==="adjusted"?t("종목별 평균 로그수익률을 50% 반영하고 최근 변동성으로 조정합니다. 같은 날의 종목들을 함께 추출합니다.","Joint returns reflect half the historical log drift and recent volatility."):t("같은 날의 종목별 원화 수익률을 함께 뽑아 당시 자산 간 관계를 유지합니다.","Returns are sampled jointly across assets.")}</p>
      <InfoDisclosure summary={t("계산 버전과 재현 정보","Reproduction details")}>
        <p>{execution.policy?.modelVersion} · seed {chart.assumptions.seed}<br/>{execution.source?.calendarVersion}</p>
      </InfoDisclosure>
    </InfoDisclosure>
    {context.currency === "USD" && <p className={styles.currencyNote}>이 연구의 분석 통화는 KRW입니다. 화면의 USD 선택으로 결과를 재환산하지 않습니다.</p>}
    <ActionGroup label="시뮬레이션 이어서 살펴보기"><a href={historicalLink}><ActionContent icon={<ChartNoAxesCombined size={22}/>} title={t("기존 모형의 비중 실험과 검증", "Explore the original model")} description={t("별도 연구 · 과거 시장 수익률 90개 사용","Separate study using 90 historical market returns")} /></a></ActionGroup>
    </ResearchDisclosure>
  </section>;
}
