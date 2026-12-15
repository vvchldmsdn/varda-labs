'use client';
import { DraftPreservationNotice } from '@/components/recovery/draft-preservation-notice';
import { useNavigationDraft } from '@/components/recovery/use-navigation-draft';
import { readLabPeriodDraft, type LabPeriodDraft } from '@/lib/lab-period-draft';
import { HoldingAnalysisRecovery } from '@/components/holding-analysis-recovery';
import { RecoveryNotice } from '@/components/recovery/recovery-notice';
import { useI18n } from '@/components/i18n/locale-provider';
import { Button as CairnButton, Field as CairnField, Form as CairnForm, Input as CairnInput, Status as CairnStatus } from "@/components/cairn-ui";

import {BetaNavigationLink as Link} from './beta-navigation-link';
import {useResearchNavigation} from './use-research-navigation';
import { ActionGroup, ActionContent } from '@/components/cairn-ui';
import { betaReadHref } from '@/lib/cairn-v2/navigation';
import {useLayoutEffect,useRef,useState,useTransition,type ReactNode} from 'react';
import {useRouter,useSearchParams} from 'next/navigation';
import {BetaShell} from './beta-shell';
import {MobileResearchTabs} from './mobile-research-tabs';
import {useV38Mobile} from "./use-v38-mobile";
import {ResearchDisclosure,ResearchDock,ResearchPending,ResearchAlternatives} from './research-disclosure';
import {useBetaReadFreshness,useBetaExistingCrudAvailable,useBetaPreferences} from './beta-provider';
import {LabComparisonResult} from './lab-comparison-result';
import {ObservedHistoryChart} from './reused/lab-observed-chart';
import {blankDomainView} from '@/lib/cairn-v2/read-contract';
import {blankLab,labContext,labHref,labKey,labNumber,labParams,labVisible,type LabParams,type LabRead,type LabModel} from '@/lib/cairn-v2/lab-contract';
import {labPeriodReason,labBlockerLabel,labFundingLabel} from './lab-presentation';
import { ownsTransientEntry } from "./use-transient-back";
import styles from './lab.module.css';
import research from './mobile-research.module.css';
export function BetaLab({read}:{read:LabRead}){
 const crudAvailable=useBetaExistingCrudAvailable();
 const {t}=useI18n();
 const [showAllTrades,setShowAllTrades]=useState<string|null>(null);
 const mobile=useV38Mobile();
 const {positions}=useBetaPreferences();
 const [selection,setSelection]=useState<{rows:LabModel["comparison"]["rows"];at:number}|null>(null);
 const router=useRouter(),search=useSearchParams(),freshness=useBetaReadFreshness(),p=labParams(new URLSearchParams(search.toString())),context=labContext(p),key=labKey(p);
 const [pending,startTransition]=useTransition();
 const researchNav=useResearchNavigation(context);
 const initial:LabPeriodDraft={version:1,scope:context.scope,currency:context.currency,baseStart:typeof p.start==='string'?p.start:'',baseEnd:typeof p.end==='string'?p.end:'',start:typeof p.start==='string'?p.start:'',end:typeof p.end==='string'?p.end:''};
 const [values,setDraft,draftNotPreserved]=useNavigationDraft({initial,path:'/beta/investment-lab',scope:context.scope,read:query=>readLabPeriodDraft(query.getAll('_labDraft'),initial),write:value=>({_labDraft:JSON.stringify(value)})});
 const observed=freshness?.observed,epoch=freshness?.epoch;
 useLayoutEffect(()=>{observed?.(read.readReceipt,read.readEpoch,read.displayBinding)},[observed,epoch,read.readReceipt,read.readEpoch,read.displayBinding]);
 const dirty=values.start!==(typeof p.start==='string'?p.start:'')||values.end!==(typeof p.end==='string'?p.end:'');
 const visible=labVisible(read,key,pending,!!freshness?.store.blocked(read.readReceipt,read.readEpoch))?read:blankLab(p,'loading','현재 사용자·범위·기간을 확인하는 중');
 const model=visible.model,c=model?.comparison,ready=!!model&&['full','current_writer','selected'].includes(model.period.status)&&c?.status==='ready';
 const nav=(next:LabParams)=>startTransition(()=>{
  if (labKey(next)===key && !search.has('_labDraft')) router.refresh();
  else {
   const href=labHref(context,next,freshness?.store.pendingEpoch());
   if (ownsTransientEntry()) router.replace(href,{scroll:false});
   else router.push(href,{scroll:false});
  }
 });
 const shell=blankDomainView(visible.state==='unauthorized'?'unauthorized':visible.state==='loading'?'loading':'ready',visible.message);shell.domain!.scopes=visible.scopes;
 const latest = ready ? c?.rows.at(-1) : undefined;
 const first = ready ? c?.rows[0] : undefined;
 const periodLabel = first && latest ? first.serviceDate.replaceAll("-", ".") + " — " +
   latest.serviceDate.slice(first.serviceDate.slice(0,4)===latest.serviceDate.slice(0,4) ? 5 : 0).replaceAll("-", ".") : undefined;
 const viewKey=JSON.stringify([read.displayBinding,context.scope,context.currency,initial.baseStart,initial.baseEnd]);
 const savedDate=positions?.past?.key===viewKey ? positions.past.date : null;
 const restored=savedDate ? c?.rows.findIndex(row=>row.serviceDate===savedDate) ?? -1 : -1;
 const index = ready && c ? (selection && selection.rows===c.rows ? Math.min(selection.at,c.rows.length-1) : restored>=0 ? restored : c.rows.length-1) : -1;
 const current = c?.rows[index];
 const money=(krw:number,signed=false)=>krw.toLocaleString("ko-KR",{maximumFractionDigits:6,signDisplay:signed?"exceptZero":"auto"})+t("원"," KRW");
 const compactMoney=(krw:number,signed=false)=>Math.abs(krw)<10000 ? money(krw,signed) :
   (krw/10000).toLocaleString("ko-KR",{maximumFractionDigits:1,signDisplay:signed?"exceptZero":"auto"})+t("만원"," × 10,000 KRW");
 const scopeLabel=visible.scopes.find(s=>s.key===context.scope)?.label??'현재 조회 범위';
 return <BetaShell workspace="lab" context={context} setContext={next=>startTransition(()=>router.push(labHref(next,{...p,run:undefined},freshness?.store.pendingEpoch()),{scroll:false}))} readView={shell} originalPath="/investment-lab">
 <MobileResearchTabs context={context} screen="past"/>
 <section className={styles.workspace} id="lab-comparison" data-lab-state={dirty?'dirty':visible.state}><ResearchDock replayDisabled={dirty || !ready}>
  {!ready && <header className={styles.heading}><h2>{t("KODEX 200을 샀다면?","What if I bought KODEX 200?")}</h2><p>{t("같은 기간 · 같은 매매 금액 · KRW","Same period and trade amounts · KRW")}</p></header>}
  <DraftPreservationNotice visible={draftNotPreserved} />
  <ResearchDisclosure slot="main" completed={ready ? read.readReceipt : visible.state === "loading" ? undefined : null}
    title={t("비교 기간 변경","Edit comparison period")} buttonLabel={periodLabel ?? (initial.start && initial.end ? initial.start+" — "+initial.end : t("기간 선택","Choose dates"))}
    caption={t("비교 기간","Comparison period")}>
  <CairnForm className={styles.conditions} onSubmit={e=>{
    e.preventDefault();
    const reset = (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value")==="reset";
    if (ready && (reset ? !initial.start && !initial.end : !dirty)) {
      if (dirty) setDraft(initial);
      e.currentTarget.closest("dialog")?.dispatchEvent(new Event("researchdismiss"));
      return;
    }
    nav(reset ? {...p,start:undefined,end:undefined,run:undefined} :
      {...p,start:values.start||undefined,end:values.end||undefined,run:'1'});
   }}>
   <CairnField>{t("시작일","Start date")}<CairnInput aria-label={t("과거 비교 시작일","Comparison start date")} type="date" required={!!values.end} max={values.end || undefined} value={values.start} onChange={e=>setDraft({...values,start:e.target.value})}/></CairnField>
   <CairnField>{t("종료일","End date")}<CairnInput aria-label={t("과거 비교 종료일","Comparison end date")} type="date" required={!!values.start} min={values.start || undefined} value={values.end} onChange={e=>setDraft({...values,end:e.target.value})}/></CairnField>
   <CairnButton variant="primary" className={styles.primary} type="submit" disabled={pending}>{pending?t("비교 확인 중…","Checking…"):t("과거 비교 실행","Run comparison")}</CairnButton>
   <CairnButton variant="secondary" type="submit" formNoValidate value="reset" disabled={pending}>{t("기본 기간 선택","Use default period")}</CairnButton>
  </CairnForm>
  {values.start && values.end && values.start>values.end && <p role="alert">{t("종료일이 시작일보다 빨라요.","End date precedes start date.")}</p>}
  {dirty && <>
    <p role="status">{t("새 기간을 적용하려면 과거 비교를 실행해 주세요.","Run the comparison to apply these dates.")}</p>
    <CairnButton type="button" variant="bare" data-close-research="" disabled={pending}
      onClick={()=>setDraft(initial)}>{t("기간 수정 취소","Discard date changes")}</CairnButton>
  </>}
  {!dirty && !ready && !['loading','idle'].includes(visible.state) && <p role="alert" data-comparison-status>{visible.message}</p>}
  <p className={styles.note}>{t("날짜를 비우면 저장 기록 전체와 비교 가능한 최근 구간을 각각 표시해요.","Leave both dates blank to see your full history and the latest comparable period.")}</p></ResearchDisclosure>
  {!dirty && !model && visible.personalHistory && <PersonalHistoryPanel history={visible.personalHistory}/>}
  {!ready && model?.personalHistory && <PersonalHistoryPanel history={model.personalHistory} comparison={ready ? periodLabel : undefined}
    returns={ready && c?.returns?.status==="ready" ? periodLabel : undefined}/>}
  {!ready && model?.defaultContext && <LabDefaultNote context={model.defaultContext} period={model.period} />}
  {!dirty && !ready && !model?.defaultContext && c?.blockers.some(reason =>
    reason === 'flow_schedule_blocked' || reason === 'pending_flows_at_window_end') &&
    <LabScheduleNote explicit={!!p.start} />}
  {(dirty||visible.state!=="ready")&&(visible.state==="loading" ? <ResearchPending message={t("과거 비교를 불러오고 있어요…","Loading comparison…")} /> :
    <CairnStatus as="p" role="status" className={styles.status}>{dirty?(ready?t("이전 기간의 결과입니다. 새 기간으로 비교해 주세요.","Showing the previous period. Run the comparison to apply your dates."):t("새 기간으로 비교해 주세요.","Run the comparison for the new period.")):visible.message}</CairnStatus>)}

  {crudAvailable && !dirty && !ready && visible===read && !model?.observedHistory.segments.length &&
    ['partial','blocked','empty'].includes(visible.state) &&
    <ResearchAlternatives context={context} epoch={freshness?.store.pendingEpoch()}/>}
  {!!model?.tradeEvidence?.blocked.length && <LabTradeNotice evidence={model.tradeEvidence} onRun={({start,end})=>nav({...p,start,end,run:'1'})} />}
  {crudAvailable&&!dirty&&visible.state!=='loading'&&visible.state!=='idle'&&!ready&&!model?.tradeEvidence?.blocked.length&&<RecoveryNotice source="current" beta scope={context.scope} reasons={c?.blockers} kind={!model?'retry':undefined} draft={{start:values.start,end:values.end}} />}
  {crudAvailable && !dirty && !ready && visible === read && !['loading','unauthorized','invalid','idle'].includes(visible.state) && <HoldingAnalysisRecovery key={`${context.scope}:${read.readReceipt}:${read.readEpoch}`} scope={context.scope} />}
  {model&&<>
   {ready&&c?.rows.length?<LabComparisonResult key={key} rows={c.rows} selectedIndex={index} onSelect={at=>{if(at!==index && c.rows[at]){positions?.savePast({key:viewKey,date:c.rows[at].serviceDate});setSelection({rows:c.rows,at});}}} />:model.observedHistory.segments.length>0?<div className={`${styles.chart} ${styles.observedChart}`} tabIndex={0} role="region" aria-label="분절된 저장 관측 이력"><ObservedHistoryChart segments={model.observedHistory.segments}/></div>:<p className={styles.empty}>전략 비교에 사용할 평가 기록이 부족해요.</p>}

   <ResearchDisclosure enabled={ready} title={t("차이와 매매 일정","Difference and trades")} buttonLabel={t("평가액 차이","Value difference")} caption={current ? compactMoney(-current.differenceKrw,true) : undefined}>
   {dirty && ready && <p role="status">이전 기간의 결과 · {periodLabel}</p>}
   {ready && model.personalHistory && <PersonalHistoryPanel history={model.personalHistory} comparison={periodLabel} returns={c?.returns?.status==="ready" ? periodLabel : undefined}/>}
   {ready && model.defaultContext && <LabDefaultNote context={model.defaultContext} period={model.period} />}
   {current && <div className={research.pastResult}>
     <small>{current.serviceDate} · {t("선택일 평가","Selected date")}</small>
     <dl className={research.resultStats}>
       <div><dt>{t("포트 경로","Portfolio")}</dt><dd>{money(current.actualMarketValueKrw)}</dd></div>
       <div><dt>{t("KODEX 200 가상 경로","KODEX 200 scenario")}</dt><dd>{money(current.scenarioMarketValueKrw)}</dd></div>
     </dl>
     <p><span>{t("포트 − KODEX 200","Portfolio − KODEX 200")}</span><strong>{money(-current.differenceKrw,true)}</strong></p>
     <small>{periodLabel} · {c?.rows.length}{t("개 관측 기록"," observations")}</small>
   </div>}
   {ready && c && <LabDetails expanded={!!mobile} className={styles.evidence} summary={t("KODEX 200 가상 매매 일정","KODEX 200 simulated trade schedule")}>{()=> <>
     <p>{t("시작 평가액에 포함된 거래는 다시 반영하지 않아요. 매매일과 가상 경로 반영일이 다를 수 있어요.","Trades in the opening valuation are counted once. Trade and scenario dates may differ.")}</p>
     {c.schedule ? c.schedule.length ? <div className={`${styles.tableScroll} ${styles.schedule}`} tabIndex={0} role="region" aria-label={t("가상 매매 일정","Simulated trade schedule")}>
       <table><thead><tr><th>{t("매매일","Trade date")}</th><th>{t("구분","Side")}</th><th>{t("거래금액","Amount")} KRW</th><th>{t("가격 관측일","Price date")}</th><th>{t("가상 반영일","Scenario date")}</th></tr></thead>
         <tbody>{(showAllTrades===key ? c.schedule : c.schedule.slice(0,3)).map((flow,i)=><tr key={i}><td>{flow.eventDate}</td><td>{flow.direction==="inflow" ? t("매수","Buy") : t("매도","Sell")}</td>
         <td>{flow.amountKrw.toLocaleString("ko-KR",{maximumFractionDigits:6})}</td><td data-label={t("가격 관측일","Price date")}>{flow.executionPriceDate}</td><td data-label={t("가상 반영일","Scenario date")}>{flow.executionServiceDate}</td></tr>)}</tbody>
       </table>
       {c.schedule.length>3 && <CairnButton variant="bare" type="button" aria-expanded={showAllTrades===key} onClick={()=>setShowAllTrades(showAllTrades===key ? null : key)}>
         {showAllTrades===key ? t("접기","Show less") : t("나머지 "+(c.schedule.length-3)+"건 보기","Show "+(c.schedule.length-3)+" more")}
       </CairnButton>}</div> : <p>{t("이 기간에 반영된 가상 매매가 없습니다.","No simulated trades were applied.")}</p>
       : <p>{t("개별 가상 매매 일정은 확인할 수 없습니다.","The itemized simulated schedule is unavailable.")}</p>}
     {c.coverage.pendingAtEndRows>0 && <p>{t("기간 말 반영 대기","Pending at period end")} {c.coverage.pendingAtEndRows}</p>}
   </>}</LabDetails>}
   <details className={styles.evidence}><summary>비교 기간과 포함 범위</summary><dl className={styles.context}>
    <div><dt>요청 기간</dt><dd className={styles.dateRange}><span>{model.period.requestedStartServiceDate??'기본'}</span> ~ <span>{model.period.requestedEndServiceDate??'기본'}</span></dd></div>
    <div><dt>{model.tradeEvidence?.blocked.length?'검토 기간':'허용 기간'}</dt><dd className={styles.dateRange}><span>{model.period.selectedStartServiceDate??(ready?c?.summary?.startServiceDate:null)??'—'}</span> ~ <span>{model.period.selectedEndServiceDate??(ready?c?.summary?.endServiceDate:null)??'—'}</span></dd></div>
    <div><dt>포함 범위</dt><dd>{scopeLabel} · {model.scopeEvidence.includedAccountCodes.length}계좌</dd></div>
    <div><dt>전략 비교 관측</dt><dd>{model.observedHistory.coverage.admittedDateCount}일 · 제외 {model.observedHistory.coverage.skippedDateCount}일</dd></div>
   </dl></details>
   {(model.observedHistory.status!=='ready'||!ready)&&<div className={styles.caution} role="note"><strong>일부 기록은 비교할 수 없어요</strong><p>확인된 구간만 표시합니다.</p>{model.period.reason&&<p>{labPeriodReason(model.period.reason)}</p>}{!!c?.blockers.length&&<ul>{c.blockers.map(b=><li key={b}>{labBlockerLabel(b)}</li>)}</ul>}</div>}

   {model.funding&&<dl className={styles.funding}><div><dt>실제 매매금액</dt><dd>{labFundingLabel(model.funding.actual.status)}</dd></div><div><dt>KODEX 200 매매금액</dt><dd>{labFundingLabel(model.funding.kodex200.status)}</dd></div></dl>}
   {ready && model.personalHistory?.points.some(point => point.date >= (model.period.selectedStartServiceDate ?? "") &&
     point.date <= (model.period.selectedEndServiceDate ?? "") && point.components.some(component => component.estimated)) &&
     <p className={styles.note}>검토한 과거 마감의 추정 평가가 포함됩니다. 같은 매매는 한 번만 반영합니다.</p>}
   {!!model.tradeEvidence?.valued.historical_fx && <p className={styles.note}>거래 {model.tradeEvidence.valued.historical_fx}건은 당시 저장 환율로 환산했습니다.</p>}
   {!!model.tradeEvidence?.valued.reported_execution_krw && <p className={styles.note}>거래 {model.tradeEvidence.valued.reported_execution_krw}건은 기록된 원화 체결가 기준입니다.</p>}
   <p className={styles.note}>가격 기준 {c?.scenario.priceBasis==='kis_raw_close'?'KIS 원종가 · 총수익 아님':c?.scenario.priceBasis==='provider_adjusted_close'?'제공자 조정종가 · 배당·비용 별도 미관측':'근거 없음'} · 현금 제외 투자경로 · 수수료·세금·주문 실행 가능성 미평가.</p>
   {!!c&&(c.coverage.pendingAtEndRows>0||c.coverage.delayedExecutionRows>0)&&<p className={styles.caution}>지연 실행 {c.coverage.delayedExecutionRows}건 · 기간 말 보류 {c.coverage.pendingAtEndRows}건 · 비교일과 가격 관측일은 근거 표에서 구분합니다.</p>}
   <LabDetails className={styles.evidence} summary="관측·가격·자금 근거">{() => <>
    {ready && c?.returns?.blockers.some(reason => reason === 'cash_evidence_unavailable') &&
      <LabCashNote />}
    {!!model.tradeEvidence?.valued.recorded_krw && <p>원화 거래금액이 기록된 매매 {model.tradeEvidence.valued.recorded_krw}건</p>}
    <p>포함 계좌 코드 {model.scopeEvidence.includedAccountCodes.join(', ')||'없음'} · 원본 계산 축 {model.scopeEvidence.engineAccount}</p>
    <p>관측 상태 {model.observedHistory.status} · {model.tradeEvidence?.blocked.length?'비교 상태':'원본 비교 상태'} {c?.status} · 기간 상태 {model.period.status} · 제외 조정 {model.fount.status}</p>
    <div className={styles.tableScroll} tabIndex={0} role="region" aria-label="비교일별 근거 표"><table><thead><tr><th>비교일</th><th>가격 관측일</th><th>실제 KRW</th><th>가상 KRW</th><th>포트 − KODEX 200 KRW</th><th>가격 유지 일수</th><th>체결 대기</th></tr></thead><tbody>{(ready?c?.rows:[])?.map(r=><tr key={r.serviceDate}><td>{r.serviceDate}</td><td>{r.valuationPriceDate}</td><td>{labNumber(r.actualMarketValueKrw)}</td><td>{labNumber(r.scenarioMarketValueKrw)}</td><td>{labNumber(-r.differenceKrw)}</td><td>{r.valuationCarryDays}</td><td>{r.hasPendingExecution?'있음':'없음'}</td></tr>)}</tbody></table></div>
    <p>수익률은 차액과 다릅니다. 원본 추정 수익률 상태 {c?.returns?.status??'근거 없음'} · 계산 단위 비율(1 = 100%): 실제 {labNumber(ready?c?.returns?.actualReturn:null)}, 가상 {labNumber(ready?c?.returns?.scenarioReturn:null)}.</p>
    <LabDetails summary={model.tradeEvidence?.blocked.length?'상태·출처 상세':'원본 상태·출처 상세'}>{() =>
     <pre>{JSON.stringify({scopeEvidence:model.scopeEvidence,period:model.period,scenario:c?.scenario,coverage:c?.coverage,source:c?.sourceAuthority,blockers:c?.blockers,observed:model.observedHistory,funding:model.funding,fount:model.fount,returns:c?.returns},null,2)}</pre>}
    </LabDetails>
   </>}</LabDetails>
  <ActionGroup label="다른 관점으로 살펴보기"><Link prefetch={false} href={betaReadHref(researchNav.future,freshness?.store.pendingEpoch())} onClick={researchNav.rememberInputs}><ActionContent title="여러 시장 경로도 살펴볼까요?" description="현재 구성의 가상 시뮬레이션" /></Link></ActionGroup>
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
 return <details ref={details} open={expanded} className={className} onToggle={event=>{
   setVisited(event.currentTarget.open);
 }}>
   <summary>{summary}</summary>
   {visited && children()}
 </details>;
}

function PersonalHistoryPanel({history,comparison,returns}:{
 history:import("@/lib/investment-lab-personal-history").PersonalHistory;comparison?:string;returns?:string;
}) {
 const points=history.points.filter(p=>p.components.length);
 const span=(items:typeof points)=>items.length ? [items[0].date,items.at(-1)!.date].join(" ~ ")+" · "+items.length+"일" : "근거 없음";
 return <LabDetails className={styles.period} summary={<>저장된 평가 기록 · {points.length}일</>}>{() => <>
   <p>현금 제외 · 원화 · 오전 7시 마감일 기준</p>
   <p>계좌별 평가액 {span(points)}</p>
   <p>저장 누적 수익률 {span(points.filter(p=>p.components.some(c=>c.returnPct!==null)))}</p>
   <p>저장 일간 수익률 {span(points.filter(p=>p.components.some(c=>c.dailyReturnPct!==null)))}</p>
   <p>수익률 재계산 {returns ?? "거래·평가 근거 확인 필요"}</p>
   <p>전략 비교 {comparison ?? "비교 근거 부족"}</p>
   {history.excludedDays>0 && <p>전체 합계 보류 {history.excludedDays}일 · {history.reasons.join(" / ")}</p>}
   <p>저장 수익률은 계좌별 검토 구간 기준입니다. 구간 사이의 공백은 연결하지 않습니다.</p>
   <div className={styles.tableScroll} tabIndex={0} role="region" aria-label="저장된 계좌별 평가와 수익률" style={{maxHeight:"22rem",overflow:"auto"}}>
     <table><thead><tr><th>마감일</th><th>범위 합계</th><th>계좌별 평가액 · 저장 수익률</th></tr></thead>
       <tbody>{[...history.points].reverse().map(point=><tr key={point.date}>
        <td>{point.date}</td><td>{point.valueKrw?.toLocaleString("ko-KR",{maximumFractionDigits:0}) ?? "미확인"}</td>
        <td>{point.components.map(c=><details key={c.account}>
         <summary>{c.account} · {c.valueKrw.toLocaleString("ko-KR",{maximumFractionDigits:0})}원 · {c.returnPct!==null ? "누적 "+c.returnPct.toFixed(2)+"%" : c.dailyReturnPct!==null ? "일간 "+c.dailyReturnPct.toFixed(2)+"%" : "수익률 미확인"}{c.estimated ? " · 추정" : ""}</summary>
         <p>{c.source} · {c.ruleVersion}</p>
         {c.dailyReturnPct!==null && <p>{c.segment && "성과 시작일 "+c.segment+" · "}{c.basis==="portfolio_including_cash" ? "현금 포함" : "현금 제외"} 일간 {c.dailyReturnPct===null ? "미확인" : c.dailyReturnPct.toFixed(2)+"%"}</p>}
         {c.exclusions.length>0 && <p>제외 {c.exclusions.join(", ")}</p>}
        </details>)}</td>
       </tr>)}</tbody></table>
   </div>
 </>}</LabDetails>;
}
