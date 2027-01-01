"use client";
import { ResearchTool } from "./v54/research-tool";
import { HoldingAnalysisRecovery } from "@/components/holding-analysis-recovery";
import { RecoveryNotice } from '@/components/recovery/recovery-notice';
import { simulationRecoveryReasons } from '@/lib/cairn-v2/simulation-recovery';
import { InfoDisclosure, Button as CairnButton, ChoiceGroup, Field as CairnField, Form as CairnForm, Input as CairnInput, Select as CairnSelect } from "@/components/cairn-ui";


import { useLayoutEffect, useMemo, useState, useTransition, type ReactNode } from "react";
import { unpackSimulationChart, type SimulationChartTransfer } from "@/lib/cairn-v2/simulation-chart-transfer";
import { useNavigationDraft } from "@/components/recovery/use-navigation-draft";
import { DraftPreservationNotice } from "@/components/recovery/draft-preservation-notice";
import { useRouter } from "next/navigation";
import { useI18n } from "@/components/i18n/locale-provider";
import { betaHref, type BetaContext } from '@/lib/cairn-v2/navigation';
import { BetaShell } from "./beta-shell";
import { useV42 } from "./v42/mobile";
import { MobileResearchTabs } from "./mobile-research-tabs";
import { ResearchDisclosure, ResearchDock, ResearchPending, ResearchAlternatives } from "./research-disclosure";
import { useBetaContext } from "./use-beta-context";
import { useBetaReadFreshness, useBetaExistingCrudAvailable } from "./beta-provider";
import { blankDomainView } from "@/lib/cairn-v2/read-contract";
import { betaSimulationModel, blankSimulation, simulationKey, DEFAULT_RECORD_PERIOD, ECONOMIC_MARKET_STEPS, POLICY_MARKET_STEPS, requiredMarketSteps, RECORD_PERIODS, SIMULATION_MARKET_PERIOD_POLICY, SIMULATION_RESEARCH_HORIZON_POLICY, type SimulationRead } from "@/lib/cairn-v2/simulation-contract";
import { simulationFixedValuation } from "@/lib/cairn-v2/simulation-fixed-valuation";
import { EmptyState } from "./ui/molecules";
import dynamic from "next/dynamic";
import { SimulationPeriodSummary } from "./simulation-period-summary";
import styles from "./simulation.module.css";

function ChartPending() {
  const { t } = useI18n();
  return <ResearchPending message={t("시뮬레이션 결과를 불러오고 있어요…", "Loading simulation results…")} />;
}
const SimulationResultDetail = dynamic(() => import("./simulation-result-detail"), { loading: ChartPending });
const EconomicSimulationResult = dynamic(() => import("./economic-simulation-result").then(m => m.EconomicSimulationResult), { loading: ChartPending });

