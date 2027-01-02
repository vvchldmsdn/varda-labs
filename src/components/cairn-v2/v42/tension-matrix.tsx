"use client";
import feedback from "../beta-loading-screen.module.css";
import { Field, Button, Select } from "@/components/cairn-ui";

import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronDown, ChevronRight, RotateCcw } from "lucide-react";
import { useI18n } from "@/components/i18n/locale-provider";
import { instrumentLabel } from "@/lib/instrument-display";

import { betaHref, betaReadHref, type BetaContext } from "@/lib/cairn-v2/navigation";
import type { BetaView, DomainRead, ReadState } from "@/lib/cairn-v2/read-contract";
import { targetEditorHref } from "@/lib/cairn-v2/target-editor-contract";
import type { Listing } from "@/lib/cairn-v2/research-allocation";
import type { PortfolioRiskReadModel } from "@/lib/portfolio-risk-read-model";
import { useBetaPreferences, useBetaReadFreshness } from "../beta-provider";
import type { useVisitSlot } from "../visit-context";
import type { ResearchPosition, RiskMetric } from "../research-position";
import { HoldingReadStatus, type HoldingSummary } from "../v16-holding-read";
import { AnalysisExclusions } from "../analysis-exclusions";
import type { useRiskRead } from "./risk-read";
import { RiskSummary, RiskDetails, Exposure, Targets } from "./risk-summary";
import { Dial46 } from "./simulation-timeline";
import styles from "./risk.module.css";

export type RiskProps = {
  context: BetaContext; read?: DomainRead; view: BetaView; state: ReadState;
  rows: HoldingSummary[]; markets: { key: Listing; share: number }[];
};
export type RiskFilters = Omit<NonNullable<ResearchPosition["risk"]>, "key">;
export type PreviousRisk = NonNullable<ReturnType<typeof useRiskRead>["data"]>;

export function RiskPicker({ label, value, choices, select }: {
  label: string; value: number; choices: string[]; select: (next: number) => void;
}) {
  return <Field presentation="bare" className="plainChoice">
    <span aria-hidden="true">{choices[value]}</span><ChevronDown size={14} strokeWidth={1.8} aria-hidden="true"/>
    <Select presentation="bare" aria-label={label} value={value} onChange={event => select(Number(event.currentTarget.value))}>
      {choices.map((choice, index) => <option value={index} key={choice}>{choice}</option>)}
    </Select>
  </Field>;
}

function ObservationRange({ period, select, commit }: Pick<ReturnType<typeof useRiskRead>, "period" | "select" | "commit">) {
  const { t } = useI18n();
  const preset = (n: number) => <Button variant="bare" type="button" aria-pressed={period === n}
    disabled={period === n} onClick={() => select(n, true)}>{t(n + "일", n + "D")}</Button>;
  return <div className="corrRange" role="group" aria-label={t("분석 기간 조절", "Adjust observation window")}>
    {preset(period===21 ? 21 : 30)}
    {period !== null && <Dial46 min={period===21 ? 21 : 30} max={252} value={period} calendar
      label={t("상관계수 분석 기간", "Correlation window")}
      spoken={t(period + "일 관측", period + " observations")} onSelect={days => select(days > 21 && days < 30 ? 30 : days)} commit={commit}/>}
    {preset(252)}
  </div>;
}

const clamp = (n: number, count: number) => Math.min(count - 1, Math.max(0, n));
function correlation(n: number | null | undefined) {
  if (n == null || !Number.isFinite(n)) return "—";
  return (n >= .005 ? "+" : "") + (Math.abs(n) < .005 ? 0 : n).toFixed(2).replace("-", "−");
}

