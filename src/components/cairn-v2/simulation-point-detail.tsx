"use client";

import { useEffect, useRef, useState } from "react";
import { Button, InfoDisclosure } from "@/components/cairn-ui";
import { useI18n } from "@/components/i18n/locale-provider";
import type { SimulationPathDetail, SimulationPathDetailNotice, SimulationPathHandle } from "@/lib/simulation-path-detail";
import { inspectSimulationStep, readSelectedSimulationPath } from "@/lib/simulation-point-inspection";
import { stepDelta } from "@/lib/mobile-v42";
import { FutureEconomy } from "./v42/tension-future-step";
import { compareSimulationAssets } from "@/lib/cairn-v2/simulation-asset-comparison";
import type { SimulationRead } from "@/lib/cairn-v2/simulation-contract";
import { formatNumber, formatPercent } from "./ui/format";
import styles from "./simulation-point-detail.module.css";

type PointProps = {
  inline?: boolean;
  openAssets?: ReadonlySet<string>; toggleAsset?:(key:string,open:boolean)=>void;
  handle?: SimulationPathHandle; notice?: SimulationPathDetailNotice;
  reader?: import("@/lib/cairn-v2/page-path-reader").PagePathReader;
  assetComparison?: SimulationRead["assetComparison"];
  modeledCurrentValueKrw?: number;
  fixedHolding?: { label: string; valueKrw: number };
  pathIndex: number | null; step: number; indexValue: number | null;
};

const noticeText = {
  selection_unavailable: ["이번 결과에서 종목별 경로를 확인할 수 없어요. 범위나 기간을 줄여 다시 실행해 주세요.", "Asset details are unavailable for this result. Try a smaller scope or shorter period."],
  disabled: ["이 계정에서는 경로 상세 저장이 꺼져 있어요.", "Path storage is disabled for this account."],
  limit: ["경로 저장 한도에 도달했어요. 저장 기간이 지난 뒤 다시 실행해 주세요.", "Storage is full. Run the simulation again after the saved paths expire."],
  storage: ["이번 경로 상세를 저장하지 못했어요. 다시 실행해 주세요.", "These path details could not be saved. Run the simulation again."],
} as const;
const failures: Record<string, [string, string]> = {
  selection_timeout: ["조회가 지연되고 있어요. 페이지를 새로고침한 뒤 다시 선택해 주세요.", "The request timed out. Reload the page and select a path again."],
  execution_preparing: ["경로 상세를 준비하고 있어요.", "Path details are still being prepared."],
  execution_expired: ["이 실행의 보관 기간이 끝났어요. 시뮬레이션을 다시 실행해 주세요.", "This run has expired. Run the simulation again."],
  not_found: ["저장된 실행을 찾을 수 없어요. 시뮬레이션을 다시 실행해 주세요.", "This run is unavailable. Run the simulation again."],
  execution_mismatch: ["선택한 실행과 상세가 일치하지 않아요. 시뮬레이션을 다시 실행해 주세요.", "The details do not match this run. Run the simulation again."],
  authentication_required: ["로그인 상태를 확인한 뒤 다시 열어 주세요.", "Check your sign-in and reopen the details."],
  unsupported_version: ["이 실행의 상세 형식은 현재 지원하지 않아요.", "This detail format is unsupported."],
  detail_corrupt: ["저장된 경로를 검증할 수 없어요. 시뮬레이션을 다시 실행해 주세요.", "The stored path could not be verified. Run the simulation again."],
};

export function SimulationPointDetail(props: PointProps) {
  const {t} = useI18n();
  if (props.pathIndex === null) return <p className={styles.status}>{t("그래프에서 경로를 선택해 주세요.", "Select a path on the chart.")}</p>;
  // Remount on identity changes, never on a step change. Late responses cannot
  // populate another path, even when an old request finishes during a selection.
  const h = props.handle;
  const key = JSON.stringify([h?.executionId, h?.binding, h?.model, h?.currency, h?.preview, h?.expiresAt, props.pathIndex]);
  return <SelectedPoint key={key} {...props} pathIndex={props.pathIndex} />;
}

