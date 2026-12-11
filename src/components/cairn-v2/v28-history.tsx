"use client";

import { useEffect, useId, useRef, type KeyboardEvent, type PointerEvent } from "react";
import { Button, ChoiceGroup, Field, Input, Status } from "@/components/cairn-ui";
import { useI18n } from "@/components/i18n/locale-provider";
import { useMeasuredPlot } from "@/components/use-measured-plot";
import { displayReadMoney, type BetaView } from "@/lib/cairn-v2/read-contract";
import { historySourceView } from "@/lib/cairn-v2/read-display";
import { CURRENT_VALUATION_SOURCE, historyWithCurrentValue } from "@/lib/cairn-v2/history-current";
import { hasPartialValuation } from "@/lib/cairn-v2/history-observations";
import { historyAxis, historyRows, historyWindowStart } from "@/lib/cairn-v2/read-presentation";
import { historyCurve, historyPlotRuns, type HistorySeries, type PlotReading } from "@/lib/cairn-v2/history-plot-geometry";
import { buildReturnTimeline } from "@/lib/return-timeline";
import type { BetaContext, BetaCurrency } from "@/lib/cairn-v2/navigation";
import type { DomainRead } from "@/lib/cairn-v2/read-contract";
import { ArrowUpRight } from "lucide-react";
import { useBetaPreferences } from "./beta-provider";
import { PeriodControls } from "./history-detail-controls";
import { PerformanceCaption, PerformanceStatus, usePeriodPerformance } from "./home-performance";
import { useBetaScopePicker } from "./beta-shell";
import { HistoryDateEvidence } from "./history-date-evidence";
import styles from "./v28-history.module.css";

type Metric = keyof HistorySeries;
const metrics = ["value", "return"] as const;

