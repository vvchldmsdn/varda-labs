'use client';
import { invalidateBetaVisits } from "@/lib/cairn-v2/visit-memory";
import { useI18n } from '@/components/i18n/locale-provider';
import { carryRecoveryFragment } from '@/lib/recovery-navigation';
import { RecoveryBackLink, RecoveryJourneyLink } from '@/components/recovery/recovery-return';
import { RecoveryNotice } from '@/components/recovery/recovery-notice';
import { FactList, InfoDisclosure, Button as CairnButton, Status as CairnStatus } from "@/components/cairn-ui";

import { DetailHeader } from './ui/molecules';

import {useCallback,useLayoutEffect,useMemo,useRef,useState,useTransition,type FormEvent} from 'react';
import {useRouter,useSearchParams} from 'next/navigation';
import {saveBetaTargetPolicy} from '@/app/beta/portfolio/targets/actions';
import type {PortfolioTargetPolicyActionState} from '@/lib/shared-backend/target-policy';
import {domainQueryContext} from '@/lib/cairn-v2/read-service';
import {blankDomainView} from '@/lib/cairn-v2/read-contract';
import {targetEditorGeneration,targetEditorHref,targetEditorKey,type TargetEditorRead} from '@/lib/cairn-v2/target-editor-contract';
import {betaHref,betaReadHref,originalHref} from '@/lib/cairn-v2/navigation';
import {TargetPolicyEditor} from './reused/target-policy-editor';
import {BetaShell,focusDetailHeading} from './beta-shell';
import {useBetaExistingCrudAvailable,useBetaReadFreshness} from './beta-provider';
import styles from './owned-management.module.css';
export function BetaTargetEditor({read}:{read:TargetEditorRead}){
 const {t}=useI18n();
 const router=useRouter(),search=useSearchParams(),query=search.toString(),context=useMemo(()=>domainQueryContext(query),[query]),freshness=useBetaReadFreshness(),available=useBetaExistingCrudAvailable(),store=freshness?.store,observed=freshness?.observed,epoch=freshness?.epoch;
 const [pending,startTransition]=useTransition(),[notice,setNotice]=useState<{epoch:string;message:string}|null>(null),heading=useRef<HTMLHeadingElement>(null),focusAfter=useRef<string|null>(null);
 useLayoutEffect(()=>{observed?.(read.readReceipt,read.readEpoch)},[read.readReceipt,read.readEpoch,observed,epoch]);
 const blocked=pending||targetEditorKey(context)!==read.queryKey||!!store?.blocked(read.readReceipt,read.readEpoch),readable=!blocked&&read.state==='ready',enabled=available&&readable;
 const generation=targetEditorGeneration(context,store?.pendingEpoch()??read.readEpoch,read.readReceipt),current=useRef(generation);
 useLayoutEffect(()=>{if(!pending)current.current=generation},[generation,pending]);
 useLayoutEffect(()=>()=>{current.current='unmounted'},[]);
 const refresh=useCallback((message?:string)=>{const nextEpoch=crypto.randomUUID();current.current='refreshing';if(message){setNotice({epoch:nextEpoch,message});focusAfter.current=nextEpoch;}if (message) invalidateBetaVisits();store?.begin(nextEpoch);startTransition(()=>router.replace(carryRecoveryFragment(targetEditorHref(context,nextEpoch),location.hash),{scroll:false}));},[context,router,store]);
 const action=useCallback(async(previous:PortfolioTargetPolicyActionState,data:FormData)=>{
   const result=await saveBetaTargetPolicy(previous,data);
   const intent=data.get('intent');
   const english={
     success:intent==='revoke'?'Approval removed. Earlier approvals are preserved.':intent==='buy-hold'?'Buy settings saved.':'Targets saved.',
     invalid:'Check the account, holdings and buy settings. Target weights must total 100%.',
     unauthorized:'Check your sign-in and account access.',
     conflict:'The holdings or settings changed. Reload and review before saving again.',
     error:'Save not confirmed. Check the latest settings before retrying.',
     idle:'',
   };
   const message=t(result.message??'목표비중 처리 결과를 확인해 주세요.',english[result.status]);
   if(result.status==='success'&&current.current===generation&&!store?.blocked(read.readReceipt,read.readEpoch))refresh(message);
   return {...result,message};
 },[generation,refresh,store,read.readReceipt,read.readEpoch,t]);
 useLayoutEffect(()=>{if(readable&&focusAfter.current===read.readEpoch){focusDetailHeading(heading.current);focusAfter.current=null;}},[readable,read.readEpoch]);
 const shell=blankDomainView(blocked?'loading':read.state==='unauthorized'?'unauthorized':'ready',blocked?'사용자·조회 범위를 다시 확인하는 중':read.message);shell.domain!.scopes=blocked?[]:read.scopes;
 const href=(path:Parameters<typeof betaHref>[0],hash='')=>betaReadHref(betaHref(path,context)+hash,store?.pendingEpoch());
 const navigate=(next:typeof context)=>{current.current='navigation';setNotice(null);startTransition(()=>router.push(carryRecoveryFragment(targetEditorHref(next,store?.pendingEpoch()),location.hash),{scroll:false}));};
 return <div style={{display:'contents'}} onClickCapture={event=>{if(event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;const link=(event.target as Element).closest?.('a[href]') as HTMLAnchorElement|null;if(link&&link.target!=='_blank'){const next=new URL(link.href,location.href);if(next.pathname+next.search!==location.pathname+location.search)current.current='navigation';}}}><BetaShell context={context} setContext={navigate} readView={shell} workspace="targets" originalPath="/portfolio/targets">
  <section className={styles.workspace} id="target-editor" data-target-editor-state={blocked?'loading':read.state} aria-busy={blocked}>
   <DetailHeader title={t("목표비중","Target weights")} headingProps={{ref:heading,tabIndex:-1}} actions={<><RecoveryJourneyLink prefetch={false} href={href('/beta/portfolio/structure')}>{t("포트 구조","Allocation")}</RecoveryJourneyLink><RecoveryBackLink href={href('/beta','#beta-contribution')}>{t("추가 투자 계산","Calculate contributions")}</RecoveryBackLink><RecoveryJourneyLink prefetch={false} href={originalHref('/portfolio/targets',context)}>{t("기존 목표 화면","Classic targets")}</RecoveryJourneyLink></>} />
   {(blocked||read.state!=='ready')&&<CairnStatus as="p" role="status">{blocked?t("불러오는 중…","Loading…"):t(read.message,read.state==="unauthorized"?"Check your sign-in and access.":read.state==="blocked"?"Review holdings before setting targets.":"Could not load targets.")}</CairnStatus>}
   {readable&&<p className={styles.muted}>{t("KRW 기준 · "+read.rows.length+"종목","KRW · "+read.rows.length+" instruments")}</p>}
   {readable&&read.policyStatus!=='available'&&<p className={styles.muted}>{read.policyStatus==='universe_mismatch'?t('기존 목표를 불러왔어요. 새 종목의 비중을 확인해 주세요.','Previous targets loaded. Check weights for new holdings.'):read.startingWeightSource==='current_allocation_starting_point'?t('매수 가능한 종목의 평가액 비율로 시작해요. 원하는 비중으로 바꾼 뒤 저장하세요.','Initial weights reflect the relative values of holdings available to buy. Adjust and save your targets.'):t('종목별 비중을 입력해 주세요. 보유를 유지하지 않을 종목은 0%로 지정할 수 있어요.','Enter each target weight. Set a target to 0% for holdings you no longer want to keep.')}</p>}
   {readable&&notice&&notice.epoch===read.readEpoch&&<CairnStatus as="p" role="status">{notice.message}</CairnStatus>}
   {!blocked&&read.state==='unavailable'&&<CairnButton variant="secondary" type="button" className={styles.retry} onClick={()=>refresh()}>{t("목표 자료 다시 조회","Reload targets")}</CairnButton>}
   {!blocked&&read.state==='blocked'&&available&&<RecoveryNotice beta kind="holdings" scope={context.scope} />}
   <div key={generation} hidden={!readable} inert={!enabled} aria-hidden={!readable} onSubmitCapture={(event:FormEvent)=>{if(!enabled)event.preventDefault()}}>
    {readable&&read.universeHash&&<TargetPolicyEditor hasSavedPolicy={read.policyStatus==='available'} draftOwnerKey={read.draftOwnerKey} rows={read.rows} accounts={read.accounts} scopeKey={context.scope} universeHash={read.universeHash} approvalId={read.approvalId} approvalRevision={read.approvalRevision} policyRevision={read.policyRevision} action={action}/>}
   </div>
   {readable&&<InfoDisclosure className={styles.evidence} summary={t("승인·계산 근거","Approval and calculation details")}>
     <FactList rows={[
       {label:t("적용일","Effective date"),value:read.effectiveDate??t("확인 전","Unavailable")},
       {label:t("저장 기준","Saving targets"),value:t("목표 합계 100% · 현재 종목 구성과 마지막 저장 내용을 확인해요.","Weights must total 100%. Current holdings and the last saved version are checked.")},
       {label:t("변경 이력","History"),value:t("이전 목표는 기록에 남아요. 목표를 저장해도 실제 거래는 일어나지 않아요.","Previous targets are retained. Saving targets does not execute trades.")},
     ]}/>
   </InfoDisclosure>}
  </section>
 </BetaShell></div>;
}