function SelectedPoint({ inline, openAssets,toggleAsset,handle, notice, pathIndex, step, indexValue, reader, modeledCurrentValueKrw, fixedHolding, assetComparison }: PointProps & { pathIndex: number }) {
  const {t} = useI18n();
  const won = (value: number) => formatNumber(value, {maximumFractionDigits: 0}) + t("원", " KRW");
  const [detail, setDetail] = useState<SimulationPathDetail | null>(null);
  const [failure, setFailure] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [distribution, setDistribution] = useState<{
    source: NonNullable<PointProps["assetComparison"]>;
    data: Awaited<PointProps["assetComparison"]>;
  } | null>(null);
  useEffect(() => {
    if (!assetComparison) return;
    let active = true;
    const accept = (data: Awaited<typeof assetComparison>) => {
      if (active) setDistribution({source: assetComparison, data});
    };
    void assetComparison.then(accept, () => accept(undefined));
    return () => { active = false; };
  }, [assetComparison]);
  const requestHandle = useRef(handle);
  const heading = useRef<HTMLElement>(null);
  useEffect(() => {
    const selected = requestHandle.current;
    if (!selected && !reader) return;
    const controller = new AbortController();
    const sheet=heading.current?.closest("dialog");
    if(sheet?.dataset.phase==="return")return;
    sheet?.addEventListener("researchclosing",()=>controller.abort(),{signal:controller.signal});
    const request = reader ? reader(pathIndex, controller.signal) : readSelectedSimulationPath(selected!, pathIndex, controller.signal);
    void request.then(result => {
      if (!controller.signal.aborted) setDetail(result);
    }).catch((reason: unknown) => {
      if (!controller.signal.aborted) setFailure(reason instanceof Error ? reason.message : "detail_unavailable");
    });
    return () => controller.abort();
  }, [pathIndex, attempt, reader]);

  const point = detail && inspectSimulationStep(detail, step, modeledCurrentValueKrw);
  const previous = inline && detail && step > 0 ? inspectSimulationStep(detail, step - 1, modeledCurrentValueKrw) : null;
  const priorAssets = new Map(previous?.assets.map(asset => [asset.key, asset.valueKrw]));
  function change(current?: number | null, prior?: number | null) {
    const delta = stepDelta(current, prior);
    return delta === null ? "—" : <span data-tone={tone(delta)}>{delta > 0 ? "+" : delta < 0 ? "−" : ""}{won(Math.abs(delta))}</span>;
  }
  const waiting = assetComparison && distribution?.source !== assetComparison;
  const comparisons = detail && assetComparison && !waiting && (!openAssets || openAssets.size > 0)
    ? compareSimulationAssets(distribution?.data, detail, step) : undefined;
  const index = point?.portfolioIndex ?? indexValue;
  // The public chart already uses a portfolio index with starting value 100.
  const portfolioReturn = point ? point.returnPct : index === null ? null : index - 100;
  const failureText = Object.hasOwn(failures, failure) ? failures[failure] : undefined;
  const retryable = failure === "execution_preparing" || !failureText;
  return <>
    <section className={styles.point} aria-label={t("선택 경로의 시점 상세", "Selected path and step")}>
    <header ref={heading} className={styles.heading}>
      <span className={inline ? "futureMoment" : toggleAsset ? "sr-only" : undefined}>{t(`경로 ${pathIndex+1} · ${step}단계`, `Path ${pathIndex+1} · Step ${step}`)}</span>
      {inline && detail && <div className={styles.pathSummary}>
        <b>{t("경로","Path")} #{pathIndex + 1}</b>
        <span>{t("최종","Final")} <b data-tone={tone(detail.finalReturnPct)}>{formatPercent(detail.finalReturnPct, 2, true)}</b></span>
        <span>{t("최대 낙폭","Max drawdown")} <b>{formatPercent(detail.maxDrawdownPct)}</b></span>
      </div>}
      {point?.valueKrw != null
        ? <div><strong>{won(point.valueKrw)}</strong><small>{t("변동 종목 가상 평가액", "Simulated variable holdings")}</small></div>
        : <div><strong>{formatNumber(index, { maximumFractionDigits: 2, minimumFractionDigits: 2 })}</strong><small>{t("모형 지수", "model index")}</small></div>}
      <p>{t("시작 대비", "Since start")} <b data-tone={tone(portfolioReturn)}>{formatPercent(portfolioReturn, 2, true)}</b></p>
      {inline && point?.valueKrw != null && <p>{t("직전 대비", "Since prior step")} {change(point.valueKrw, previous?.valueKrw)}</p>}
    </header>
    {reader && (notice==="storage" || notice==="limit") && <p className={styles.status} role="status">
      {notice==="limit" ? t("저장 한도에 도달해 이 화면에서만 상세를 조회해요.","Storage is full. Details are available on this page only.")
        : t("상세를 저장하지 못해 이 화면에서만 조회해요.","Saving failed. Details are available on this page only.")}
    </p>}
    {!handle && !reader ? <p className={styles.status}>{notice ? t(noticeText[notice][0], noticeText[notice][1]) : t("이 실행은 종목별 경로 상세를 제공하지 않아요.", "Asset details are unavailable for this run.")}</p> :
      failure ? <div className={styles.status} role="status">{failureText ? t(...failureText) : t("경로 상세를 불러오지 못했어요.", "Could not load the path.")}
        {retryable && <Button variant="bare" type="button" onClick={() => { setFailure(""); setAttempt(value => value + 1); }}>{t("다시 시도", "Retry")}</Button>}</div> :
      !detail ? <p role="status" className={styles.status}>{t("종목별 평가액을 불러오는 중…", "Loading asset values…")}</p> :
      !point ? <p role="status" className={styles.status}>{t("이 시점의 상세를 제공하지 않아요.", "No details are available for this step.")}</p> : <>
        <section className={styles.assets} data-inline-values={inline && point.valueKrw != null || undefined}><header><h4>{point.valueKrw != null ? t("종목별 가상 평가액", "Simulated asset values") : t("종목별 지수 기여분", "Index contributions")}</h4><span>{t(`${point.assets.length}개`, `${point.assets.length} assets`)}</span></header>
          <p>{detail.currency === "KRW" ? t("시작 대비 원화 수익률", "KRW return since start") : t("시뮬레이션 시작 대비 수익률", "Return since simulation start")}</p>
          {point.assets.map((asset, i) => <details key={asset.key} className={styles.asset}
            open={openAssets?.has(asset.key)} onToggle={event=>toggleAsset?.(asset.key,event.currentTarget.open)}>
            <summary><span>{asset.label}</span><span className={styles.numbers}><b>{asset.valueKrw == null ? formatNumber(asset.contribution) : won(asset.valueKrw)}</b>
              <small data-tone={tone(asset.returnPct)}>{formatPercent(asset.returnPct, 2, true)}</small></span><i aria-hidden="true" /></summary>
            <dl>{asset.startValueKrw != null && <div><dt>{t("모형 시작 평가액", "Modeled starting value")}</dt><dd>{won(asset.startValueKrw)}</dd></div>}
              <div><dt>{inline ? t("직전 대비 수익률", "Return vs previous step") : t("해당 단계 수익률", "Step return")}</dt><dd>{inline && step === 0 ? "—" : formatPercent(asset.stepReturnPct, 2, true)}</dd></div>
              {inline && asset.valueKrw != null && <div><dt>{t("직전 대비 증감", "Change vs previous step")}</dt><dd>{change(asset.valueKrw, priorAssets.get(asset.key))}</dd></div>}
              <div><dt>{t("변동 종목 내 비중", "Weight in variable holdings")}</dt><dd>{formatPercent(asset.weightPct, 2)}</dd></div>
              <div><dt>{t("지수 기여분", "Index contribution")}</dt><dd>{formatNumber(asset.startContribution)} → {formatNumber(asset.contribution)}</dd></div></dl>
            {assetComparison && (!openAssets || openAssets.has(asset.key)) &&
              (waiting ? <p role="status" className={styles.status}>{t("종목별 분포를 불러오는 중…", "Loading asset distributions…")}</p>
                : comparisons?.[i] ? (inline
                  ? <InfoDisclosure summary={t("전체 경로와 비교", "Compare all paths")}>
                      <AssetComparison row={comparisons[i]} step={step} selected={asset.returnPct} />
                    </InfoDisclosure>
                  : <AssetComparison row={comparisons[i]} step={step} selected={asset.returnPct} />)
                : <p>{t("이 경로에 맞는 종목별 분포를 확인할 수 없어요.", "Asset distributions are unavailable for this path.")}</p>)}
          </details>)}
          {fixedHolding && <p>{fixedHolding.label} · {won(fixedHolding.valueKrw)} {t("고정 · 위 합계와 비중에서 제외", "fixed · outside the total and weights above")}</p>}
        </section>
        {inline && <FutureEconomy factors={point.factors} step={step}/>}
        {!inline && (detail.model === "economic" || point.factors.length>0) && <InfoDisclosure className={styles.environment} summary={t("경제 상태", "Economic state")}>
          {point.factors.length ? <><p>{step === 0 ? t("출발 시점의 관측값", "Starting observations") : t("선택한 경로의 모형 값", "Simulated values on this path")}</p><dl>
            {point.factors.map(factor => <div key={factor.key}><dt>{factor.key==="usRate"?t("미국 목표금리 중간값","US target midpoint"):factor.key==="krRate"?t("한국 기준금리","BOK base rate"):factor.key==="fx"?t("참고 원·달러 환율","Reference USD/KRW"):factor.key==="inflation"?t("미국 소비자물가 전년비","US CPI YoY"):factor.key==="production"?t("미국 산업생산 전년비","US industrial production YoY"):factor.key === "us_10y_yield" ? t("미국 10년 국채 금리", "US 10-year Treasury yield") : factor.key === "us_10y2y_curve" ? t("미국 10년–2년 금리차", "US 10Y–2Y spread") : factor.label}</dt><dd>{formatNumber(factor.value)} <small>{factor.unit === "pp" ? t("%p", "pp") : factor.unit === "KRW / USD" ? t("원/달러", "KRW/USD") : factor.unit}</small></dd></div>)}
          </dl>{detail.model==="bootstrap" && <p>{t("참고환율은 경제 상태를 나타냅니다. 종목 평가에는 추출된 날의 원화 환산 수익률을 사용합니다.", "Reference FX describes economic conditions. Asset returns already include their historical FX movement.")}</p>}</> : <p>{t("이 실행은 경제 상태를 제공하지 않아요.", "Economic states are unavailable for this run.")}</p>}
        </InfoDisclosure>}
        <InfoDisclosure className={styles.basis} summary={t("계산 기준", "Calculation basis")}>
          {inline && detail.model === "bootstrap" && point.factors.length > 0 && <p>{t("참고환율은 경제 상태를 나타냅니다. 종목 평가에는 추출된 날의 원화 환산 수익률을 사용합니다.", "Reference FX describes economic conditions. Asset returns already include their historical FX movement.")}</p>}
          {detail.model === "bootstrap" && <p>{t("추출한 과거 구간", "Historical draw")} · {point.draw ? `${point.draw.from} → ${point.draw.to} · ${point.draw.blockStart ? t("새 블록", "new block") : t("이어진 블록", "continuing block")}` : t("시작 시점에는 추출한 구간이 없어요.", "No interval was drawn at the starting step.")}</p>}
          <p>
          {t(`분석 후보 평가액 중 ${formatPercent(detail.coveragePct, 1)}를 반영한 ${detail.currency} 경로입니다. 시작 지수는 100입니다.`, `This ${detail.currency} path includes ${formatPercent(detail.coveragePct, 1)} of candidate value. The index starts at 100.`)}
        </p>
          {point.valueKrw != null && <p>{t("변동 종목 평가액에 모형의 시작 비중과 각 종목의 누적 수익률을 적용합니다. 비중을 0.01% 단위로 배분해 실제 보유액과 소폭 다를 수 있습니다.", "Values use model weights and cumulative returns. Starting weights in basis points may differ slightly from actual holdings.")}</p>}
          {detail.marketPeriod && <p>{t("과거 시장 입력", "Market input")} · {detail.marketPeriod.from} — {detail.marketPeriod.to} · {detail.marketPeriod.steps} {t("개 수익률", "returns")}</p>}
          {detail.runEvidence && <p>{t("실행 당시 개인 기록", "Personal records at execution")} · {detail.runEvidence.recordFrom ?? t("처음", "First")} — {detail.runEvidence.recordTo} · {detail.runEvidence.revision?.slice(0,10) ?? t("미확인", "Unverified")}</p>}
          <p>{t("미래 생성", "Generated horizon")} · {detail.horizon} {t("단계", "steps")} · {detail.modelVersion} · seed {detail.seed}</p>
          {point.factors.map(factor => <p key={factor.key}>{factor.label} · {factor.observationDate} · {factor.source}</p>)}</InfoDisclosure>
      </>}
  </section></>;
}

