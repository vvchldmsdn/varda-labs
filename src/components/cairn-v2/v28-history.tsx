"use client";

import { useEffect, useId, useRef, type KeyboardEvent, type PointerEvent } from "react";
import { Button, ChoiceGroup, Field, Input, Status } from "@/components/cairn-ui";
import { useI18n } from "@/components/i18n/locale-provider";
import { useMeasuredPlot } from "@/components/use-measured-plot";
import { displayReadMoney, type BetaView } from "@/lib/cairn-v2/read-contract";
import { historySourceView } from "@/lib/cairn-v2/read-display";
import { CURRENT_VALUATION_SOURCE, historyWithCurrentValue } from "@/lib/cairn-v2/history-current";
import { historyAxis, historyRows } from "@/lib/cairn-v2/read-presentation";
import { historyCurve, historyPlotRuns, type HistorySeries, type PlotReading } from "@/lib/cairn-v2/history-plot-geometry";
import { buildReturnTimeline } from "@/lib/return-timeline";
import type { BetaCurrency } from "@/lib/cairn-v2/navigation";
import { ArrowUpRight } from "lucide-react";
import { useBetaPreferences } from "./beta-provider";
import { PeriodControls } from "./history-detail-controls";
import { PerformanceCaption, PerformanceStatus, usePeriodPerformance } from "./home-performance";
import styles from "./v28-history.module.css";

type Metric = keyof HistorySeries;
const metrics = ["value", "return"] as const;

