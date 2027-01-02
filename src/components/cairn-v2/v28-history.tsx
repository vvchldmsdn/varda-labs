"use client";

import { metricStatus } from "@/lib/cairn-v2/metric-status";
import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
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
import {useV42} from "./v42/mobile";
import { useV38Mobile } from "./use-v38-mobile";
import { ArrowUpRight, ChevronRight, Maximize } from "lucide-react";
import { RecoveryJourneyLink } from "@/components/recovery/recovery-return";
import { historyEventHref } from "@/lib/cairn-v2/history-return";
import { useBetaPreferences, useBetaReadFreshness } from "./beta-provider";
import { HistoryDate, PeriodControls } from "./history-detail-controls";
import { PerformanceCaption, PerformanceStatus, usePeriodPerformance } from "./home-performance";
import { useBetaScopePicker } from "./beta-shell";
import { HistoryDateEvidence } from "./history-date-evidence";
import { WeightedReturns } from "./weighted-returns";
import styles from "./v28-history.module.css";

type Metric = keyof HistorySeries;
const metrics = ["value", "return"] as const;

function homeDateLabels(axis: ReturnType<typeof historyAxis>, width: number) {
  if (axis.dates.length < 3) return axis.dates;
  const start = axis.dates[0], end = axis.dates.at(-1)!;
  const labels = [start];
  for (const fraction of [.25,.5,.75]) {
    const date = axis.nearest(axis.start + fraction * (axis.end - axis.start));
    const x = axis.fraction(date) * width;
    if (x - axis.fraction(labels.at(-1)!) * width >= 56 && width - x >= 56) labels.push(date);
  }
  return [...labels,end];
}

