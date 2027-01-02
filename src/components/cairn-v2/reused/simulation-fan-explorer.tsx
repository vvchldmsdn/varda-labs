"use client";
import { Button as CairnButton, Field as CairnField, Input as CairnInput, Select as CairnSelect, ChoiceGroup } from "@/components/cairn-ui";

import { PercentileSummary } from "../research-summary";
import { PositionContext } from "../research-position";
import { useContext, useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { InlineFutureTools } from "../research-dock-context";
import { SimulationTimeline } from "../v42/simulation-timeline";
import { ChevronDown, Expand } from "lucide-react";
import { useI18n } from "@/components/i18n/locale-provider";
import type { InspectSimulationPath, SimulationPathHandle, SimulationPathDetailNotice } from "@/lib/simulation-path-detail";
import { pagePathReader, storedPathReader } from "@/lib/cairn-v2/page-path-reader";
import { SimulationPointDetail } from "../simulation-point-detail";
import { useV42 } from "../v42/mobile";
import { SimulationLandscape } from "./simulation-landscape";
import landscape from "./simulation-landscape.module.css";
import { AreaChart, ChartNoAxesCombined, ChevronLeft, ChevronRight, X } from "./icons";
import { useSimulationChartGeometry } from "../simulation-chart-geometry";
import { nearestSimulationBand, forEachSimulationFanPathPoint, nearestSimulationFanPath, nearestSimulationFanPathPoint, prepareFanChart, simulatedWeekday, simulationFanPathCount, simulationFanPathIdentity, simulationReturnLabel, type ResearchFanChartData, type ResearchFanChartValueDomain, type SimulationFanPathSource } from "./simulation-presentation";
import styles from "./simulation-fan.module.css";
import chartStyles from "./simulation-path-chart.module.css";
import { endTone, summarizeEnds } from "./terminal-paths";
import { SimulationPathCanvas } from "./simulation-path-canvas";

// A new receipt may reorder or omit samples. Resolve the original path
// number against the new data instead of restoring an array offset.
function simulationFanPathOffset(source: SimulationFanPathSource, identity: number | null) {
    if (identity === null || !Number.isSafeInteger(identity) || identity < 0) return null;
    if (source.kind === "all") return identity < source.paths.pathCount ? identity : null;
    const index = source.paths.findIndex(path => path.pathIndex === identity);
    return index < 0 ? null : index;
}

export function SimulationFanExplorer({ execution, prepared, valueDomain, large = false, compact = false, preview = false, mobileReading = false, initialMode, PointSheet,
    pathDetail, pathDetailNotice, inspectPathAction, receipt, pathModel = "bootstrap", modeledCurrentValueKrw, fixedHolding, assetComparison }: {
    execution: ResearchFanChartData;
    prepared?: ReturnType<typeof prepareFanChart>;
    valueDomain?: ResearchFanChartValueDomain;
    large?: boolean;
    compact?: boolean;
    /** Home-only graph surface. The full explorer remains unchanged. */
    preview?: boolean;
    mobileReading?: boolean;
    PointSheet?: typeof import("../research-disclosure").ResearchDisclosure;
    /** A display preference only; no research or data fetch follows mode changes. */
    initialMode?: "band" | "paths";
    pathDetail?: SimulationPathHandle;
    pathDetailNotice?: SimulationPathDetailNotice;
    inspectPathAction?: InspectSimulationPath;
    pathModel?: SimulationPathHandle["model"];
    assetComparison?: import("@/lib/cairn-v2/simulation-contract").SimulationRead["assetComparison"];
    receipt?: string;
    modeledCurrentValueKrw?: number;
    fixedHolding?: { label: string; valueKrw: number };
}) {
    const { locale, t } = useI18n();
    const bandGradient = useId();
    const detailed = !compact && !preview;
    const executionName = execution.id.startsWith("owner-") && execution.name === "내 포트폴리오"
        ? t("내 포트폴리오","My portfolio")
        : execution.name;
    const ref = useRef<HTMLDivElement>(null);
    const inlineChart = useRef<HTMLDivElement>(null);
    const inlineDetails = useRef<HTMLDivElement>(null);
    const [expansion, setExpansion] = useState<{ origin: HTMLButtonElement; height: number; detailHeight: number } | null>(null);
    const [openAssets,setOpenAssets] = useState<ReadonlySet<string>>(()=>new Set());
    const [showInspector, setShowInspector] = useState(true);
    const closeExpansion = useCallback(() => setExpansion(null), []);
    const {source, domain} = useMemo(() => prepared?.execution === execution ? prepared : prepareFanChart(execution), [execution, prepared]);
    const reader = useMemo(() => pathDetail ? storedPathReader(pathDetail) : inspectPathAction && receipt && execution.displayPaths
        ? pagePathReader(inspectPathAction, receipt, execution.displayPaths, pathModel) : undefined,
        [pathDetail, inspectPathAction, receipt, execution.displayPaths, pathModel]);
    const canRead = !!(reader || pathDetail);
    const pathCount = simulationFanPathCount(source);
    const inline = useV42() && mobileReading && !!PointSheet;
    const [width, setWidth] = useState(960);
    const [plotHeight, setPlotHeight] = useState(430);
    const {key:positionKey, slot} = useContext(PositionContext) ?? {};
    const [saved] = useState(() => {
        const previous = PointSheet && positionKey ? slot?.read() : null;
        return previous?.key === positionKey ? previous : null;
    });
    const [chosenMode, setMode] = useState<"band" | "paths" | null>(saved?.mode ?? null);
    const mode = chosenMode ?? (inline && pathCount > 0 ? "paths" : initialMode) ?? (source.kind === "all" ? "paths" : "band");
    const showLines = inline && mode === "paths" && pathCount > 0;
    const [activeStep, setActiveStep] = useState<number | null>(saved?.step != null && saved.step >= 0 && saved.step <= execution.assumptions.horizon ? saved.step : null);
    const [chosenUnit, setUnit] = useState<"index" | "return" | null>(saved?.unit ?? null);
    const unit = chosenUnit ?? (mobileReading ? "return" : "index");
    const [hoveredPath, setHoveredPath] = useState<number | null>(null);
    const [selectedPath, setSelectedPath] = useState(() => simulationFanPathOffset(source, saved?.pathIndex ?? null));
    useEffect(()=>{
        if (PointSheet && positionKey && slot && !slot.preview) {
            const pathIndex = selectedPath === null ? null : simulationFanPathIdentity(source, selectedPath) ?? null;
            slot.save({key:positionKey,pathIndex,step:activeStep,mode,unit});
        }
    },[PointSheet,positionKey,slot,source,selectedPath,activeStep,mode,unit]);
    const [showDistribution, setShowDistribution] = useState(false);
    const [hoverStep, setHoverStep] = useState<number | null>(null);
    const drag = useRef<{ id: number; x: number; y: number; vertical: boolean } | null>(null);
    useEffect(() => {
        if (!ref.current)
            return;
        const observer = new ResizeObserver(([entry]) => {
            if (entry.contentRect.width > 0) {
                setWidth(entry.contentRect.width);
                setPlotHeight(Math.max(90, entry.contentRect.height));
            }
        });
        observer.observe(ref.current);
        return () => observer.disconnect();
    }, [expansion]);
    const height = preview ? Math.max(90,plotHeight) : compact ? (width < 600 ? 150 : 160) : large ? plotHeight : 280;
    const left = mobileReading ? 14 : 52;
    const right = width - (mobileReading ? 14 : 16);
    const top = showLines && !expansion ? 14 : mobileReading ? 18 : 20;
    const bottom = height - (showLines && !expansion ? 28 : inline ? 38 : mobileReading ? 30 : 35);
    // Keep one linear scale over the whole horizon. Hidden tail paths should
    // only affect the scale when the chart actually draws those paths.
    const visibleDomain = useMemo(() => {
        if (!inline || mode !== "band" || selectedPath !== null) return domain;
        let min = 100, max = 100;
        for (const { p10, p50, p90 } of execution.bands) {
            min = Math.min(min, p10, p50, p90);
            max = Math.max(max, p10, p50, p90);
        }
        return Number.isFinite(min) && Number.isFinite(max) ? { min, max } : domain;
    }, [inline, mode, selectedPath, domain, execution.bands]);
    const geometry = useSimulationChartGeometry(execution, visibleDomain, valueDomain, { left, right, top, bottom, mobileReading });
    const step = hoverStep ?? activeStep ?? execution.assumptions.horizon;
    const band = nearestSimulationBand(execution.bands, step);
    const format = (value: number) => unit === "return" ? simulationReturnLabel(value) : value.toFixed(1);
    const pathSelection = selectedPath ?? hoveredPath;
    const focusedPath = (mode === "paths" || (mobileReading && selectedPath !== null)) && pathSelection !== null && pathSelection < pathCount ? pathSelection : null;
    const pathPoint = focusedPath === null ? null : nearestSimulationFanPathPoint(source, focusedPath, step);
    const displayedStep = pathPoint?.stepIndex ?? band?.stepIndex ?? execution.assumptions.horizon;
    const activeX = geometry.x(displayedStep);
    const focusedIdentity = focusedPath === null ? null : simulationFanPathIdentity(source, focusedPath);
    const terminal = useMemo(() => inline ? summarizeEnds(source, execution.assumptions.horizon) : undefined,
        [inline, source, execution.assumptions.horizon]);
    const pointValue = pathPoint?.indexValue;
    const tone = endTone(pointValue);
    // Match the highlighted line to the end-of-run legend, even at an earlier step.
    const lineTone = terminal && focusedPath !== null ? endTone(terminal.ends[focusedPath]) : tone;
    const pointColor = lineTone === "gain" ? "var(--mobile-up)" : lineTone === "loss" ? "var(--mobile-down)" : "var(--mobile-ink)";
    const markerColor = inline ? "var(--mobile-muted)" : "var(--negative)";
    const selectedLine = useMemo(() => {
        if (focusedPath === null)
            return null;
        const points: string[] = [];
        forEachSimulationFanPathPoint(source, focusedPath, (step, value) => points.push(`${points.length ? "L" : "M"}${geometry.x(step)},${geometry.y(value)}`));
        return points.join(" ");
    }, [source, focusedPath, geometry]);
    const axisSteps = width < 480 ? [0, 0.5, 1] : [0, 0.25, 0.5, 0.75, 1];
    function pointerPoint(event: PointerEvent<SVGSVGElement>) {
        const matrix = event.currentTarget.getScreenCTM();
        if (!matrix) return null;
        const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
        return Number.isFinite(point.x) && Number.isFinite(point.y) ? point : null;
    }
    function leave() { setHoverStep(null); setHoveredPath(null); }
    function inspectStep(next: number) { leave(); setActiveStep(next); }
    function selectPath(path: number | null) {
        leave();
        if (path !== null) {
            setMode("paths");
            if (selectedPath === null) setShowInspector(true);
        }
        setSelectedPath(path === null ? null : Math.max(0, Math.min(pathCount - 1, path)));
    }
    function changeMode(next: "band" | "paths") {
        if (inline && next === "band") selectPath(null);
        setMode(next);
    }
    function inspectPoint(point: DOMPoint, commit: boolean) {
        const next = Math.max(0, Math.min(execution.assumptions.horizon,
            Math.round(((point.x - left) / Math.max(1, right - left)) * execution.assumptions.horizon)));
        const canPick = selectedPath === null && mode === "paths" && pathCount > 0;
        if (commit) {
            inspectStep(next);
            if (canPick) selectPath(nearestSimulationFanPath(source, next, point.y, geometry.y, Infinity));
        } else if (selectedPath === null || drag.current) {
            setHoverStep(next);
            if (canPick) setHoveredPath(nearestSimulationFanPath(source, next, point.y, geometry.y));
        }
    }
    const moveFrame = useRef<number | null>(null);
    function cancelMove(){
        if(moveFrame.current!==null) cancelAnimationFrame(moveFrame.current);
        moveFrame.current=null;
    }
    useEffect(()=>{drag.current=null;return cancelMove;},[expansion,execution]);
    function movePointer(event: PointerEvent<SVGSVGElement>) {
        const point = pointerPoint(event);
        if (!point) return;
        const gesture = drag.current;
        cancelMove();
        const previewPoint = () => {
            moveFrame.current=requestAnimationFrame(()=>{
                moveFrame.current=null;
                inspectPoint(point,false);
            });
        };
        if (!gesture) {
            if (event.pointerType === "mouse") previewPoint();
            return;
        }
        if (gesture.id !== event.pointerId || gesture.vertical) return;
        if (!expansion && event.pointerType !== "mouse") {
            const dx = Math.abs(point.x - gesture.x), dy = Math.abs(point.y - gesture.y);
            if (dy > 8 && dy > dx) { gesture.vertical = true; leave(); return; }
            if (dx < 8) return;
        }
        // A cancelled drag must not replace the committed step in the chart or its detail.
        previewPoint();
    }
    function openExpansion(origin: HTMLButtonElement, inspect: boolean) {
        cancelMove();
        leave();
        setShowInspector(inspect || !mobileReading || inline);
        setExpansion({ origin, height: inlineChart.current?.offsetHeight ?? 0, detailHeight: inlineDetails.current?.offsetHeight ?? 0 });
    }
    function inspectWithKeyboard(event: KeyboardEvent<SVGSVGElement>) {
        if (event.key === "Home" || event.key === "End") {
            event.preventDefault();
            inspectStep(event.key === "Home" ? 0 : execution.assumptions.horizon);
        } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault();
            setHoveredPath(null);
            inspectStep(Math.max(0, Math.min(execution.assumptions.horizon, step + (event.key === "ArrowRight" ? 1 : -1))));
        }
        else if (mode === "paths" && pathCount && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
            event.preventDefault();
            selectPath(selectedPath === null ? 0 : selectedPath + (event.key === "ArrowDown" ? 1 : -1));
        }
        else if (!expansion && event.key === "Escape" && (selectedPath !== null || activeStep !== null || hoveredPath !== null)) {
            event.preventDefault();
            event.stopPropagation();
            setHoveredPath(null);
            setSelectedPath(null);
            setHoverStep(null);
            setActiveStep(null);
        }
    }
    const figure = <figure className={`${large ? styles.stageFan : "min-w-0"}`} data-research-fan-chart={execution.id} data-fan-mode={mode} data-fan-path-coverage={source.kind}>
      {!preview && (!inline || expansion) && <div className={styles.fanControls} data-fan-toolbar aria-label={t("그래프 표시 설정","Chart display settings")}>
        <ChoiceGroup label="경로 표시">
          {([
            { key: "band", label: "분포 구간", en: "Distribution", icon: AreaChart },
            { key: "paths", label: source.kind === "all" ? "전체 경로" : "표본 경로", en: source.kind === "all" ? "All paths" : "Sample paths", icon: ChartNoAxesCombined },
        ] as const).map(({ key, label, icon: Icon }) => (<CairnButton variant="ghost" key={key} type="button" aria-pressed={mode === key} onClick={() => changeMode(key)} className="flex items-center gap-2">
              <Icon size={14} aria-hidden="true"/>
              <>{t(label, key === "paths" ? (source.kind === "all" ? "All paths" : "Sample paths") : "Distribution")}</>
            </CairnButton>))}
        </ChoiceGroup>
        <ChoiceGroup label={t("차트 단위","Chart unit")}>
          {([
            { key: "return", label: "수익률" },
            { key: "index", label: "시작값 100" },
        ] as const).map(({ key, label }) => (<CairnButton variant="ghost" key={key} type="button" aria-pressed={unit === key} onClick={() => setUnit(key)}>
              <>{t(label, key === "return" ? "Return" : "Start at 100")}</>
            </CairnButton>))}
        </ChoiceGroup>
      </div>}
      {band && !compact && !preview && !expansion && !mobileReading ? <div className={styles.fanReadout} data-fan-readout>
        <p>{displayedStep === 0 ? t("현재","Now") : t(`${displayedStep}단계`,`Step ${displayedStep}`)}<span>{pathPoint && focusedIdentity !== null && focusedIdentity !== undefined ? `${source.kind === "all" ? t("경로","Path") : t("표본","Sample")} ${focusedIdentity + 1}${selectedPath === focusedPath ? t(" · 선택됨"," · Selected") : ""}` : t("분포의 세 지점","Three percentiles")}</span></p>
        {pathPoint ? <strong>{format(pathPoint.indexValue)}</strong> : <dl><div><dt>P10</dt><dd>{format(band.p10)}</dd></div><div><dt>P50</dt><dd>{format(band.p50)}</dd></div><div><dt>P90</dt><dd>{format(band.p90)}</dd></div></dl>}
      </div> : null}
      <div ref={ref} data-fan-plot data-focused-path={showLines && selectedPath !== null || undefined} className={`${large ? styles.fanPlot : "w-full"} ${chartStyles.plot}`} style={large || preview ? undefined : { height }}>
        {execution.bands.length > 0 && mode === "paths" && pathCount > 0 ? <SimulationPathCanvas source={source} width={width} height={height} x={geometry.x} y={geometry.y} neutralPaths={detailed} terminalSummary={terminal}/> : null}
        {execution.bands.length ? (<svg viewBox={`0 0 ${width} ${height}`} className={chartStyles.overlay} role="slider" tabIndex={0}
            aria-valuemin={0} aria-valuemax={execution.assumptions.horizon} aria-valuenow={displayedStep}
            aria-valuetext={`${t(`${displayedStep}단계`,`Step ${displayedStep}`)} · ${pathPoint ? format(pathPoint.indexValue) : band ? format(band.p50) : "—"}`}
            onPointerMove={movePointer} onPointerDown={event => {
                if (!event.isPrimary || event.button !== 0) {cancelMove();drag.current=null;leave();return;}
                const point = pointerPoint(event);
                if (!point) return;
                drag.current = { id: event.pointerId, x: point.x, y: point.y, vertical: false };
                event.currentTarget.setPointerCapture(event.pointerId);
            }} onPointerUp={event => {
                cancelMove();
                const gesture = drag.current;
                if (!gesture || gesture.id !== event.pointerId) return;
                drag.current = null;
                const point = pointerPoint(event);
                if (point && !gesture.vertical) inspectPoint(point, true);
                else leave();
            }} onPointerLeave={() => { if (!drag.current) { cancelMove();leave(); } }} onPointerCancel={() => { cancelMove();drag.current = null; leave(); }}
            onLostPointerCapture={() => { if (drag.current) { cancelMove();drag.current = null; leave(); } }}
            onKeyDown={inspectWithKeyboard} aria-label={t(`${executionName} 연구 시뮬레이션 ${source.kind === "all" ? "전체" : "표본"} ${pathCount}개 경로와 P10 P50 P90 구간`,`${executionName} simulation, ${pathCount} ${source.kind === "all" ? "paths" : "sample paths"}, P10 P50 P90`)}>
            <title>{t(`${executionName} 확률 분포`,`${executionName} probability distribution`)}</title>
            <desc>{t("좌우 방향키로 시점을, 위아래 방향키로 경로를 선택합니다. Home과 End로 처음과 마지막 시점으로 이동합니다.","Left and right choose a step. Up and down choose a path. Home and End move to the first and last steps.")}</desc>
            {showLines && !expansion ? <line x1={right} x2={right} y1={top} y2={bottom} stroke="var(--mobile-line)"/> :
              (mobileReading ? [0,.5,1] : [0,.25,.5,.75,1]).map((ratio) => {
                const value = geometry.min + (geometry.max - geometry.min) * ratio;
                return (<g key={ratio}>
                  <line x1={left} x2={right} y1={geometry.y(value)} y2={geometry.y(value)} stroke="var(--wash)" strokeDasharray="2 6"/>
                  {inline && ratio !== .5 && <text x={left} y={geometry.y(value) + (ratio === 1 ? -5 : 12)} fill="var(--mobile-muted)" fontSize="11">
                    {format(value)}
                  </text>}
                  {!mobileReading && <text x={left - 10} y={geometry.y(value) + 4} textAnchor="end" fill="var(--faint)" fontSize="10">
                    {format(value)}
                  </text>}
                </g>);
            })}
            <line x1={left} x2={right} y1={geometry.y(100)} y2={geometry.y(100)} stroke="var(--faint)" strokeDasharray="4 5"/>
            <g data-path-lines key={`${execution.id}-${mode}`} className={styles.fanReveal}>
            {detailed ? <>
              {!showLines && <><defs><linearGradient id={bandGradient} x1="0" y1="0" x2="0" y2="1">
                <stop stopColor="var(--negative)" stopOpacity=".04"/><stop offset=".48" stopColor="var(--negative)" stopOpacity=".2"/><stop offset="1" stopColor="var(--negative)" stopOpacity=".04"/>
              </linearGradient></defs>
              <path d={`${geometry.upperArea} ${geometry.lowerArea}`} fill={`url(#${bandGradient})`}/>
              <path d={geometry.lower} fill="none" stroke="var(--negative)" strokeOpacity=".18"/>
              <path d={geometry.upper} fill="none" stroke="var(--negative)" strokeOpacity=".18"/></>}
              <path d={geometry.median} fill="none" stroke={inline ? "var(--mobile-solid)" : "var(--accent)"} strokeWidth={inline ? 3.8 : mobileReading ? 9 : 6} strokeOpacity={inline ? .95 : .12} strokeLinejoin="round"/>
              <path d={geometry.median} fill="none" stroke={inline ? "var(--mobile-ink)" : "var(--accent)"} strokeWidth={inline ? 1.9 : 2.1} strokeLinecap="round" strokeLinejoin="round"/>
              {inline && selectedLine && <path d={selectedLine} fill="none" stroke="var(--paper)" strokeWidth="4.7" opacity=".8" pointerEvents="none"/>}
              {selectedLine && <path d={selectedLine} fill="none" stroke={inline ? pointColor : "var(--negative)"} strokeWidth={inline ? 2.35 : 2.1} strokeLinecap="round" data-selected-simulation-path={focusedIdentity}/>}
            </> : <>
            {mode === "band" ? <>
              <path d={geometry.upperArea} fill="var(--accent)" opacity=".10"/>
              <path d={geometry.lowerArea} fill="var(--negative)" opacity=".08"/>
            </> : null}
            <path d={geometry.lower} fill="none" stroke="var(--faint)" strokeDasharray="4 5" strokeWidth="1"/>
            <path d={geometry.upper} fill="none" stroke="var(--faint)" strokeDasharray="4 5" strokeWidth="1"/>
            <path d={geometry.median} fill="none" stroke="var(--ink)" strokeWidth="1.4"/>
            {selectedLine ? <path d={selectedLine} fill="none" stroke="var(--paper)" strokeWidth="4" pointerEvents="none"/> : null}
            {selectedLine ? <path d={selectedLine} fill="none" stroke="var(--ink)" strokeWidth="2.2" pointerEvents="none" data-selected-simulation-path={focusedIdentity}/> : null}
            </>}
            </g>
            {axisSteps.map((ratio) => (<text key={ratio} x={geometry.x(Math.round(execution.assumptions.horizon * ratio))} y={height - 10} fill="var(--faint)" fontSize={inline ? 12 : 10} textAnchor={ratio === 0 ? "start" : ratio === 1 ? "end" : "middle"}>
                <>{ratio === 0
                ? t("현재","Now")
                : t(`${Math.round(execution.assumptions.horizon * ratio)}단계`,`Step ${Math.round(execution.assumptions.horizon * ratio)}`)}</>
              </text>))}
            {band ? (<g data-path-markers pointerEvents="none">
                {(!showLines || expansion || activeX !== right) && <line x1={activeX} x2={activeX} y1={top} y2={bottom} stroke="var(--line)" strokeDasharray="3 4"/>}
                {detailed ? <>
                  {!showLines && <>
                  <line x1={activeX} x2={activeX} y1={geometry.y(band.p10)} y2={geometry.y(band.p90)} stroke="var(--negative)" strokeWidth="2" strokeOpacity=".22"/>
                  <circle cx={activeX} cy={geometry.y(band.p10)} r={inline ? 2.5 : 3} fill={markerColor}/>
                  <circle cx={activeX} cy={geometry.y(band.p90)} r={inline ? 2.5 : 3} fill={markerColor}/></>}
                  <circle cx={activeX} cy={geometry.y(pathPoint?.indexValue ?? band.p50)} r={inline ? 7 : 11} fill={inline ? pointColor : "var(--accent)"} fillOpacity=".12"/>
                  <circle cx={activeX} cy={geometry.y(pathPoint?.indexValue ?? band.p50)} r="4.2" fill={inline ? pointColor : "var(--accent)"} stroke={inline ? "var(--mobile-solid)" : "var(--paper)"} strokeWidth="2"/>
                </> : pathPoint ? <line x1={activeX - 5} x2={activeX + 5} y1={geometry.y(pathPoint.indexValue)} y2={geometry.y(pathPoint.indexValue)} stroke="var(--ink)" strokeWidth="2"/> : null}
              </g>) : null}
          </svg>) : (<div className="flex h-full items-center justify-center text-sm text-[var(--muted)]">
            <>{"표시할 확률 경로가 없습니다."}</>{" "}</div>)}
      </div>
      {(!inline || expansion) && (mode === "paths" || mobileReading) && pathCount > 0 && !compact && !preview ? <div className={chartStyles.pathControls} data-fan-path-controls data-has-path={inline ? selectedPath !== null : undefined} aria-label={t("경로 선택", "Choose a path")}>
        {(!inline || expansion || selectedPath !== null) && <CairnButton variant="ghost" type="button" disabled={selectedPath === null || selectedPath === 0} onClick={() => selectedPath !== null && selectPath(selectedPath - 1)} aria-label={t("이전 경로","Previous path")}><ChevronLeft size={14} aria-hidden="true"/></CairnButton>}
        {expansion || (PointSheet && !inline) ? <span>{focusedIdentity == null ? t("경로 미선택", "No path selected") : t(`경로 ${focusedIdentity + 1}`, `Path ${focusedIdentity + 1}`)}</span>
          : <CairnField><span>{source.kind === "all" ? t("경로", "Path") : t("표본 순번", "Sample no.")}</span><PathNumber label={source.kind === "all" ? t("경로 번호", "Path number") : t("표본 순번", "Sample number")} path={selectedPath} count={pathCount} select={selectPath}/></CairnField>}
        <CairnButton variant="ghost" type="button" disabled={selectedPath === pathCount - 1} onClick={() => selectPath(selectedPath === null ? 0 : selectedPath + 1)} aria-label={selectedPath === null ? t("첫 경로 보기","View first path") : t("다음 경로","Next path")}>
          {inline && !expansion && selectedPath === null && t("첫 경로 보기", "View first path")}
          <ChevronRight size={14} aria-hidden="true"/>
        </CairnButton>
        {selectedPath !== null ? <CairnButton variant="ghost" data-clear-path={inline || undefined} type="button" onClick={() => selectPath(null)} aria-label={t("경로 선택 해제","Clear path selection")}><X size={13} aria-hidden="true"/></CairnButton> : null}
        <span className={chartStyles.pathCount} data-future-count={inline || undefined}>{t(`${source.kind === "all" ? "전체" : "표본"} ${pathCount.toLocaleString()}개`,`${source.kind === "all" ? "All" : "Sample"} · ${pathCount.toLocaleString()}`)}</span>
      </div> : null}
      {!preview && !expansion && !mobileReading && (!PointSheet || !pathCount) && <div className={styles.scrubberRow}>
        <CairnInput className={styles.scrubber} type="range" aria-label={t(`${executionName} 경로 시점`,`${executionName} path step`)} min={0} max={execution.assumptions.horizon} value={Math.round(step)} onChange={(event) => inspectStep(Number(event.target.value))} aria-valuetext={band
            ? pathPoint ? t(`${pathPoint.stepIndex}단계, 경로 ${(focusedIdentity ?? 0) + 1}, ${format(pathPoint.indexValue)}`,`Step ${pathPoint.stepIndex}, path ${(focusedIdentity??0)+1}, ${format(pathPoint.indexValue)}`) : t(`${band.stepIndex}단계, 중앙값 ${format(band.p50)}`,`Step ${band.stepIndex}, median ${format(band.p50)}`)
            : t(`${execution.assumptions.horizon}단계`,`Step ${execution.assumptions.horizon}`)}/>
        <span className="w-16 text-right text-[11px] tabular-nums text-[var(--muted)]">
          {t(`${displayedStep}단계`,`Step ${displayedStep}`)}</span>
      </div>}
      {compact || preview || expansion ? null : (<figcaption className={large ? "sr-only" : "flex flex-wrap items-center gap-x-5 gap-y-2 py-4 text-[11px] text-[var(--muted)]"}>
          <span className="flex items-center gap-2">
            <i className="h-0.5 w-5 bg-[var(--ink)]"/>
            <>{"중앙값 P50"}</>{" "}</span>
          <span className="flex items-center gap-2">
            <i className="h-2.5 w-5 rounded-sm bg-[var(--line)]"/>
            <>{"P10~P90 · 모형 내 80% 구간"}</>{" "}</span>
          <span>
            {`${source.kind === "all" ? "전체" : "표본"} ${pathCount.toLocaleString()}개 경로 · 연구 분포, 수익 보장 아님`}</span>
        </figcaption>)}
    </figure>;

    const selected = selectedPath !== null && pathPoint !== null && focusedIdentity !== undefined;
    const canExpand = !compact && !preview && execution.bands.length > 0;
    const pathLabel = source.kind === "all" ? t("전체 경로", "All paths") : t("표본 경로", "Sample paths");
    const pointLabel = `${selected ? t(`경로 ${(focusedIdentity ?? 0) + 1}`, `Path ${(focusedIdentity ?? 0) + 1}`) : t("중앙값","Median")} · ${displayedStep === 0 ? t("시작","Start") : t(`${displayedStep}단계`, `Step ${displayedStep}`)}`;
    const visibleInspector = !!expansion && showInspector && pathCount>0;
    const pathOptions = useMemo(() => visibleInspector ? Array.from({ length: pathCount }, (_, index) =>
      <option key={index} value={index}>{t("경로","Path")} {String((simulationFanPathIdentity(source, index) ?? index) + 1).padStart(3, "0")}</option>) : null,
      [visibleInspector, source, pathCount, t]);

    if (!canExpand) return <div className={styles.surface} data-preview={preview || undefined}>{figure}</div>;
    const timeline = inline && <SimulationTimeline step={displayedStep} horizon={execution.assumptions.horizon}
      date={selected ? simulatedWeekday(execution.marketDate, displayedStep) : null}
      select={inspectStep} median={!selected} path={focusedIdentity ?? 0} t={t}/>;
    const inspector = selected && <SimulationPointDetail key={receipt ?? execution.id} {...(PointSheet && {openAssets,
        toggleAsset:(key:string,open:boolean)=>setOpenAssets(previous=>{
            if (previous.has(key)===open) return previous;
            const next=new Set(previous);
            if(open)next.add(key);else next.delete(key);
            return next;
        })})} handle={pathDetail} notice={pathDetailNotice}
        {...(assetComparison && {assetComparison})}
        {...(modeledCurrentValueKrw !== undefined && {modeledCurrentValueKrw, fixedHolding, reader})}
        {...(inline && { inline, reader })}
        pathIndex={focusedIdentity ?? null} step={displayedStep} indexValue={pathPoint.indexValue}/>;
    return <div className={styles.surface} data-mobile-reading={mobileReading || undefined} data-path-explorer={inline || undefined}>
      {mobileReading && band && <div className={styles.mobileReading} data-fan-readout>
        <small><span className="sr-only">{executionName} · </span>
          {t(`가상 ${displayedStep}단계`,`Simulated step ${displayedStep}`)}
          {" · "}{pathPoint && focusedIdentity != null ? t("경로 " + (focusedIdentity + 1),"Path " + (focusedIdentity + 1)) : t("중앙값","Median")}
          {!inline && unit === "index" && t(" · 지수 (시작 100)"," · Index (base 100)")}</small>
        <strong>{inline && focusedIdentity != null && tone === "missing" ? t("미확인", "Unavailable") : format(pathPoint?.indexValue ?? band.p50)}</strong>
        <small className={styles.limits} data-future-limits={inline || undefined}><span>P10 {format(band.p10)}</span><span>P90 {format(band.p90)}</span></small>
        {inline && <small className={chartStyles.basis}>
          {unit === "return" ? t("시작 대비 수익률","Return since start") : t("지수 (시작 100)","Index (base 100)")}
          {fixedHolding ? <> · {t("변동 종목 기준", "Variable holdings")} · {fixedHolding.label} {fixedHolding.valueKrw.toLocaleString(locale,{maximumFractionDigits:0})}{t("원 고정"," KRW fixed")}</> :
            pathCount > 0 && <> · {source.kind === "sample" ? t("표본","Sample") : t("전체","All")} {pathCount.toLocaleString(locale)}{t("개 경로"," paths")}</>}
        </small>}
        {fixedHolding && !inline && <small className={styles.fixedNote}>{t("변동 종목 기준", "Variable holdings")} · {fixedHolding.label} {fixedHolding.valueKrw.toLocaleString("ko-KR",{maximumFractionDigits:0})}{t("원 고정"," KRW fixed")}</small>}
      </div>}
      <div className={landscape.entry} data-fan-expand><h3>{t("미래 경로","Future paths")}</h3><CairnButton variant="bare" className={landscape.expand} type="button"
        aria-label={t("시뮬레이션 그래프 가로로 확대","Expand simulation chart in landscape")} aria-haspopup="dialog" aria-expanded={!!expansion}
        onClick={event => openExpansion(event.currentTarget, false)}><Expand size={19}/><span>{t("확대","Expand")}</span></CairnButton></div>
      <div ref={inlineChart} style={expansion ? { height: expansion.height } : undefined}>{!expansion && figure}</div>
      {inline && !expansion && terminal && band && pathCount > 0 && <section data-outcome54="" data-style={mode} aria-label={t("가상 경로 결과","Simulated path results")} className={chartStyles.outcome}>
        <div>
          <span>{source.kind === "sample" ? t("표본 최종 결과","Sample results") : t("최종 결과","Final results")}</span>
          <span data-tone="gain"><i/>{t("수익 ","Gain ")}<b>{terminal.counts.gain.toLocaleString(locale)}{t("개","")}</b></span>
          <span data-tone="loss"><i/>{t("손실 ","Loss ")}<b>{terminal.counts.loss.toLocaleString(locale)}{t("개","")}</b></span>
          {terminal.counts.flat > 0 && <span>{t("보합 ","Flat ")}{terminal.counts.flat.toLocaleString(locale)}{t("개","")}</span>}
          {terminal.counts.missing > 0 && <span>{t("미확인 ","Missing ")}{terminal.counts.missing.toLocaleString(locale)}{t("개","")}</span>}
          {mode === "paths" && <span><i/>{t("중앙값","Median")}</span>}
        </div>
        <p>{t(`${band.stepIndex}단계 · 가운데 80% 범위 `,`Step ${band.stepIndex} · Middle 80% `)}
          <b>{format(band.p10).replace(/^-/, "−")} ~ {format(band.p90).replace(/^-/, "−")}</b></p>
      </section>}
      {!mobileReading && !expansion && canRead && !selected && <p className={styles.hint}>{mode === "band"
        ? t("‘전체 경로’에서 선을 누르면 종목별 평가액을 볼 수 있어요.", "Select a line in All paths to see asset values.")
        : t("선을 눌러 종목별 평가액과 수익률을 확인하세요.", "Select a line to see asset values and returns.")}</p>}
      {!mobileReading && !expansion && canRead && selected && <div className={styles.inlinePoint}>{inspector}</div>}
      {!mobileReading && !canRead && pathCount > 0 && <CairnButton variant="bare" className={landscape.preview} type="button" data-selected={selected} aria-haspopup="dialog" aria-expanded={!!expansion}
        onClick={event => openExpansion(event.currentTarget, true)}>
        <small>{selected ? pointLabel : t("한 경로의 그 순간","A moment on one path")}</small>
        <strong>{selected ? simulationReturnLabel(pathPoint.indexValue) : t("시점별 종목 정보","Holdings at a point in time")}</strong>
        <span>{selected ? t("상세 보기","Details") : t("살펴보기","Explore")}</span>
      </CairnButton>}
      {inline && expansion && <div aria-hidden="true" style={{height: expansion.detailHeight}}/>}
      {inline && !expansion && pathCount > 0 && <div ref={inlineDetails} className="futureInline">
        {timeline}
        <div className="chartOptions46">
          <div className="fanChoices44">
            <CairnField presentation="bare">
              {mode === "paths" ? <span>{source.kind === "all" ? t("전체", "All") : t("표본","Sample")}<span className="suffix46">{t(" 경로"," paths")}</span></span> : t("분포","Band")}
              <ChevronDown size={14} aria-hidden/>
              <CairnSelect presentation="bare" aria-label={t("경로 표시","Path display")} value={mode}
                onChange={event=>changeMode(event.target.value === "band" ? "band" : "paths")}>
                <option value="paths">{pathLabel}</option>
                <option value="band">{t("분포 구간","Distribution")}</option>
              </CairnSelect>
            </CairnField>
            <CairnField presentation="bare">{unit === "return" ? t("수익률","Return") : t("시작값 100","Base 100")}
              <ChevronDown size={14} aria-hidden/>
              <CairnSelect presentation="bare" aria-label={t("차트 단위","Chart unit")} value={unit}
                onChange={event=>setUnit(event.target.value === "return" ? "return" : "index")}>
                <option value="return">{t("수익률","Return")}</option>
                <option value="index">{t("시작값 100","Base 100")}</option>
              </CairnSelect>
            </CairnField>
          </div>
          <div data-fan-path-controls data-has-path={selectedPath !== null}>
            <CairnButton variant="bare" type="button" disabled={selectedPath===0} onClick={()=>selectPath((selectedPath ?? pathCount)-1)}
              aria-label={selectedPath===null ? t("마지막 경로 보기","View last path") : t("이전 경로","Previous path")}><ChevronLeft size={16} aria-hidden/></CairnButton>
            <CairnField presentation="bare"><span>{t("경로","Path")}</span><PathNumber label={source.kind === "all" ? t("경로 번호","Path number") : t("표본 순번","Sample number")} path={selectedPath} count={pathCount} select={selectPath}/></CairnField>
            <CairnButton variant="bare" type="button" disabled={selectedPath===pathCount-1} onClick={()=>selectPath((selectedPath ?? -1)+1)}
              aria-label={selectedPath===null ? t("첫 경로 보기","View first path") : t("다음 경로","Next path")}><ChevronRight size={16} aria-hidden/></CairnButton>
            {selectedPath !== null && <CairnButton variant="bare" type="button" data-clear-path onClick={()=>selectPath(null)}
              aria-label={t("경로 선택 해제","Clear path selection")}><X size={15} aria-hidden/></CairnButton>}
          </div>
        </div>
        <InlineFutureTools/>
        {selected ? inspector : mode === "paths" && canRead && <p className="futureHint">{t("선을 눌러 시점별 종목 정보를 보세요.", "Tap a line to explore holdings at that step.")}</p>}
        {!selected && band && <details className="futureDistribution"><summary>{t("구간별 결과", "Percentiles")}</summary><section className="median44">
          <h3>{t("전체 분포","Distribution")}<small>{unit === "return" ? t("수익률","Return") : t("시작값 100","Base 100")}</small></h3>
          <div><span>{t("하위 10%","P10")}</span><b>{format(band.p10)}</b></div>
          <div><span>{t("중앙값","Median")}</span><b data-sign={Math.sign(band.p50-100)}>{format(band.p50)}</b></div>
          <div><span>{t("상위 10%","P90")}</span><b>{format(band.p90)}</b></div>
        </section></details>}
        {selected && band && <details className="futureDistribution" open={showDistribution} onToggle={event => setShowDistribution(event.currentTarget.open)}>
          <summary>{t("전체 경로 · " + displayedStep + "단계 분포", "Distribution at step " + displayedStep)}</summary>
          <PercentileSummary title={unit === "return" ? t("수익률", "Return") : t("시작값 100", "Base 100")}
            values={[format(band.p10), format(band.p50), format(band.p90)]}/>
        </details>}
      </div>}
      {PointSheet && !inline && !expansion && pathCount > 0 && <PointSheet slot="point" title={t("종목별 시점 정보","Holdings at a point in time")}
        buttonLabel={selected ? t("종목별 상세","Holdings detail") : t("경로별 종목","Path holdings")} tools={
        <div className={styles.pointTools}>
          <CairnField label={t("경로 번호","Path number")}>
            <PathNumber label={t("살펴볼 경로 번호","Path to inspect")} path={selectedPath} count={pathCount} select={selectPath}/>
          </CairnField>
          <CairnField label={t(`${displayedStep}단계`,`Step ${displayedStep}`)}>
            <CairnInput aria-label={t("경로 시점","Path step")} type="range" min={0} max={execution.assumptions.horizon}
              value={displayedStep} onChange={event=>inspectStep(Number(event.target.value))}/>
          </CairnField>
        </div>}>
        {selected ? <VisiblePoint key={focusedIdentity}>{inspector}</VisiblePoint> :
          <p className={styles.pointHint}>{t("경로를 고르면 종목별 결과를 볼 수 있어요.", "Choose a path to see holding details.")}</p>}
        {band && <PercentileSummary title={unit === "return"
          ? t(`${displayedStep}단계 수익률 분포`,`Step ${displayedStep} returns`)
          : t(`${displayedStep}단계 지수 분포 · 시작 100`,`Step ${displayedStep} index · starts at 100`)}
          values={[format(band.p10),format(band.p50),format(band.p90)]}/>}
      </PointSheet>}
      {expansion && <SimulationLandscape origin={expansion.origin} onClose={closeExpansion}
        reading={selected ? format(pathPoint.indexValue) : band ? format(band.p50) : "—"}
        stepLabel={unit === "index" ? `${pointLabel} · ${t("지수","Index")}` : pointLabel} canInspect={pathCount > 0}
        onToggle={() => setShowInspector(!showInspector)}
        inspector={visibleInspector && <>
          {timeline}
          <CairnField className={landscape.picker} label={pathLabel}><CairnSelect aria-label={t("살펴볼 경로","Path to inspect")} value={selectedPath ?? ""} onChange={event => selectPath(event.target.value==="" ? null : Number(event.target.value))}>
            <option value="">{t("경로 선택","Choose a path")}</option>{pathOptions}</CairnSelect></CairnField>
          {selected ? inspector : <p>{t("경로를 선택해 주세요.","Choose a path.")}</p>}
        </>}>{figure}</SimulationLandscape>}
    </div>;
}