function Matrix({ model, down, pair, choose }: {
  model: PortfolioRiskReadModel; down: boolean; pair: string[]; choose: (next: string[]) => void;
}) {
  const { t } = useI18n();
  const root = useRef<HTMLDivElement>(null);
  const { instruments, portfolio } = model.calculation;
  const count = instruments.length;
  if (!portfolio || count < 2) return null;
  const stats = down ? portfolio.stress : portfolio;
  const values = stats.correlationMatrix;
  const labels = instruments.map(item => instrumentLabel({
    ...item, name: item.names.find(name => name.trim() && name.trim() !== item.ticker),
  }));
  const names = instruments.map((item, i) => labels.some((name,j) => j !== i && name === labels[i])
    ? [...new Set([labels[i], item.ticker, item.market, item.currency])].join(" · ") : labels[i]);
  const title = (r: number, c: number) => r === c
    ? [names[r], ...instruments[r].names.filter(name => name !== names[r])].join(" · ")
    : names[r] + " · " + names[c];
  const indexes = pair.map(key => instruments.findIndex(item => item.instrumentKey === key));
  // Keep an explicit selection through window changes. Otherwise start on
  // the strongest observed pair, ignoring the diagonal and missing cells.
  let [r, c] = indexes;
  if (indexes.length !== 2 || indexes.includes(-1)) {
    r = 0;
    c = 1;
    let strongest = -1;
    values?.forEach((row, i) => row.forEach((value, j) => {
      if (j > i && value != null && Math.abs(value) > strongest) {
        strongest = Math.abs(value);
        r = i;
        c = j;
      }
    }));
  }
  const pick = (i: number, j: number) => choose([instruments[i].instrumentKey, instruments[j].instrumentKey]);
  function selectCell(i: number, j: number) {
    if (i !== j) return pick(i, j);
    const other = r === i ? c : r;
    if (i !== other) pick(Math.min(i, other), Math.max(i, other));
  }
  function navigate(event: KeyboardEvent, i: number, j: number) {
    const directions: Record<string, number[]> = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] };
    const d = directions[event.key];
    if (!d) return;
    event.preventDefault();
    const row = clamp(i + d[0], count), col = clamp(j + d[1], count);
    pick(row, col);
    root.current?.querySelector<HTMLButtonElement>('[data-index="' + (row * count + col) + '"]')?.focus();
  }
  const minimum = portfolio.stress.minimumObservations;
  const { usableReturnObservations: usable, requestedReturnObservations: requested } = model.provenance;
  return <>
    <div className={styles.scroll}>
      <div className="corrMap" ref={root} role="group" aria-label={t("종목 간 상관계수", "Pair correlations")}
        style={{ "--n": count, "--cell": Math.max(28, Math.min(50, Math.floor(336 / count))) + "px", "--pair-row": (r + .5) / count * 100 + "%", "--pair-col": (c + .5) / count * 100 + "%" } as CSSProperties}>
        {instruments.map((a, i) => instruments.map((b, j) => {
          const n = values?.[i]?.[j], selected = r === i && c === j, mirror = r === j && c === i;
          const strength = n == null || !Number.isFinite(n) ? null : Math.min(Math.abs(n), 1);
          return <Button variant="bare" key={JSON.stringify([a.instrumentKey, b.instrumentKey])} type="button"
            style={i === j ? undefined : { "--dot-size": strength == null ? "0px" : "calc(7px + " + strength * 52 + "%)" } as CSSProperties}
            data-index={i * count + j} tabIndex={selected ? 0 : -1} aria-pressed={selected || mirror}
            data-matched={i === r || j === c} data-axis={i === r ? "row" : j === c ? "col" : ""}
            aria-label={i === j && r !== c ? t(names[i] + " 비교 종목으로 선택", "Compare " + names[i]) :
              title(i,j) + t(" 상관계수 ", " correlation ") + (strength == null ? t("계산 불가", "Unavailable") : correlation(n))}
            className={selected ? "chosen" : mirror ? "mirror" : ""} data-diagonal={i === j}
            onClick={() => selectCell(i,j)} onKeyDown={event => navigate(event,i,j)}>
            {i === j ? <span className="corrTicker" title={names[i]} data-lit={i === r || i === c}>{labels[i]}</span>
              : <i data-fall={n != null && n < 0} style={{ "--ink": strength == null ? 0 : .42 + .56 * strength } as CSSProperties}/>}
          </Button>;
        }))}
      </div>
    </div>
    <div className="corrLegend">
      {down ? <span>{t("포트 하락 ", "Down days ")}{model.inputHealth.downDayObservations ?? "—"} / {usable}</span>
        : <span className={usable === requested ? "sr-only" : undefined}>{t("원화 수익률 ", "KRW returns ")}{usable} / {requested}</span>}
      <span><i/>{t("반대 방향", "Opposite")}<i/>{t("같은 방향", "Together")}</span>
    </div>
    <p className="matrixKey">{t("원이 클수록 두 종목의 상관관계가 강해요.", "Larger circles indicate stronger correlations.")}</p>
    <div className="corrFoot" aria-live="polite" aria-atomic="true">
      {values ? <>
        <div><span className={styles.pairName}>{title(r,c)}</span><strong>{correlation(values[r]?.[c])}</strong></div>
        <div><span>{t("비중 가중 평균", "Weighted average")}</span><strong>{correlation(stats.weightedAverageCorrelation.value)}</strong></div>
      </> : <p>{t("하락일 관측이 " + minimum + "개 이상이면 비교할 수 있어요.", "At least " + minimum + " down days are required.")}</p>}
    </div>
  </>;
}

