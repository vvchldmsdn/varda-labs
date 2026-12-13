"use client";
import { HoldingAnalysisRecovery } from "@/components/holding-analysis-recovery";
import { RecoveryNotice } from '@/components/recovery/recovery-notice';
import { simulationRecoveryReasons } from '@/lib/cairn-v2/simulation-recovery';
import { Button as CairnButton, Field as CairnField, Form as CairnForm, Input as CairnInput, Select as CairnSelect } from "@/components/cairn-ui";


import { useLayoutEffect, useState, useTransition } from "react";
import { useNavigationDraft } from "@/components/recovery/use-navigation-draft";
import { DraftPreservationNotice } from "@/components/recovery/draft-preservation-notice";
import { useRouter } from "next/navigation";
import { useI18n } from "@/components/i18n/locale-provider";
import { betaHref } from '@/lib/cairn-v2/navigation';
import { BetaShell } from "./beta-shell";
import { MobileResearchTabs } from "./mobile-research-tabs";
import { ResearchDisclosure, ResearchDock, ResearchPending } from "./research-disclosure";
import { useV38Mobile } from "./use-v38-mobile";
import { useBetaContext } from "./use-beta-context";
import { useBetaReadFreshness, useBetaExistingCrudAvailable } from "./beta-provider";
import { blankDomainView } from "@/lib/cairn-v2/read-contract";
import { blankSimulation, simulationKey, DEFAULT_RECORD_PERIOD, RECORD_PERIODS, SIMULATION_MARKET_PERIOD_POLICY, SIMULATION_RESEARCH_HORIZON_POLICY, type SimulationRead } from "@/lib/cairn-v2/simulation-contract";
import { simulationFixedValuation } from "@/lib/cairn-v2/simulation-fixed-valuation";
import { EmptyState } from "./ui/molecules";
import SimulationResultDetail from "./simulation-result-detail";
import { SimulationPeriodSummary } from "./simulation-period-summary";
import styles from "./simulation.module.css";