export function BetaSimulation({ read: payload, chart, samples, economicEvidence, inspectPathAction }: SimulationChartTransfer & {
  economicEvidence?: ReactNode;
  inspectPathAction?: import("@/lib/simulation-path-detail").InspectSimulationPath;
}) {
  const read = useMemo(() => unpackSimulationChart(payload, chart, samples), [payload, chart, samples]);
  const { t } = useI18n();
  const [context, setContext] = useBetaContext(read.context);
  const tension = useV42();
  const freshness = useBetaReadFreshness();
  const router = useRouter();
  const crudAvailable = useBetaExistingCrudAvailable();
  const selected = betaSimulationModel(context.model);
  const economic = selected === "economic";
  const policy = selected === "policy";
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
        // A fast second selection still sees the previous committed URL. Keep
        // its draft only while the next model for that same scope is pending.
        const switching = read.context.scope === context.scope && read.context.model !== context.model &&
          d.key === simulationKey({...read.context,run:undefined});
        if ((!switching && d.key!==draftKey) || !RECORD_PERIODS.includes(d.recordPeriod) ||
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
  const observed = freshness?.observed;
  const epoch = freshness?.epoch;
  useLayoutEffect(() => { observed?.(read.readReceipt, read.readEpoch, read.displayBinding); }, [read.readReceipt, read.readEpoch, read.displayBinding, observed, epoch]);
  const example = context.mode !== "domain";
  const visible = example
    ? blankSimulation(context, "unsupported", t("미래 경로는 내 계좌의 보유 종목으로 계산해요.", "Future paths use holdings from your account."))
    : running || key !== simulationKey(read.context) || freshness?.store.blocked(read.readReceipt, read.readEpoch)
    ? blankSimulation(context, "loading", "연구 결과를 준비하고 있습니다.")
    : read;
  const shell = blankDomainView(visible.state === "ready" || visible.state === "partial" ? visible.state : visible.state === "unauthorized" ? "unauthorized" : "loading", visible.message);
  shell.domain!.scopes = visible.scopes;
  const fixed = selected && !economic ? simulationFixedValuation(visible) : null;
  const hasPaths = economic ? visible.economic?.result.status === "ready" : !!selected && visible.model?.execution.status === "ready";
  const hasResult = hasPaths || fixed?.kind === "fixed-only";
  const source=visible.economic?.source ?? visible.model?.execution.source;
  const count = source?.returnStepCount ?? visible.periods?.marketSteps ?? applied.marketSteps;
  const horizon = visible.economic?.result.assumptions?.horizon ?? visible.model?.execution.assumptions?.horizon ?? visible.periods?.horizon ?? applied.horizon;
  const caption = hasPaths ? t(`${horizon}단계 · 과거 ${count}구간`,`${horizon} steps · ${count} returns`)
    : visible.state==="loading" ? t("계산 중…","Loading…")
    : fixed?.kind==="fixed-only" ? t("고정 평가","Fixed valuation")
    : t(`요청 · ${horizon}단계 · 과거 ${count}구간`,`Requested · ${horizon} steps · ${count} returns`);
  const names = {bootstrap:t("과거 수익률","Historical returns"), economic:t("경제지표","Economic indicators"),
    adjusted:t("변동성 조정","Volatility adjusted"), policy:t("정책금리 연동","Policy rates")};
  const blocker = visible.economicBlocker;
  const unsupported = blocker === "usd_economic_policy_unvalidated"
    ? t("경제지표 경로는 원화 기준으로만 계산할 수 있습니다.", "Economic paths are calibrated for KRW only.")
    : blocker === "economic_market_period"
    ? t("경제모형은 과거 시장 수익률 90개를 사용합니다. 선택한 시장 기간은 변경하지 않았습니다.", "Economic paths require 90 returns. Your selected market period is unchanged.")
    : blocker === "native_cash_component_not_supported"
    ? t("현금 잔액을 포함한 경제모형은 지원하지 않습니다.", "The economic model does not support a cash balance.")
    : blocker === "native_valuation_incomplete"
    ? t("계좌의 원화 평가 근거가 부족해 경제지표 경로를 계산할 수 없습니다.", "The account lacks the complete KRW valuation required for economic paths.")
    : t("계좌의 보유 종목이나 비중이 경제모형의 입력과 일치하지 않습니다.", "Account holdings or weights do not match the economic model inputs.");
  const showRecovery = !hasResult && crudAvailable && !visible.scenarioError && !blocker && (!visible.economic || visible.economic.recoveryReasons.length > 0);

  // A model or scope change starts a preview, never another storage request.
  // Keep unsubmitted settings separate from the applied query in both history entries.
  function preview(next: BetaContext) {
    const target = { ...next, run: undefined };
    if (!dirty || target.mode !== "domain" || target.scope !== context.scope) return setContext(target);
    const draft = { ...edited, key: simulationKey(target) };
    const required=requiredMarketSteps(target.model);
    if (required) draft.marketSteps=String(required);
    else if (target.marketSteps && target.marketSteps !== context.marketSteps) draft.marketSteps = String(target.marketSteps);
    setContext(target, { simulationDraft: JSON.stringify(draft) });
  }

  const endInput = <CairnInput disabled={visible.state === "loading"} type="date" name="end" max={read.serviceDate??undefined}
    value={edited.end} onChange={event => setEdited({...edited, key, end:event.currentTarget.value})} />;

  return <BetaShell researchAction={example ? undefined : anchor => <ResearchTool anchor={anchor} kind="verify" key={JSON.stringify([read.displayBinding,context.scope,epoch])}
    read={visible} name={selected ? names[selected] : undefined} change={preview}/>} context={context} setContext={preview}
    readView={shell} workspace="simulation" originalPath="/simulation">
    <MobileResearchTabs context={context} screen="future" />
    <section className={styles.workspace} data-simulation-state={visible.state} data-simulation-model={selected} data-result-identity={visible.resultIdentity}>
    {example ? <p role="status">{visible.message} <a href="/beta/simulation?mode=domain&scope=all&currency=KRW">{t("내 공간에서 보기","Open my workspace")}</a></p> :
    <ResearchDock future positionKey={JSON.stringify([
      visible.displayBinding,context.scope,context.currency,selected,visible.periods,visible.personalHistory?.revision
    ])}>
      <ResearchDisclosure slot="main" title={t("모형 선택","Choose model")} buttonLabel={selected ? names[selected] : t("모형 선택","Choose model")} caption={caption}
        completed={visible.state === "loading" ? undefined : selected}>
        <ModelPicker currentSteps={applied.marketSteps} selected={selected} names={names} state={visible.state}
          apply={model=>{
            const required=requiredMarketSteps(model);
            preview({...context,model,...(required ? {marketSteps:String(required)} : {})});
          }}/>
      </ResearchDisclosure>
      <DraftPreservationNotice visible={notPreserved} />
      <ResearchDisclosure slot="settings" completed={hasResult ? read.readReceipt : visible.state === "loading" ? undefined : null}
        title={t("시뮬레이션 조건", "Simulation settings")} buttonLabel={t("조건","Settings")} cancel={()=>{if(dirty)setEdited(applied);}}>
      <CairnForm key={key} className={styles.conditions} aria-label={t("연구 조건", "Research settings")} aria-describedby="simulation-condition-help"
        onSubmit={event => {
          event.preventDefault();
          if (hasResult && !dirty && (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value")!=="rerun") {
            event.currentTarget.closest("dialog")?.dispatchEvent(new Event("researchdismiss"));
            return;
          }
          const data = new FormData(event.currentTarget);
          const next = { ...context, recordPeriod:String(data.get("recordPeriod")), marketSteps:String(data.get("marketSteps")), horizon: String(data.get("horizon")), end: String(data.get("end")) || undefined, run: "1" };
          startRun(() => { if (simulationKey(next) === key) router.refresh(); else setContext(next); });
        }}>
        <CairnField>{tension ? t("비교할 내 기록", "My records") : t("내 기록 · 비교용", "Personal records · reference")}
          <CairnSelect disabled={visible.state === "loading"} name="recordPeriod" value={recordPeriod} onChange={event => setEdited({...edited, key, recordPeriod:event.currentTarget.value})}>
            {RECORD_PERIODS.map(period => <option key={period} value={period}>{recordLabel(period)}</option>)}
          </CairnSelect>
        </CairnField>
        <CairnField>{tension ? t("과거 수익률 표본", "Return sample") : t("과거 시장 자료 · 모형 계산용", "Market data · model input")}
          <CairnSelect disabled={visible.state === "loading"} name="marketSteps" value={marketSteps} onChange={event => setEdited({...edited, key, marketSteps:event.currentTarget.value})}>
            {SIMULATION_MARKET_PERIOD_POLICY.allowedSteps.map(steps => <option key={steps} value={steps}
              disabled={(economic && steps !== ECONOMIC_MARKET_STEPS || policy && steps!==POLICY_MARKET_STEPS) && String(steps) !== marketSteps}>
              {t(`수익률 ${steps}개`, `${steps} returns`)}{steps===252 ? t(" · 약 1년"," · ~1 year") : steps===504 ? t(" · 약 2년"," · ~2 years") : ""}{economic && steps !== ECONOMIC_MARKET_STEPS && t(" · 과거 경로 전용", " · Historical only")}
            </option>)}
          </CairnSelect>
        </CairnField>
        <CairnField>{tension ? t("가상 구간", "Horizon") : t("미래 생성 기간", "Future horizon")}
          <CairnSelect disabled={visible.state === "loading"} name="horizon"
            value={String(horizonLabel)} onChange={event => setEdited({...edited, key, horizon:event.currentTarget.value})}>
            {SIMULATION_RESEARCH_HORIZON_POLICY.allowedHorizons.map(horizon =>
              <option key={horizon} value={horizon}>{t(`${horizon}단계`, `${horizon} steps`)}</option>)}
          </CairnSelect>
        </CairnField>
        <CairnField>{tension ? t("시장 기준일 · 선택", "End date (optional)") : t("시장 기준일 · 선택", "Market end date · optional")}
          {tension ? <span className="futureDateField">
            {endInput}
            <span aria-hidden="true">{edited.end || t("기준일 자동 선택", "Automatic")}</span>
          </span> : endInput}
        </CairnField>
        <p id="simulation-condition-help">
          {!edited.end && t("최근 공통 자료 사용 · ", "Latest common data · ")}
          {policy ? t("원화 기준 · 252구간 중 경제지표 변화 189개 이상 필요. 참고환율은 경제 상태에만 사용합니다.", "KRW · 189 complete transitions out of 252 required. Reference FX is for state changes only.")
            : economic ? t("90구간 중 금리·환율과 겹치는 구간 45개 이상 필요", "At least 45 of 90 returns must align with FX and yields")
            : marketSteps === "90" ? t("최대 3일 전 저장 환율 허용","Stored FX up to 3 days earlier allowed")
            : t("각 관측일의 환율 필요 · 실제 기간은 휴장일에 따라 달라요", "Same-day FX required · calendar span varies with market holidays")}
        </p>
        {dirty && <p role="status">{t("새 조건을 적용하려면 다시 실행해 주세요.", "Run to apply the new settings.")}</p>}
        <CairnButton variant="primary" type="submit" disabled={!selected || visible.state === "loading" || visible.state === "unauthorized" || (policy && (marketSteps!==String(POLICY_MARKET_STEPS) || context.currency!=="KRW")) || (economic && (context.currency !== "KRW" || marketSteps !== String(ECONOMIC_MARKET_STEPS)))}>{running ? t("계산 중…", "Running…") : hasResult && !dirty ? t("완료","Done") : t("시뮬레이션 실행", "Run simulation")}</CairnButton>
        {hasResult && !dirty && context.mode==="domain" && <InfoDisclosure summary={t("경로 상세 다시 불러오기","Restore unavailable path details")}>
          <CairnButton variant="bare" type="submit" disabled={running} value="rerun">{t("같은 조건으로 다시 실행","Run again with these settings")}</CairnButton>
        </InfoDisclosure>}
        {!hasResult && !["idle","loading"].includes(visible.state) && <p role="alert">{blocker ? unsupported : visible.message}</p>}
      </CairnForm>
      </ResearchDisclosure>
      {dirty && hasResult && <p role="status" className={styles.previous}>{t("이전 조건의 결과입니다.", "Previous result.")} {recordLabel(applied.recordPeriod)} · {t("시장", "Market")} {applied.marketSteps} · {t("미래", "Future")} {applied.horizon} · {applied.end || t("최근 공통일", "Latest common date")}</p>}
      {!economic && !hasResult && !visible.scenarioError?.startsWith("needs_") && visible.periods && <SimulationPeriodSummary read={visible} />}
      {visible.scenarioError ? <div role="status" className={styles.blocked}><p>{visible.message}</p>
        {visible.scenarioError==="needs_252" ? <CairnButton type="button" onClick={()=>preview({...context,marketSteps:String(POLICY_MARKET_STEPS)})}>{t("수익률 252개로 전환","Use 252 returns")}</CairnButton>
          : visible.scenarioError==="needs_krw" ? <CairnButton type="button" onClick={()=>preview({...context,currency:"KRW"})}>{t("KRW로 전환","Switch to KRW")}</CairnButton>
          : <CairnButton type="button" onClick={()=>preview({...context,model:"bootstrap"})}>{t("같은 기간 과거 수익률로 보기","Use historical paths for the same period")}</CairnButton>}
        </div> : blocker ? <div role="status" className={styles.blocked}>
        <p>{unsupported}</p>
        {blocker === "usd_economic_policy_unvalidated" && <CairnButton type="button" onClick={() => preview({ ...context, currency: "KRW" })}>{t("KRW로 전환", "Switch to KRW")}</CairnButton>}
        {blocker === "economic_market_period" && <CairnButton type="button" onClick={() => preview({ ...context, marketSteps: String(ECONOMIC_MARKET_STEPS) })}>{t("수익률 90개로 전환", "Use 90 returns")}</CairnButton>}
      </div> :
        economic && visible.economic ? <div className={styles.result}><EconomicSimulationResult read={visible} evidence={economicEvidence} dirty={dirty}
          inspectPathAction={visible === read ? inspectPathAction : undefined} /></div> :
        hasResult ? <div className={styles.result}><SimulationResultDetail read={visible} context={context} fixed={fixed} heading={false} dirty={dirty}
          inspectPathAction={visible === read ? inspectPathAction : undefined} /></div> :
        visible.state === "idle" ? <p role="status">{t("계산 조건을 열고 시뮬레이션을 실행해 주세요.", "Open settings to run the simulation.")}</p> :
        visible.state === "loading" ? <ResearchPending message={t("시뮬레이션 결과를 불러오고 있어요…","Loading simulation results…")} /> :
        <EmptyState title="연구를 완료할 수 없어요"
          description={visible.model?.historyRecovery?t("요청한 기준일에서 공통 자료가 부족합니다. 기준일은 바꾸지 않았습니다.","The requested end date has insufficient common data and was kept unchanged."):visible.message}
          action={visible.model?.historyRecovery?<a href={betaHref('/beta/simulation',{...context,end:visible.model.historyRecovery.verifiedEndServiceDate,run:'1'})}>검증된 {visible.model.historyRecovery.verifiedEndServiceDate} 기준으로 보기</a>:undefined} />}
      {showRecovery && !dirty && visible === read && ['partial','blocked','empty'].includes(visible.state) &&
        <ResearchAlternatives future context={context} epoch={freshness?.store.pendingEpoch()}/>}
      {showRecovery && visible === read && !['loading','unauthorized','invalid','idle'].includes(visible.state) && <HoldingAnalysisRecovery key={`${context.scope}:${read.readReceipt}:${read.readEpoch}`} scope={context.scope} />}
      {showRecovery && ['unavailable','partial','blocked'].includes(visible.state) && <RecoveryNotice beta source="current" scope={context.scope} reasons={visible.economic?.recoveryReasons ?? simulationRecoveryReasons(visible.model)} kind={!visible.model && !visible.economic ? 'retry' : undefined} />}
    </ResearchDock>}</section>
  </BetaShell>;
}

type Model = NonNullable<ReturnType<typeof betaSimulationModel>>;

function ModelPicker({selected, names, apply, state, currentSteps}: {
  currentSteps:string;
  selected: Model | null; names:Record<Model,string>; apply:(model:Model)=>void; state:SimulationRead["state"];
}) {
  const {t} = useI18n();
  const [draft, setDraft] = useState(selected);
  const disabled = state === "loading" || state === "unauthorized";
  const required = draft && requiredMarketSteps(draft);
  const notes = {
    bootstrap:t("같은 날의 종목 수익률을 함께 추출해요.","Samples all holdings on the same dates."),
    economic:t("미국 10년물·장단기 금리차와 환율 · 90구간","US yields, yield spread and FX · 90 returns"),
    adjusted:t("연구용 · 평균 로그수익률을 절반만 반영하고 최근 변동성에 맞춰요.","Experimental · shrinks the mean and scales volatility."),
    policy:t("연구용 · 한미 금리, 환율, 미국 물가·생산 · 252구간","Experimental · policy rates, FX, US inflation and output · 252 returns")
  };
  return <CairnForm className={styles.model} onSubmit={event=>{
    event.preventDefault();
    if (!draft || disabled) return;
    if (draft === selected) {
      event.currentTarget.closest("dialog")?.dispatchEvent(new Event("researchdismiss"));
      return;
    }
    // Keep the sheet's history entry until the new model's URL and read agree.
    // Dismissing on click would send Back while router.replace is still pending.
    apply(draft);
  }}>
    <ChoiceGroup appearance="segmented" label={t("계산 모형","Simulation model")} data-simulation-model-selector>
      {(["bootstrap","economic","adjusted","policy"] as const).map(model=>
        <CairnButton variant="bare" type="button" key={model} aria-pressed={draft===model} disabled={disabled}
          onClick={()=>setDraft(model)}><b>{names[model]}</b><small>{notes[model]}</small></CairnButton>)}
    </ChoiceGroup>
    {!!required && draft!==selected && String(required)!==currentSteps &&
      <p role="status">{t("과거 시장 구간","Market observations")} {currentSteps} → {required}</p>}
    <CairnButton type="submit" variant="primary" disabled={!draft || disabled}>
      {state === "loading" ? t("적용 중…","Applying…") : t("적용하기","Apply")}
    </CairnButton>
  </CairnForm>;
}
