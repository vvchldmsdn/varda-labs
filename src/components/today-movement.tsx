
import { instrumentLabel } from "@/lib/instrument-display";
import { TradeSnapshotStatus } from "@/components/trade-snapshot-status";
import { snapshotProgressMessage, type SnapshotProgress } from "@/lib/snapshots/progress";

import { T } from "@/components/i18n/localized-text";
import { translateHomeHistory } from "@/components/home/home-history-messages";
import { dashboardFxBasis, valuationFxLabel } from "@/lib/valuation-fx-basis";
import { LocalizedElement } from "@/components/i18n/localized-element";
import Link from "next/link";
import guided from "./today/today-layout.module.css";
import { ActionGroup, ActionContent } from "@/components/cairn-ui";
import { History } from "lucide-react";
import styles from "@/components/home/portfolio-overview.module.css";
import type { ReactNode } from "react";

import {
  formatDate,
  formatKrw,
  formatPercent,
  formatSignedKrw,
  toneClass,
} from "@/components/home/portfolio-format";
import { PortfolioAnalysisScopeTabs } from "@/components/portfolio-analysis-scope-tabs";
import { PortfolioPrimaryNavigation } from "@/components/portfolio-primary-navigation";
import { PresentationDialog } from "@/components/presentation/presentation-dialog";
import { MethodDetails } from "@/components/explanations/method-details";
import {
  TodayContributionExplorer,
  type TodayContributionDisplayRow,
} from "@/components/today/today-contribution-explorer";
import { SelectedHoldingHistoryChart } from "@/components/today/selected-holding-history-chart";
import { HoldingDetailDrawer } from "@/components/today/holding-detail-drawer";
import type {
  DashboardData,
  DashboardHolding,
} from "@/lib/portfolio-dashboard";
import {
  buildPortfolioAnalysisScopeHref,
  type PortfolioAnalysisScope,
  type PortfolioAnalysisScopeKey,
} from "@/lib/portfolio-analysis-scope";
import {
  selectTodayHoldingDetail,
  todayHoldingDetailHref,
  type TodayHoldingDetailQuery,
  type TodayHoldingDetailResult,
} from "@/lib/today-holding-detail";
import {
  buildTodayMovementAttribution,
  selectTodayHoldingHistory,
} from "@/lib/today-movement-view";
import { buildTodayQuoteFreshness, formatTodayEvidenceRange } from "@/lib/today-quote-freshness";
import { InfoDisclosure, PageTitle as CairnPageTitle, SectionTitle as CairnSectionTitle } from "@/components/cairn-ui";


