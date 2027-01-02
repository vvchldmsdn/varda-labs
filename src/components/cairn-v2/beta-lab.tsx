'use client';
import { ResearchTool } from "./v54/research-tool";
import {useV42} from "./v42/mobile";
import { DraftPreservationNotice } from '@/components/recovery/draft-preservation-notice';
import { useNavigationDraft } from '@/components/recovery/use-navigation-draft';
import { readLabPeriodDraft, type LabPeriodDraft } from '@/lib/lab-period-draft';
import { HoldingAnalysisRecovery } from '@/components/holding-analysis-recovery';
import { RecoveryNotice } from '@/components/recovery/recovery-notice';
import { useI18n } from '@/components/i18n/locale-provider';
import { Button as CairnButton, Field as CairnField, Form as CairnForm, Input as CairnInput, Status as CairnStatus } from "@/components/cairn-ui";
import { isRiskDate, shiftRiskDate } from "@/lib/portfolio-risk-calendar";
import type { PersonalHistory } from "@/lib/investment-lab-personal-history";

import {BetaNavigationLink as Link} from './beta-navigation-link';
import {useResearchNavigation} from './use-research-navigation';
import { LabObservations } from "./lab-observations";
import { ActionGroup, ActionContent, FactList, InfoDisclosure } from '@/components/cairn-ui';
import { betaReadHref } from '@/lib/cairn-v2/navigation';
import {useCallback,useLayoutEffect,useMemo,useRef,useState,useTransition,type ReactNode} from 'react';
import {useRouter,useSearchParams} from 'next/navigation';
import {BetaShell} from './beta-shell';
import {MobileResearchTabs} from './mobile-research-tabs';
import {LabComparisonDetails} from "./lab-comparison-details";
import {ResearchDisclosure,ResearchDock,ResearchPending,ResearchAlternatives} from './research-disclosure';
import {useBetaReadFreshness,useBetaExistingCrudAvailable} from './beta-provider';
import {useVisitSlot} from './visit-context';
import {LabComparisonResult} from './lab-comparison-result';
import {ObservedHistoryChart} from './reused/lab-observed-chart';
import {blankDomainView} from '@/lib/cairn-v2/read-contract';
import {blankLab,labContext,labHref,labKey,labParams,labVisible,type LabParams,type LabRead,type LabModel} from '@/lib/cairn-v2/lab-contract';
import {labPeriodDates,labPeriodScale,labPeriodReason,labBlockerLabel,labFundingLabel} from './lab-presentation';
import { LabPeriodBar } from "./lab-period-bar";
import { ownsTransientEntry } from "./use-transient-back";
import styles from './lab.module.css';

function useObservedDates(model: LabModel | null, ready: boolean) {
 return useMemo(()=>labPeriodDates(model,ready),[model,ready]);
}

function ComparisonBody({inline, children}:{inline:boolean; children:React.ReactNode}) {
 const {t} = useI18n();
 return inline ? <section className="pastInline" aria-label={t("비교 상세","Comparison details")}>{children}</section> : <>{children}</>;
}