export function V28History({ view, currency, series, onToggle, detail = false, mobileHome = false, onExpand, evidence, onRequestWeighted }: {
  onRequestWeighted?: () => void;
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
  const freshness = useBetaReadFreshness();
  const tension=useV42();
  const mobile = useV38Mobile();
  const mobileDetail = Boolean(mobile && detail);
  const homeSheet = mobileDetail && tension && !!evidence;
  const weighted = detail && evidence?.context.mode === "domain" && !!evidence.read?.displayBinding && !evidence.context.scope.startsWith("portfolio:");
  const mobileChart = mobileHome || mobileDetail;
  const hold = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(hold.current), []);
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
  // Moving the cursor only changes the reading, not the timeline or SVG paths.
  const { valuation, valueRows, data, axis, values, visibleReturns, rate, records, available } = useMemo(() => {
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
    const visibleReturns = returns.filter(row => {
      const day = axis.day(row.date);
      return day >= axis.start && day <= axis.end;
    });
    const rate = currency === "KRW" ? 1 : valuation.domain ? valuation.domain.moneyBasis.structure.usdKrwRate : valuation.fxRate;
    const drawableValues = rate && rate > 0 ? values : [];
    const records = { value: drawableValues, return: visibleReturns };
    const available = { value: drawableValues.some(row => row.value !== null), return: visibleReturns.some(row => row.value !== null) };
    return { valuation, valueRows, data, axis, values, visibleReturns, rate, records, available };
  }, [view, period, performance, currency]);
  const date = historyDate && axis.dates.includes(historyDate) ? historyDate : axis.dates.at(-1);
  const [fallback, setFallback] = useState<{ requested: string; shown: string; period: string } | null>(null);
  const missingDate = fallback && fallback.period === period && fallback.shown === date &&
    !axis.dates.includes(fallback.requested) ? fallback.requested : null;
  const inputDate = missingDate ?? date;
  const selected = { value: values.find(row => row.date === date), return: visibleReturns.find(row => row.date === date) };
  const { width, height, margin, x, plots, dateLabels } = useMemo(() => {
    const width = size.width || 460, height = size.height || 242;
    const margin = { left: mobileHome ? 12 : width < 420 ? 44 : 52, right: width - (mobileHome ? 12 : width < 420 ? 44 : 48), top: mobileHome ? (height < 140 ? 10 : 18) : mobileDetail ? 32 : detail ? 24 : 22, bottom: height - (mobileHome ? height < 140 ? 8 : 14 : mobileDetail ? 12 : 4) };
    if (!detail && !mobileHome) {
      margin.left = 5;
      margin.right = width - 5;
    }
    const x = (day: string) => margin.left + axis.fraction(day) * (margin.right - margin.left);
    function plot(metric: Metric) {
      const rows = records[metric];
      const comparable = rows.filter(row => !row.partial && row.value !== null);
      const amounts = (comparable.length ? comparable : rows).flatMap(row => row.value === null ? [] : [row.value]);
      const min = Math.min(...amounts), max = Math.max(...amounts);
      const pad = (max - min || Math.max(Math.abs(min), 1) * .1) * .1;
      const peak=Math.max(Math.abs(min),Math.abs(max));
      const bigUsd=currency==="USD"&&rate&&peak/rate>=1e6;
      const bigKrw=currency==="KRW"&&peak>=1e8;
      const big=tension&&metric==="value"&&mobileDetail&&(bigUsd||bigKrw);
      const factor=bigUsd&&rate?(peak/rate>=1e9?rate*1e9:rate*1e6):(peak>=1e12?1e12:1e8);
      const axisTitle=bigUsd&&rate?(peak/rate>=1e9?"USD B":"USD M"):(peak>=1e12?"조원":"억원");
      const wonTicks = metric === "value" && currency === "KRW" && Math.max(Math.abs(min), Math.abs(max)) < 100000;
      const spread = Math.max(max - min, Math.abs(max) * .025, metric === "value" ? Math.max(1, Math.min(Math.abs(max), 120000)) : .12);
      const low = min - (mobileChart ? spread * .12 : pad), high = max + (mobileChart ? spread * .18 : pad);
      const rawStep = (high - low) / 3, magnitude = 10 ** Math.floor(Math.log10(rawStep));
      const step = ([1, 2, 2.5, 5, 10].find(n => n * magnitude >= rawStep) ?? 10) * magnitude;
      const ticks = mobileChart ? Array.from({ length: 4 }, (_, i) => (Math.ceil(low / step) + i) * step).filter(n => n <= high) : [high, (high + low) / 2, low];
      const returnDigits = high - low < .1 ? 3 : high - low < 1 ? 2 : 1;
      const y = (amount: number) => margin.bottom - (amount - low) / (high - low) * (margin.bottom - margin.top);
      const runs = historyPlotRuns(rows).map(run => {
        const points = run.map(row => ({x: x(row.date), y: y(row.value!)}));
        return {date:run[0].date, points, path:historyCurve(points)};
      });
      const comparableRange = homeSheet && comparable.length > 1 && !rows.some(row => row.partial) &&
        comparable.every(row => !row.estimated && (row.segment === comparable[0].segment || metric === "value" && row.live));
      return { big, factor, axisTitle, wonTicks, high, low, ticks, returnDigits, y, runs,
        range: comparableRange ? { min, max, last: comparable.at(-1)! } : null };
    }
    const dateLabels = mobileHome || mobileDetail
      ? axis.mobileLabels(margin.right - margin.left, !!mobileDetail)
      : detail ? axis.labels : homeDateLabels(axis, margin.right - margin.left);
    return {width, height, margin, x, dateLabels, plots: {
      value: available.value && series.value ? plot("value") : null,
      return: available.return && series.return ? plot("return") : null,
    }};
  }, [size.width, size.height, mobileHome, mobileDetail, detail, axis, records, currency, rate, tension, mobileChart, homeSheet, available, series.value, series.return]);
  const hasVisibleSeries = metrics.some(metric => series[metric] && available[metric]);
  const returnUnavailable = series.return && !available.return;
  const returnStatus = returnUnavailable && (performance
    ? <PerformanceStatus empty={performance.status === "ready"} className={styles.seriesStatus} onSelectAccount={openScope} />
    : <Status as="p" role="status" className={styles.seriesStatus}>{t("수익률을 표시할 기록이 없어요.", "No returns are available.")}</Status>);
  const money = (amount: number | null) => displayReadMoney(valuation, amount, currency);
  const unit = currency === "USD" ? "USD" : t("원", "KRW");
  const dayRecords = mobileHome && tension && date && evidence?.context.mode === "domain" &&
    evidence.read?.displayBinding && evidence.read.context.scope === evidence.context.scope &&
    evidence.read.context.currency === currency && evidence.context.currency === currency &&
    (view.domain?.historyState === "ready" || view.domain?.historyState === "partial") &&
    historyEventHref(evidence.context, date, freshness?.store.pendingEpoch(), {
      date, period, metric: series.value ? "value" : "return",
    });
  const percent = (amount: number) => amount.toLocaleString(locale, { minimumFractionDigits: !mobileHome && !detail ? 2 : 0, maximumFractionDigits: 2, signDisplay: "exceptZero" }) + "%";
  const valueText = money(selected.value?.value ?? null);
  const metric = metricStatus(selected.return?.value,{estimated:selected.return?.estimated});
  const returnText = selected.return?.value == null ? "—" : (metric.estimated ? "≈ " : "") + percent(selected.return.value);
  const partialLabel = series.value && selected.value?.partial
    ? t("일부 평가 소계", "Partial valuation subtotal") : null;
  const chosenIndex = date ? axis.dates.indexOf(date) : -1;
  const hasPlot = axis.dates.length > 0;
  function inspectX(clientX: number) {
    if (!hasPlot || !plot.current) return;
    const rect = plot.current.getBoundingClientRect();
    const fraction = Math.max(0, Math.min(1, ((clientX - rect.left) / rect.width * width - margin.left) / (margin.right - margin.left)));
    setFallback(null);
    setHistoryDate(axis.nearest(axis.start + (axis.end - axis.start) * fraction));
  }
  function inspect(event: PointerEvent<SVGSVGElement>) { inspectX(event.clientX); }
  function startInspection(event: PointerEvent<SVGSVGElement>) {
    if (event.pointerType === "mouse") {
      if (event.button === 0) inspect(event);
      return;
    }
    if (!hasPlot || !event.isPrimary) return;
    touch.current = { id: event.pointerId, x: event.clientX, y: event.clientY, started: window.performance.now() };
    clearTimeout(hold.current);
    const gesture = touch.current;
    hold.current = setTimeout(() => {
      if (touch.current !== gesture || gesture.direction) return;
      gesture.direction = "horizontal";
      inspectX(gesture.x);
    }, 180);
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
    clearTimeout(hold.current);
    touch.current = null;
    const dx = Math.abs(event.clientX - gesture.x), dy = Math.abs(event.clientY - gesture.y);
    if (gesture.direction === "page" || gesture.direction === "vertical" || !gesture.direction && dy > 8 && dy >= dx) return;
    inspect(event);
    event.currentTarget.focus({ preventScroll: true });
  }
  function cancelInspection(event: PointerEvent<SVGSVGElement>) {
    if (touch.current?.id === event.pointerId) { clearTimeout(hold.current); touch.current = null; }
  }
  function seek(event: KeyboardEvent<SVGSVGElement>) {
    const delta = ["ArrowLeft", "ArrowDown"].includes(event.key) ? -1 : ["ArrowRight", "ArrowUp"].includes(event.key) ? 1 : 0;
    if (!hasPlot || !delta && event.key !== "Home" && event.key !== "End") return;
    event.preventDefault();
    const index = event.key === "Home" ? 0 : event.key === "End" ? axis.dates.length - 1 : Math.min(axis.dates.length - 1, Math.max(0, chosenIndex + delta));
    setFallback(null);
    setHistoryDate(axis.dates[index]);
  }
  function selectDate(requested: string) {
    const day = axis.day(requested);
    if (!hasPlot || !requested || !Number.isFinite(day)) return;
    const shown = axis.nearest(day);
    setFallback(requested === shown ? null : {requested, shown, period});
    setHistoryDate(shown);
  }
  const controls = <ChoiceGroup appearance="segmented" label={t("추이 지표", "History series")} className={styles.metrics}>
    {metrics.map(metric => <Button key={metric} variant="bare" type="button" data-history-metric={metric} aria-pressed={series[metric]} aria-disabled={series[metric] && !(series.value && series.return) || undefined} onClick={() => onToggle(metric)}>
      <i aria-hidden="true" />{metric === "value" ? t("평가액", "Value") : t("수익률", "Return")}
    </Button>)}
  </ChoiceGroup>;
  const primary = plots.value ? "value" : "return";
  const range = plots[primary]?.range;
  const formatReading = (amount: number | null | undefined, key: Metric) => {
    if (amount == null || !Number.isFinite(amount)) return "—";
    if (key === "return") return percent(amount);
    const text = money(amount);
    return text === "—" ? text : text + (unit === "원" ? "" : " ") + unit;
  };
  const recent = useMemo(() => {
    if (!homeSheet || !hasVisibleSeries) return [];
    return axis.dates.slice(-8).reverse().map(day => ({
      day, value: records.value.find(row => row.date === day), change: records.return.find(row => row.date === day),
    }));
  }, [axis, homeSheet, hasVisibleSeries, records]);
  const dateLabel = homeSheet && !missingDate ? t("날짜 선택", "Pick date") : inputDate?.replaceAll("-", ".") || t("날짜 선택", "Select date");
  return <section className={styles.history} data-v28-history={detail ? "detail" : "home"} data-v38-chart={mobileHome || undefined} data-v38-history-detail={mobileDetail || undefined} data-home-timeline={homeSheet || undefined} data-motion={reduceEffects ? "reduced" : undefined}>
    <div className={styles.heading}>
      {!detail && <h2>{mobileHome ? t("자산의 흐름", "Value history") : t("자산 추이", "Value history")}{mobileHome && date && <HistoryDate date={date} />}</h2>}
      {!mobileDetail && controls}
      {!mobileHome && !detail && series.value && series.return &&
        <small className="axisNote54">{t("각 선은 독립 눈금", "Separate scales")}</small>}
      {onExpand && <Button className={styles.expand} variant="bare" type="button" aria-label={t("추이 상세", "View history details")} data-expand onClick={event => onExpand(event.currentTarget)}>{mobileHome ? <Maximize size={15} strokeWidth={1.4} aria-hidden /> : <ArrowUpRight size={15} aria-hidden />}</Button>}
    </div>
    <div className={styles.surface}>
      <div className={styles.toolbar}>
        <div className={styles.reading}>
          <span hidden={((mobileHome && !!date) || (!homeSheet && mobileDetail && hasPlot && !missingDate)) && !partialLabel}>
            {!mobileHome && !detail && <span aria-hidden="true">{t("자산 추이", "Value history")} </span>}
            {!date ? t("조회 가능한 날짜 없음", "No recorded date") : !mobileHome && <HistoryDate date={date} />}
            {homeSheet && ((series.value && selected.value?.live) || (series.return && selected.return?.live)) && t(" · 마감 전", " · Live")}
            {partialLabel && <b className={styles.partialReading}> · {partialLabel}</b>}</span>
          <div className={styles.amounts}>
            {series.value && <strong style={mobileHome ? {"--digits":valueText.length} as CSSProperties : undefined}>{valueText}{valueText !== "—" && <small>{unit}</small>}</strong>}
            {series.return && <strong data-return-reading data-status={metric.state} title={t(...metric.label)}>{returnText}</strong>}
          </div>
        </div>
        {mobileDetail ? controls : <PeriodControls summary={!detail} />}
        {detail && hasPlot && <Field style={tension ? {"--tx-date":JSON.stringify(dateLabel)} as CSSProperties : undefined} className={styles.dateInput}><span className={mobileDetail ? styles.help : undefined}>{t("날짜 선택", "Select date")}</span><Input type="date" min={axis.dates[0]} max={axis.dates.at(-1)} value={inputDate ?? ""} onChange={event => selectDate(event.currentTarget.value)} aria-describedby={missingDate ? descriptionId + "-nearest" : undefined} /></Field>}
        {detail && hasPlot && missingDate && date && <p role="status" className={styles.nearest} id={descriptionId + "-nearest"}>
          {t(`${missingDate} 기록이 없어 가장 가까운 ${date} 기록을 표시해요.`, `No record for ${missingDate}. Showing the closest record, ${date}.`)}
        </p>}
      </div>
      <span id={descriptionId} className={styles.help}>{t("평가액은 실선, 수익률은 점선입니다. 금액과 수익률은 각각 다른 눈금을 써요. 방향키로 날짜를 선택할 수 있어요.", "Solid line for value, dashed line for return. Value and return use different scales. Use the arrow keys to choose a date.")}</span>
      <div ref={measurePlot} className={styles.plot} data-history-plot>
        <svg ref={plot} viewBox={`0 0 ${width} ${height}`} role={hasPlot ? "slider" : undefined} aria-hidden={!hasPlot || undefined}
          aria-label={date} aria-describedby={descriptionId} aria-valuemin={hasPlot ? 0 : undefined} aria-valuemax={hasPlot ? axis.dates.length - 1 : undefined}
          aria-valuenow={hasPlot ? chosenIndex : undefined} aria-valuetext={date ? [date, series.value && valueText + (valueText === "—" ? "" : unit), partialLabel, series.return && returnText].filter(Boolean).join(" · ") : undefined}
          tabIndex={hasPlot ? 0 : undefined} onKeyDown={seek} onPointerDown={startInspection} onPointerMove={moveInspection}
          onPointerUp={endInspection} onPointerCancel={cancelInspection} onLostPointerCapture={cancelInspection}>
          <defs>{metrics.map(metric => <linearGradient key={metric} id={gradientId + metric} x1="0%" y1="0%" x2={mobileChart ? "12%" : "0%"} y2="100%">
            <stop stopColor={`var(--${metric}-line)`} stopOpacity={mobileChart ? metric === "value" ? .18 : .12 : .25} />
            {mobileChart && <stop offset=".7" stopColor={`var(--${metric}-line)`} stopOpacity=".035" />}
            <stop offset="1" stopColor={`var(--${metric}-line)`} stopOpacity={mobileChart ? 0 : .015} />
          </linearGradient>)}</defs>
          {!mobileChart && hasVisibleSeries && (detail ? [0, .5, 1] : [0, 1/3, 2/3, 1]).map(fraction => {
            const y = margin.top + fraction * (margin.bottom - margin.top);
            return <line className={styles.grid} key={fraction} x1={margin.left} x2={margin.right} y1={y} y2={y} />;
          })}
          {metrics.filter(metric => series[metric] && available[metric]).map(metric => {
            const rows = records[metric];
            const { big, factor, axisTitle, wonTicks, high, low, ticks, returnDigits, y, runs } = plots[metric]!;
            const last = rows.at(-1), before = rows.at(-2);
            return <g key={metric} data-history-series={metric} data-plot-top={margin.top} data-plot-bottom={margin.bottom} className={metric === "return" ? styles.returnLine : styles.valueLine}>
              {mobileDetail && <>
                <text className={styles.axisUnit} x={metric === "value" ? 0 : width} y={margin.top - 13} textAnchor={metric === "value" ? "start" : "end"}>
                  {metric === "return" ? t("수익률 · %", "Return · %") : big ? t("평가액 · ","Value · ")+axisTitle : currency === "USD" ? t("평가액 · USD", "Value · USD") : wonTicks ? t("평가액 · 원", "Value · KRW") : t("평가액 · 만원", "Value · ×10k KRW")}
                </text>
                {metric === (series.value && available.value ? "value" : "return") && ticks.map(amount => <line key={amount} className={styles.grid} x1={margin.left} x2={margin.right} y1={y(amount)} y2={y(amount)} />)}
              </>}
              {detail && ticks.map(amount => <text className={styles.axis} key={amount} x={metric === "value" ? margin.left - 7 : margin.right + 7} textAnchor={metric === "value" ? "end" : "start"} y={y(amount)} dy=".3em">
                {metric === "return" ? amount.toLocaleString(locale, { maximumFractionDigits: returnDigits,
                  signDisplay: Math.abs(amount) < .5 * 10 ** -returnDigits ? "never" : "auto" }) + "%" : big ? (amount/factor).toLocaleString(locale,{maximumFractionDigits:2,useGrouping:false}) : currency === "USD"
                  ? (rate && amount / rate >= 1000 ? (amount / rate / 1000).toLocaleString(locale, { maximumFractionDigits: 1 }) + "k" : displayReadMoney(valuation, amount, currency))
                  : wonTicks ? amount.toLocaleString(locale, { maximumFractionDigits: 0 })
                  : (amount / 10000).toLocaleString(locale, { maximumFractionDigits: high - low < 20000 ? 2 : 0 }) + (mobileDetail ? "" : t("만", "×10k"))}
              </text>)}
              {runs.map(({date: startDate, points, path}) => {
                return points.length === 1 ? <circle key={startDate} cx={points[0].x} cy={points[0].y} r="2.5" />
                  : <g key={startDate}>
                    {!homeSheet && (mobileChart || (metric === "value" && detail)) && <path fill={`url(#${gradientId}${metric})`} d={`${path} L${points.at(-1)!.x},${margin.bottom} H${points[0].x} Z`} />}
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
              {date && selected[metric]?.value != null && !selected[metric].partial && <g transform={`translate(${x(date)} ${y(selected[metric].value)})`}>
                {mobileChart && <><circle className={styles.aura} r="17" /><circle className={styles.ring} r="8" /></>}
                <circle className={styles.dot} r={mobileChart ? 3.8 : 4} />
              </g>}
            </g>;
          })}
          {hasVisibleSeries && date && <line className={styles.guide} x1={x(date)} x2={x(date)} y1={margin.top} y2={margin.bottom} />}
        </svg>
        {!hasVisibleSeries && <div className={styles.empty}>{returnStatus || <Status as="p" role="status">{view.domain?.historyState === "loading" ? t("이력을 불러오는 중", "Loading history") : t("표시할 평가 기록이 없어요.", "No history to display.")}</Status>}</div>}
        {hasVisibleSeries && returnStatus && <div className={styles.seriesOverlay}>{returnStatus}</div>}
      </div>
      {homeSheet && hasVisibleSeries && axis.dates.length > 1 ? <div className={styles.timeline}>
        <Input presentation="bare" type="range" min={0} max={axis.dates.length - 1} step={1} value={chosenIndex}
          aria-label={t("기록 날짜 이동", "Browse dates")} aria-valuetext={date}
          onChange={event => selectDate(axis.dates[event.currentTarget.valueAsNumber])}/>
        <HistoryDate date={axis.dates[0]}/><HistoryDate date={axis.dates[axis.dates.length - 1]}/>
      </div> : <div className={styles.dates} aria-hidden="true">
        {dateLabels.map(day => <span key={day} style={{ left: 100 * x(day) / width + "%" }}>{day.slice(5).replace("-", ".")}</span>)}
      </div>}
      {mobileDetail && <div className={styles.detailPeriods}><PeriodControls /></div>}
      {detail && series.return && available.return && (data ? <PerformanceCaption data={data} /> : <p className={styles.note}>{t("저장·복구 수익률은 기준이 다른 구간을 이어 그리지 않아요.", "Saved and reconstructed returns with different bases are shown separately.")}</p>)}
    </div>
    {detail && series.value && series.return && <small className={styles.note}>
      {t("평가액은 왼쪽, 수익률은 오른쪽 눈금", "Value on the left, return on the right")}</small>}
    {!detail && currency === "USD" && series.return && data?.currency === "KRW" &&
      <small className={styles.note}>{t("수익률은 원화 기준이에요.", "Returns are in KRW.")}</small>}
    {homeSheet && range && <dl className={styles.extremes} data-wide={formatReading(range.max, primary).length > 12 || undefined}>
      <div><dt>{primary === "value" ? t("최저 평가액","Lowest value") : t("최저 수익률","Lowest return")}</dt><dd>{formatReading(range.min, primary)}</dd></div>
      <div><dt>{primary === "value" ? t("최고 평가액","Highest value") : t("최고 수익률","Highest return")}</dt><dd>{formatReading(range.max, primary)}</dd></div>
      <div><dt>{range.last.live ? t("마감 전","Live") : t("최근","Latest")} {range.last.date.slice(5).replace("-", ".")}</dt><dd>{formatReading(range.last.value, primary)}</dd></div>
    </dl>}
    {dayRecords && date && <RecoveryJourneyLink className={styles.dayRecords} prefetch={false} href={dayRecords}>
      {date.slice(5).replace("-", ".")} {t("기록 보기","View records")} <ChevronRight size={14} strokeWidth={1.6} aria-hidden/>
    </RecoveryJourneyLink>}
    {detail && evidence && <HistoryDateEvidence date={date} row={valueRows.find(row => row.date === date)}
      live={selected.value?.live || selected.return?.live} basisDate={series.return ? selected.return?.basisDate : undefined}
      period={period} metric={series.value ? "value" : "return"} scopeLabel={view.scopeLabel} {...evidence} />}
    {weighted && <WeightedReturns key={evidence.context.scope} performance={performance} onRequest={onRequestWeighted}/>}
    {recent.length > 0 && <section className={styles.recent}>
      <h3>{t("최근 일별 기록", "Recent daily records")}</h3>
      {recent.map(({day, value, change}) =>
        <Button key={day} type="button" variant="bare" aria-pressed={date === day} onClick={() => selectDate(day)}>
          <span><HistoryDate date={day}/>
            {((series.value && value?.live) || (series.return && change?.live)) && <small>{t("마감 전", "Live")}</small>}
            {series.value && value?.partial && <small>{t("일부 평가 소계", "Partial subtotal")}</small>}
          </span>
          <span>
            {series.value && <b>{formatReading(value?.value, "value")}</b>}
            {series.return && <b data-return>{change?.estimated && change.value != null && "≈ "}{formatReading(change?.value, "return")}</b>}
          </span>
        </Button>)}
    </section>}
  </section>;
}
