"use client";

import { useV42 } from "./v42/mobile";
import { instrumentLabel } from "@/lib/instrument-display";
import Link from "next/link";
import { useI18n } from "@/components/i18n/locale-provider";
import { ActionGroup, ActionContent, FactList, StatusPill } from "@/components/cairn-ui";
import { Target } from "lucide-react";
import { layoutPortfolioTreemap } from "@/lib/portfolio-structure-treemap";
import structureLayout from "./structure-detail.module.css";
import { HoldingHeatmap } from "./holding-heatmap";
import { Fragment, useLayoutEffect, useRef, useState } from "react";
import { V16JoinedTabs } from "./v16-joined-tabs";
import drawer from "./v16-drawer.module.css";
import { ContributionDetail, TargetDetail, driftNumber } from "./planning-details";
import { ReadSummary } from "./read-summary";
import { readStateText } from "@/lib/cairn-v2/read-presentation";
import { displayReadMoney, type DomainRead } from "@/lib/cairn-v2/read-contract";
import { fixtureNotice, type FixtureView } from "@/lib/cairn-v2/fixtures";
import { betaReadHref, betaHref, originalHref, type BetaContext } from "@/lib/cairn-v2/navigation";
import { useBetaPreferences, useBetaReadFreshness } from "./beta-provider";
import { HistoryDetail } from "./history-detail";
export { MetricControls } from "./history-detail-controls";
import { DetailHeader } from "./ui/molecules";
import { cardTitles, cardOriginals, type CardKind } from "./card-definition";
export { cardTitles, cardOriginals, type CardKind } from "./card-definition";
import { PortfolioAllocationRing } from "./portfolio-allocation-ring";
import styles from "./beta.module.css";
import { CairnSelect } from "./reused/cairn-select";
import evidence from "./reused/holding-evidence.module.css";
import { dataIssueLabel } from "@/lib/data-issue-presentation";
import { originalCurrentComposition } from "@/lib/cairn-v2/current-value-presentation";
import { compositionPriceTime } from "@/lib/current-investment-composition";
import { instrumentAllocationColor } from "@/components/portfolio/allocation-colors";