export function TodayMovement({
  data,
  designPreview = false,
  snapshotProgress = "unknown", initialProgress,
  detailQuery = { holdingAccount: null, ticker: null, market: null },
}: {
  data: DashboardData;
  designPreview?: boolean;
  snapshotProgress?: SnapshotProgress;
  initialProgress?: Awaited<ReturnType<typeof import("@/db/queries/snapshot-progress").readOwnedSnapshotProgress>>;
  detailQuery?: TodayHoldingDetailQuery;
}) {
  const movement = data.todayMovement;
  const baselineIsDelayed = ["stale_baseline_snapshot", "missing_baseline_snapshot"].includes(movement.reason ?? "");
  const baselineMessage = snapshotProgressMessage(snapshotProgress);
  const attribution = buildTodayMovementAttribution(movement);
  const detail = selectTodayHoldingDetail(data, detailQuery);
  const holdingById = new Map(
    data.holdings.map((holding) => [holding.id, holding]),
  );
  const accountLabelByCode = new Map([
    ...data.analysisScopes.flatMap((scope) => scope.kind === "account" ? [[scope.accountCode, scope.label] as const] : []),
    ...data.accountSummaries.map((account) => [account.code, account.label] as const),
  ]);
  const rows = movement.contributionRows
    .map((row): TodayContributionDisplayRow | null => {
      const holding = holdingById.get(row.holdingId);
      if (row.closed) return {
        accountLabel:accountLabelByCode.get(row.closed.account) ?? row.closed.account,
        changeKrw:row.changeKrw, fxImpactKrw:row.fxChangeKrw, href:null,
        key:JSON.stringify([row.closed.account,row.holdingId]), name:row.closed.name,
        priceImpactKrw:row.priceChangeKrw, returnPct:row.returnPct, selected:false,
        ticker:row.closed.ticker, tradeFlowKrw:row.tradeFlowKrw,
      };
      if (!holding) return null;
      return {
        accountLabel:
          accountLabelByCode.get(holding.account) ?? holding.account,
        changeKrw: row.changeKrw,
        fxImpactKrw: row.fxChangeKrw,
        href: previewHref(todayHoldingDetailHref(data.selectedScope.key, holding), designPreview),
        key: [
          holding.account,
          holding.market,
          holding.ticker ?? holding.name,
        ].join("|"),
        name: instrumentLabel(holding),
        priceImpactKrw: row.priceChangeKrw,
        returnPct: row.returnPct,
        selected: isSelectedHolding(detail, holding),
        ticker: holding.ticker,
        tradeFlowKrw: row.tradeFlowKrw,
      };
    })
    .filter((row): row is TodayContributionDisplayRow => row !== null)
    .toSorted(compareContributionRows);
  const hasHoldingDetail = detail.status !== "empty";
  const freshness = buildTodayQuoteFreshness({ holdings: data.holdings, fxFetchedAt: data.dataHealth.latestFxFetchedAt, now: data.generatedAt });

  return (
    <main
      className="varda-page varda-presentation-page varda-stage-page bg-[var(--paper)] text-[var(--ink)]"
      data-page="today"
    >
      <PortfolioPrimaryNavigation
        activePath="/today"
        generatedAt={data.generatedAt}
        selectedScopeKey={data.selectedScope.key}
      />

      <div className="varda-content varda-presentation-content varda-stage-content">
        <TradeSnapshotStatus scope={data.selectedScope.key} initial={initialProgress}/>
        <div className={`${styles.stage} ${guided.page}`}>
          <header className={styles.stageHeader}>
            <CairnPageTitle id="today-movement-title" className={styles.stageTitle}><T ko="오늘의 움직임" en="What moved today"/></CairnPageTitle>
            <div className={styles.stageScope}>
            <PortfolioAnalysisScopeTabs
              basePath="/today"
              query={{ ...(detailQuery.ticker ? detailQuery : {}), ...(designPreview ? { preview: "design" } : {}) }}
              scopes={[...data.analysisScopes].toSorted(compareTodayScope)}
              selectedScopeKey={data.selectedScope.key}
              variant="underline"
            />
            </div>
          </header>

          <div className={guided.body}>
          <section className={guided.summary} aria-labelledby="today-movement-title">
            <div className={styles.balance}>
              <span><T ko={scopeLabel(data.selectedScope)} en={data.selectedScope.kind === "all" ? "All assets" : data.selectedScope.label}/> <T ko={movement.exclusions.length?"투자손익 소계":"오늘 투자손익"} en={movement.exclusions.length?"P&L subtotal":"Today’s investment P&L"}/></span>
              <strong className={toneClass(attribution.changeKrw)}>
                {<T ko={movement.ready ? formatSignedKrw(attribution.changeKrw) : "계산 대기"} en={translateHomeHistory(movement.ready ? formatSignedKrw(attribution.changeKrw) : "계산 대기")}/>}
              </strong>
              <p><T ko="변동률" en="Change"/> <span className={toneClass(movement.returnPct)}>{formatPercent(movement.returnPct, true)}</span></p>
            </div>
            <dl className={styles.summaryMetric}>
              <dt><T ko="가격 영향" en="Price impact"/></dt>
              <dd className={toneClass(attribution.priceImpactKrw)}>{<T ko={formatSignedKrw(attribution.priceImpactKrw)} en={translateHomeHistory(formatSignedKrw(attribution.priceImpactKrw))}/>}</dd>
            </dl>
            <dl className={styles.summaryMetric}>
              <dt><T ko="환율 영향" en="FX impact"/></dt>
              <dd className={toneClass(attribution.fxImpactKrw)}>{<T ko={formatSignedKrw(attribution.fxImpactKrw)} en={translateHomeHistory(formatSignedKrw(attribution.fxImpactKrw))}/>}</dd>
            </dl>
          <div className={styles.stageNote}>
          {data.currentHoldingMovement?.estimatedFx && <p><T ko="체결일 기준환율 추정 포함" en="Includes estimated execution FX"/></p>}
          {!movement.ready ? (
            <div className={`${styles.stageWarning} text-[var(--warning)]`}>
              <p className="text-sm font-medium">{baselineIsDelayed && snapshotProgress!=="completed" ? <T {...baselineMessage} /> : <T ko={reasonLabel(movement.reason)} en={translateHomeHistory(reasonLabel(movement.reason))}/>}</p>
              <p className="mt-2 text-xs leading-5"><T ko={baselineIsDelayed ? "현재 평가액은 최신 시세로 표시합니다." : "현재가와 기준 스냅샷이 연결되기 전에는 값을 추정하지 않습니다."} en={baselineIsDelayed ? "Current value still uses the latest prices." : "Values are not estimated until current prices can be matched to the baseline snapshot."}/></p>
              {baselineIsDelayed ? <p><T ko="마지막 기준일" en="Last baseline"/> {formatDate(data.movementBaselineDate)}</p> : null}
            </div>
          ) : (
            <div className={styles.baselineSummary}>
              <span><T ko="비교 기준" en="Baseline"/></span>
              <strong>{<T ko={formatDate(data.movementBaselineDate)} en={translateHomeHistory(formatDate(data.movementBaselineDate))}/>}</strong>
            </div>
          )}
          {freshness.staleQuoteCount + freshness.missingQuoteCount > 0 || freshness.fxNeedsRefresh ? <p className="text-[var(--warning)]"><T ko="일부 시세·환율 갱신 대기" en="Some quotes or FX await a refresh"/></p> : null}
          <div className={styles.baselineSummary}>
            <span><T ko="시세 확인 시각" en="Quotes retrieved"/></span>
            <strong className="tabular-nums">{formatTodayEvidenceRange(freshness.fetched, data.generatedAt)}</strong>
          </div>
          <div className={styles.quoteDetails}>
          <InfoDisclosure summary={<T ko="시세·비교 기준" en="Quote & baseline details"/>} data-today-quote-freshness>
            <div>
              {movement.ready ? <p>{<T ko={sourceLabel(movement.source)} en={translateHomeHistory(sourceLabel(movement.source))}/>} · {rows.length}<T ko="개 기여 근거" en="contribution records"/></p> : null}
              {freshness.hasFxExposure ? <p><T ko="환율 조회" en="FX retrieved"/> <span className="tabular-nums">{formatTodayEvidenceRange({ oldest: freshness.fxFetchedAt, newest: freshness.fxFetchedAt }, data.generatedAt)}</span></p> : null}
              {data.baselineExecutionCapturedAt ? <p><T ko="기준 평가 시각" en="Baseline valued at"/> {formatTodayEvidenceRange({ oldest: data.baselineExecutionCapturedAt, newest: data.baselineExecutionCapturedAt }, data.generatedAt)}</p> : null}
              {data.baselineExecutionFxFetchedAt ? <p><T ko="기준 평가 환율 · 저장 시 조회" en="Baseline FX · retrieved when saved"/> {formatTodayEvidenceRange({ oldest: data.baselineExecutionFxFetchedAt, newest: data.baselineExecutionFxFetchedAt }, data.generatedAt)}</p> : null}
              <p className="mt-2"><T ko="조회 주기 · 화면이 보일 때 5분마다" en="Refresh interval · Every 5 minutes while visible"/></p>
              <p><T ko="종목마다 조회 시각이 다르며 실제 체결 시각과 다를 수 있어요." en="Retrieval times vary by holding and may differ from execution times."/></p>
              <p className="mt-1"><T ko="저장된 가격 근거 시각" en="Recorded price evidence time"/> {formatTodayEvidenceRange(freshness.observed, data.generatedAt)}</p>
              <p className="mt-1"><T ko="KIS 가격 근거 시각은 조회 시각으로 기록됩니다." en="KIS price evidence is recorded at retrieval time."/></p>
            </div>
          </InfoDisclosure>
          </div>
          </div>
          </section>

          <section className={guided.contributions} aria-labelledby="contribution-title">
            <div className={`${styles.panelHeader} ${styles.contributionHeader}`}>
              <div>
                <CairnSectionTitle id="contribution-title" className={styles.panelTitle}><T ko="종목별 기여" en="Contribution by holding"/></CairnSectionTitle>
              </div>
              <p className={styles.status}><T ko="절대 변동액 순 ·" en="By absolute change ·"/> {rows.length}<T ko="개 종목" en=" holdings"/></p>
            </div>
            <TodayContributionExplorer rows={rows} />
          </section>
          </div>

          <ActionGroup label="변동의 흐름 더 살펴보기"><Link href={`/history?scope=${encodeURIComponent(data.selectedScope.key)}${designPreview ? "&preview=design" : ""}`}><ActionContent icon={<History size={22}/>} title={<T ko="지난 변동과 이어서 보기" en="Explore the history behind this change"/>} description={<T ko="날짜별 평가액과 수익률" en="Value and returns over time"/>}/></Link></ActionGroup>
          <footer className={styles.stageFooter}>
          <div className={styles.stageLaunchers}>
          <PresentationDialog label="변동 구성·계산 근거" labelEn={"Breakdown and calculation"} title="오늘 변동의 구성과 근거" titleEn={"Today's change breakdown"} description="가격·환율·순매매를 실제 기준 가격과 현재 가격으로 비교합니다." descriptionEn={"Compare price, FX and net trades using actual baseline and current prices."} wide>
          <MethodDetails topic="movement" />
          <div className={styles.detailStack}>
          <LocalizedElement as="section" en={{"aria-label": "Value breakdown"}} aria-label="평가액 구성">
            <MovementBridge
              currentEvidenceKrw={attribution.currentEvidenceKrw}
              movementExcludedCurrentValueKrw={attribution.movementExcludedCurrentValueKrw}
              fxImpactKrw={attribution.fxImpactKrw}
              previousTotalKrw={attribution.previousEvidenceKrw}
              priceImpactKrw={attribution.priceImpactKrw}
              tradeFlowKrw={attribution.tradeFlowKrw}
            />
          </LocalizedElement>

          <div className={styles.todayEvidence}>
            <div>
              <CairnSectionTitle className={styles.panelTitle}><T ko="계산 근거" en="Calculation sources"/></CairnSectionTitle>
              <p className={styles.evidenceIntro}>
                {movement.contributionRows.length}<T ko="개 기여 근거 ·" en="contribution records ·"/> <T {...valuationFxLabel(dashboardFxBasis(data))}/></p>
            </div>
            <dl className={styles.metrics}>
              <RailEvidence label="기준 근거" value={sourceLabel(movement.source)} />
              <RailEvidence label="현재가" value={formatCoverage(movement.coverage.currentCoveragePct)} />
              <RailEvidence label="스냅샷" value={formatCoverage(movement.coverage.snapshotCoveragePct)} />
              <RailEvidence label="USD/KRW" value={formatNumber(data.usdKrwRate)} />
            </dl>
          </div>

          <p className={styles.footer}>
            <span><T ko="평가액 변동 = 가격 영향 + 환율 영향" en="Value change = price impact + FX impact"/></span>
            <span><T ko="순매매는 성과와 분리해 현재 비교 평가액에만 반영" en="Net trades adjust the comparable current value and are kept separate from performance."/></span>
          </p>
          </div>
          </PresentationDialog>
          {movement.exclusions.length > 0 ? (
            <PresentationDialog
              description="현재 변동 합계에서 제외된 항목과 그 이유를 원문 근거대로 표시합니다." descriptionEn={"Review items excluded from the current change total and their recorded reasons."}
              label={`계산 제외 ${movement.exclusions.length}건`} labelEn={translateHomeHistory(`계산 제외 ${movement.exclusions.length}건`)}
              title="변동 계산 제외 근거" titleEn={"Exclusions from the change calculation"}
              wide
            >
              <div className="divide-y divide-[var(--wash)] border-y border-[var(--wash)]">
                {movement.exclusions.map((row, index) => (
                  <div key={`${row.subject}-${row.reason}-${row.holdingId ?? row.snapshotId ?? index}`} className="grid gap-1 py-3 text-sm sm:grid-cols-[minmax(180px,1fr)_minmax(180px,1fr)_auto] sm:gap-5">
                    <span className="font-medium">{row.assetName ?? row.ticker ?? row.subject}</span>
                    <span className="text-[var(--muted)]">{<T ko={reasonLabel(row.reason)} en={translateHomeHistory(reasonLabel(row.reason))}/>}</span>
                    <span className="text-[var(--muted)]">{row.account != null
                      ? accountLabelByCode.get(row.account) ?? <T ko="계좌" en="Account" />
                      : <T ko={sourceLabel(row.source)} en={translateHomeHistory(sourceLabel(row.source))}/>}</span>
                  </div>
                ))}
              </div>
            </PresentationDialog>
          ) : null}
          </div>
          </footer>
        </div>
        {hasHoldingDetail ? (
          <HoldingDetailPanel data={data} designPreview={designPreview} detail={detail} selectedScopeKey={data.selectedScope.key} accountLabels={accountLabelByCode} />
        ) : null}
      </div>
    </main>
  );
}

