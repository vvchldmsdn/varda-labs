"use client";
import { useVisitChoice } from "./visit-context";
import { instrumentLabel } from "@/lib/instrument-display";
import { ActionGroup, ActionContent, Button as CairnButton, Field as CairnField, Select as CairnNativeSelect, SectionTitle as CairnSectionTitle, Status as CairnStatus } from "@/components/cairn-ui";

import Link from 'next/link';
import { PieChart } from 'lucide-react';
import { betaHref, betaReadHref } from '@/lib/cairn-v2/navigation';
import {useLayoutEffect} from 'react';
import {useRouter} from 'next/navigation';
import {AnalysisExclusions} from './analysis-exclusions';
import {displayInstrumentKey,metricReasonLabel} from '@/components/portfolio-risk/portfolio-risk-format';
import {BetaShell} from './beta-shell';
import {useBetaContext} from './use-beta-context';
import {useBetaExistingCrudAvailable,useBetaReadFreshness} from './beta-provider';
import {RecoveryNotice} from '@/components/recovery/recovery-notice';
import {riskRecoveryKind} from '@/lib/recovery-risk';
import {RiskUniverseNote} from '@/components/portfolio-risk/risk-universe-note';
import {analysisKey,blankAnalysis,type AnalysisRead} from '@/lib/cairn-v2/analysis-contract';
import {blankDomainView} from '@/lib/cairn-v2/read-contract';
import styles from './analysis.module.css';
import {preciseNumber as number} from './reused/display-format';
import {RiskCorrelationMatrix} from './reused/risk-correlation-matrix';
import {CairnSelect} from './reused/cairn-select';
import {parseBetaRiskWindow} from '@/lib/beta-risk-window';

const percent=(value:number|null|undefined)=>value==null?'—':number(value*100)+'%';
const instrumentName=(row:{ticker:string;market?:string;names:readonly string[]})=>instrumentLabel({...row,name:row.names.filter(name=>name.trim()).join(' / ')});

