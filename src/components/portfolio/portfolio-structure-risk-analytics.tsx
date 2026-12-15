import { instrumentLabel } from "@/lib/instrument-display";
import { PortfolioText } from "@/components/portfolio/portfolio-text";
import { portfolioEnglish } from "@/components/portfolio/portfolio-copy";
import { LocalizedElement } from "@/components/i18n/localized-element";
import Link from "next/link";
import { MethodDetails } from "@/components/explanations/method-details";

import type { PortfolioRiskReadModel } from "@/lib/portfolio-risk-read-model";
import { SectionTitle as CairnSectionTitle } from "@/components/cairn-ui";


const WINDOWS = [30, 90, 252] as const;

export function PortfolioStructureRiskAnalytics({
  model,
  scopeKey,
  totalHoldingCount,
  isDesignPreview = false,
}: {
  model: PortfolioRiskReadModel;
  scopeKey: string;
  totalHoldingCount: number;
  isDesignPreview?: boolean;
}) {
  const portfolio = model.calculation.portfolio;
  const observationLabel = `${model.provenance.usableReturnObservations}/${model.provenance.requestedReturnObservations}일`;
  const excludedHoldingCount = Math.max(
    0,
    totalHoldingCount - model.provenance.includedInstrumentCount,
  );

  return (
    <section
      aria-labelledby="portfolio-risk-landscape-title"
      className="border-t border-[var(--line)] pt-9 lg:pt-12"
      data-section="portfolio-risk-landscape"
    >
      <div className="flex flex-col gap-5 md:flex-row md:items-end md:justify-between">
        <div>
          <p className="text-sm font-medium text-[var(--muted)]"><PortfolioText ko="현재 구성으로 추정 · 원화 기준" en="Estimated from today's allocation · KRW" /></p>
          <CairnSectionTitle
            className="mt-2 text-2xl font-medium tracking-normal text-[var(--ink)] sm:text-3xl"
            id="portfolio-risk-landscape-title"
          >
            <PortfolioText ko="종목 간 상관관계와 위험 집중도" en="Holding correlations and risk concentration" /></CairnSectionTitle>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-[var(--muted)]">
            <PortfolioText ko="현재 비중과 같은 날짜의 시장 자료로 위험을 추정합니다. 실제 매매·입출금은 반영하지 않습니다." en="Risk estimates use current weights and aligned market dates. Actual trades and external cash flows are excluded." /></p>
        </div>

        <div className="flex items-center gap-1 border-b border-[var(--line)] text-sm">
          {(isDesignPreview ? [model.selection.window] : WINDOWS).map((window) => (
            <Link
              aria-current={model.selection.window === window ? "page" : undefined}
              className={`px-3 py-2 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand)] ${
                model.selection.window === window
                  ? "border-b border-[var(--ink)] text-[var(--ink)]"
                  : "text-[var(--muted)] hover:text-[var(--ink)]"
              }`}
              href={`${riskWindowHref(scopeKey, window)}${isDesignPreview ? "&preview=design" : ""}`}
              key={window}
              scroll={false}
            >
              <PortfolioText ko={window === 252 ? "1년" : `${window}일`} /><PortfolioText ko={isDesignPreview ? " 예시" : ""} />
            </Link>
          ))}
        </div>
      </div>

      <div className="mt-7 flex flex-wrap items-center gap-x-5 gap-y-2 border-y border-[var(--wash)] py-3 text-xs text-[var(--muted)]">
        <span className="font-medium text-[var(--ink)]">
          <PortfolioText ko={riskStatusLabel(model)} />
        </span>
        <span><PortfolioText ko={"관측"} />{" "}<PortfolioText ko={observationLabel} /></span>
        <span>
          <PortfolioText ko={"시계열 종목"} />{" "}{model.provenance.includedInstrumentCount}/{totalHoldingCount}<PortfolioText ko={"개"} />{" "}</span>
        <span>
          {formatDate(model.provenance.firstServiceDate)} ~ {formatDate(model.provenance.lastServiceDate)}
        </span>
        <span><PortfolioText ko={"KRW 환산 수익률"} /></span>
        <span><PortfolioText ko={"조정종가 우선 · 검증된 KIS 원종가 보완"} /></span>
        {excludedHoldingCount > 0 ? (
          <span className="text-[var(--warning)]">
            <PortfolioText ko={"시계열 없는 특수자산"} />{" "}{excludedHoldingCount}<PortfolioText ko={"개 제외"} />{" "}</span>
        ) : null}
        {model.inputHealth.status === "partial" ? (
          <span className="text-[var(--warning)]"><PortfolioText ko={"일부 관측치로 계산"} /></span>
        ) : null}
      </div>

      {portfolio ? (
        <>
          <RiskMetricStrip model={model} />

          <div className="mt-12 grid gap-12 xl:grid-cols-[minmax(0,1.35fr)_minmax(320px,0.65fr)] xl:gap-14">
            <CorrelationMatrix
              instruments={model.calculation.instruments}
              matrix={portfolio.correlationMatrix}
              title="평균 상관계수 행렬"
              description="붉을수록 같이 움직이고, 파랄수록 서로 다른 방향으로 움직입니다. 대각선은 자기 자신입니다."
            />

            <RiskContributionList model={model} />
          </div>

          <div className="mt-12 border-t border-[var(--wash)] pt-10">
            {portfolio.stress.correlationMatrix ? (
              <CorrelationMatrix
                instruments={model.calculation.instruments}
                matrix={portfolio.stress.correlationMatrix}
                title="스트레스 상관계수"
                description={`포트폴리오가 하락한 ${portfolio.stress.downDayObservations}일만 다시 계산했습니다. 평소보다 붉어지면 위기 때 분산 효과가 약해진다는 뜻입니다.`}
              />
            ) : (
              <div className="py-8">
                <p className="text-lg font-medium"><PortfolioText ko={"스트레스 상관계수"} /></p>
                <p className="mt-2 text-sm leading-6 text-[var(--muted)]">
                  <PortfolioText ko={"하락일이"} />{" "}{portfolio.stress.downDayObservations}<PortfolioText ko={"일이라 최소"} />{" "}{portfolio.stress.minimumObservations}<PortfolioText ko={"일 기준을 충족하지 못했습니다."} />{" "}</p>
              </div>
            )}
          </div>

          <MethodDetails topic="risk" />
          <RiskMetricGuide />
        </>
      ) : (
        <><RiskUnavailable model={model} /><MethodDetails topic="risk" /></>
      )}
    </section>
  );
}