function MovementBridge({
  currentEvidenceKrw,
  movementExcludedCurrentValueKrw,
  fxImpactKrw,
  previousTotalKrw,
  priceImpactKrw,
  tradeFlowKrw,
}: {
  currentEvidenceKrw: number | null;
  movementExcludedCurrentValueKrw: number;
  fxImpactKrw: number | null;
  previousTotalKrw: number | null;
  priceImpactKrw: number | null;
  tradeFlowKrw: number | null;
}) {
  const steps = [
    { label: "기준 평가액", value: previousTotalKrw, signed: false },
    { label: "가격 영향", value: priceImpactKrw, signed: true },
    { label: "환율 영향", value: fxImpactKrw, signed: true },
    { label: "순매매", value: tradeFlowKrw, signed: true },
    { label: "현재 비교 평가액", value: currentEvidenceKrw, signed: false },
  ];

  return (
    <section aria-labelledby="movement-bridge-title">
      <div className={styles.panelHeader}>
        <div>
          <CairnSectionTitle id="movement-bridge-title" className={styles.panelTitle}><T ko="오늘 변동 구성" en="Today's change breakdown"/></CairnSectionTitle>
          <p className={styles.evidenceIntro}><T ko="저장된 기준과 현재 근거 비교" en="Recorded baseline versus current data"/></p>
        </div>
        {movementExcludedCurrentValueKrw > 0 ? (
          <p className={styles.status}><T ko="변동 제외 보유액" en="Holdings excluded from change"/> {<T ko={formatKrw(movementExcludedCurrentValueKrw)} en={translateHomeHistory(formatKrw(movementExcludedCurrentValueKrw))}/>} <T ko="비교 합계에서 제외" en="excluded from comparable totals"/></p>
        ) : null}
      </div>
      <dl className={styles.bridge}>
        {steps.map((step) => (
          <div key={step.label} className={styles.bridgeStep}>
            <dt>{<T ko={step.label} en={translateHomeHistory(step.label)}/>}</dt>
            <dd className={step.signed ? toneClass(step.value) : "text-[var(--ink)]"}>
              {<T ko={step.signed ? formatSignedKrw(step.value) : formatNullableKrw(step.value)} en={translateHomeHistory(step.signed ? formatSignedKrw(step.value) : formatNullableKrw(step.value))}/>}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
function HoldingDetailPanel({
  accountLabels,
  data,
  designPreview,
  detail,
  selectedScopeKey,
}: {
  accountLabels: ReadonlyMap<string, string>;
  data: DashboardData;
  designPreview: boolean;
  detail: TodayHoldingDetailResult;
  selectedScopeKey: PortfolioAnalysisScopeKey;
}) {
  if (detail.status === "empty") return null;
  const clearHref = buildPortfolioAnalysisScopeHref("/today", selectedScopeKey, designPreview ? { preview: "design" } : {});

  if (detail.status === "not_found" || detail.status === "ambiguous") {
    return (
      <HoldingDetailDrawer closeHref={clearHref}>
      <section className="py-7 text-sm text-[var(--warning)]">
        <CairnSectionTitle id="holding-detail-title" className="text-xl font-medium">
          {<T ko={detail.status === "not_found"
            ? "선택한 종목을 찾지 못했습니다."
            : "같은 티커가 여러 계좌에 있어 계좌 선택이 필요합니다."} en={translateHomeHistory(detail.status === "not_found"
            ? "선택한 종목을 찾지 못했습니다."
            : "같은 티커가 여러 계좌에 있어 계좌 선택이 필요합니다.")}/>}
        </CairnSectionTitle>
        {detail.status === "ambiguous" ? (
          <div className="mt-3 flex flex-wrap gap-4">
            {detail.candidates.map((candidate) => (
              <Link
                key={`${candidate.account}-${candidate.market}-${candidate.ticker}`}
                className="border-b border-[var(--warning)] pb-0.5 text-xs font-medium"
                href={previewHref(todayHoldingDetailHref(selectedScopeKey, candidate), designPreview)}
                scroll={false}
              >
                {candidate.name} · {candidate.account}
              </Link>
            ))}
          </div>
        ) : null}
        <Link className="mt-6 inline-flex border-b border-current pb-1" href={clearHref} scroll={false}><T ko="선택 해제" en="Clear selection"/></Link>
      </section>
      </HoldingDetailDrawer>
    );
  }

  const holding = detail.holding;
  const contribution = detail.contribution;
  const changeKrw = contribution?.changeKrw ?? holding.dailyChangeKrw;
  const fxImpactKrw = contribution?.fxChangeKrw ?? holding.fxDailyChangeKrw;
  const priceImpactKrw =
    contribution?.priceChangeKrw ?? holding.priceDailyChangeKrw;
  const tradeFlowKrw = contribution?.tradeFlowKrw ?? null;
  const previousValueKrw =
    contribution?.previousValueKrw ?? holding.previousCloseValueKrw;
  const currentEvidenceKrw =
    previousValueKrw === null || changeKrw === null || tradeFlowKrw === null
      ? null
      : previousValueKrw + changeKrw + tradeFlowKrw;
  const historyHolding = data.holdings.find(
    (candidate) =>
      candidate.account === holding.account &&
      candidate.market === holding.market &&
      candidate.ticker === holding.ticker,
  );
  const historyPoints = historyHolding
    ? selectTodayHoldingHistory(data.holdingHistory, historyHolding.id)
    : [];

  return (
    <HoldingDetailDrawer closeHref={clearHref}>
    <section>
      <div className="flex flex-col justify-between gap-4 py-5 sm:flex-row sm:items-end">
        <div>
          <p className="text-[11px] font-medium text-[var(--muted)]">
            SELECTED HOLDING
          </p>
          <CairnSectionTitle id="holding-detail-title" className="mt-1 text-2xl font-medium">
            {instrumentLabel(holding)}
          </CairnSectionTitle>
          <p className="mt-1 text-xs text-[var(--muted)]">
            {accountLabels.get(holding.account) ?? <T ko="계좌" en="Account" />} · {<T ko={holding.ticker ?? "티커 없음"} en={translateHomeHistory(holding.ticker ?? "티커 없음")}/>} ·{" "}
            {holding.market.toUpperCase()} · {holding.currency}
          </p>
        </div>
        <Link
          className="w-fit border-b border-[var(--ink)] pb-1 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--brand)]"
          href={clearHref}
          scroll={false}
        ><T ko="선택 해제" en="Clear selection"/></Link>
      </div>

      <SelectedHoldingHistoryChart
        currency={holding.currency}
        name={instrumentLabel(holding)}
        points={historyPoints}
      />

      <div className="grid lg:grid-cols-3">
        <DetailColumn title="현재 근거">
          <DetailRow
            label="현재 비교 평가액"
            value={formatNullableKrw(currentEvidenceKrw)}
          />
          <DetailRow label="수량" value={formatNumber(holding.quantity, 8)} />
          <DetailRow
            label="현재가"
            value={formatNumber(holding.currentPrice)}
          />
          <DetailRow
            label="현재 USD/KRW"
            value={
              holding.currency === "USD"
                ? formatNumber(contribution?.currentFxRate ?? data.usdKrwRate)
                : "해당 없음"
            }
          />
          <DetailRow label="가격 출처" value={holding.priceSource ?? "-"} />
          <DetailRow label="시세 조회 시각" labelEn="Quote retrieved" value={formatDateTime(holding.priceFetchedAt)} />
          <DetailRow label="가격 근거 시각" labelEn="Price evidence time" value={formatDateTime(holding.priceAsOf)} />
        </DetailColumn>

        <DetailColumn divided title="기준 근거">
          <DetailRow
            label="기준일"
            value={formatDate(data.movementBaselineDate)}
          />
          <DetailRow
            label="가격 근거일"
            value={formatDate(data.marketPriceReferenceDate)}
          />
          <DetailRow
            label="기준 평가액"
            value={formatNullableKrw(previousValueKrw)}
          />
          <DetailRow
            label="기준가"
            value={formatNumber(contribution?.previousPrice ?? null)}
          />
          <DetailRow
            label="근거 유형"
            value={sourceLabel(contribution?.source ?? holding.dailySource)}
          />
          <DetailRow
            label="기준 USD/KRW"
            value={
              holding.currency === "USD"
                ? formatNumber(contribution?.previousFxRate ?? null)
                : "해당 없음"
            }
          />
        </DetailColumn>

        <DetailColumn divided title="변동 분해">
          <DetailRow
            label="평가액 변동"
            value={formatSignedKrw(changeKrw)}
            tone={changeKrw}
          />
          <DetailRow
            label="가격 영향"
            value={formatSignedKrw(priceImpactKrw)}
            tone={priceImpactKrw}
          />
          <DetailRow
            label="환율 영향"
            value={formatSignedKrw(fxImpactKrw)}
            tone={fxImpactKrw}
          />
          <DetailRow
            label="순매매"
            value={formatSignedKrw(tradeFlowKrw)}
            tone={tradeFlowKrw}
          />
        </DetailColumn>
      </div>
    </section>
    </HoldingDetailDrawer>
  );
}

function RailEvidence({ label, value }: { label: string; value: string }) {
  return (
    <div className={styles.metric}>
      <dt>{<T ko={label} en={translateHomeHistory(label)}/>}</dt>
      <dd title={value}><T ko={value} en={translateHomeHistory(value)}/></dd>
    </div>
  );
}

function DetailColumn({
  children,
  divided = false,
  title,
}: {
  children: ReactNode;
  divided?: boolean;
  title: string;
}) {
  return (
    <div
      className={`min-h-64 py-6 lg:px-7 ${divided ? "border-t border-[var(--wash)] lg:border-l lg:border-t-0" : "lg:pr-7"}`}
    >
      <CairnSectionTitle level="h3" className="text-sm font-medium">{<T ko={title} en={translateHomeHistory(title)}/>}</CairnSectionTitle>
      <dl className="mt-5 divide-y divide-[var(--wash)]">{children}</dl>
    </div>
  );
}

function DetailRow({
  label,
  labelEn,
  tone = null,
  value,
}: {
  label: string;
  labelEn?: string;
  tone?: number | null;
  value: string;
}) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-3 text-sm">
      <dt className="text-[var(--muted)]">{<T ko={label} en={labelEn ?? translateHomeHistory(label)}/>}</dt>
      <dd
        className={`max-w-[65%] text-right font-medium break-words ${tone === null ? "text-[var(--ink)]" : toneClass(tone)}`}
      >
        <T ko={value} en={translateHomeHistory(value)}/>
      </dd>
    </div>
  );
}

function isSelectedHolding(
  detail: TodayHoldingDetailResult,
  holding: DashboardHolding,
) {
  return (
    detail.status === "selected" &&
    detail.holding.account === holding.account &&
    detail.holding.market === holding.market &&
    detail.holding.ticker === holding.ticker
  );
}

function compareContributionRows(
  left: TodayContributionDisplayRow,
  right: TodayContributionDisplayRow,
) {
  const magnitude = Math.abs(right.changeKrw) - Math.abs(left.changeKrw);
  if (magnitude !== 0) return magnitude;
  return left.name.localeCompare(right.name, "ko");
}

function compareTodayScope(
  left: PortfolioAnalysisScope,
  right: PortfolioAnalysisScope,
) {
  const rank = { all: 0, account: 1, portfolio_group: 2 } as const;
  return rank[left.kind] - rank[right.kind];
}

function scopeLabel(scope: PortfolioAnalysisScope) {
  return scope.kind === "all" ? "전체 자산" : scope.label;
}

function sourceLabel(source: string | null) {
  if (source === "daily_position_snapshot") return "일일 포지션 스냅샷";
  if (source === "asset_price_snapshot") return "전일 종가 근거";
  return "근거 없음";
}

function reasonLabel(reason: string | null) {
  if (!reason) return "오늘 변동 계산 근거를 준비하고 있습니다.";
  const labels: Record<string, string> = {
    missing_baseline_snapshot: "비교할 기준 스냅샷이 없습니다.",
    stale_baseline_snapshot: "일일 기준 기록 준비 중",
    missing_fresh_live_prices: "현재 가격 근거가 부족합니다.",
    manual_valuation_not_updated_in_cycle:
      "이번 주기에 수동 평가 종목이 갱신되지 않았습니다.",
    missing_previous_close_fallback: "비교할 전일 종가가 없습니다.",
    unsupported_currency: "지원하지 않는 통화가 포함되어 있습니다.",
    missing_current_fx: "현재 환율 근거가 없습니다.",
    missing_baseline_fx: "기준 환율 근거가 없습니다.",
    missing_baseline_price: "기준 가격 근거가 없습니다.",
    incomplete_trade_attribution: "거래 근거가 부족하거나 평가액과 맞지 않아 가격·환율 분해를 보류했습니다.",
    ambiguous_trade_identity: "거래가 어느 계좌·종목에 해당하는지 확인할 수 없습니다.",
    ambiguous_baseline_identity: "기준 스냅샷과 보유 종목의 연결이 중복되어 확인이 필요합니다.",
    missing_trade_amount: "매매대금 근거가 부족해 변동 계산을 보류했습니다.",
    coverage_below_threshold:
      "현재 가격 또는 기준 스냅샷의 커버리지가 부족합니다.",
  };
  return labels[reason] ?? reason;
}

function formatNullableKrw(value: number | null) {
  return value === null ? "-" : formatKrw(value);
}

function previewHref(href: string, designPreview: boolean) {
  return designPreview ? `${href}${href.includes("?") ? "&" : "?"}preview=design` : href;
}

function formatCoverage(value: number | null) {
  return value === null ? "-" : `${value.toFixed(1)}%`;
}

function formatNumber(value: number | null, maximumFractionDigits = 4) {
  if (value === null || !Number.isFinite(value)) return "-";
  return new Intl.NumberFormat("ko-KR", { maximumFractionDigits }).format(
    value,
  );
}

function formatDateTime(value: string | null) {
  if (!value) return "-";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value;
  return new Intl.DateTimeFormat("ko-KR", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Seoul",
  }).format(date);
}