export function V28History({ view, currency, series, onToggle, detail = false, mobileHome = false, onExpand, evidence }: {
  view: BetaView;
  currency: BetaCurrency;
  series: HistorySeries;
  onToggle: (metric: Metric) => void;
  detail?: boolean;
  mobileHome?: boolean;
  onExpand?: (button: HTMLButtonElement) => void;
  evidence?: { context: BetaContext; read?: DomainRead };
}) {
  const { t, locale } = useI18n();
  const { period, historyDate, setHistoryDate, reduceEffects } = useBetaPreferences();
  const performance = usePeriodPerformance();
  const openScope = useBetaScopePicker();
  const descriptionId = useId();
  const gradientId = useId().replaceAll(":", "");
  const [size, measurePlot] = useMeasuredPlot();
  const plot = useRef<SVGSVGElement>(null);
  const touch = useRef<{ id: number; x: number; y: number; started: number; direction?: "horizontal" | "vertical" | "page" } | null>(null);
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
    live: row.source === CURRENT_VALUATION_SOURCE, partial: hasPartialValuation(row),
  }));
  const data = performance?.data;
  const recovered = !performance && observed.domain?.recoveredReturn;
  const returns: PlotReading[] = data ? data.points.map(row => ({
    date: row.date, value: row.returnPct, segment: row.segment,
    live: !!row.liveAsOf, estimated: !!(row.estimatedFx || row.reviewEstimated), basisDate: row.segment,
  })) : recovered ? buildReturnTimeline(historyRows(observed, "ALL").map(row => ({
    date: row.date, returnPct: row.exampleReturnPct, segment: row.segment,
  })), recovered, period === "ALL" ? undefined : end => historyWindowStart(end, period)).map(row => ({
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
  const margin = { left: mobileHome ? 10 : width < 420 ? 44 : 52, right: width - (mobileHome ? 10 : width < 420 ? 44 : 48), top: mobileHome ? 7 : detail ? 24 : 22, bottom: height - 4 };
  const x = (day: string) => margin.left + axis.fraction(day) * (margin.right - margin.left);
  const records = { value: drawableValues, return: visibleReturns };
  const selected = { value: values.find(row => row.date === date), return: visibleReturns.find(row => row.date === date) };
  const available = { value: drawableValues.some(row => row.value !== null), return: visibleReturns.some(row => row.value !== null) };
  const hasVisibleSeries = metrics.some(metric => series[metric] && available[metric]);
  const returnUnavailable = series.return && !available.return;
  const returnStatus = returnUnavailable && (performance
    ? <PerformanceStatus empty={performance.status === "ready"} className={styles.seriesStatus} onSelectAccount={openScope} />
    : <Status as="p" role="status" className={styles.seriesStatus}>{t("수익률을 표시할 기록이 없어요.", "No returns are available.")}</Status>);
  const money = (amount: number | null) => {
    if (amount === null) return "—";
    if (currency === "KRW" && !detail) return (amount / 10000).toLocaleString(locale, { maximumFractionDigits: 1 });
    return displayReadMoney(valuation, amount, currency);
  };
  const unit = currency === "USD" ? "USD" : detail ? t("원", "KRW") : t("만원", "×10k KRW");
  const percent = (amount: number) => amount.toLocaleString(locale, { maximumFractionDigits: 2, signDisplay: "exceptZero" }) + "%";
  const valueText = money(selected.value?.value ?? null);
  const returnText = selected.return?.value == null ? "—" : (selected.return.estimated ? "≈ " : "") + percent(selected.return.value);
  const partialLabel = series.value && selected.value?.partial
    ? t("일부 평가 소계", "Partial valuation subtotal") : null;
  const chosenIndex = date ? axis.dates.indexOf(date) : -1;
  const hasPlot = axis.dates.length > 0;
  function inspect(event: PointerEvent<SVGSVGElement>) {
    if (!hasPlot) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const fraction = Math.max(0, Math.min(1, ((event.clientX - rect.left) / rect.width * width - margin.left) / (margin.right - margin.left)));
    setHistoryDate(axis.nearest(axis.start + (axis.end - axis.start) * fraction));
  }
  function startInspection(event: PointerEvent<SVGSVGElement>) {
    if (event.pointerType === "mouse") {
      if (event.button === 0) inspect(event);
      return;
    }
    if (!hasPlot || !event.isPrimary) return;
    touch.current = { id: event.pointerId, x: event.clientX, y: event.clientY, started: window.performance.now() };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function moveInspection(event: PointerEvent<SVGSVGElement>) {
    if (event.pointerType === "mouse") return inspect(event);
    const gesture = touch.current;
    if (!gesture || gesture.id !== event.pointerId || gesture.direction === "vertical") return;
    const dx = Math.abs(event.clientX - gesture.x), dy = Math.abs(event.clientY - gesture.y);
    if (!gesture.direction && Math.max(dx, dy) > 8) gesture.direction = dy >= dx ? "vertical" : mobileHome && window.performance.now() - gesture.started < 180 ? "page" : "horizontal";
    if (gesture.direction === "horizontal") inspect(event);
  }
  function endInspection(event: PointerEvent<SVGSVGElement>) {
    const gesture = touch.current;
    if (gesture?.id !== event.pointerId) return;
    touch.current = null;
    const dx = Math.abs(event.clientX - gesture.x), dy = Math.abs(event.clientY - gesture.y);
    if (gesture.direction === "page" || gesture.direction === "vertical" || !gesture.direction && dy > 8 && dy >= dx) return;
    inspect(event);
    event.currentTarget.focus({ preventScroll: true });
  }
  function cancelInspection(event: PointerEvent<SVGSVGElement>) {
    if (touch.current?.id === event.pointerId) touch.current = null;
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
  return <section className={styles.history} data-v28-history={detail ? "detail" : "home"} data-v38-chart={mobileHome || undefined}>
    <div className={styles.heading}>
      {!detail && <h2>{t("자산의 흐름", "Value history")}</h2>}
      {controls}
      {onExpand && <Button className={styles.expand} variant="bare" type="button" aria-label={t("추이 상세", "View history details")} data-expand onClick={event => onExpand(event.currentTarget)}><ArrowUpRight size={15} aria-hidden /></Button>}
    </div>
    <div className={styles.surface}>
      <div className={styles.toolbar}>
        <div className={styles.reading}>
          <span>{date?.replaceAll("-", ".") ?? t("조회 가능한 날짜 없음", "No recorded date")}
            {partialLabel && <b className={styles.partialReading}> · {partialLabel}</b>}</span>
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
          aria-valuenow={hasPlot ? chosenIndex : undefined} aria-valuetext={date ? [date, series.value && valueText + (valueText === "—" ? "" : unit), partialLabel, series.return && returnText].filter(Boolean).join(" · ") : undefined}
          tabIndex={hasPlot ? 0 : undefined} onKeyDown={seek} onPointerDown={startInspection} onPointerMove={moveInspection}
          onPointerUp={endInspection} onPointerCancel={cancelInspection} onLostPointerCapture={cancelInspection}>
          <defs><linearGradient id={gradientId} x2="0%" y2="100%"><stop stopColor="var(--value-line)" stopOpacity=".25" /><stop offset="1" stopColor="var(--value-line)" stopOpacity=".015" /></linearGradient></defs>
          {hasVisibleSeries && [0, .5, 1].map(fraction => {
            const y = margin.top + fraction * (margin.bottom - margin.top);
            return <line className={styles.grid} key={fraction} x1={margin.left} x2={margin.right} y1={y} y2={y} />;
          })}
          {metrics.filter(metric => series[metric] && available[metric]).map(metric => {
            const rows = records[metric];
            const comparable = rows.filter(row => !row.partial && row.value !== null);
            const amounts = (comparable.length ? comparable : rows).flatMap(row => row.value === null ? [] : [row.value]);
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
                {before && !before.partial && before.value !== null && (metric === "value" ? before.segment === last.segment || axis.day(last.date) - axis.day(before.date) === 1 : before.segment === last.segment && axis.day(last.date) - axis.day(before.date) === 1) &&
                  <path data-history-live-link className={styles.trace} d={`M${x(before.date)},${y(before.value)} L${x(last.date)},${y(last.value)}`} strokeDasharray="3 5" />}
                <circle cx={x(last.date)} cy={y(last.value)} r="3" />
              </>}
              {rows.map(row => {
                if (!row.partial || row.value === null) return null;
                const yy = y(row.value);
                const offScale = yy < margin.top || yy > margin.bottom;
                const markerY = yy < margin.top ? margin.top + 6 : yy > margin.bottom ? margin.bottom - 6 : yy;
                const xx = x(row.date), radius = row.date === date ? 4.5 : 3;
                const delta = yy < margin.top ? -5 : 5;
                return <g key={row.date} data-history-partial={offScale ? "off-scale" : "in-range"}>
                  <circle className={styles.partialDot} cx={xx} cy={markerY} r={radius} />
                  {offScale && <path className={styles.partialArrow} d={`M${xx - 2.5},${markerY} L${xx},${markerY + delta} L${xx + 2.5},${markerY}`} />}
                  <title>{[row.date, `${t("일부 평가 소계", "Partial subtotal")} ${money(row.value)} ${unit}`,
                    offScale && t("축 범위 밖", "Outside the axis range")].filter(Boolean).join(" · ")}</title>
                </g>;
              })}
              {date && selected[metric]?.value != null && !selected[metric].partial && <circle className={styles.dot} cx={x(date)} cy={y(selected[metric].value)} r="4" />}
            </g>;
          })}
          {hasVisibleSeries && date && <line className={styles.guide} x1={x(date)} x2={x(date)} y1={margin.top} y2={margin.bottom} />}
        </svg>
        {!hasVisibleSeries && <div className={styles.empty}>{returnStatus || <Status as="p" role="status">{view.domain?.historyState === "loading" ? t("이력을 불러오는 중", "Loading history") : t("표시할 평가 기록이 없어요.", "No history to display.")}</Status>}</div>}
        {hasVisibleSeries && returnStatus && <div className={styles.seriesOverlay}>{returnStatus}</div>}
      </div>
      <div className={styles.dates} aria-hidden="true">
        {(mobileHome && axis.dates.length ? [...new Set([axis.dates[0], axis.dates.at(-1)!])] : axis.labels).map(day => <span key={day} style={{ left: 100 * x(day) / width + "%" }}>{day.slice(5).replace("-", ".")}</span>)}
      </div>
      {detail && series.return && available.return && (data ? <PerformanceCaption data={data} /> : <p className={styles.note}>{t("저장·복구 수익률은 기준이 다른 구간을 이어 그리지 않아요.", "Saved and reconstructed returns with different bases are shown separately.")}</p>)}
    </div>
    {detail && evidence && <HistoryDateEvidence date={date} row={valueRows.find(row => row.date === date)}
      live={selected.value?.live || selected.return?.live} basisDate={series.return ? selected.return?.basisDate : undefined}
      period={period} metric={series.value ? "value" : "return"} scopeLabel={view.scopeLabel} {...evidence} />}
  </section>;
}