function PathNumber({label,path,count,select}:{
  label:string;path:number|null;count:number;select:(n:number|null)=>void;
}) {
  const {t}=useI18n();
  const [invalid,setInvalid]=useState<string|null>(null);
  const error=useId();
  const hasError=invalid!==null;
  useEffect(()=>{
    if(hasError) document.getElementById(error)?.scrollIntoView({block:"nearest",behavior:"instant"});
  },[hasError,error]);
  return <>
    <CairnInput aria-label={label} type="number" inputMode="numeric" min={1} max={count} step={1}
      value={invalid ?? (path===null ? "" : path+1)} placeholder={`1–${count}`}
      aria-invalid={invalid!==null} aria-describedby={invalid!==null ? error : undefined}
      onBlur={()=>setInvalid(null)}
      onChange={event=>{
        const raw=event.currentTarget.value;
        const n=Number(raw);
        if(raw!=="" && (!Number.isInteger(n) || n<1 || n>count)) { setInvalid(raw);return; }
        setInvalid(null);
        select(raw==="" ? null : n-1);
      }}/>
    {invalid!==null && <span id={error} role="alert">
      {t(`경로 1~${count} 입력`,`Enter 1–${count}`)}
      {path!==null && t(` · 현재 ${path+1}번 표시 중`,` · Showing path ${path+1}`)}
    </span>}
  </>;
}

// Do not request holdings on a path click until its detail is on screen.
// Keep the mounted point for step changes. The reader owns execution identity.
function VisiblePoint({children}:{children:React.ReactNode}) {
    const anchor = useRef<HTMLDivElement>(null);
    const [seen,setSeen] = useState(false);
    useEffect(()=>{
        const target=anchor.current;
        if (!target || seen) return;
        const observer=new IntersectionObserver(entries=>{
            if (entries.some(entry=>entry.isIntersecting)) setSeen(true);
        },{rootMargin:"40px"});
        observer.observe(target);
        return ()=>observer.disconnect();
    },[seen]);
    return <div ref={anchor}>{seen && children}</div>;
}
