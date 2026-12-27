"use client";
import { Button as CairnButton, SectionTitle as CairnSectionTitle, FactList, StatusPill, Status as CairnStatus, InfoDisclosure, ActionGroup, ActionContent } from "@/components/cairn-ui";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { useI18n } from "@/components/i18n/locale-provider";
import type { FixtureView } from "@/lib/cairn-v2/fixtures";
import type { BetaContext } from "@/lib/cairn-v2/navigation";
import { historySourceView } from "@/lib/cairn-v2/read-display";
import { reviewedSource } from "@/lib/cairn-v2/reviewed-history-series";
import { historyComparison, historyWindowStart, readStateText } from "@/lib/cairn-v2/read-presentation";
import { displayReadMoney, type DomainRead } from "@/lib/cairn-v2/read-contract";
import { historySnapshotHref } from "@/lib/cairn-v2/snapshot-contract";
import { historyDisplayReturnHref, historyEventHref, historyReturnHref } from "@/lib/cairn-v2/history-return";
import { useBetaExistingCrudAvailable, useBetaPreferences, useBetaReadFreshness } from "./beta-provider";
import { RecoveryNotice } from "@/components/recovery/recovery-notice";
import { HistoryChart, historyRows } from "./beta-charts";
import { CairnSelect } from "./reused/cairn-select";
import { HistoryDate, MetricControls, PeriodControls } from "./history-detail-controls";
import { V16JoinedTabs } from "./v16-joined-tabs";
import { PeriodAttributionPanel } from "./period-attribution-panel";
import { usePeriodPerformance } from "./home-performance";
import { PerformanceDetail } from "./performance-detail";
import styles from "./history-detail.module.css";
import {
  CURRENT_VALUATION_SOURCE,
  historyWithCurrentValue,
} from "@/lib/cairn-v2/history-current";
import { buildReturnTimeline, returnTimelineLabel } from "@/lib/return-timeline";
import { selectHistoryPoint } from "@/lib/cairn-v2/history-selection";

// Presentation hierarchy from the original HistoryTimeExplorer: selected-day hero,
// large plot, quiet period controls and source evidence. Its model is not imported:
// the accepted beta projection, date selection and return links remain authoritative.
export function HistoryDetail({
  view: inputView,
  context,
  historyRead,
  onAllAccounts,
  v16 = false,
}: {
  view: FixtureView;
  context: BetaContext;
  historyRead?: Pick<DomainRead, "displayBinding" | "readReceipt">;
  onAllAccounts?: () => void;
  v16?: boolean;
}) {
  const { t } = useI18n();
  const { metric, setMetric } = useBetaPreferences();
  const [impactActive, setImpactActive] = useState(false);
  const [source, setSource] = useState<string>();
  const performance = usePeriodPerformance();
  const periodControls = <PeriodControls detail />;
  const metricControls = !v16 && <MetricControls impactActive={impactActive} onImpactChange={context.mode === "domain" ? setImpactActive : undefined} />;
  const renderMetric = () => {
    if (impactActive && context.mode === "domain") {
      const state = inputView.domain?.state;
      const binding = historyRead?.displayBinding;
      const ready = state !== undefined && state !== "loading" && state !== "unauthorized";
      return <div className={styles.surface}>
        <div className={styles.toolbar}>
          <span className={styles.sourceLabel}>{t("당시 보유 종목 · KRW", "Holdings during the period · KRW")}</span>
          {metricControls}
        </div>
        {context.scope.startsWith("portfolio:") ? <div className={styles.scopeNotice}>
          <p>{t("계좌 또는 전체 계좌를 선택하면 기간별 영향을 볼 수 있어요.", "Select an account or all accounts to see period impact.")}</p>
          {onAllAccounts && <CairnButton variant="secondary" onClick={onAllAccounts}>{t("전체 계좌로 조회", "View all accounts")}</CairnButton>}
        </div> : ready && binding ? <PeriodAttributionPanel scope={context.scope} binding={binding} receipt={historyRead?.readReceipt} />
          : <p role="status" className={styles.empty}>{state === "loading" ? t("계좌를 확인하고 있어요.", "Checking your account.") : t("계좌 연결을 확인한 뒤 다시 열어 주세요.", "Check your account connection and reopen history.")}</p>}
      </div>;
    }
    if (metric === "return" && performance && performance.status !== "empty") {
      return <PerformanceDetail view={inputView} context={context} performance={performance} metricControls={metricControls} periodControls={periodControls}>
        <SavedHistoryDetail view={inputView.domain?.accountHistoryReview ? { ...inputView, domain: { ...inputView.domain, accountHistoryReview: null } } : inputView} context={context} source={source} setSource={setSource} embedded />
      </PerformanceDetail>;
    }
    return <SavedHistoryDetail view={inputView} context={context} source={source} setSource={setSource} metricControls={metricControls} periodControls={periodControls} />;
  };
  if (!v16) return renderMetric();
  const tabs: {key: "value" | "return" | "impact"; label: string}[] = [
    {key: "value", label: t("평가액", "Value")}, {key: "return", label: t("수익률", "Return")},
  ];
  if (context.mode === "domain") tabs.push({key: "impact", label: t("가격·환율", "Price & FX")});
  return <V16JoinedTabs label={t("히스토리", "History")} items={tabs} value={impactActive ? "impact" : metric} onChange={next => {
    setImpactActive(next === "impact");
    if (next !== "impact") setMetric(next);
  }}>{renderMetric()}</V16JoinedTabs>;
}