export function V28History({ view, currency, series, onToggle, detail = false, onExpand }: {
  view: BetaView;
  currency: BetaCurrency;
  series: HistorySeries;
  onToggle: (metric: Metric) => void;
  detail?: boolean;
  onExpand?: (button: HTMLButtonElement) => void;
}) {
  const { t, locale } = useI18n();
  const { period, historyDate, setHistoryDate, reduceEffects } = useBetaPreferences();
  const performance = usePeriodPerformance();
  const descriptionId = useId();
  const gradientId = useId().replaceAll(":", "");
  const [size, measurePlot] = useMeasuredPlot();
  const plot = useRef<SVGSVGElement>(null);
  const lastSelection = useRef({ series, period });
  useEffect(() => {
    const changed = lastSelection.current.series !== series || lastSelection.current.period !== period;
    lastSelection.current = { series, period };
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (!changed || !plot.current || reduceEffects || media.matches) return;
    const effect = plot.current.animate([{ opacity: .48 }, { opacity: 1 }], { duration: 240, easing: "cubic-bezier(.2,.75,.24,1)" });
    const cancel = () => effect.cancel();
    media.addEventListener("change", cancel);
    return () => {
      cancel();
      media.removeEventListener("change", cancel);
    };
  }, [series, period, reduceEffects]);
  const observed = historySourceView(view).view;
  const valuation = historyWithCurrentValue(observed);
  const valueRows = historyRows(valuation, period);
  const storedRows = historyRows(observed, period);
  const values: PlotReading[] = valueRows.map(row => ({
    date: row.date, value: row.valueKrw, segment: row.valueSegment ?? row.segment,
    live: row.source === CURRENT_VALUATION_SOURCE,
  }));
  const data = performance?.data;
  const recovered = !performance && observed.domain?.recoveredReturn;
  const returns: PlotReading[] = data ? data.points.map(row => ({
    date: row.date, value: row.returnPct, segment: row.segment,
    live: !!row.liveAsOf, estimated: !!(row.estimatedFx || row.reviewEstimated), basisDate: row.segment,
  })) : recovered ? buildReturnTimeline(historyRows(observed, "ALL").map(row => ({
    date: row.date, returnPct: row.exampleReturnPct, segment: row.segment,
  })), recovered).map(row => ({
    date: row.date, value: row.returnPct, segment: row.basis + ":" + (row.segment ?? ""),
    estimated: row.basis === "recovered", basisDate: row.basis === "recovered" ? recovered.baseDate : null,
  })) : performance ? [] : storedRows.map(row => ({
    date: row.date, value: row.exampleReturnPct, segment: row.segment,
  }));
  // The valuation window is the shared date axis when it exists. Empty
  // valuation reads can still display a confirmed return series on its own dates.
  const axis = historyAxis(valueRows.length ? valueRows : returns.map(row => ({
    date: row.date, valueKrw: null, exampleReturnPct: null,
  })));
  const date = historyDate && axis.dates.includes(historyDate) ? historyDate : axis.dates.at(-1);
  const visibleReturns = returns.filter(row => {
    const day = axis.day(row.date);
    return day >= axis.start && day <= axis.end;
  });
  const rate = currency === "KRW" ? 1 : valuation.domain ? valuation.domain.moneyBasis.structure.usdKrwRate : valuation.fxRate;
  const drawableValues = rate && rate > 0 ? values : [];
  const width = size.width || 460, height = size.height || 242;
  const margin = { left: width < 420 ? 44 : 52, right: width - (width < 420 ? 44 : 48), top: detail ? 24 : 22, bottom: height - 4 };
  const x = (day: string) => margin.left + axis.fraction(day) * (margin.right - margin.left);
  const records = { value: drawableValues, return: visibleReturns };
  const selected = { value: values.find(row => row.date === date), return: visibleReturns.find(row => row.date === date) };
  const available = { value: drawableValues.some(row => row.value !== null), return: visibleReturns.some(row => row.value !== null) };
  const money = (amount: number | null) => {
    if (amount === null) return "—";
    if (currency === "KRW" && !detail) return (amount / 10000).toLocaleString(locale, { maximumFractionDigits: 1 });
    return displayReadMoney(valuation, amount, currency);
  };
  const unit = currency === "USD" ? "USD" : detail ? t("원", "KRW") : t("만원", "×10k KRW");
  const percent = (amount: number) => amount.toLocaleString(locale, { maximumFractionDigits: 2, signDisplay: "exceptZero" }) + "%";
  const valueText = money(selected.value?.value ?? null);
  const returnText = selected.return?.value == null ? "—" : (selected.return.estimated ? "≈ " : "") + percent(selected.return.value);
  const chosenIndex = date ? axis.dates.indexOf(date) : -1;
  const hasPlot = axis.dates.length > 0;
  function inspect(event: PointerEvent<SVGSVGElement>) {
    if (!hasPlot) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const fraction = Math.max(0, Math.min(1, ((event.clientX - rect.left) / rect.width * width - margin.left) / (margin.right - margin.left)));
    setHistoryDate(axis.nearest(axis.start + (axis.end - axis.start) * fraction));
  }
  function seek(event: KeyboardEvent<SVGSVGElement>) {
    const delta = ["ArrowLeft", "ArrowDown"].includes(event.key) ? -1 : ["ArrowRight", "ArrowUp"].includes(event.key) ? 1 : 0;
    if (!hasPlot || !delta && event.key !== "Home" && event.key !== "End") return;
    event.preventDefault();
    const index = event.key === "Home" ? 0 : event.key === "End" ? axis.dates.length - 1 : Math.min(axis.dates.length - 1, Math.max(0, chosenIndex + delta));
    setHistoryDate(axis.dates[index]);
  }
  function selectDate(requested: string) {
    const day = axis.day(requested);
    if (hasPlot && Number.isFinite(day)) setHistoryDate(axis.nearest(day));
  }
  const controls = <ChoiceGroup appearance="segmented" label={t("추이 지표", "History series")} className={styles.metrics}>
    {metrics.map(metric => <Button key={metric} variant="bare" type="button" data-history-metric={metric} aria-pressed={series[metric]} onClick={() => onToggle(metric)}>
      <i aria-hidden="true" />{metric === "value" ? t("평가액", "Value") : t("수익률", "Return")}
    </Button>)}
  </ChoiceGroup>;
  return <section className={styles.history} data-v28-history={detail ? "detail" : "home"}>
    <div className={styles.heading}>
      {!detail && <h2>{t("자산의 흐름", "Value history")}</h2>}
      {controls}
      {onExpand && <Button className={styles.expand} variant="bare" type="button" aria-label={t("추이 상세", "View history details")} data-expand onClick={event => onExpand(event.currentTarget)}><ArrowUpRight size={15} aria-hidden /></Button>}
    </div>
    <div className={styles.surface}>
      <div className={styles.toolbar}>
        <div className={styles.reading}>
          <span>{date?.replaceAll("-", ".") ?? t("조회 가능한 날짜 없음", "No recorded date")}</span>
          <div className={styles.amounts}>
            {series.value && <strong>{valueText}{valueText !== "—" && <small>{unit}</small>}</strong>}
            {series.return && <strong data-return-reading>{returnText}</strong>}
          </div>
        </div>
        <PeriodControls />
        {detail && hasPlot && <Field className={styles.dateInput}>{t("날짜 선택", "Select date")}<Input type="date" min={axis.dates[0]} max={axis.dates.at(-1)} value={date ?? ""} onChange={event => selectDate(event.currentTarget.value)} /></Field>}
      </div>
      <span id={descriptionId} className={styles.help}>{t("평가액은 실선, 수익률은 점선입니다. 방향키로 날짜를 선택할 수 있어요.", "Solid line for value, dashed line for return. Use the arrow keys to choose a date.")}</span>
      <div ref={measurePlot} className={styles.plot} data-history-plot>
        <svg ref={plot} viewBox={`0 0 ${width} ${height}`} role={hasPlot ? "slider" : undefined} aria-hidden={!hasPlot || undefined}
          aria-label={date} aria-describedby={descriptionId} aria-valuemin={hasPlot ? 0 : undefined} aria-valuemax={hasPlot ? axis.dates.length - 1 : undefined}
          aria-valuenow={hasPlot ? chosenIndex : undefined} aria-valuetext={date ? [date, series.value && valueText + (valueText === "—" ? "" : unit), series.return && returnText].filter(Boolean).join(" · ") : undefined}
          tabIndex={hasPlot ? 0 : undefined} onKeyDown={seek} onPointerDown={inspect} onPointerMove={event => {
            if (event.pointerType === "mouse" || event.buttons === 1) inspect(event);
          }}>
          <defs><linearGradient id={gradientId} x2="0%" y2="100%"><stop stopColor="var(--value-line)" stopOpacity=".25" /><stop offset="1" stopColor="var(--value-line)" stopOpacity=".015" /></linearGradient></defs>
          {hasPlot && [0, .5, 1].map(fraction => {
            const y = margin.top + fraction * (margin.bottom - margin.top);
            return <line className={styles.grid} key={fraction} x1={margin.left} x2={margin.right} y1={y} y2={y} />;
          })}
          {metrics.filter(metric => series[metric] && available[metric]).map(metric => {
            const rows = records[metric];
            const amounts = rows.flatMap(row => row.value === null ? [] : [row.value]);
            const min = Math.min(...amounts), max = Math.max(...amounts);
            const pad = (max - min || Math.max(Math.abs(min), 1) * .1) * .1;
            const low = min - pad, high = max + pad;
            const y = (amount: number) => margin.bottom - (amount - low) / (high - low) * (margin.bottom - margin.top);
            const last = rows.at(-1), before = rows.at(-2);
            return <g key={metric} data-history-series={metric} className={metric === "return" ? styles.returnLine : styles.valueLine}>
              {[high, (high + low) / 2, low].map(amount => <text className={styles.axis} key={amount} x={metric === "value" ? margin.left - 7 : margin.right + 7} textAnchor={metric === "value" ? "end" : "start"} y={y(amount)} dy=".3em">
                {metric === "return" ? amount.toLocaleString(locale, { maximumFractionDigits: 1 }) + "%" : currency === "USD"
                  ? (rate && amount / rate >= 1000 ? (amount / rate / 1000).toLocaleString(locale, { maximumFractionDigits: 1 }) + "k" : displayReadMoney(valuation, amount, currency))
                  : (amount / 10000).toLocaleString(locale, { maximumFractionDigits: 0 }) + t("만", "×10k")}
              </text>)}
              {historyPlotRuns(rows).map(run => {
                const points = run.map(row => ({x: x(row.date), y: y(row.value!)}));
                const path = historyCurve(points);
                return points.length === 1 ? <circle key={run[0].date} cx={points[0].x} cy={points[0].y} r="2.5" />
                  : <g key={run[0].date}>
                    {metric === "value" && <path fill={`url(#${gradientId})`} d={`${path} L${points.at(-1)!.x},${margin.bottom} H${points[0].x} Z`} />}
                    <path data-history-trace d={path} className={styles.trace} />
                  </g>;
              })}
              {last?.live && last.value !== null && <>
                {before && before.value !== null && (metric === "value" ? before.segment === last.segment || axis.day(last.date) - axis.day(before.date) === 1 : before.segment === last.segment && axis.day(last.date) - axis.day(before.date) === 1) &&
                  <path data-history-live-link className={styles.trace} d={`M${x(before.date)},${y(before.value)} L${x(last.date)},${y(last.value)}`} strokeDasharray="3 5" />}
                <circle cx={x(last.date)} cy={y(last.value)} r="3" />
              </>}
              {date && selected[metric]?.value != null && <circle className={styles.dot} cx={x(date)} cy={y(selected[metric].value)} r="4" />}
            </g>;
          })}
          {hasPlot && date && <line className={styles.guide} x1={x(date)} x2={x(date)} y1={margin.top} y2={margin.bottom} />}
        </svg>
        {!hasPlot && <Status as="p" role="status" className={styles.empty}>{view.domain?.historyState === "loading" ? t("이력을 불러오는 중", "Loading history") : t("표시할 평가 기록이 없어요.", "No history to display.")}</Status>}
      </div>
      <div className={styles.dates} aria-hidden="true">
        {axis.labels.map(day => <span key={day} style={{ left: 100 * x(day) / width + "%" }}>{day.slice(5).replace("-", ".")}</span>)}
      </div>
      {detail && series.return && (data ? <PerformanceCaption data={data} empty={!available.return} /> : performance ? <PerformanceStatus /> : <p className={styles.note}>{t("저장·복구 수익률은 기준이 다른 구간을 이어 그리지 않아요.", "Saved and reconstructed returns with different bases are shown separately.")}</p>)}
      {detail && selected.return?.basisDate && series.return && <p className={styles.note}>{t("선택 수익률의 기준일", "Return baseline for this date")} {selected.return.basisDate}</p>}
    </div>
  </section>;
}
