"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/cairn-ui";
import { useI18n } from "@/components/i18n/locale-provider";
import type { SimulationPathDetail, SimulationPathDetailNotice, SimulationPathHandle } from "@/lib/simulation-path-detail";
import { inspectSimulationStep, readSelectedSimulationPath } from "@/lib/simulation-point-inspection";
import { formatNumber, formatPercent } from "./ui/format";
import styles from "./simulation-point-detail.module.css";

type PointProps = {
  handle?: SimulationPathHandle; notice?: SimulationPathDetailNotice;
  pathIndex: number | null; step: number; indexValue: number | null;
};

const noticeText = {
  disabled: ["이 계정에서는 경로 상세 저장이 꺼져 있어요.", "Path storage is disabled for this account."],
  limit: ["경로 저장 한도에 도달했어요. 저장 기간이 지난 뒤 다시 실행해 주세요.", "Storage is full. Run the simulation again after the saved paths expire."],
  storage: ["이번 경로 상세를 저장하지 못했어요. 다시 실행해 주세요.", "These path details could not be saved. Run the simulation again."],
} as const;
const failures: Record<string, [string, string]> = {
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

function SelectedPoint({ handle, notice, pathIndex, step, indexValue }: PointProps & { pathIndex: number }) {
  const {t} = useI18n();
  const [detail, setDetail] = useState<SimulationPathDetail | null>(null);
  const [failure, setFailure] = useState("");
  const [attempt, setAttempt] = useState(0);
  const requestHandle = useRef(handle);
  useEffect(() => {
    const selected = requestHandle.current;
    if (!selected) return;
    const controller = new AbortController();
    void readSelectedSimulationPath(selected, pathIndex, controller.signal).then(result => {
      if (!controller.signal.aborted) setDetail(result);
    }).catch((reason: unknown) => {
      if (!controller.signal.aborted) setFailure(reason instanceof Error ? reason.message : "detail_unavailable");
    });
    return () => controller.abort();
  }, [pathIndex, attempt]);

  const point = detail && inspectSimulationStep(detail, step);
  const index = point?.portfolioIndex ?? indexValue;
  // The public chart already uses a portfolio index with starting value 100.
  const portfolioReturn = point ? point.returnPct : index === null ? null : index - 100;
  const failureText = Object.hasOwn(failures, failure) ? failures[failure] : undefined;
  const retryable = failure === "execution_preparing" || !failureText;
  return <section className={styles.point} aria-label={t("선택 경로의 시점 상세", "Selected path and step")}>
    <header className={styles.heading}>
      <span>{t(`경로 ${pathIndex+1} · ${step}단계`, `Path ${pathIndex+1} · Step ${step}`)}</span>
      <h3>{t("이 순간의 포트폴리오", "Your portfolio at this step")}</h3>
      <div><strong>{formatNumber(index, { maximumFractionDigits: 2, minimumFractionDigits: 2 })}</strong><small>{t("모형 지수", "model index")}</small></div>
      <p>{t("시작 대비", "Since start")} <b data-tone={tone(portfolioReturn)}>{formatPercent(portfolioReturn, 2, true)}</b></p>
    </header>
    {!handle ? <p className={styles.status}>{notice ? t(noticeText[notice][0], noticeText[notice][1]) : t("이 실행은 종목별 경로 상세를 제공하지 않아요.", "Asset details are unavailable for this run.")}</p> :
      failure ? <div className={styles.status} role="status">{failureText ? t(...failureText) : t("경로 상세를 불러오지 못했어요.", "Could not load the path.")}
        {retryable && <Button variant="bare" type="button" onClick={() => { setFailure(""); setAttempt(value => value + 1); }}>{t("다시 시도", "Retry")}</Button>}</div> :
      !detail ? <p role="status" className={styles.status}>{t("선택한 경로를 불러오는 중…", "Loading the selected path…")}</p> :
      !point ? <p role="status" className={styles.status}>{t("이 시점의 상세를 제공하지 않아요.", "No details are available for this step.")}</p> : <>
        {detail.model === "bootstrap" ? <section className={styles.environment}>
          <h4>{t("추출한 과거 구간", "Historical draw")}</h4>
          <p>{point.draw ? `${point.draw.from} → ${point.draw.to} · ${point.draw.blockStart ? t("새 블록", "new block") : t("이어진 블록", "continuing block")}` : t("시작 시점에는 추출한 구간이 없어요.", "No interval was drawn at the starting step.")}</p>
        </section> : <section className={styles.environment}><h4>{t("경제 상태", "Economic state")}</h4>
          {point.factors.length ? <><p>{step === 0 ? t("출발 시점의 관측값", "Starting observations") : t("선택한 경로의 모형 값", "Simulated values on this path")}</p><dl>
            {point.factors.map(factor => <div key={factor.key}><dt>{factor.key === "us_10y_yield" ? t("미국 10년 국채 금리", "US 10-year Treasury yield") : factor.key === "us_10y2y_curve" ? t("미국 10년–2년 금리차", "US 10Y–2Y spread") : factor.label}</dt><dd>{formatNumber(factor.value)} <small>{factor.unit === "pp" ? t("%p", "pp") : factor.unit === "KRW / USD" ? t("원/달러", "KRW/USD") : factor.unit}</small></dd></div>)}
          </dl></> : <p>{t("이 실행은 경제 상태를 제공하지 않아요.", "Economic states are unavailable for this run.")}</p>}
        </section>}
        <section className={styles.assets}><header><h4>{t("종목별 모습", "Assets at this step")}</h4><span>{t(`${point.assets.length}개`, `${point.assets.length} assets`)}</span></header>
          <p>{t("지수 기여분 · 시작 대비 수익률", "Index contribution · return since start")}</p>
          {point.assets.map(asset => <details key={asset.key} className={styles.asset}>
            <summary><span>{asset.label}</span><span className={styles.numbers}><b>{formatNumber(asset.contribution)}</b>
              <small data-tone={tone(asset.returnPct)}>{formatPercent(asset.returnPct, 2, true)}</small></span><i aria-hidden="true" /></summary>
            <dl><div><dt>{t("시작 지수 기여분", "Starting index contribution")}</dt><dd>{formatNumber(asset.startContribution)}</dd></div>
              <div><dt>{t("해당 단계 수익률", "Step return")}</dt><dd>{formatPercent(asset.stepReturnPct, 2, true)}</dd></div>
              <div><dt>{t("단가 · 보유수량 · 평가액", "Price · quantity · valuation")}</dt><dd>{t("미제공", "Unavailable")}</dd></div></dl>
          </details>)}
        </section>
        <details className={styles.basis}><summary>{t("계산 기준", "Calculation basis")}</summary><p>
          {t(`보유 평가액의 ${formatPercent(detail.coveragePct, 1)}를 포함한 ${detail.currency} 기준 경로예요. 시작 지수는 100이며 각 종목의 지수 기여분을 합산해요.`, `This ${detail.currency} path covers ${formatPercent(detail.coveragePct, 1)} of holdings by value. Asset contributions add up to the portfolio index, which starts at 100.`)}
        </p>
          {detail.marketPeriod && <p>{t("과거 시장 입력", "Market input")} · {detail.marketPeriod.from} — {detail.marketPeriod.to} · {detail.marketPeriod.steps} {t("개 수익률", "returns")}</p>}
          {detail.runEvidence && <p>{t("실행 당시 개인 기록", "Personal records at execution")} · {detail.runEvidence.recordFrom ?? t("처음", "First")} — {detail.runEvidence.recordTo} · {detail.runEvidence.revision?.slice(0,10) ?? t("미확인", "Unverified")}</p>}
          <p>{t("미래 생성", "Generated horizon")} · {detail.horizon} {t("단계", "steps")} · {detail.modelVersion} · seed {detail.seed}</p>
          {point.factors.map(factor => <p key={factor.key}>{factor.label} · {factor.observationDate} · {factor.source}</p>)}</details>
      </>}
  </section>;
}

function tone(value: number | null) {
  return value === null || value === 0 ? undefined : value > 0 ? "positive" : "negative";
}