function RiskMetricStrip({ model }: { model: PortfolioRiskReadModel }) {
  const portfolio = model.calculation.portfolio;
  if (!portfolio) return null;
  const kodexBeta = model.pathAnalytics.benchmarkBetas.find(
    (benchmark) => benchmark.id === "kodex200",
  );
  const vooBeta = model.pathAnalytics.benchmarkBetas.find(
    (benchmark) => benchmark.id === "voo",
  );

  const metrics = [
    {
      label: "유효 종목 수 (ENB)",
      value: formatMetric(portfolio.riskContributionEnb.value, 2),
      detail: `${model.calculation.instruments.length}개 중 위험 분산 효과`,
    },
    {
      label: "평균 상관",
      value: formatMetric(portfolio.weightedAverageCorrelation.value, 2),
      detail: "비중을 반영한 종목 쌍 평균",
    },
    {
      label: "스트레스 상관",
      value: formatMetric(
        portfolio.stress.weightedAverageCorrelation.value,
        2,
      ),
      detail: `하락일 ${portfolio.stress.downDayObservations}일`,
    },
    {
      label: "Sharpe",
      value: formatMetric(portfolio.sharpe.value, 2),
      detail: "같은 통화·기간의 무위험 수익률 근거 필요",
    },
    {
      label: "연환산 변동성",
      value: formatRatioPercent(portfolio.volatilityAnnualized),
      detail: "일별 변동을 252일로 환산",
    },
    {
      label: "최대 낙폭 (MDD)",
      value: formatPercentPoints(model.pathAnalytics.maximumDrawdownPct.value),
      detail: "선택 기간 고점 대비 최대 하락",
    },
    {
      label: "KODEX 200 베타",
      value: formatMetric(kodexBeta?.beta.value ?? null, 2),
      detail: betaDetail(kodexBeta),
    },
    {
      label: "VOO 베타",
      value: formatMetric(vooBeta?.beta.value ?? null, 2),
      detail: betaDetail(vooBeta),
    },
  ];

  return (
    <dl className="mt-8 grid border-b border-[var(--line)] sm:grid-cols-2 lg:grid-cols-4">
      {metrics.map((metric, index) => (
        <div
          className={`min-w-0 border-t border-r border-[var(--wash)] px-4 py-5 last:border-r-0 ${
            index % 4 === 3 ? "lg:border-r-0" : ""
          }`}
          key={metric.label}
        >
          <dt className="text-xs font-medium text-[var(--muted)]"><PortfolioText ko={metric.label} /></dt>
          <dd className="mt-3 text-2xl font-medium tabular-nums text-[var(--ink)]">
            <PortfolioText ko={metric.value} />
          </dd>
          <LocalizedElement className="mt-2 truncate text-xs text-[var(--muted)]" title={metric.detail} as="p" en={{"title": portfolioEnglish(metric.detail)}}>
            <PortfolioText ko={metric.detail} />
          </LocalizedElement>
        </div>
      ))}
    </dl>
  );
}