export function BetaSimulation({ read }: { read: SimulationRead }) {
  const { t } = useI18n();
  const [context, setContext] = useBetaContext(read.context);
  const freshness = useBetaReadFreshness();
  const router = useRouter();
  const crudAvailable = useBetaExistingCrudAvailable();
  const mobile = useV38Mobile();
  const [settingsOpen, setSettingsOpen] = useState(read.model?.execution.status !== "ready");
  const [running, startRun] = useTransition();
  const key = simulationKey(context);
  const draftKey = simulationKey({...context,run:undefined});
  const appliedHorizon = typeof context.horizon === "string" ? context.horizon : SIMULATION_RESEARCH_HORIZON_POLICY.defaultHorizon;
  const applied = {key, recordPeriod:typeof context.recordPeriod==="string"?context.recordPeriod:DEFAULT_RECORD_PERIOD,
    marketSteps:typeof context.marketSteps==="string"?context.marketSteps:String(SIMULATION_MARKET_PERIOD_POLICY.defaultSteps),
    horizon:String(appliedHorizon),end:typeof context.end==="string"?context.end:""};
  const [edited,setEdited,notPreserved]=useNavigationDraft({initial:applied,path:"/beta/simulation",scope:context.scope,
    read:query=>{
      const drafts=query.getAll("_simDraft");
      if (drafts.length!==1 || drafts[0].length>1000) return null;
      try {
        const d=JSON.parse(drafts[0]);
        if (d.key!==draftKey || !RECORD_PERIODS.includes(d.recordPeriod) ||
          !SIMULATION_MARKET_PERIOD_POLICY.allowedSteps.some(s=>String(s)===d.marketSteps) ||
          !SIMULATION_RESEARCH_HORIZON_POLICY.allowedHorizons.some(h=>String(h)===d.horizon) ||
          typeof d.end!=="string" || (d.end!=="" && !/^\d{4}-\d{2}-\d{2}$/.test(d.end))) return null;
        return { key,recordPeriod:d.recordPeriod,marketSteps:d.marketSteps,horizon:d.horizon,end:d.end } as typeof applied;
      } catch { return null; }
    },write:next=>({_simDraft:JSON.stringify({...next,key:draftKey})})});
  const {recordPeriod, marketSteps, horizon:horizonLabel} = edited;
  const dirty = edited.horizon !== applied.horizon || edited.recordPeriod !== applied.recordPeriod ||
    edited.marketSteps !== applied.marketSteps || edited.end !== applied.end;
  const recordLabel = (period:string) => period === "all" ? t("전체 기록", "All records") : t(`최근 ${period}일`, `Last ${period} days`);
  const periodLabel = t(`시장 ${marketSteps}개 · 미래 ${horizonLabel}단계`, `${marketSteps} returns · ${horizonLabel} steps`);
  const observed = freshness?.observed;
  const epoch = freshness?.epoch;
  useLayoutEffect(() => { observed?.(read.readReceipt, read.readEpoch); }, [read.readReceipt, read.readEpoch, observed, epoch]);
  const visible = running || key !== simulationKey(read.context) || freshness?.store.blocked(read.readReceipt, read.readEpoch)
    ? blankSimulation(context, "loading", "연구 결과를 준비하고 있습니다.")
    : read;
  const shell = blankDomainView(visible.state === "ready" || visible.state === "partial" ? visible.state : visible.state === "unauthorized" ? "unauthorized" : "loading", visible.message);
  shell.domain!.scopes = read.scopes;
  const fixed = simulationFixedValuation(visible);
  const hasResult = visible.model?.execution.status === "ready" || fixed?.kind === "fixed-only";

  const endField = <CairnField>{t("시장 기준일 · 선택", "Market end date · optional")}
          <CairnInput disabled={visible.state === "loading"} type="date" name="end" max={read.serviceDate??undefined}
            defaultValue={edited.end} />
        </CairnField>;

  return <BetaShell context={context} setContext={next => {
    setContext({ ...next, run: undefined });
  }}
    readView={shell} workspace="simulation" originalPath="/simulation">
    <MobileResearchTabs context={context} screen="future" />
    <section className={styles.workspace} data-simulation-state={visible.state} data-result-identity={visible.resultIdentity}><ResearchDock replayDisabled={dirty || visible.model?.execution.status!=="ready"}>
      <p className={styles.intro}>{t("현재 구성을 유지한 가상 경로 · KRW 기준", "Hypothetical paths based on current holdings · KRW")}</p>
      <DraftPreservationNotice visible={notPreserved} />
      <ResearchDisclosure completed={hasResult ? read.readReceipt : visible.state === "loading" ? undefined : null} title={t("시뮬레이션 조건", "Simulation settings")} buttonLabel={periodLabel} caption={t("개인 기록", "Personal records")+" · "+recordLabel(recordPeriod)} conditions>
      <details className={styles.settings} open={mobile || settingsOpen} onToggle={event => { if (!mobile) setSettingsOpen(event.currentTarget.open); }}>
      <summary>{t("계산 조건", "Settings")}<span>{recordLabel(recordPeriod)} · {periodLabel}</span></summary>
      <CairnForm key={key} className={styles.conditions} aria-label="연구 조건" aria-describedby="simulation-condition-help"
        onChange={event => {
          const inputs = new FormData(event.currentTarget);
          setEdited({key, recordPeriod:String(inputs.get("recordPeriod")), marketSteps:String(inputs.get("marketSteps")), horizon: String(inputs.get("horizon")), end: String(inputs.get("end") || "")});
        }}
        onSubmit={event => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const next = { ...context, recordPeriod:String(data.get("recordPeriod")), marketSteps:String(data.get("marketSteps")), horizon: String(data.get("horizon")), end: String(data.get("end")) || undefined, run: "1" };
          startRun(() => { if (simulationKey(next) === key) router.refresh(); else setContext(next); });
        }}>
        <CairnField>{t("실제 기록 조회 기간", "Personal record period")}
          <CairnSelect disabled={visible.state === "loading"} name="recordPeriod" defaultValue={recordPeriod}>
            {RECORD_PERIODS.map(period => <option key={period} value={period}>{recordLabel(period)}</option>)}
          </CairnSelect>
        </CairnField>
        <CairnField>{t("과거 시장 입력 기간", "Market input period")}
          <CairnSelect disabled={visible.state === "loading"} name="marketSteps" defaultValue={marketSteps}>
            {SIMULATION_MARKET_PERIOD_POLICY.allowedSteps.map(steps => <option key={steps} value={steps}>{t(`수익률 ${steps}개`, `${steps} returns`)}</option>)}
          </CairnSelect>
        </CairnField>
        <CairnField>{t("미래 생성 기간", "Future horizon")}
          <CairnSelect disabled={visible.state === "loading"} name="horizon"
            defaultValue={String(horizonLabel)}>
            {SIMULATION_RESEARCH_HORIZON_POLICY.allowedHorizons.map(horizon =>
              <option key={horizon} value={horizon}>{t(`${horizon}단계`, `${horizon} steps`)}</option>)}
          </CairnSelect>
        </CairnField>
        {endField}
        {dirty && <p role="status">{t("새 조건을 적용하려면 다시 실행해 주세요.", "Run to apply the new settings.")}</p>}
        <CairnButton variant="primary" type="submit" disabled={visible.state === "loading" || visible.state === "unauthorized"}>{running ? t("계산 중…", "Running…") : t("시뮬레이션 실행", "Run simulation")}</CairnButton>
        {!hasResult && !["idle","loading"].includes(visible.state) && <p role="alert">{visible.message}</p>}
        {hasResult && visible.model?.execution.status==="ready" && !context.run && <p>{t("시점별 종목 정보는 시뮬레이션을 실행한 뒤 확인할 수 있어요.", "Run the simulation to inspect holdings at a point in time.")}</p>}
        <p id="simulation-condition-help">{t("개인 기록은 비교용입니다. 시장 기준일을 비우면 최근 공통 자료를 사용해요. 기존 90개 모형은 최대 3일 전 저장 환율을 허용하고, 장기 모형은 해당 날짜의 환율을 요구해요. 수익률 252개는 약 1년치이며 실제 날짜는 휴장일에 따라 달라집니다.", "Personal records are for reference. Leave the market end date blank to use the latest common data. 252 returns span roughly a year, depending on trading holidays.")}</p>
      </CairnForm>
      </details></ResearchDisclosure>
      {dirty && hasResult && <p role="status">{t("이전 조건의 결과입니다.", "Previous result.")} {recordLabel(applied.recordPeriod)} · {t("시장", "Market")} {applied.marketSteps} · {t("미래", "Future")} {applied.horizon}</p>}
      {!hasResult && visible.periods && <SimulationPeriodSummary read={visible} />}
      {hasResult ? <div className={styles.result}><SimulationResultDetail read={visible} context={context} fixed={fixed} heading={false} dirty={dirty} /></div> :
        visible.state === "idle" ? <p role="status">{t("계산 조건을 열고 시뮬레이션을 실행해 주세요.", "Open settings to run the simulation.")}</p> :
        visible.state === "loading" ? <ResearchPending message="시뮬레이션 결과를 불러오고 있어요…" /> :
        <EmptyState title="연구를 완료할 수 없어요"
          description={visible.model?.historyRecovery?t("요청한 기준일에서 공통 자료가 부족합니다. 기준일은 바꾸지 않았습니다.","The requested end date has insufficient common data and was kept unchanged."):visible.message}
          action={visible.model?.historyRecovery?<a href={betaHref('/beta/simulation',{...context,end:visible.model.historyRecovery.verifiedEndServiceDate,run:'1'})}>검증된 {visible.model.historyRecovery.verifiedEndServiceDate} 기준으로 보기 ↗</a>:undefined} />}
      {!hasResult && crudAvailable && visible === read && !['loading','unauthorized','invalid','idle'].includes(visible.state) && <HoldingAnalysisRecovery key={`${context.scope}:${read.readReceipt}:${read.readEpoch}`} scope={context.scope} />}
      {!hasResult && crudAvailable && ['unavailable','partial','blocked'].includes(visible.state) && <RecoveryNotice beta source="current" scope={context.scope} reasons={simulationRecoveryReasons(visible.model)} kind={!visible.model ? 'retry' : undefined} />}
    </ResearchDock></section>
  </BetaShell>;
}