type ComparisonRow = NonNullable<ReturnType<typeof compareSimulationAssets>>[number];

function AssetComparison({ row, step, selected }: { row: ComparisonRow; step: number; selected: number | null }) {
  const { t } = useI18n();
  const count = formatNumber(row.pathCount);
  const pct = (value: number | null) => formatPercent(value, 2, true);
  return <section className={styles.comparison}>
    <h5>{t(`${step}단계 원화 수익률 · 전체 ${count}개 경로`, `Step ${step} KRW returns · all ${count} paths`)}</h5>
    <dl>
      <div><dt>{t("선택한 경로", "Selected path")}</dt><dd data-tone={tone(selected)}>{pct(selected)}</dd></div>
      <div><dt>{t("하위 10% 지점 · P10", "10th percentile · P10")}</dt><dd>{pct(row.p10)}</dd></div>
      <div><dt>{t("중앙값 · P50", "Median · P50")}</dt><dd>{pct(row.median)}</dd></div>
      <div><dt>{t("상위 10% 지점 · P90", "90th percentile · P90")}</dt><dd>{pct(row.p90)}</dd></div>
      <div><dt>{t("손실 경로", "Paths in loss")}</dt><dd>{formatNumber(row.losses)} / {count} · {formatPercent(100 * row.losses / row.pathCount, 1)}</dd></div>
    </dl>
    {row.usd && step > 0 && <>
      {(row.fxReturnPct !== null || row.usdReturnPct !== null) && <dl>
        {row.usdReturnPct !== null && <div><dt>{t("달러 기준 수익률", "USD return")}</dt><dd>{pct(row.usdReturnPct)}</dd></div>}
        {row.fxReturnPct !== null && <div><dt>{t("원·달러 환율 변동", "USD/KRW change")}</dt><dd>{pct(row.fxReturnPct)}</dd></div>}
      </dl>}
      <p>{row.usdReturnPct === null
        ? t("이 경로는 원화 수익률에서 달러 가격과 환율의 영향을 따로 확인할 수 없어요.", "This path cannot separate the USD price and FX effects in its KRW return.")
        : t("선택한 경로의 달러 기준 수익률과 환율 변동을 복리로 합산한 값이 원화 수익률입니다.", "The selected path’s USD return and FX change compound to its KRW return.")}
        {row.carried && t(" 일부 구간은 직전 환율을 사용했습니다.", " Some intervals use a carried rate.")}</p>
    </>}
  </section>;
}

function tone(value: number | null) {
  return value === null || value === 0 ? undefined : value > 0 ? "positive" : "negative";
}