function StructureDetail({
  view,
  context,
  workspace,
  visualOnly,
  onTargetDrift,
}: {
  view: FixtureView;
  context: BetaContext;
  workspace: boolean;
  visualOnly?: boolean;
  onTargetDrift?: () => void;
}) {
  const { t } = useI18n();
  const freshness = useBetaReadFreshness();
  const displayMoney = (n: number | null, c: BetaContext["currency"], signed = false) =>
    displayReadMoney(view, n, c, signed);
  const { selected, setSelected, structureView, setStructureView } = useBetaPreferences();
  const tension = useV42();
  const evidenceOnly = tension && visualOnly && workspace;
  const currentRead = view.domain?.currentValuePresentation;
  const composition = currentRead ? originalCurrentComposition(currentRead, context.currency) : null;
  const compositionRequested = !!currentRead;
  const formatAmount = (amount: number | string | null) => compositionRequested
    ? amount === null ? "—" : Number(amount).toLocaleString("ko-KR", {maximumFractionDigits:context.currency === "USD" ? 2 : 0})
    : displayMoney(amount === null ? null : Number(amount), context.currency);
  const rows = compositionRequested ? composition?.positions.flatMap(row => row.value === null || row.displayWeightPct === null ? [] : [{
    ...row, amount: row.value, weightPct: row.displayWeightPct, targetPct: null,
    color: instrumentAllocationColor(row),
  }]) ?? [] : view.rows.map(row => ({...row,color:instrumentAllocationColor(row),amount:row.valueKrw,manuallyEntered:false}));
  const excluded = compositionRequested ? composition?.positions.filter(row=>row.value === null) ?? [] : view.domain?.excluded ?? [];
  const amount = compositionRequested ? composition?.amount ?? null : view.rows.length ? view.totalKrw : null;
  const stateText = compositionRequested ? !composition ? t("현재 평가를 불러오지 못했어요. 다시 조회해 주세요.","Could not load current values. Try again.") : !composition.counts.positions ? t("보유 자산 없음","No assets") : null
    : readStateText(view.domain?.valueState, t("보유 종목 없음","No holdings"));
  if (stateText)
    return (
      <p className={styles.empty} role="status">
        {stateText}
      </p>
    );
  const active = rows.find((r) => r.key === selected) ?? rows[0];
  const emptyAllocation = (composition?.counts.positions ?? view.rows.length + excluded.length) > 0
    ? t("비중을 계산할 수 있는 종목이 없어요.", "No holdings with calculable weights.")
    : t("보유 종목 없음", "No holdings");
  const activeEvidence = composition?.positions.find(row=>row.key===active?.key);
  const activePriceTime = activeEvidence ? compositionPriceTime(activeEvidence) : {label:"가격 관측",value:active?.priceAsOf};
  const mapRows = new Map(rows.map(row => [row.key, row]));
  const mapRects = !evidenceOnly && structureView === "map"
    ? layoutPortfolioTreemap(rows.map(row => ({ key: row.key, value: row.weightPct })), 100, 100)
    : [];
  const target =
    (!compositionRequested || currentRead?.kind === "legacy" && composition?.complete) && view.domain?.planning?.targets.state === "ready"
      ? view.domain.planning.targets.rows.find((row) => row.key === active?.key)
      : null;
  const targetPct = view.domain ? target?.effectiveTargetPct : active?.targetPct;
  const drift = view.domain ? target?.driftPct : active && targetPct != null ? active.weightPct - targetPct : null;
  const unregistered = view.domain?.planning?.targets.state === "missing";
  const targetStatus = unregistered ? t("목표 미설정", "No target set") : t("목표 확인 전", "Target unconfirmed");
  const unit = context.currency === "KRW" ? t("원", "KRW") : "USD";
  const selectedFacts = active && <>
    <FactList rows={[
      ...(!workspace ? [
        {label:t("평가액", "Value"), value:formatAmount(active.amount) === "—" ? "—" : formatAmount(active.amount) + " " + unit},
        {label:composition && !composition.complete ? t("확인된 소계 내 비중", "Weight in confirmed subtotal") : t("현재 비중", "Current weight"), value:active.weightPct.toFixed(1) + "%"},
      ] : []),
      {label:t("계좌", "Account"), value:active.account || t("확인 전", "Unconfirmed")},
      {label:t("종목 통화", "Holding currency"), value:active.currency || t("확인 전", "Unconfirmed")},
      ...(view.domain ? [{label:activePriceTime.label, value:activePriceTime.value ?? t("미제공", "Unavailable")}] : []),
      ...(active.manuallyEntered ? [{label:t("가격 출처","Price source"),value:t("직접 입력","Manual entry")}] : []),
      ...(targetPct == null ? [{label:t("목표", "Target"), value:<StatusPill>{targetStatus}</StatusPill>}] : [
        {label:t("목표 비중", "Target weight"), value:targetPct.toFixed(2) + "%"},
        {label:t("목표 편차", "Target drift"), value:drift == null ? t("비교 보류", "Unavailable") : driftNumber(drift, 2) + "%p"},
      ]),
    ]}/>
  </>;
  return (
    <>
      {!evidenceOnly && <div className={styles.structureHeading}>
        <h3>{t("자산 배분","Allocation")}</h3>
        {rows.length > 0 && <div className={styles.textTabs} role="group" aria-label={t("포트 구조 보기","Allocation view")}>
          <button
            type="button"
            aria-pressed={structureView === "ring"}
            onClick={() => setStructureView("ring")}
          >
            {t("원형","Ring")}
          </button>
          <button
            type="button"
            aria-pressed={structureView === "map"}
            onClick={() => setStructureView("map")}
          >
            {t("비중 지도","Map")}
          </button>
        </div>}
      </div>}
      {view.domain && (excluded.length > 0 || composition && !composition.complete) && (
        <p className={styles.muted}>
          {t("확인 가능한 소계","Confirmed subtotal")} {formatAmount(compositionRequested ? amount : view.domain.knownSubtotalKrw)}{" "}
          {context.currency} · {t("소계 내 비중 · 제외 "+excluded.length+"건","Weights in subtotal · "+excluded.length+" excluded")}
        </p>
      )}
      {!!excluded.length && <details className={structureLayout.exclusions}><summary>{t("제외된 보유 "+excluded.length+"건 확인","Review excluded holdings ("+excluded.length+")")}</summary>{excluded.map((r, i) => (
        <p key={i} className={styles.muted}>
          {t("제외","Excluded")}: {instrumentLabel(r)}{r.currency ? ` · ${r.currency}` : ""} · {dataIssueLabel(r.reason ?? "valuation_incomplete")}
        </p>
      ))}</details>}
      <div className={`${structureLayout.layout} ${workspace ? structureLayout.workspace : ""}`}>
        {!visualOnly && <aside className={structureLayout.summary}>
          <p className={styles.muted}>
            {excluded.length || composition && !composition.complete
              ? t("확인 가능한 소계","Confirmed subtotal")
              : view.domain
                ? t("전체 투자자산 평가액","Total investment value")
                : t("전체 자산 평가액","Total value")}
          </p>
          <p className={structureLayout.total}>
            {amount === null ? "—" : formatAmount(amount) + " " + unit}
          </p>
          <p className={styles.muted}>{t("보유 건수","Holdings")}</p>
          <p>{composition?.counts.positions ?? view.rows.length}{t("건","")}{composition && composition.counts.unidentifiedPositions === 0 ? ` · ${composition.counts.instruments}${t("종목"," instruments")}` : ""}</p>
          <p className={styles.muted}>{t("목표비중","Target weights")}</p>
          <p>{view.domain ? view.domain.planning?.targets.state === "ready" ? t("설정됨","Set") : targetStatus : view.rows.length ? t("가상 설정됨","Example targets") : t("없음","None")}</p>
        </aside>}
        {!evidenceOnly && <div className={structureLayout.visual}>
          {!rows.length ? <p role="status">{emptyAllocation}</p> : structureView === "ring" ? (
            <PortfolioAllocationRing
              showHint={!workspace}
              compositionOnly={!!view.domain}
              entries={rows.map((r) => ({
                key: r.key,
                name: instrumentLabel(r),
                weightPct: r.weightPct,
                color: r.color,
              }))}
              selectedKey={active?.key ?? ""}
              onSelect={setSelected}
            />
          ) : (
            <div
              className={structureLayout.map}
              role="group"
              aria-label={t("비중 지도 · 면적이 비중에 비례","Map sized by weight")}
            >
              {mapRects.map(rect => {
                const r = mapRows.get(rect.key)!;
                return (
                <button
                  key={r.key}
                  style={{ left: `${rect.x}%`, top: `${rect.y}%`, width: `${rect.width}%`, height: `${rect.height}%`, background: `color-mix(in srgb, ${r.color} 18%, var(--cairn-ui-paper))` }}
                  type="button"
                  aria-label={`${instrumentLabel(r)} ${r.weightPct.toFixed(2)}%`}
                  aria-pressed={r.key === active?.key}
                  onClick={() => setSelected(r.key)}
                  title={`${instrumentLabel(r)} ${r.weightPct.toFixed(2)}%`}
                >
                  {rect.width >= 15 && rect.height >= 15 && <span>{instrumentLabel(r)}</span>}
                  {rect.width >= 12 && rect.height >= 12 && <small>{r.weightPct.toFixed(2)}%</small>}
                </button>
              );})}
            </div>
          )}
        </div>}
        {workspace && !visualOnly && rows.length > 0 && <section className={structureLayout.holdings} aria-label="보유 목록">
          <h3>{t("보유 자산","Holdings")}</h3>
          {rows.map(row => <Fragment key={row.key}><button type="button" aria-pressed={row.key === active?.key} onClick={() => setSelected(row.key)}>
            <i aria-hidden style={{background:row.color}} /><span>{instrumentLabel(row)}<small>{row.account}</small></span>
            <strong>{formatAmount(row.amount)}{formatAmount(row.amount) !== "—" && <small>{unit}</small>}</strong><span>{row.weightPct.toFixed(1)}%</span>
          </button>
          {row.key === active?.key && <div role="region" aria-label={`${instrumentLabel(row)} 상세`} className={`${structureLayout.inlineFacts} ${evidence.surface} ${evidence.holdingEvidence}`}>
            {selectedFacts}
          </div>}
          </Fragment>)}
        </section>}
        {(active || evidenceOnly) && <aside
          className={`${structureLayout.selected} ${evidence.surface} ${evidence.holdingEvidence}`}
        >
          {active && <CairnSelect
            label={evidenceOnly ? t("근거를 볼 종목", "Holding evidence") : "상세 종목 선택"}
            value={active?.key ?? ""}
            options={rows.map((row) => ({
              value: row.key,
              label: (instrumentLabel(row)) + " · " + row.weightPct.toFixed(2) + "%",
            }))}
            onValueChange={setSelected}
          />}
          {active ? (
            <>
              {!visualOnly && <h3>{instrumentLabel(active)}</h3>}
              {active.ticker && <p className={evidence.holdingIdentity}>{active.ticker}</p>}
              {selectedFacts}
              {!view.domain && !workspace && active.targetPct != null && (
                <>
                  <p className={styles.targetMeaning}>
                    현재 / 목표{" "}
                    <span>
                      {active.weightPct.toFixed(2)}% / {active.targetPct.toFixed(2)}%
                    </span>
                  </p>
                  <div className={styles.targetTrack}>
                    <span style={{ width: `${active.weightPct}%` }} />
                    <i style={{ left: `${active.targetPct}%` }} />
                  </div>
                </>
              )}
            </>
          ) : (
            <p className={styles.empty}>{emptyAllocation}</p>
          )}
        </aside>}
      </div>
      {(view.domain || onTargetDrift) && (
        <ActionGroup label={t("목표비중 더 살펴보기","Explore targets")}><Link
          data-structure-drift-link
          prefetch={false}
          href={betaReadHref(
            betaHref("/beta", context) + "#beta-target-drift",
            freshness?.store.pendingEpoch(),
          )}
          onNavigate={
            onTargetDrift
              ? (event) => {
                  event.preventDefault();
                  onTargetDrift();
                }
              : undefined
          }
        >
          <ActionContent icon={<Target size={22}/>} title={t("목표와 얼마나 달라졌을까요?","How far from target?")} description={t("종목별 목표 편차 보기","See drift by holding")}/>
        </Link></ActionGroup>
      )}
    </>
  );
}
export function BetaDetail({
  kind,
  view,
  context,
  workspace = false,
  visualOnly = false,
  v16 = false,
  initialInvestmentSettings = false,
  investmentAmount,
  historyRead,
  onAllHistoryAccounts,
  onContributionEdit,
  onContributionCalculate,
  onTargetDrift,
}: {
  kind: CardKind;
  view: FixtureView;
  context: BetaContext;
  workspace?: boolean;
  visualOnly?: boolean;
  v16?: boolean;
  initialInvestmentSettings?: boolean;
  investmentAmount?: string;
  historyRead?: Pick<DomainRead, "displayBinding" | "readReceipt">;
  onAllHistoryAccounts?: () => void;
  onContributionEdit?: (dirty: boolean) => void;
  onContributionCalculate?: (amount: string, keys?: string[], minBuyPct?: string, pnl?: string) => void;
  onTargetDrift?: () => void;
}) {
  const freshness = useBetaReadFreshness();
  const [structureTab,setStructureTab]=useState<"current"|"target">("current");
  const readHref = (href: string) => {
    const epoch = context.mode === "domain" ? freshness?.store.pendingEpoch() : undefined;
    return betaReadHref(href, epoch);
  };
  const headingRef = useRef<HTMLElement>(null);
  const previousKind = useRef(kind);
  const focusTarget = kind === "drift" && !!onTargetDrift;
  useLayoutEffect(() => {
    if (focusTarget) {
      const scroller = headingRef.current?.closest<HTMLElement>("[data-beta-panel-scroll]");
      if (scroller) scroller.scrollTop = 0;
      headingRef.current
        ?.closest("dialog")
        ?.querySelector<HTMLButtonElement>("[data-dialog-close]")
        ?.focus({ preventScroll: true });
    } else if (kind === "structure" && previousKind.current === "drift") {
      const link = headingRef.current?.querySelector<HTMLElement>("[data-structure-drift-link]");
      link?.scrollIntoView({ block: "nearest" });
      link?.focus({ preventScroll: true });
    }
    previousKind.current = kind;
  }, [focusTarget, kind]);
  const implemented = kind === "history" || kind === "structure";
  return (
    <section ref={headingRef} className={styles.detailContent} data-detail-kind={kind}>
      {v16 && <p className={drawer.context}>{view.scopeLabel} · {context.currency}</p>}
      {!workspace && !v16 && (
        <DetailHeader
          title={cardTitles[kind]}
          description={`${view.scopeLabel} · ${context.currency}`}
        />
      )}
      {kind === "history" ? (
        <HistoryDetail v16={v16} view={view} context={context} historyRead={historyRead} onAllAccounts={onAllHistoryAccounts} />
      ) : v16 && kind === "structure" ? (
        <V16JoinedTabs label="포트 구조" value={structureTab} onChange={setStructureTab} items={[{key:"current",label:"현재 비중"},{key:"target",label:"목표 비중"}]}>
          {structureTab === "current" ? <StructureDetail workspace={false} view={view} context={context} onTargetDrift={onTargetDrift} /> : <TargetDetail view={view} />}
        </V16JoinedTabs>
      ) : kind === "structure" ? (
        <StructureDetail visualOnly={visualOnly} workspace={workspace} view={view} context={context} onTargetDrift={onTargetDrift} />
      ) : view.domain && kind === "heatmap" ? (
        <HoldingHeatmap view={view} />
      ) : view.domain && kind === "simulation" ? (
        <div className={styles.pendingDetail}>
          <h3>현재 보유 연구</h3>
          <p>
            범위와 조건을 확인한 뒤 기존 연구를 명시적으로 실행합니다. 카드 열기만으로 계산하지
            않습니다.
          </p>
          <Link
            className={styles.continueLink}
            prefetch={false}
            href={readHref(betaHref("/beta/simulation", { ...context, run: undefined }))}
          >
            현재 보유 연구에서 실행
          </Link>
        </div>
      ) : view.domain && kind === "contribution" ? (
        <ContributionDetail
          v16={v16} initialSettings={initialInvestmentSettings} investmentAmount={investmentAmount}
          view={view}
          context={context}
          onEdit={onContributionEdit}
          onCalculate={onContributionCalculate}
        />
      ) : view.domain && kind === "drift" ? (
        <TargetDetail view={view} />
      ) : kind === "contributors" || (view.domain && (kind === "value" || kind === "today")) ? (
        <ReadSummary kind={kind} view={view} context={context} read={historyRead} />
      ) : (
        <div className={styles.pendingDetail}>
          <h3>{view.domain ? "읽기 모델 미연결" : "개발용 미리보기"}</h3>
          <p>
            {view.domain
              ? "이 카드의 계산·정책 결과는 아직 연결하지 않았습니다."
              : "이번 단계는 홈 요약과 카드 확대 구조까지 구현했습니다."}
          </p>
          {view.domain ? (
            <p>
              과거 종목별 일일 흐름은 미연결입니다. 이 Preview에서는 기존 화면의 계산·편집·저장을
              실행하지 않습니다.
            </p>
          ) : (
            <>
              <p>이 기능의 계산·편집·저장은 기존 화면에서 계속할 수 있습니다.</p>
              <a className={styles.continueLink} href={originalHref(cardOriginals[kind], context)}>
                기존 화면에서 계속
              </a>
            </>
          )}
        </div>
      )}
      {!workspace && !(kind === "contribution" && view.domain) && (
        <footer className={styles.detailFooter}>
          <span>{view.domain ? "보유·거래·목표를 변경하지 않는 조회 화면" : fixtureNotice}</span>
          {implemented && (
            <Link
              prefetch={context.mode === "domain" ? false : undefined}
              href={readHref(
                betaHref(
                  kind === "history" ? "/beta/history" : "/beta/portfolio/structure",
                  context,
                ),
              )}
            >
              해당 작업 화면에서 이어보기
            </Link>
          )}
        </footer>
      )}
    </section>
  );
}