export function BetaLab({read}:{read:LabRead}){
 const tension = useV42();
 const crudAvailable=useBetaExistingCrudAvailable();
 const {t}=useI18n();
 const dateSlot=useVisitSlot<string>("comparison-date",{coordinates:true});
 const [selection,setSelection]=useState<{receipt:string;key:string;date:string}|null>(null);
 const router=useRouter(),search=useSearchParams(),freshness=useBetaReadFreshness(),p=labParams(new URLSearchParams(search.toString())),context=labContext(p),key=labKey(p);
 const [pending,startTransition]=useTransition();
 const researchNav=useResearchNavigation(context);
 const initial:LabPeriodDraft={version:1,scope:context.scope,currency:context.currency,baseStart:typeof p.start==='string'?p.start:'',baseEnd:typeof p.end==='string'?p.end:'',start:typeof p.start==='string'?p.start:'',end:typeof p.end==='string'?p.end:''};
 const [values,setDraft,draftNotPreserved]=useNavigationDraft({initial,path:'/beta/investment-lab',scope:context.scope,read:query=>readLabPeriodDraft(query.getAll('_labDraft'),initial),write:value=>({_labDraft:JSON.stringify(value)})});
 const observed=freshness?.observed,epoch=freshness?.epoch;
 useLayoutEffect(()=>{observed?.(read.readReceipt,read.readEpoch,read.displayBinding)},[observed,epoch,read.readReceipt,read.readEpoch,read.displayBinding]);
 const dirty=values.start!==(typeof p.start==='string'?p.start:'')||values.end!==(typeof p.end==='string'?p.end:'');
 const receipt=JSON.stringify([read.readReceipt,read.displayBinding,context.scope]);
 const [denied, setDenied]=useState<string|null>(null);
 const onBlocked=useCallback(()=>setDenied(receipt),[receipt]);
 const visible=denied===receipt ? blankLab(p,'unauthorized',t("로그인이나 계좌가 바뀌었어요. 다시 조회해 주세요.","Sign-in or scope changed. Reload your account.")) : labVisible(read,key,pending,!!freshness?.store.blocked(read.readReceipt,read.readEpoch))?read:blankLab(p,'loading','현재 사용자·범위·기간을 확인하는 중');
 const model=visible.model,c=model?.comparison,ready=!!model&&['full','current_writer','selected'].includes(model.period.status)&&c?.status==='ready';
 const [lastScale, setLastScale] = useState<{identity:string; dates:readonly string[]} | null>(null);
 const identity=JSON.stringify([read.displayBinding,context.scope,context.currency,read.readEpoch,epoch]);
 const observedDates=useObservedDates(model,ready);
 const explicit=!!initial.start && !!initial.end;
 const dates=labPeriodScale(observedDates,ready && explicit && read.displayBinding && lastScale?.identity===identity ? lastScale.dates : undefined);
 const inlinePeriod=dates.length>=2 && (ready || !!model?.observedHistory.segments.length);
 const nav=(next:LabParams)=>startTransition(()=>{
  setLastScale(ready && next.start && next.end && read.displayBinding ? {identity,dates} : null);
  if (labKey(next)===key && !search.has('_labDraft')) router.refresh();
  else {
   const href=labHref(context,next,freshness?.store.pendingEpoch());
   if (ownsTransientEntry()) router.replace(href,{scroll:false});
   else router.push(href,{scroll:false});
  }
 });
 const applyDates=()=>nav({...p,start:values.start||undefined,end:values.end||undefined,run:'1'});
 const resetDates=()=>nav({...p,start:undefined,end:undefined,run:undefined});
 const shell=blankDomainView(visible.state==='unauthorized'?'unauthorized':visible.state==='loading'?'loading':'ready',visible.message);shell.domain!.scopes=visible.scopes;
 const latest = ready ? c?.rows.at(-1) : undefined;
 const first = ready ? c?.rows[0] : undefined;
 const periodLabel = first && latest ? first.serviceDate.replaceAll("-", ".") + " — " +
   latest.serviceDate.slice(first.serviceDate.slice(0,4)===latest.serviceDate.slice(0,4) ? 5 : 0).replaceAll("-", ".") : undefined;
 const viewKey=JSON.stringify([read.displayBinding,context.scope,context.currency,initial.baseStart,initial.baseEnd]);
 const periodBar=inlinePeriod && <LabPeriodBar key={viewKey} dates={dates} observedDates={observedDates}
   initial={initial} draft={tension ? initial : values} dirty={!tension && dirty} ready={ready} pending={pending}
   immediate={tension}
   setDraft={tension ? next=>{
     if(next.start && next.end) nav({...p,start:next.start,end:next.end,run:"1"});
     else resetDates();
   } : setDraft} apply={applyDates} reset={resetDates} />;
 const initialDate=useMemo(()=>dateSlot?.read(),[dateSlot]);
 const savedDate=selection?.receipt===receipt && selection.key===key ? selection.date : initialDate;
 const restored=useMemo(()=>savedDate ? c?.rows.findIndex(row=>row.serviceDate===savedDate) ?? -1 : -1,[savedDate,c]);
 const index = ready && c ? (restored>=0 ? restored : c.rows.length-1) : -1;
 const current = c?.rows[index];
 const chooseDay=(at:number)=>{
   if(at===index || !c?.rows[at])return;
   const date=c.rows[at].serviceDate;
   dateSlot?.save(date);
   setSelection({receipt,key,date});
 };
 const estimated = !!current && model?.personalHistory?.points.some(point =>
   point.date === current.serviceDate && point.components.some(component => component.estimated));
 const percent = (ratio: number | null | undefined) => ratio == null ? "—" :
   ratio.toLocaleString("ko-KR", { style: "percent", maximumFractionDigits: 2 });
 const money=(krw:number,signed=false)=>krw.toLocaleString("ko-KR",{maximumFractionDigits:0,signDisplay:signed?"exceptZero":"auto"})+t("원"," KRW");
 const compactMoney=(krw:number,signed=false)=>Math.abs(krw)<10000 ? money(krw,signed) :
   (krw/10000).toLocaleString("ko-KR",{maximumFractionDigits:1,signDisplay:signed?"exceptZero":"auto"})+t("만원"," × 10,000 KRW");
 const scopeLabel=visible.scopes.find(s=>s.key===context.scope)?.label??'현재 조회 범위';
 return <BetaShell researchAction={anchor => denied!==receipt && <ResearchTool anchor={anchor} onBlocked={onBlocked} key={JSON.stringify([read.displayBinding,context.scope])} receipt={receipt} kind="experiment" scope={context.scope} displayBinding={context.mode==="domain" && visible.state!=="unauthorized" ? visible.displayBinding : undefined}/>} workspace="lab" context={context} setContext={next=>startTransition(()=>router.push(labHref(next,{...p,run:undefined},freshness?.store.pendingEpoch()),{scroll:false}))} readView={shell} originalPath="/investment-lab">
 <MobileResearchTabs context={context} screen="past"/>
 {denied===receipt && <CairnButton type="button" variant="secondary" onClick={()=>router.refresh()}>{t("다시 조회","Reload")}</CairnButton>}
 <section className={styles.workspace} id="lab-comparison" data-lab-state={dirty?'dirty':visible.state} data-inline-period={inlinePeriod || undefined}
   data-matching-period={inlinePeriod && ready && !dirty && first && latest &&
     (values.start || observedDates[0]) === first.serviceDate && (values.end || observedDates.at(-1)) === latest.serviceDate || undefined}><ResearchDock replayDisabled={dirty || !ready}>
  {!ready && <header className={styles.heading}><h2>{t("KODEX 200을 샀다면?","What if I bought KODEX 200?")}</h2><p>{t("같은 기간 · 같은 매매 금액 · KRW","Same period and trade amounts · KRW")}</p></header>}
  <DraftPreservationNotice visible={draftNotPreserved} />
  <ResearchDisclosure slot="main" completed={ready ? read.readReceipt : visible.state === "loading" ? undefined : null}
    title={t("비교 기간 변경","Edit comparison period")} buttonLabel={inlinePeriod ? t("날짜 직접 입력","Exact dates") : periodLabel ?? (initial.start && initial.end ? initial.start+" — "+initial.end : t("기간 선택","Choose dates"))}
    caption={inlinePeriod ? undefined : t("비교 기간","Comparison period")}>
  <CairnForm className={styles.conditions+(tension?" pastExact":"")} onSubmit={e=>{
    e.preventDefault();
    const reset = (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value")==="reset";
    if (ready && (reset ? !initial.start && !initial.end : !dirty)) {
      if (dirty) setDraft(initial);
      e.currentTarget.closest("dialog")?.dispatchEvent(new Event("researchdismiss"));
      return;
    }
    if (reset) resetDates(); else applyDates();
   }}>
   <div className={styles.preciseDates}>
     <CairnField>{tension ? t("시작일","Start date") : t("시작일 직접 입력","Exact start date")}<CairnInput aria-label={t("과거 비교 시작일","Comparison start date")} type="date" required={!!values.end} max={isRiskDate(values.end)?shiftRiskDate(values.end,-1):undefined} value={values.start} onChange={e=>setDraft({...values,start:e.target.value})}/></CairnField>
     <CairnField>{tension ? t("종료일","End date") : t("종료일 직접 입력","Exact end date")}<CairnInput aria-label={t("과거 비교 종료일","Comparison end date")} type="date" required={!!values.start} min={isRiskDate(values.start)?shiftRiskDate(values.start,1):undefined} value={values.end} onChange={e=>setDraft({...values,end:e.target.value})}/></CairnField>
   </div>
   <CairnButton variant="primary" className={styles.primary} type="submit" disabled={pending}>{pending?t("비교 확인 중…","Checking…"):tension ? t("기간 적용","Apply dates") : t("과거 비교 실행","Run comparison")}</CairnButton>
   <CairnButton variant="secondary" type="submit" formNoValidate value="reset" disabled={pending}>{tension ? t("전체 기간","All dates") : t("기본 기간 선택","Use default period")}</CairnButton>
  </CairnForm>
  {values.start && values.end && values.start>=values.end && <p role="alert">{t("종료일은 시작일보다 늦어야 해요.","End date must be after start date.")}</p>}
  {dirty && <>
    <p role="status">{tension ? t("기간 적용을 누르면 새 날짜로 비교해요.", "Select Apply dates to compare this period.") : t("새 기간을 적용하려면 과거 비교를 실행해 주세요.","Run the comparison to apply these dates.")}</p>
    <CairnButton type="button" variant="bare" data-close-research="" disabled={pending}
      onClick={()=>setDraft(initial)}>{t("기간 수정 취소","Discard date changes")}</CairnButton>
  </>}
  {!dirty && !ready && !['loading','idle'].includes(visible.state) && <p role="alert" data-comparison-status>{visible.message}</p>}
  <p className={styles.note}>{t("날짜를 비우면 저장 기록 전체와 비교 가능한 최근 구간을 각각 표시해요.","Leave both dates blank to see your full history and the latest comparable period.")}</p></ResearchDisclosure>
  {!dirty && !model && visible.personalHistory && <PersonalHistoryPanel history={visible.personalHistory}/>}
  {!ready && model?.personalHistory && <PersonalHistoryPanel history={model.personalHistory}/>}
  {!ready && model?.defaultContext && <LabDefaultNote context={model.defaultContext} period={model.period} />}
  {!dirty && !ready && !model?.defaultContext && c?.blockers.some(reason =>
    reason === 'flow_schedule_blocked' || reason === 'pending_flows_at_window_end') &&
    <LabScheduleNote explicit={!!p.start} />}
  {!(ready && inlinePeriod) && (dirty||visible.state!=="ready")&&(visible.state==="loading" ? <ResearchPending message={t("과거 비교를 불러오고 있어요…","Loading comparison…")} /> :
    <CairnStatus as="p" role="status" className={styles.status}>{dirty?(ready?t("이전 기간의 결과입니다. 새 기간으로 비교해 주세요.","Showing the previous period. Run the comparison to apply your dates."):t("새 기간으로 비교해 주세요.","Run the comparison for the new period.")):visible.message}</CairnStatus>)}

  {crudAvailable && !dirty && !ready && visible===read && !model?.observedHistory.segments.length &&
    ['partial','blocked','empty'].includes(visible.state) &&
    <ResearchAlternatives context={context} epoch={freshness?.store.pendingEpoch()}/>}
  {!!model?.tradeEvidence?.blocked.length && <LabTradeNotice evidence={model.tradeEvidence} onRun={({start,end})=>nav({...p,start,end,run:'1'})} />}
  {crudAvailable&&!dirty&&visible.state!=='loading'&&visible.state!=='idle'&&!ready&&!model?.tradeEvidence?.blocked.length&&<RecoveryNotice source="current" beta scope={context.scope} reasons={c?.blockers} kind={!model?'retry':undefined} draft={{start:values.start,end:values.end}} />}
  {crudAvailable && !dirty && !ready && visible === read && !['loading','unauthorized','invalid','idle'].includes(visible.state) && <HoldingAnalysisRecovery key={`${context.scope}:${read.readReceipt}:${read.readEpoch}`} scope={context.scope} />}
  {model&&<>
   {(model.scopeEvidence?.excluded?.status === "applied" || model.fount?.status === "applied") && <p className={styles.note}>{t("전략 비교에서 FOUNT 보유와 매매를 제외했어요.", "The comparison excludes FOUNT holdings and trades.")}</p>}
   {c?.returns?.blockers.some(reason => reason === "price_basis_mismatch") &&
     <p role="note" className={styles.caution}>{t("KODEX 200의 원종가와 조정종가가 달라요. 배당 등 조정 범위를 확인할 수 없어 평가액만 표시하고 수익률 비교는 보류했어요.",
       "Raw and adjusted KODEX 200 closes differ. The adjustment may include distributions, so only values are shown and return comparison is unavailable.")}</p>}
   {c?.returns?.blockers.some(reason => reason === "price_basis_unavailable") &&
     <p role="note" className={styles.caution}>{t("비교 기간의 종가 기준을 확인할 수 없어 수익률 비교를 보류했어요.", "Return comparison is unavailable because the closing price basis could not be verified.")}</p>}
   {ready&&c?.rows.length?<LabComparisonResult example={context.mode!=="domain"} key={key} rows={c.rows}
     estimated={estimated} selectedIndex={index} previous={dirty} onSelect={chooseDay} mobilePeriod={periodBar} />
     :model.observedHistory.segments.length>0?<div className={`${styles.chart} ${styles.observedChart}`} tabIndex={0} role="region" aria-label="분절된 저장 관측 이력"><ObservedHistoryChart segments={model.observedHistory.segments}/></div>:<p className={styles.empty}>전략 비교에 사용할 평가 기록이 부족해요.</p>}
   {(!tension || !ready || !c?.rows.length) && periodBar}

   <ResearchDisclosure enabled={ready && !tension} title={t("차이와 매매 일정","Difference and trades")} buttonLabel={t("포트 − KODEX 200","Portfolio − KODEX 200")} caption={current ? compactMoney(-current.differenceKrw,true) : undefined}>
   <ComparisonBody inline={tension}>
   {dirty && ready && <p role="status">이전 기간의 결과 · {periodLabel}</p>}
   {ready && c && current && <LabComparisonDetails key={key} estimated={estimated} current={current} comparison={c} periodLabel={periodLabel} />}
   {ready && model.defaultContext && <LabDefaultNote context={model.defaultContext} period={model.period} />}
   {!ready && !!c && c.coverage.pendingAtEndRows>0 && <p className={styles.caution}>{t(`기간 말 반영 대기 ${c.coverage.pendingAtEndRows}건`,`${c.coverage.pendingAtEndRows} pending at period end`)}</p>}
   {!!c && (!ready || !c.schedule?.length) && c.coverage.delayedExecutionRows>0 && <p className={styles.caution}>{t(`지연 실행 ${c.coverage.delayedExecutionRows}건`,`${c.coverage.delayedExecutionRows} delayed trades`)}</p>}
   {ready && model.personalHistory && <PersonalHistoryPanel history={model.personalHistory} comparison={c}/>}
   <InfoDisclosure className={styles.evidence} summary="비교 기간과 포함 범위">
    <FactList rows={[
      {label:"요청 기간",value:model.period.requestedStartServiceDate || model.period.requestedEndServiceDate ?
        [model.period.requestedStartServiceDate || "처음", model.period.requestedEndServiceDate || "최근"].join(" — ") : "자동 선택"},
      {label:model.tradeEvidence?.blocked.length ? "검토 기간" : "비교 기간",value:periodLabel ??
        [model.period.selectedStartServiceDate ?? "—",model.period.selectedEndServiceDate ?? "—"].join(" — ")},
      {label:"포함 범위",value:scopeLabel+" · "+model.scopeEvidence.includedAccountCodes.length+"계좌"},
      {label:"평가 관측",value:model.observedHistory.coverage.admittedDateCount+"일 · 제외 "+model.observedHistory.coverage.skippedDateCount+"일"},
      {label:"전략 비교",value:ready && c ? c.rows.length+"일" : "비교 보류"}
    ]}/>
    {ready && model.personalHistory?.points.some(point => point.date >= (model.period.selectedStartServiceDate ?? "") &&
      point.date <= (model.period.selectedEndServiceDate ?? "") && point.components.some(component => component.estimated)) &&
      <p className={styles.note}>{t("추정 평가가 포함됩니다. 같은 매매는 한 번만 반영합니다.", "Includes estimated values. Trades are counted once.")}</p>}
    <p className={styles.note}>{t("현금 제외 · 수수료, 세금과 주문 실행 가능성은 평가하지 않아요.", "Cash excluded. Fees, taxes and order feasibility are not assessed.")}</p>
   </InfoDisclosure>
   {(model.observedHistory.status!=='ready'||!ready)&&<div className={styles.caution} role="note"><strong>일부 기록은 비교할 수 없어요</strong><p>확인된 구간만 표시합니다.</p>{model.period.reason&&<p>{labPeriodReason(model.period.reason)}</p>}{!!c?.blockers.length&&<ul>{c.blockers.map(b=><li key={b}>{labBlockerLabel(b)}</li>)}</ul>}</div>}

   <LabDetails className={styles.evidence} summary={t("관측·가격·자금 근거","Observations, prices and funding")}>{() => <>
   {model.funding&&<dl className={styles.funding}><div><dt>실제 매매금액</dt><dd>{labFundingLabel(model.funding.actual.status)}</dd></div><div><dt>KODEX 200 매매금액</dt><dd>{labFundingLabel(model.funding.kodex200.status)}</dd></div></dl>}
   {!!model.tradeEvidence?.valued.historical_fx && <p className={styles.note}>{t(`거래 ${model.tradeEvidence.valued.historical_fx}건은 거래 당시 기준환율로 추정했어요.`, `${model.tradeEvidence.valued.historical_fx} trades use historical reference rates as estimates.`)}</p>}
   {!!model.tradeEvidence?.valued.reported_execution_krw && <p className={styles.note}>{t(`거래 ${model.tradeEvidence.valued.reported_execution_krw}건은 체결 내역과 적용환율을 기준으로 원화 대금을 계산했어요.`, `${model.tradeEvidence.valued.reported_execution_krw} trades use execution details and the applicable exchange rate.`)}</p>}
   <p className={styles.note}>{c?.scenario.priceBasis==='kis_raw_close'
     ? t("KODEX 200은 KIS 원종가를 사용해요. 양쪽 모두 배당금을 따로 더하지 않아요.", "KODEX 200 uses raw KIS closes. Neither side adds cash dividends.")
     : c?.scenario.priceBasis==='provider_adjusted_close'
       ? t("KODEX 200은 공급사 조정종가를 사용해요. 배당 반영 여부는 확인되지 않았어요.", "KODEX 200 uses provider-adjusted closes. Dividend treatment is unverified.")
       : t("종가 기준을 확인할 수 없어요.", "Closing price basis unavailable.")}</p>
    {ready && c?.returns?.blockers.some(reason => reason === 'cash_evidence_unavailable') &&
      <LabCashNote />}
    {!!model.tradeEvidence?.valued.recorded_krw && <p>원화 거래금액이 기록된 매매 {model.tradeEvidence.valued.recorded_krw}건</p>}
    {ready && c && current && <LabObservations key={tension ? key : key + current.serviceDate} rows={c.rows} selected={index} onSelect={tension ? chooseDay : undefined}/>}
    {ready && c?.returns?.status === "ready" && <FactList rows={[
      {label:"내 포트 추정 수익률",value:percent(c.returns.actualReturn)},
      {label:"KODEX 200 추정 수익률",value:percent(c.returns.scenarioReturn)}
    ]}/>}
    <LabDetails summary="기술 정보 · 원본 상태와 출처">{() =>
     <pre>{JSON.stringify({scopeEvidence:model.scopeEvidence,period:model.period,scenario:c?.scenario,coverage:c?.coverage,source:c?.sourceAuthority,blockers:c?.blockers,observed:model.observedHistory,funding:model.funding,fount:model.fount,returns:c?.returns},null,2)}</pre>}
    </LabDetails>
   </>}</LabDetails>
  <ActionGroup label="다른 관점으로 살펴보기"><Link prefetch={false} href={betaReadHref(researchNav.future,freshness?.store.pendingEpoch())} onClick={researchNav.rememberInputs}><ActionContent title="여러 시장 경로도 살펴볼까요?" description="현재 구성의 가상 시뮬레이션" /></Link></ActionGroup>
   </ComparisonBody>
   </ResearchDisclosure>
  </>}
 </ResearchDock></section></BetaShell>;
}

function LabTradeNotice({ evidence, onRun }: {
 evidence: NonNullable<LabModel['tradeEvidence']>;
 onRun: (period: {start:string;end:string}) => void;
}) {
 const {t}=useI18n();
 const {blocked,candidate}=evidence;
 const byDate = new Map<string, Set<string>>();
 for (const row of blocked) {
   const descriptions = byDate.get(row.date) ?? new Set<string>();
   descriptions.add([row.label,tradeReasonLabel(row.reason,t)].filter(Boolean).join(' · '));
   byDate.set(row.date,descriptions);
 }
 return <section className={styles.caution} aria-label={t('매매 기록과 비교 기간', 'Trade evidence and comparison dates')}>
   <strong>{blocked.every(row=>row.reason==='fx_missing')
     ? t('거래 당시 원화 금액을 확인할 수 없어요.', 'The KRW value at the time of the trade is unavailable.')
     : t('일부 매매 기록을 이 기간의 비교에 반영할 수 없어요.', 'Some trades cannot be included in this comparison.')}</strong>
   <details><summary>{t('확인이 필요한 날짜', 'Dates to check')} ({byDate.size})</summary>
     <ul>{[...byDate].map(([date,descriptions])=><li key={date}><time dateTime={date}>{date}</time> · {[...descriptions].join(' / ')}</li>)}</ul>
   </details>
   {candidate && <div>
     <p>{t('다음 관측 구간에는 위 기록이 없어요. 실행하면 나머지 비교 조건을 확인해요.', 'This observed period excludes those entries. Run it to check the other comparison requirements.')}</p>
     <CairnButton type="button" variant="secondary" onClick={()=>onRun(candidate)}>{candidate.start} ~ {candidate.end} {t('비교 실행', '· Run comparison')}</CairnButton>
   </div>}
 </section>;
}

function LabCashNote() {
 const {t}=useI18n();
 return <p>{t('일부 마감의 보유 종목 평가 근거가 부족해 수익률을 계산할 수 없어요.',
    'Some closing holdings could not be verified. Returns are unavailable.')}</p>;
}

function LabScheduleNote({explicit}: {explicit: boolean}) {
 const {t}=useI18n();
 return <p className={styles.note}>
   {t('비교 종가와 매매 일정을 맞출 수 없어요.', 'Trade dates could not be matched to comparison closes.')}
   {' '}{explicit ? t('기본 기간을 선택한 뒤 다시 실행해 보세요.', 'Try running again with the default period.')
     : t('다른 기간을 지정하거나 종가 갱신 후 다시 실행해 보세요.', 'Try different dates or run again after closing prices update.')}
 </p>;
}

function LabDefaultNote({ context, period }: { context: NonNullable<LabModel['defaultContext']>; period: LabModel['period'] }) {
 const {t}=useI18n();
 if (context.reasons.some(reason => reason === 'snapshot_gap' || reason === 'close_pending')) {
   return <p className={styles.note}>
     {context.reasons.map(reason => reason === 'snapshot_gap'
       ? t('계좌별 평가 기록이 빠진 날이 있어요.', 'Some account valuations are missing.')
       : reason === 'close_pending'
         ? t('최근 매매를 반영할 비교 종가를 기다리고 있어요.', 'A comparison close for recent trades is pending.')
         : tradeReasonLabel(reason,t)).join(' ')}
     {' '}{t('기본 비교 기간', 'Default comparison period')} {period.selectedStartServiceDate} ~ {period.selectedEndServiceDate}
   </p>;
 }
 return <p className={styles.note}>
   {t('기본 구간', 'Default window')} {context.originalStart} ~ {context.originalEnd}
   {' · '}{context.lastBlockedDate} {context.reasons.map(reason=>reason === 'snapshot_gap'||reason === 'close_pending' ? '' : tradeReasonLabel(reason,t)).join(' / ')}.
   {' '}{t('비교에 사용한 관측 구간', 'Observed window used for comparison')} {period.selectedStartServiceDate} ~ {period.selectedEndServiceDate}.
 </p>;
}

function tradeReasonLabel(reason: NonNullable<LabModel['tradeEvidence']>['blocked'][number]['reason'], t: (ko:string,en:string)=>string) {
 const labels = {
   fx_missing: t('거래 당시 원화 금액·환율 근거 없음', 'No recorded KRW amount or exchange rate at the time of the trade'),
   opening_boundary: t('거래와 시작 보유 관측의 선후 관계 미확인', 'The order of the trade and opening observation is unconfirmed'),
   unsupported: t('거래 내용을 비교에 반영할 근거 부족', 'Insufficient evidence to include this entry in the comparison'),
 };
 return labels[reason];
}

// Keep an opened table mounted so closing and reopening retains row disclosure
// and scroll state. Always render from the current read, never a saved element.
function LabDetails({className,summary,children,expanded=false}:{
 expanded?:boolean;
 className?:string;summary:ReactNode;children:()=>ReactNode;
}) {
 const details=useRef<HTMLDetailsElement>(null);
 const [visited,setVisited]=useState(expanded);
 useLayoutEffect(()=>{
   // The native summary can be opened before hydration.
   if(details.current?.open) setVisited(true);
 },[]);
 return <InfoDisclosure ref={details} open={expanded} className={className} summary={summary}
   onToggle={event=>setVisited(event.currentTarget.open)}>
   {visited && children()}
 </InfoDisclosure>;
}

type HistoryProps = { history: PersonalHistory; comparison?: LabModel["comparison"] };

function historyPeriods(points: PersonalHistory["points"], comparison?: LabModel["comparison"]) {
 const dates = points.map(point => point.date);
 const compared = comparison?.rows.map(row => row.serviceDate) ?? [];
 const groups: {labels:string[]; days:string[]; value:string}[] = [];
 function add(label:string, days:string[], missing = "근거 없음") {
   // Matching endpoints alone can hide a gap in one series.
   const match = days.length && groups.find(group =>
     group.days.length === days.length && days.every((date,i) => date === group.days[i]));
   if (match) {
     match.labels.push(label);
     return;
   }
   const range = days.length > 1 ? days[0]+" ~ "+days.at(-1) : days[0];
   groups.push({labels:[label], days, value:days.length ? range.replaceAll("-", ".")+" · "+days.length+"일" : missing});
 }
 add("계좌별 평가액", dates);
 add("저장 누적 수익률", points.filter(p=>p.components.some(c=>c.returnPct!==null)).map(p=>p.date));
 add("저장 일간 수익률", points.filter(p=>p.components.some(c=>c.dailyReturnPct!==null)).map(p=>p.date));
 add("수익률 재계산", comparison?.returns?.status==="ready" ? compared : [], "거래·평가 근거 확인 필요");
 add("전략 비교", compared, "비교 근거 부족");
 return groups.map(group=>({label:group.labels.join(" · "), value:group.value}));
}

function HistoryRecords({history}:{history:PersonalHistory}) {
 const mobile = useV42();
 const money = (value:number|null) => value===null ? "미확인" : value.toLocaleString("ko-KR",{maximumFractionDigits:0})+"원";
 const rows = history.points.toReversed().map(point => {
   const accounts = point.components.map(c=><InfoDisclosure key={c.account} summary={
     <span className={styles.accountValue}>
       <span>{c.account}{c.estimated && " · 추정"}</span>
       <span>{money(c.valueKrw)}</span>
       <span>{c.returnPct!==null ? "누적 "+c.returnPct.toFixed(2)+"%" : c.dailyReturnPct!==null ? "일간 "+c.dailyReturnPct.toFixed(2)+"%" : "수익률 미확인"}</span>
     </span>}>
     <p>{c.source} · {c.ruleVersion}</p>
     {c.dailyReturnPct!==null && <p>{c.segment && "성과 시작일 "+c.segment+" · "}{c.basis==="portfolio_including_cash" ? "현금 포함" : "현금 제외"} 일간 {c.dailyReturnPct.toFixed(2)}%</p>}
     {c.exclusions.length>0 && <p>제외 {c.exclusions.join(", ")}</p>}
   </InfoDisclosure>);
   return mobile ? <li key={point.date}>
     <div className={styles.dayTotal}>
       <time dateTime={point.date}>{point.date.replaceAll("-", ".")}</time>
       <span>합계 {money(point.valueKrw)}</span>
     </div>
     {accounts}
   </li> : <tr key={point.date}><td>{point.date}</td><td>{money(point.valueKrw)}</td><td>{accounts}</td></tr>;
 });
 return <div className={styles.tableScroll} tabIndex={0} role="region" aria-label="저장된 계좌별 평가와 수익률">
   {mobile ? <ol className={styles.historyDays}>{rows}</ol> :
     <table><thead><tr><th>마감일</th><th>범위 합계</th><th>계좌별 평가액 · 저장 수익률</th></tr></thead>
       <tbody>{rows}</tbody></table>}
 </div>;
}

function PersonalHistoryPanel({history,comparison}:HistoryProps) {
 const points=history.points.filter(p=>p.components.length);
 return <LabDetails className={styles.period} summary={<>저장된 평가 기록 · {points.length}일</>}>{() => <>
   <p>현금 제외 · 원화 · 오전 7시 마감일 기준</p>
   <FactList className={styles.coverage} rows={historyPeriods(points,comparison)}/>
   {history.excludedDays>0 && <p>전체 합계 보류 {history.excludedDays}일 · {history.reasons.join(" / ")}</p>}
   <p>저장 수익률은 계좌별 검토 구간 기준입니다. 구간 사이의 공백은 연결하지 않습니다.</p>
   {history.points.length>0 && <HistoryRecords history={history}/>}
 </>}</LabDetails>;
}