export function BetaAnalysis({read}:{read:AnalysisRead}) {
 const [context,setContext]=useBetaContext(read.context),freshness=useBetaReadFreshness(),router=useRouter();
 const managementAvailable=useBetaExistingCrudAvailable();
 const observed=freshness?.observed,epoch=freshness?.epoch;
 useLayoutEffect(()=>{observed?.(read.readReceipt,read.readEpoch);},[read.readReceipt,read.readEpoch,observed,epoch]);
 const visible=analysisKey(context)!==analysisKey(read.context)||freshness?.store.blocked(read.readReceipt,read.readEpoch)?blankAnalysis(context,'loading','사용자·분석 조건을 다시 확인하는 중'):read;
 const shell=blankDomainView(visible.state,visible.message);shell.domain!.scopes=visible.scopes;
 const [down,setDown]=useVisitChoice('down',false),[selected,setSelected]=useVisitChoice('instrument','');
 const model=visible.risk,c=model?.calculation,p=c?.portfolio;
 const period=context.window===undefined?90:parseBetaRiskWindow(context.window);
 const matrix=down?p?.stress.correlationMatrix:p?.correlationMatrix;
 const active=c?.instruments.find(r=>r.instrumentKey===selected)??c?.instruments[0];
 const direct=visible.direct,m=direct?.metrics;
 const recoveryKind=model?riskRecoveryKind(model):direct&&visible.state!=='ready'?'holdings':visible.state==='unavailable'?'retry':visible.state==='empty'?'holdings':null;
 const hasResult=!!p||!!m||!!c?.instruments.some(row=>row.volatilityAnnualized!=null);
 const showRecovery=context.mode==='domain'&&visible.state!=='loading'&&visible.state!=='unauthorized'&&recoveryKind&&(recoveryKind==='retry'||managementAvailable);

 return <BetaShell fixedAnalysisCurrency={context.analysis === "holdings" ? undefined : "KRW"} context={context} setContext={setContext} readView={shell} workspace="analysis" originalPath={context.analysis==='holdings'?'/portfolio/structure':'/portfolio/risk'}>
 <section className={styles.workspace} data-analysis-state={visible.state} data-analysis-kind={context.analysis??'risk'}>
  <nav className={styles.mobileNav} aria-label="분석 작업 화면"><CairnButton variant="selection" aria-pressed={context.analysis!=='holdings'} onClick={()=>setContext({...context,analysis:'risk'})}>위험·분산</CairnButton><CairnButton variant="selection" aria-pressed={context.analysis==='holdings'} onClick={()=>setContext({...context,analysis:'holdings'})}>집중·통화</CairnButton></nav>
  <p className={styles.intro}>{context.analysis==='holdings'?'직접 보유 기준 · ETF 내부 구성 미포함':'현재 보유 비중 · KRW 기준'}</p>
  <div className={styles.readState} data-read-state={visible.state}>{visible.state!=="ready"&&!hasResult&&<CairnStatus as="p" role="status">{visible.message}{context.currency==='USD'?' · 표시 통화 USD와 별개로 분석 기준 KRW':''}</CairnStatus>}{!showRecovery&&visible.state==='unavailable'&&<CairnButton variant="secondary" type="button" onClick={()=>router.refresh()}>분석 다시 조회</CairnButton>}</div>
  {!hasResult&&showRecovery&&<RecoveryNotice kind={recoveryKind!} scope={context.scope} beta onRetry={()=>router.refresh()} reasons={model?[model.calculation.reason,...model.inputHealth.blockers.map(row=>row.reason)].filter((reason):reason is NonNullable<typeof reason>=>reason!==null):[visible.state]} />}
  {context.analysis!=='holdings'&&<div className={styles.toolbar}><CairnField>분석 기간<CairnNativeSelect aria-label="분석 관측 수" value={period??''} onChange={e=>setContext({...context,window:e.target.value})}>{period===null?<option value="" disabled>30~252개 관측 선택</option>:![30,90,252].includes(period)&&<option value={period}>{period}개 관측</option>}{[30,90,252].map(w=><option key={w} value={w}>{w}개 관측</option>)}</CairnNativeSelect></CairnField></div>}
  {model&&<>
   <RiskUniverseNote model={model}/>
   {p&&<dl className={styles.summary} aria-label="위험 핵심 지표"><div><dt>연환산 변동성</dt><dd>{percent(p.volatilityAnnualized)}</dd></div><div><dt>위험 분산 종목 수</dt><dd>{number(p.riskContributionEnb.value)}</dd></div><div><dt>위험 대비 수익 (샤프)</dt><dd>{number(p.sharpe.value)}</dd><small>{p.sharpe.reason?metricReasonLabel(p.sharpe.reason):'무위험금리 '+percent(model.provenance.annualRiskFreeRate)+' 기준'}</small></div><div><dt>분산 효과</dt><dd title={p.diversificationBenefitPct.value==null?undefined:String(p.diversificationBenefitPct.value)+"% · 원본 정밀도"}>{p.diversificationBenefitPct.value==null?'—':number(p.diversificationBenefitPct.value)+'%'}</dd></div></dl>}
   <details className={styles.evidence}><summary>분석 기간과 지표 뜻</summary><p>위험 분산 종목 수(ENB)는 각 종목이 위험에 기여한 정도로 환산한 개수예요. 한 종목에 위험이 집중되면 1에 가까워져요.</p><dl className={styles.basis} aria-label="위험 분석 기준"><div><dt>관측 기간</dt><dd>{model.provenance.firstServiceDate??'—'} ~ {model.provenance.lastServiceDate??'—'}</dd></div><div><dt>유효 공동 관측</dt><dd>{model.provenance.usableReturnObservations}/{model.provenance.requestedReturnObservations}</dd></div><div><dt>포함 범위</dt><dd>종목 {model.provenance.includedInstrumentCount} · 제외 보유 {model.provenance.excludedHoldingCount}</dd></div><div><dt>분석 통화</dt><dd>KRW</dd></div></dl></details>
   <section className={styles.correlation} aria-label="상관관계">
    <div className={styles.toolbar}><div role="group" aria-label="상관 관측 기준"><CairnButton variant="selection" type="button" aria-pressed={!down} onClick={()=>setDown(false)}>전체 관측일</CairnButton><CairnButton variant="selection" type="button" aria-pressed={down} onClick={()=>setDown(true)}>포트 하락일</CairnButton></div></div>
    {matrix?<><div className={styles.sectionHeading}><CairnSectionTitle level="h3">{down?'포트 하락일':'전체 관측일'} 상관</CairnSectionTitle><p>{down?p?.stress.downDayObservations:c?.observationCount}개 관측 · KRW 기준</p></div><RiskCorrelationMatrix key={visible.readReceipt+':'+down} instruments={c?.instruments??[]} matrix={matrix}/></>:<div className={styles.noMatrix} role="note"><CairnSectionTitle level="h3">{down?'포트 하락일 상관을 계산할 수 없습니다':'공동 상관을 계산할 수 없습니다'}</CairnSectionTitle><p>{down?'하락일 관측 부족 · 최소 '+(p?.stress.minimumObservations??'—')+'개 필요':'선택 범위의 종목·관측 자료가 계산 조건을 충족하는지 확인해 주세요.'}</p><p>상단의 조회 범위·분석 기간을 바꾸거나 아래 관측·제외 근거를 확인할 수 있습니다.</p></div>}
   </section>

   {active&&<section className={styles.evidence} aria-label="선택 종목 기여 근거"><div className={styles.selectionHeading}><div><CairnSectionTitle level="h3">{instrumentName(active)}</CairnSectionTitle><p>{active.ticker} · {active.market} · {active.currency} · {active.accounts.join(' / ')}</p></div><CairnSelect label="기여 근거 종목 선택" value={active.instrumentKey} options={(c?.instruments??[]).map(row=>({value:row.instrumentKey,label:instrumentName(row)+" · "+row.ticker+" · "+row.accounts.join(' / ')}))} onValueChange={setSelected}/></div><p className={styles.selectionNote}>이 종목의 위험 기여 근거입니다. 위 행렬에서 선택한 두 종목의 상관과는 별개입니다.</p><dl className={styles.inlineMetrics}><div><dt>현재 분석 비중</dt><dd>{percent(active.weight)}</dd></div><div><dt>연환산 변동성</dt><dd>{percent(active.volatilityAnnualized)}</dd></div><div><dt>부호 있는 위험 기여</dt><dd>{active.signedRiskContributionPct==null?'—':number(active.signedRiskContributionPct)+'%'}</dd></div><div><dt>절대 위험 비중</dt><dd>{active.absoluteRiskSharePct==null?'—':number(active.absoluteRiskSharePct)+'%'}</dd></div></dl>{active.riskContributionReason&&<p>{metricReasonLabel(active.riskContributionReason)}</p>}</section>}
   <details className={styles.evidence}><summary>관측 정렬·제외·계산 근거</summary><p>선택 보유 {model.provenance.selectedHoldingCount} · 포함 종목 {model.provenance.includedInstrumentCount} · 제외 {model.provenance.excludedHoldingCount}</p><AnalysisExclusions rows={model.inputHealth.exclusions}/>
    {model.inputHealth.missingEvidence.affectedServiceDateCount>0 && <p>자료가 부족한 날짜 {model.inputHealth.missingEvidence.affectedServiceDateCount}일 · 가격 {model.inputHealth.missingEvidence.priceGapCount}건 · 환율 {model.inputHealth.missingEvidence.fxGapCount}건</p>}
    {model.inputHealth.blockers.map((blocker,index)=><p key={index}>{blocker.reason==='duplicate_fx_date'?'환율이 중복된 날짜':displayInstrumentKey(blocker.instrumentKey)+' 가격이 중복된 날짜'} · {blocker.dates.join(', ')}</p>)}
    <details><summary>원본 자료 보기</summary><p>단순 KRW 수익률 · 날짜별 FX · 표본 공분산 · 연환산 {model.provenance.annualizationFactor} · {model.provenance.annualRiskFreeRate == null ? '무위험금리 자료 없음' : '무위험금리 '+percent(model.provenance.annualRiskFreeRate)+' 가정'}</p><p>가격 이월 최대 {model.provenance.maxPriceCarryDaysPolicy}일 · FX 이월 최대 {model.provenance.maxFxCarryDaysPolicy}일 · 가중치 기준일 {model.provenance.weightAsOfServiceDate??'—'}</p><p>가격과 환율을 날짜별로 맞춰 원화 수익률을 비교해요.</p><pre>{JSON.stringify({status:model.inputHealth.status,blockers:model.inputHealth.blockers,exclusions:model.inputHealth.exclusions,missingEvidence:model.inputHealth.missingEvidence,zeroVariance:model.inputHealth.zeroVarianceInstruments,sourceRows:model.inputHealth.sourceRows,metricEvidence:p?{sharpe:p.sharpe,riskContributionEnb:p.riskContributionEnb,diversificationBenefitPct:p.diversificationBenefitPct}:null},null,2)}</pre></details></details>
  </>}

  {direct&&<>
   <dl className={styles.basis} aria-label="직접 보유 분석 기준"><div><dt>기준일</dt><dd>{visible.serviceDate??'—'}</dd></div><div><dt>{direct.status==='partial'?'확인 평가 소계':'분석 평가 합계'}</dt><dd>{number(m?.totalValueKrw,0)} KRW</dd></div><div><dt>확인 범위</dt><dd>입력 {direct.inputHoldingCount} · 확인 {direct.resolvedInputHoldingCount} · 제외 {direct.excludedHoldingCount}</dd></div></dl>
   <p className={styles.scopeNote}>{direct.status==='partial'?'확인 소계 기준 · 전체 비중 아님':'직접 보유 종목 기준'} · KRW 평가 비중</p>
   <div className={styles.exposureLayout}><section aria-label="통화 노출"><CairnSectionTitle level="h3">통화 노출</CairnSectionTitle>{m?m.currencyExposures.map(row=><div className={styles.exposure} key={row.currency}><p><strong>{row.currency}</strong><span>{number(row.currentWeightPct)}%</span></p><div role="img" aria-label={row.currency+' '+number(row.currentWeightPct)+'%'}><span style={{width:row.currentWeightPct+'%'}} /></div></div>):<p className={styles.noExposure}>통화 비중을 계산할 수 있는 평가 근거가 없습니다.</p>}<p>{direct.directHoldingCount}개 직접 보유 종목</p></section><section className={styles.selected}><p className={styles.eyebrow}>가장 큰 직접 보유</p><CairnSectionTitle level="h3">{direct.largestHolding?instrumentLabel(direct.largestHolding):'확인 근거 없음'}</CairnSectionTitle>{direct.largestHolding&&<p>{direct.largestHolding.ticker} · {direct.largestHolding.market} · {direct.largestHolding.currency}</p>}<p className={styles.largestWeight}>{m?number(m.largestHoldingWeightPct)+'%':'—'}</p><p>현재 분석 범위의 평가 비중</p></section></div>
   <dl className={styles.directSummary} aria-label="직접 보유 핵심 지표"><div><dt>상위 3종목 합계</dt><dd>{m?number(m.topThreeWeightPct)+'%':'—'}</dd></div><div><dt>비중을 고려한 유효 종목 수</dt><dd>{number(m?.effectiveHoldingCount)}</dd></div><div><dt>보유 비중 집중도 (HHI)</dt><dd>{number(m?.hhiPoints)}</dd></div></dl>
   <details className={styles.evidence}><summary>범위와 제외 기준 확인</summary><p>식별 불가 {direct.unresolvedIdentityCount} · 금액 불가 {direct.invalidValueCount}</p><p>같은 시장·통화·티커의 보유분은 전체 조회에서 합산해요. HHI가 높을수록 소수 종목에 비중이 몰려요. 유효 종목 수는 같은 비중으로 투자했을 때 이 집중도에 해당하는 종목 수예요. ETF 안의 구성 종목은 포함하지 않아요.</p><AnalysisExclusions rows={visible.exclusions}/>{visible.exclusions.length>0 && <details><summary>원본 자료 보기</summary><pre>{JSON.stringify(visible.exclusions,null,2)}</pre></details>}</details>
  </>}
  {hasResult&&showRecovery&&<RecoveryNotice presentation="inline" kind={recoveryKind!} scope={context.scope} beta onRetry={()=>router.refresh()} reasons={model?[model.calculation.reason,...model.inputHealth.blockers.map(row=>row.reason)].filter((reason):reason is NonNullable<typeof reason>=>reason!==null):[visible.state]} />}
  <ActionGroup label="분석 이어서 살펴보기"><Link href={betaReadHref(betaHref('/beta/portfolio/structure',context),freshness?.store.pendingEpoch())}><ActionContent icon={<PieChart size={22}/>} title="내 포트 구성 다시 보기" description="종목 비중과 목표 비교"/></Link></ActionGroup>
 </section></BetaShell>;
}