function CorrelationMatrix({
  description,
  instruments,
  matrix,
  title,
}: {
  description: string;
  instruments: PortfolioRiskReadModel["calculation"]["instruments"];
  matrix: Array<Array<number | null>>;
  title: string;
}) {
  const cellSize = instruments.length > 12 ? 29 : 34;
  const minimumWidth = 210 + instruments.length * (cellSize + 3);

  return (
    <LocalizedElement aria-label={title} className="min-w-0" as="section" en={{"aria-label": portfolioEnglish(title)}}>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <CairnSectionTitle level="h3" className="text-lg font-medium text-[var(--ink)]"><PortfolioText ko={title} /></CairnSectionTitle>
          <p className="mt-2 max-w-2xl text-xs leading-5 text-[var(--muted)]">
            <PortfolioText ko={description} />
          </p>
        </div>
        <div className="flex items-center gap-2 text-[10px] text-[var(--muted)]">
          <span><PortfolioText ko={"분산"} /></span>
          <span className="h-2 w-14 rounded-full bg-[var(--brand-mid)]" />
          <span className="h-2 w-14 rounded-full bg-[var(--wash)]" />
          <span className="h-2 w-14 rounded-full bg-[var(--negative-mid)]" />
          <span><PortfolioText ko={"동조"} /></span>
        </div>
      </div>

      <div className="mt-5 max-w-full overflow-x-auto pb-2">
        <table
          className="border-separate border-spacing-[3px]"
          style={{ minWidth: minimumWidth }}
        >
          <thead>
            <tr>
              <th className="w-[200px]" />
              {instruments.map((instrument) => (
                <th
                  className="h-28 align-bottom text-[10px] font-normal text-[var(--muted)]"
                  key={instrument.instrumentKey}
                  style={{ width: cellSize }}
                  title={instrumentName(instrument)}
                >
                  <span
                    className="mx-auto block max-h-24 overflow-hidden"
                    style={{
                      writingMode: "vertical-rl",
                      transform: "rotate(180deg)",
                    }}
                  >
                    {instrumentName(instrument)}
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {instruments.map((instrument, rowIndex) => (
              <tr key={instrument.instrumentKey}>
                <th
                  className="max-w-[200px] truncate pr-3 text-left text-xs font-medium text-[var(--ink)]"
                  title={`${instrumentName(instrument)} · ${instrument.ticker}`}
                >
                  {instrumentName(instrument)}
                </th>
                {instruments.map((column, columnIndex) => {
                  const value = matrix[rowIndex]?.[columnIndex] ?? null;
                  return (
                    <td
                      className="rounded-[4px] text-center text-[9px] tabular-nums text-[var(--ink)]"
                      key={column.instrumentKey}
                      style={{
                        background: correlationCellBackground(value),
                        height: cellSize,
                        minWidth: cellSize,
                        width: cellSize,
                      }}
                      title={`${instrumentName(instrument)} / ${instrumentName(column)}: ${formatMetric(value, 2)}`}
                    >
                      {value === null ? "" : value.toFixed(1)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </LocalizedElement>
  );
}

function RiskContributionList({ model }: { model: PortfolioRiskReadModel }) {
  const rows = [...model.calculation.instruments].sort(
    (left, right) =>
      (right.absoluteRiskSharePct ?? -1) - (left.absoluteRiskSharePct ?? -1),
  );
  const maximumShare = Math.max(
    1,
    ...rows.map((row) => row.absoluteRiskSharePct ?? 0),
  );

  return (
    <section aria-labelledby="risk-contribution-title" className="min-w-0">
      <CairnSectionTitle level="h3" className="text-lg font-medium" id="risk-contribution-title">
        <PortfolioText ko={"종목별 위험 기여"} />{" "}</CairnSectionTitle>
      <p className="mt-2 text-xs leading-5 text-[var(--muted)]">
        <PortfolioText ko={"투자금 비중이 아니라 전체 변동성에 실제로 더한 몫입니다. 값이 큰 종목부터 표시합니다."} />{" "}</p>

      <div className="mt-5 divide-y divide-[var(--wash)] border-y border-[var(--line)]">
        {rows.map((row) => {
          const share = row.absoluteRiskSharePct;
          return (
            <div
              className="grid min-h-14 grid-cols-[minmax(0,1fr)_90px] items-center gap-4 py-3"
              key={row.instrumentKey}
            >
              <div className="min-w-0">
                <div className="flex items-baseline justify-between gap-3">
                  <p className="truncate text-sm font-medium" title={instrumentName(row)}>
                    {instrumentName(row)}
                  </p>
                  <p className="shrink-0 text-xs tabular-nums text-[var(--muted)]">
                    <PortfolioText ko={"비중"} />{" "}{formatRatioPercent(row.weight)}
                  </p>
                </div>
                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[var(--wash)]">
                  <div
                    className="h-full rounded-full bg-[var(--brand)]"
                    style={{ width: `${Math.max(0, ((share ?? 0) / maximumShare) * 100)}%` }}
                  />
                </div>
              </div>
              <div className="text-right">
                <p className="text-sm font-medium tabular-nums">
                  {formatPercentPoints(share)}
                </p>
                <p className="mt-1 text-[10px] text-[var(--muted)]">
                  Sharpe {formatMetric(row.sharpe.value, 1)}
                </p>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function RiskMetricGuide() {
  return (
    <details className="group mt-10 border-y border-[var(--line)] py-1">
      <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-4 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand)]">
        <span><PortfolioText ko={"지표 읽는 법"} /></span>
        <span className="text-xs font-normal text-[var(--muted)] group-open:hidden"><PortfolioText ko={"설명 보기 ＋"} /></span>
        <span className="hidden text-xs font-normal text-[var(--muted)] group-open:inline"><PortfolioText ko={"접기 －"} /></span>
      </summary>
      <div className="grid gap-x-10 gap-y-7 border-t border-[var(--wash)] py-7 sm:grid-cols-2 lg:grid-cols-3">
        <GuideItem
          title="ENB"
          body="위험이 똑같이 나뉘었다고 볼 수 있는 종목 수입니다. 보유 종목은 많아도 ENB가 낮으면 실제 위험은 몇 종목에 몰려 있습니다."
        />
        <GuideItem
          title="평균 상관"
          body="1에 가까울수록 같은 방향, 0은 관계가 약함, 음수는 반대 방향입니다. 낮을수록 분산에 유리하지만 항상 수익이 높다는 뜻은 아닙니다."
        />
        <GuideItem
          title="스트레스 상관"
          body="포트폴리오가 하락한 날만 골라 계산합니다. 평소 상관보다 높다면 위기 때 종목들이 함께 하락하는 구조입니다."
        />
        <GuideItem
          title="Sharpe"
          body="무위험 수익률을 뺀 수익을 변동성과 비교합니다. 같은 통화·기간의 무위험 수익률 근거가 확인되기 전에는 표시하지 않습니다."
        />
        <GuideItem
          title="베타"
          body="기준지수가 1% 움직일 때 포트폴리오가 평균적으로 얼마나 민감하게 움직였는지 나타냅니다. KODEX 200과 VOO를 따로 표시해 기준 혼동을 막습니다."
        />
        <GuideItem
          title="MDD"
          body="선택한 기간 중 고점에서 저점까지 가장 크게 줄어든 폭입니다. 실제 손실 경험의 크기를 직관적으로 보여주지만 미래 최대 손실을 보장하지는 않습니다."
        />
      </div>
    </details>
  );
}

function GuideItem({ body, title }: { body: string; title: string }) {
  return (
    <div>
      <h4 className="text-sm font-medium text-[var(--ink)]"><PortfolioText ko={title} /></h4>
      <p className="mt-2 text-xs leading-5 text-[var(--muted)]"><PortfolioText ko={body} /></p>
    </div>
  );
}

function RiskUnavailable({ model }: { model: PortfolioRiskReadModel }) {
  return (
    <div className="mt-8 border-y border-[var(--line)] py-10">
      <p className="text-lg font-medium"><PortfolioText ko={"위험 분석 근거가 아직 충분하지 않습니다."} /></p>
      <p className="mt-2 max-w-2xl text-sm leading-6 text-[var(--muted)]">
        <PortfolioText ko={"현재"} />{" "}{model.provenance.usableReturnObservations}/{model.provenance.requestedReturnObservations}<PortfolioText ko={"일의 수익률을 사용할 수 있습니다. 가격 이력을 지우거나 임의 평균으로 채우지 않으며, 조정종가를 우선하고 검증된 KIS 원종가로 부족한 기간을 보완합니다."} />{" "}</p>
    </div>
  );
}

function correlationCellBackground(value: number | null) {
  if (value === null) {
    return "repeating-linear-gradient(135deg, var(--wash) 0, var(--wash) 3px, var(--paper) 3px, var(--paper) 6px)";
  }
  if (value >= 0) {
    const alpha = 0.12 + Math.min(value, 1) * 0.72;
    return `color-mix(in srgb, var(--negative) ${alpha * 100}%, transparent)`;
  }
  const alpha = 0.12 + Math.min(Math.abs(value), 1) * 0.72;
  return `color-mix(in srgb, var(--brand) ${alpha * 100}%, transparent)`;
}

function riskWindowHref(scopeKey: string, window: number) {
  const query = new URLSearchParams({ scope: scopeKey, window: String(window) });
  return `/portfolio/structure?${query.toString()}`;
}

function instrumentName(
  instrument: PortfolioRiskReadModel["calculation"]["instruments"][number],
) {
  return instrumentLabel({...instrument,name:instrument.names[0]});
}

function riskStatusLabel(model: PortfolioRiskReadModel) {
  if (model.calculation.calculationStatus === "complete") return "계산 완료";
  if (model.calculation.calculationStatus === "standalone_only") return "단일 종목 분석";
  if (model.inputHealth.status === "insufficient_coverage") return "가격 이력 부족";
  if (model.inputHealth.status === "blocked") return "중복 근거 검토 필요";
  return "계산 대기";
}

function betaDetail(
  benchmark:
    | PortfolioRiskReadModel["pathAnalytics"]["benchmarkBetas"][number]
    | undefined,
) {
  if (!benchmark) return "기준지수 근거 없음";
  if (benchmark.beta.value !== null) return `${benchmark.observationCount}일 정렬 관측`;
  if (benchmark.beta.reason === "zero_benchmark_variance") return "기준지수 변동 없음";
  return "정렬 가능한 가격 이력 부족";
}

function formatMetric(value: number | null, digits: number) {
  if (value === null || !Number.isFinite(value)) return "-";
  return value.toLocaleString("ko-KR", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

function formatRatioPercent(value: number | null) {
  if (value === null || !Number.isFinite(value)) return "-";
  return `${(value * 100).toLocaleString("ko-KR", {
    maximumFractionDigits: 2,
  })}%`;
}

function formatPercentPoints(value: number | null) {
  if (value === null || !Number.isFinite(value)) return "-";
  return `${value.toLocaleString("ko-KR", { maximumFractionDigits: 2 })}%`;
}

function formatDate(value: string | null) {
  return value ? value.replaceAll("-", ".") : "-";
}