import {useV42} from "./v42/mobile";
import {V28History} from "./v28-history";
function SavedHistoryDetail({ view: inputView, context, source, setSource, periodControls, metricControls, embedded = false }: {
  view: FixtureView; context: BetaContext; source?: string; setSource: (source: string) => void;
  periodControls?: ReactNode; metricControls?: ReactNode; embedded?: boolean;
}) {
  const tension=useV42();
  const { period, metric, setMetric, historyDate, setHistoryDate } = useBetaPreferences();
  const { t } = useI18n();
  const historySource = historySourceView(inputView, source, historyDate);
  const view =
    metric === "value" ? historyWithCurrentValue(historySource.view) : historySource.view;
  const displayMoney = (n: number | null, signed = false) =>
    displayReadMoney(view, n, context.currency, signed);
  const freshness = useBetaReadFreshness();
  const managementAvailable = useBetaExistingCrudAvailable();
  const rows = historyRows(view, period);
  const timeline =
    metric === "return" && view.domain?.recoveredReturn
      ? buildReturnTimeline(
          rows.map((row) => ({
            date: row.date,
            returnPct: row.exampleReturnPct,
            segment: row.segment,
          })),
          view.domain.recoveredReturn,
          period === "ALL" ? undefined : end => historyWindowStart(end, period),
        )
      : [];
  const { returnPoint, selectedDate, selected, latestDate } = selectHistoryPoint(rows, timeline, historyDate);
  const isCurrent = selected?.source === CURRENT_VALUATION_SOURCE;
  const isReviewed = selected?.source === reviewedSource;
  // The plot can replace today's saved point with a live quote. Compare the
  // original records inside that same visible calendar window.
  const start = period !== "ALL" && rows.length ? historyWindowStart(rows.at(-1)!.date, period) : undefined;
  const savedRows = historyRows(historySource.view, "ALL").filter(row =>
    row.source !== CURRENT_VALUATION_SOURCE && (!start || row.date >= start)
  );
  // A live point can make the plot readable even when saved history failed to load.
  const historyState = historySource.view.domain?.historyState;
  const readStatus = historySource.view.domain?.historyReadStatus;
  const unavailable = historyState === "unavailable" || readStatus === "unavailable";
  const comparison = unavailable
    ? {value:null, reason:t("저장 기록 조회 불가", "Saved history unavailable")}
    : historyComparison(savedRows, !!view.domain);
  const change = displayMoney(comparison.value, true);
  const stateText = readStateText(view.domain?.historyState, "저장된 평가가 없습니다.");
  const recoveryKind = unavailable || readStatus === "partial" ? "retry" : historyState === "empty" || historyState === "partial" || savedRows.length < 2 ? "history" : null;
  const returnHref = selectedDate && !isCurrent ? historyReturnHref(context, selectedDate, freshness?.store.pendingEpoch(), new URLSearchParams({
    _historyDate:selectedDate,_historyPeriod:period,_historyMetric:metric,_historyScope:context.scope,_historyCurrency:context.currency,_historyReturn:"origin",
  })) : historyDisplayReturnHref(context, {period,metric}, freshness?.store.pendingEpoch());
  const recoveryNotice = (presentation: "inline" | "blocking") => context.mode === "domain" && historyState !== "loading" && historyState !== "unauthorized" && recoveryKind && (recoveryKind === "retry" || managementAvailable)
    ? <RecoveryNotice presentation={presentation} kind={recoveryKind} scope={context.scope} beta returnHref={returnHref} /> : null;
  const sourceControl =
    historySource.options.length > 1 ? (
      <CairnSelect
        label={t("이력 출처", "History source")}
        value={historySource.selected}
        options={historySource.options}
        onValueChange={setSource}
        className={styles.sourceSelect}
      />
    ) : (
      !view.domain && <p className={styles.sourceLabel}>{t("가상 데이터", "Example data")}</p>
    );
  if (stateText && !timeline.length)
    return (
      <div className={styles.surface}>
        <div className={styles.toolbar}>{sourceControl}{metricControls}</div>
        <CairnStatus as="p" className={styles.empty} role="status">
          {stateText}
        </CairnStatus>
        {periodControls}
        {recoveryNotice("blocking")}
      </div>
    );
  const unit = context.currency === "KRW" ? "원" : "USD";
  const selectedValue =
    metric === "value"
      ? selected?.valueKrw
      : returnPoint
        ? returnPoint.returnPct
        : selected?.exampleReturnPct;
  const selectedText = metric === "value" ? displayMoney(selected?.valueKrw ?? null) : selectedValue?.toFixed(2) ?? "—";
  const isRecovered = returnPoint?.basis === "recovered";
  const caption =
    metric === "value"
      ? isReviewed ? t("사용자 확인 복원 평가액", "Reviewed valuation") : isCurrent
        ? t("현재 평가 · 아직 저장되지 않음", "Current value · not yet saved")
        : selected?.rowKind === "partial"
          ? t("확인 소계 · 부분 이력", "Confirmed subtotal · partial records")
          : view.domain ? t("저장된 평가액", "Saved valuation") : t("예시 평가액", "Example value")
      : returnPoint
        ? returnTimelineLabel(returnPoint)
        : selected?.rowKind === "partial"
          ? "부분 이력 · 전체 수익률 확인 전"
          : view.domain
            ? selectedValue === null || selectedValue === undefined
              ? "선택 날짜의 저장 수익률 없음"
              : "기존 저장 수익률 · KRW 기준"
            : "가상 예시 수익률";
  const included = selected?.includedAccounts?.length
    ? selected.includedAccounts.join(", ")
    : selected?.account !== "all"
      ? selected?.account
      : null;
  const sourceName = isCurrent ? t("홈의 투자자산 평가", "Home investment valuation")
    : isRecovered ? t("복구 수익률 · 추정", "Reconstructed return · estimated")
    : isReviewed ? t("거래 내역으로 복원", "Reconstructed from trade history")
    : historySource.label || (selected?.source ? sourceNames[sourceFamily(selected.source)] : t("확인 전", "Unconfirmed"));
  const families = rows.map((row) => sourceFamily(row.source));
  const sourceKinds = [...new Set(families)];
  return (
    <div className={styles.surface}>
      {tension && !view.domain && !embedded ? <div className="txChart" style={{"--tx-date":JSON.stringify(selectedDate?.replaceAll("-",".") || "날짜 선택")} as React.CSSProperties}>
        <V28History view={inputView} currency={context.currency} detail series={{value:metric==="value",return:metric==="return"}} onToggle={setMetric}/>
        <div className="txPeriod"><span>{t("가상 데이터","Example data")}</span><CairnButton variant="bare" type="button" disabled={!latestDate||latestDate===selectedDate} onClick={()=>setHistoryDate(latestDate ?? null)}>{t("최신으로","Latest")}</CairnButton></div>
        <InfoDisclosure summary={t("그래프 읽는 법","How to read the chart")} className={styles.plotNote}><p>{t("선을 누르거나 좌우로 움직여 날짜별 값을 확인하세요. 기록이 없는 구간은 연결하지 않아요.","Drag along the line to see daily values. Gaps are left open.")}</p></InfoDisclosure>
      </div> : <>      {(sourceControl || metricControls) && <div className={styles.toolbar}>{metricControls}{sourceControl}</div>}
      <div className={styles.stage}>
        <aside className={styles.hero} aria-label={t("선택 날짜와 기간 요약", "Selection and period summary")}>
          <div>
            <div className={styles.dateRow}>
              <p className={styles.date}>{selectedDate ? <HistoryDate date={selectedDate} /> : t("기록 없음", "No records")}</p>
              <CairnButton variant="secondary" type="button" className={styles.latestButton}
                onClick={() => setHistoryDate(latestDate ?? null)}>{t("최신으로", "Latest")}</CairnButton>
            </div>
            <p className={styles.value} data-tone={metric === "return" ? tone(selectedValue) : "neutral"} data-history-selected-value>
              {selectedText}{selectedText !== "—" && <small>{metric === "return" ? "%" : unit}</small>}
            </p>
            <div className={styles.caption}><StatusPill>{caption}</StatusPill></div>
          </div>
        </aside>
        <div className={styles.plot}>
          <div className={styles.plotHeading}>
            <CairnSectionTitle level="h3">{metric === "value" ? "평가액의 흐름" : "수익률의 흐름"}</CairnSectionTitle>

          </div>
          <HistoryChart view={view} currency={context.currency} savedOnly />
          {periodControls}
          {view.domain && sourceKinds.length > 1 && (
            <div
              className={styles.sourceTrack}
              role="img"
              aria-label={
                "관측점별 기록 출처 · " +
                sourceKinds
                  .map(
                    (kind) =>
                      sourceNames[kind] +
                      " " +
                      families.filter((value) => value === kind).length +
                      "일",
                  )
                  .join(" · ")
              }
            >
              <div className={styles.track} aria-hidden="true">
                {rows.map((row, index) => (
                  <i key={row.date + index} data-source={families[index]} />
                ))}
              </div>
              <p className={styles.trackLegend}>
                {sourceKinds.map((kind) => (
                  <span key={kind}>
                    <i data-source={kind} />
                    {sourceNames[kind]}
                  </span>
                ))}
              </p>
            </div>
          )}
          <InfoDisclosure summary="그래프 읽는 법" className={styles.plotNote}><p>
            {rows.some((row) => row.source === CURRENT_VALUATION_SOURCE)
              ? "마지막 주황 점은 홈과 같은 현재 평가입니다. 점선은 저장된 평가와 현재 평가를 구분합니다."
              : "확인된 관측점을 연결한 표시입니다. 빈 날짜의 평가나 수익률을 만들지 않습니다."}
          </p></InfoDisclosure>
        </div>
      </div>
      </>}
      <div data-tx-change={tension?"":undefined} className={styles.comparison}>
          <div className={styles.periodSummary}>
            <p className={styles.eyebrow}>{t("저장 기간 평가액 변화", "Change in saved value")}</p>
            <p className={styles.periodValue} data-tone={change === "—" ? "neutral" : tone(comparison.value)} data-history-period-change>
              {change === "—" ? t("기간 비교 보류", "Comparison unavailable") : <>{change}<small>{unit}</small></>}
            </p>
            <p className={styles.note}>{change === "—" && comparison.value !== null
              ? t("표시 환율을 확인할 수 없어요.", "The display exchange rate is missing.")
              : comparison.reason}</p>
            {change !== "—" && <p className={styles.note}>{t("투자 수익·손실과 다릅니다.", "This is not investment profit or loss.")}</p>}
          </div>
          {!unavailable && <p className={styles.range}>
            {savedRows.length > 0 && <HistoryDate date={savedRows[0].date} />}
            {savedRows.length > 1 && <> – <HistoryDate date={savedRows.at(-1)!.date} /></>}
            <span>{t(`저장 기록 ${savedRows.length}건`, `${savedRows.length} saved records`)}</span>
          </p>}
      </div>
      {recoveryNotice(selectedValue == null ? "blocking" : "inline")}
      <footer className={styles.footer}>
        <ActionGroup label="선택 날짜 더 살펴보기" className={styles.links}>
          {view.domain && selectedDate && (
            <>
              <Link
                id={embedded ? undefined : "history-evidence"}
                prefetch={false}
                href={historyEventHref(context, selectedDate, freshness?.store.pendingEpoch(), {
                  date: selectedDate,
                  period,
                  metric,
                })}
              >
                <ActionContent title="이날 거래 보기" description={selectedDate.replaceAll("-", ".")} />
              </Link>
              {!isCurrent && !isReviewed && selected && (
                <Link
                  prefetch={false}
                  href={historySnapshotHref(
                    context,
                    { date: selected.date, period, metric },
                    freshness?.store.pendingEpoch(),
                    selected.storageSnapshotDate ?? selected.date,
                  )}
                >
                  <ActionContent title="저장된 평가 확인" description="선택 날짜의 원본 기록" />
                </Link>
              )}
            </>
          )}
        </ActionGroup>
        <InfoDisclosure className={styles.evidence} summary={t("출처·포함 범위 근거", "Source and scope")}>
          <FactList rows={[
            {label:t("기준일", "Valuation date"), value:selectedDate ? <HistoryDate date={selectedDate} /> : "—"},
            {label:t("출처", "Source"), value:sourceName},
            {label:t("포함 계좌", "Included accounts"), value:isCurrent ? view.scopeLabel : included ?? t("범위 확인 전", "Unconfirmed")},
            ...(!isCurrent && !isRecovered && !isReviewed && selected?.storageSnapshotDate ? [
              {label:t("저장 조회일", "Snapshot date"), value:<HistoryDate date={selected.storageSnapshotDate} />},
            ] : []),
          ]}/>
          <InfoDisclosure summary={t("기술 정보", "Technical details")}>
            <FactList rows={[
              {label:t("조회 범위", "Scope"), value:view.scopeLabel},
              {label:t("조회 시각", "Read at"), value:view.asOf || "—"},
              ...(isCurrent ? [{label:t("평가 시각", "Valued at"), value:selected.liveAsOf || "—"}] : []),
              ...(!isRecovered && selected ? [
                {label:t("출처 코드", "Source code"), value:selected.source ?? "—"},
                {label:t("기록 종류", "Record type"), value:selected.rowKind ?? "—"},
              ] : []),
            ]}/>
          </InfoDisclosure>
        </InfoDisclosure>
      </footer>
    </div>
  );
}

function tone(value: number | null | undefined) {
  return value === null || value === undefined || !Number.isFinite(value) || value === 0
    ? "neutral"
    : value > 0
      ? "positive"
      : "negative";
}
function sourceFamily(source: string | undefined) {
  return source === CURRENT_VALUATION_SOURCE
    ? "current"
    : source === "base44_import"
      ? "imported"
      : source === reviewedSource || source?.startsWith("broker_reconstructed_close_v1:")
        ? "reconstructed"
        : source === "varda_manual_daily_snapshot" || source === "varda_daily_snapshot_v1"
          ? "stored"
          : "other";
}
const sourceNames = {
  current: "현재 평가",
  stored: "저장 평가",
  imported: "이관 기록",
  reconstructed: "재구성 기록",
  other: "기타 출처",
} as const;