export function RiskReport(props: RiskProps & {
  query: ReturnType<typeof useRiskRead>;
  visit: ReturnType<typeof useVisitSlot<PreviousRisk>>;
  filters: ReturnType<typeof useVisitSlot<RiskFilters>>;
}) {
  const { context, read, rows, state, visit, filters } = props;
  const { t } = useI18n();
  const { positions } = useBetaPreferences();
  const epoch = useBetaReadFreshness()?.store.pendingEpoch();
  const router = useRouter();
  const key = JSON.stringify([read?.displayBinding, context.mode, context.scope, context.currency, read?.serviceDate, context.window]);
  const saved = filters ? filters.read() : positions.risk?.key === key ? positions.risk : null;
  const [pair, choose] = useState(saved?.pair ?? []);
  const [down, setDown] = useState(saved?.down ?? false);
  const [metric, setMetric] = useState<RiskMetric>(saved?.comparison ?? (saved?.signed ? "signed" : "share"));
  const query = props.query;
  const { data: current, period, enabled, stale, denied, failed } = query;
  const requiresRefresh = stale || denied;
  // This fallback belongs only to the matrix, never the current holdings graph.
  const cached = !current && !failed && (enabled || visit?.preview) ? visit?.read() : null;
  const previous = cached && cached.scope === context.scope && cached.serviceDate === read?.serviceDate &&
    cached.readEpoch === read?.readEpoch && cached.risk.selection.window === period ? cached : null;
  const data = current ?? previous;
  const model = data?.risk, p = model?.provenance;
  useEffect(() => {
    if (!enabled || period === null || requiresRefresh) return;
    const selection: RiskFilters = { pair, period, down, signed: metric === "signed",
      comparison: metric === "gap" || metric === "volatility" ? metric : undefined };
    if (filters) filters.save(selection);
    else positions.saveRisk({ key, ...selection });
  }, [enabled, requiresRefresh, positions, filters, key, pair, period, down, metric]);
  useEffect(() => {
    if (!visit || !enabled) return;
    if (failed || (current && current.state !== "ready" && current.state !== "partial")) visit.save(null);
    else if (current) {
      // Keep only this validated window. Never retain the full return series,
      // or renew the result's lifetime when only the selected pair changes.
      const { scope, serviceDate, readEpoch, state, risk } = current;
      visit.save({ scope, serviceDate, readEpoch, state, risk });
    }
  }, [visit, enabled, failed, current]);
  const message = !enabled && !previous ? null
    : period === null ? t("30~252개 사이로 관측 수를 선택해 주세요.", "Choose 30 to 252 observations.")
    : stale ? t("기준일 또는 계좌 정보가 바뀌었어요.", "The service date or account has changed.")
    : denied ? t("로그인과 계좌 조회 권한을 확인해 주세요.", "Check your sign-in and account access.")
    : failed ? t("위험 분석을 불러오지 못했어요.", "Risk analysis could not be loaded.")
    : !data ? t(period + "개 관측을 조회하고 있어요.", "Loading " + period + " observations…")
    : data.state === "empty" ? t("분석할 현재 보유가 없어요.", "No holdings in this scope.")
    : model?.calculation.calculationStatus === "standalone_only" ? t("상관계수는 분석 가능한 종목이 2개 이상일 때 계산해요.", "Correlations require at least two eligible holdings.")
    : data.state === "partial" ? t("분석 가능한 종목과 관측만 포함했어요.", "Only eligible holdings and observations are included.")
    : data.state !== "ready" ? t("공통 수익률 자료가 부족하거나 확인할 수 없어요.", "Shared returns are insufficient or unavailable.") : null;
  const detail = { ...context, window: period === null ? undefined : String(period) };
  const [size, setSize] = useState<{ matrix: number; summary: number } | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const summary = useRef<HTMLElement>(null);
  const loading = enabled && period !== null && !data && !failed;
  const days = period === null ? "—" : t(period + "관측일", period + " obs.");
  const resetLabel = period === 90 ? days : days + t(", 90관측일로 초기화", ", reset to 90 observations");
  const hasSummary = !!model?.calculation.portfolio && model.calculation.instruments.length > 0;
  useEffect(() => {
    const node = panel.current?.parentElement, stats = summary.current;
    if (!node || !stats || !hasSummary) return;
    const observer = new ResizeObserver(() => {
      const start = node.querySelector("header")?.getBoundingClientRect().bottom;
      const end = node.querySelector(".corrRange")?.getBoundingClientRect().top;
      const matrix = start != null && end != null ? Math.max(0,end - start) : panel.current?.offsetHeight ?? 0;
      setSize({ matrix, summary: stats.offsetHeight });
    });
    observer.observe(node);
    observer.observe(stats);
    return () => observer.disconnect();
  }, [hasSummary]);
  return <div className={"riskHome " + styles.portfolio} data-analysis-state={current?.state ?? (failed ? "unavailable" : enabled || previous ? "loading" : state)}>
    {previous && !visit?.preview && <div className={feedback.previous} role="status">{t("이전 분석 결과 · 갱신 중", "Previous analysis · Updating")}</div>}
    <section aria-busy={loading || !!previous} className="matrixArea matrixSeries" data-stress={down} data-has-matrix={hasSummary || (loading && !!size)}>
      <header>
        <h2>{t("상관계수 행렬", "Correlation matrix")}</h2>
        {(enabled || previous) && !requiresRefresh && <>
          <Button type="button" variant="bare" className="corrReset" disabled={period === 90}
            aria-label={resetLabel} title={resetLabel} onClick={() => query.select(90, true)}>
            {period == null ? days : t(period + "일", days)}<RotateCcw size={14} strokeWidth={1.7} aria-hidden="true"/>
          </Button>
          <RiskPicker label={t("상관계수 관측 대상", "Correlation sample")}
            choices={[t("전체", "All"), t("하락일", "Down days")]} value={Number(down)} select={value => setDown(value === 1)}/>
        </>}
      </header>
      {!enabled && !previous ? context.mode === "domain" ? <HoldingReadStatus state={state} className="riskNote"/> :
        <p>{t("예시에는 분석에 필요한 종목별 수익률 관측이 부족해요.", "The example has too few return observations.")}</p> : <>
        <div className="corrPanel" ref={panel} style={{ minHeight: loading ? size?.matrix : undefined }}>
          {message && <p role="status">{message}</p>}
          {failed && <Button variant="bare" type="button" className={styles.retry} onClick={() => {
            if (requiresRefresh) router.refresh();
            else if (period !== null) query.select(period, true);
          }}>{t("다시 조회", "Retry")}</Button>}
          {model && <Matrix model={model} down={down} pair={pair} choose={choose}/>}
        </div>
        {!requiresRefresh && <ObservationRange {...query}/>}
      </>}
    </section>
    {!requiresRefresh && <div className={styles.report}>
      {(hasSummary || (loading && size)) && <section className="riskStats" ref={summary}
        style={{ minHeight: loading ? size?.summary : undefined }} aria-busy={loading || !!previous}>
        {model ? <RiskSummary model={model} down={down} partial={data?.state === "partial"}/> :
          <p>{t("위험과 분산을 다시 계산하고 있어요.", "Updating risk and diversification…")}</p>}
      </section>}
      {model && <RiskDetails model={model} metric={metric} select={setMetric} picker={RiskPicker}/>}
      {!previous && <><Exposure {...props}/><Targets {...props} actions={rows.length > 0 && <div className={styles.actions}>
        <Link prefetch={false} href={targetEditorHref(context, epoch)}>{t("목표 설정", "Targets")}<ChevronRight size={14} aria-hidden="true"/></Link>
        <Link prefetch={false} href={betaReadHref(betaHref("/beta", context), epoch) + "#beta-contribution"}>{t("추가 투자", "Invest")}<ChevronRight size={14} aria-hidden="true"/></Link>
      </div>}/></>}
    </div>}
    {p && model && <details className="riskMore">
      <summary>{t("관측과 제외 근거", "Observations and exclusions")}</summary>
      <p>{p.firstServiceDate ?? "—"} – {p.lastServiceDate ?? "—"} · {t("유효 관측 ", "Usable returns ")}{p.usableReturnObservations} / {p.requestedReturnObservations}</p>
      <p>{t("비중 기준일 ", "Weights as of ")}{p.weightAsOfServiceDate ?? "—"} · KRW</p>
      <p>{t("포함 종목 ", "Included instruments ")}{p.includedInstrumentCount} · {t("제외 보유 ", "Excluded positions ")}{p.excludedHoldingCount}</p>
      <AnalysisExclusions rows={model.inputHealth.exclusions}/>
    </details>}
    {!requiresRefresh && <nav className={styles.links} aria-label={t("추가 분석", "More analysis")}>
      {context.mode === "domain" && period !== null && <>
        <Link prefetch={false} href={betaReadHref(betaHref("/beta/analysis", { ...detail, analysis: "risk" }), epoch)}>{t("위험·산출 근거", "Risk details")}</Link>
        <Link prefetch={false} href={betaReadHref(betaHref("/beta/analysis", { ...detail, analysis: "holdings" }), epoch)}>{t("집중·통화", "Concentration")}</Link>
        <Link prefetch={false} href={betaReadHref("/beta/etfs?" + new URLSearchParams({ mode: "domain", scope: context.scope, currency: context.currency }), epoch)}>{t("ETF 구성", "ETF holdings")}</Link>
      </>}
      {!rows.length && <Link prefetch={false} href={betaReadHref(betaHref("/beta/portfolio/structure", context), epoch)}>{t("자산 보기", "View assets")}</Link>}
    </nav>}
  </div>;
}
