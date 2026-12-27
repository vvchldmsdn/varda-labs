'use client';
import { instrumentLabel } from "@/lib/instrument-display";
import {useActionFormReset} from '@/components/cairn-ui/client';
import {TargetApprovalControls} from '@/components/portfolio/target-approval-controls';
import {TargetBuyHoldField,useTargetBuyHolds} from '@/components/portfolio/target-buy-hold';
import { Button as CairnButton, Field as CairnField, Form as CairnForm, Input as CairnInput, Select as CairnSelect, SectionTitle as CairnSectionTitle, Status as CairnStatus } from "@/components/cairn-ui";

import {useActionState,useState,useEffect,useRef} from 'react';
import type {PortfolioTargetPolicyActionState} from '@/lib/shared-backend/target-policy';
import type {TargetEditorRow} from '@/lib/cairn-v2/target-editor-contract';
import type {OnboardingInstrument} from '../../../lib/onboarding-instrument-search';
import {parseDisplayedTargetPercent,targetInputPercent} from './target-policy-editor-values';
import {OnboardingInstrumentSearch} from './onboarding-instrument-search';
import styles from './target-policy-editor.module.css';
type Candidate=OnboardingInstrument&{accountId:string;accountName:string;weight:string};
type Save=(previous:PortfolioTargetPolicyActionState,data:FormData)=>Promise<PortfolioTargetPolicyActionState>;
export function TargetPolicyEditor({hasSavedPolicy,draftOwnerKey,rows,accounts,scopeKey,universeHash,approvalId=null,approvalRevision,policyRevision=approvalRevision,action:save}:{hasSavedPolicy?:boolean;draftOwnerKey?:string;rows:readonly TargetEditorRow[];accounts:readonly {id:string;name:string;code:string}[];scopeKey:string;universeHash:string;approvalId?:string|null;approvalRevision:number;policyRevision?:number;action:Save}){
 const holds=useTargetBuyHolds(edited);
 const {restore:restoreHolds,edits:holdEdits}=holds;
 const draftKey=draftOwnerKey ? "cairn:target-draft:"+draftOwnerKey+":"+scopeKey : null;
 const restored=useRef(false);
 const [draftNote,setDraftNote]=useState("");
 const [stale,setStale]=useState(false);

 const [state,action,pending]=useActionState(async(previous:PortfolioTargetPolicyActionState,data:FormData)=>{const result=await save(previous,data);if(result.status==="success"){
    if(data.get("intent")!=="revoke")holds.commit();
    try{if(draftKey)sessionStorage.removeItem(draftKey);}catch{}
  }return {...result,approvalId:result.approvalId===undefined?previous.approvalId:result.approvalId,approvalRevision:result.approvalRevision??previous.approvalRevision,policyRevision:result.policyRevision??previous.policyRevision};},{status:'idle',message:null,approvalId,approvalRevision,policyRevision} as PortfolioTargetPolicyActionState);
 const {formRef: actionResetRef, onReset: actionResetOnReset} = useActionFormReset(state);
 const initial=rows.map(r=>r.buyability==='buyable'?targetInputPercent(r.editorTargetWeightBps):'0');
 const [weights,setWeights]=useState(initial),[candidates,setCandidates]=useState<Candidate[]>([]),[removed,setRemoved]=useState<string[]>([]),[accountId,setAccountId]=useState(accounts[0]?.id??''),[editedSinceSubmit,setEditedSinceSubmit]=useState(false),[selectionNotice,setSelectionNotice]=useState('');
 const added=candidates.map((r,i)=>({...r,assetId:'draft:'+i,heldAssetId:null,assetName:r.name,buyability:'buyable',currentValueKrw:0}));
 const all=[...rows,...added],values=[...weights,...candidates.map(r=>r.weight)],parsed=values.map((v,i)=>i<rows.length&&removed.includes(rows[i].assetId)?0:parseDisplayedTargetPercent(v));
 const total=parsed.some(v=>v===null)?null:parsed.reduce<number>((sum,v)=>sum+v!,0),valid=total===10000;
 const targetsChanged=weights.some((v,i)=>v!==initial[i])||candidates.length>0||removed.length>0;
 const holdsOnly=holds.changed&&!targetsChanged, dirty=targetsChanged||holds.changed;
 useEffect(()=>{
   if (!draftKey || restored.current) return;
   let stopped=false;
   queueMicrotask(()=>{
     if(stopped)return;
     restored.current=true;
     try{
       const raw=sessionStorage.getItem(draftKey);
       if(!raw)return;
       const draft=JSON.parse(raw);
       if(draft.universeHash!==universeHash || !Array.isArray(draft.weights) || draft.weights.length!==rows.length ||
          rows.some((row,i)=>draft.weights[i]?.id!==row.assetId || typeof draft.weights[i]?.value!=="string")){
         setDraftNote("종목 구성이 달라져서 이전 초안을 적용하지 않았어요.");return;
       }
       if(draft.policyRevision!==policyRevision || draft.approvalId!==approvalId){
         setDraftNote("다른 화면에서 저장한 목표를 표시하고 있어요. 이전 초안은 적용하지 않았어요.");return;
       }
       if(!Array.isArray(draft.candidates) || !Array.isArray(draft.removed) ||
         draft.candidates.some((item:Candidate)=>!item || typeof item.id!=="string" || typeof item.ticker!=="string" ||
          typeof item.weight!=="string" || typeof item.name!=="string" || !["us","korea"].includes(item.market) ||
          !["USD","KRW"].includes(item.currency) || !accounts.some(account=>account.id===item.accountId)) ||
         draft.removed.some((id:string)=>!rows.some(row=>row.assetId===id && row.heldAssetId===null)))return;
       const candidates:Candidate[]=draft.candidates.map((item:Candidate)=>({...item,accountName:accounts.find(account=>account.id===item.accountId)!.name}));
       restoreHolds(draft.holds,[...rows.filter(row=>!draft.removed.includes(row.assetId)),...candidates]);
       setCandidates(candidates);
       setRemoved(draft.removed);
       setWeights(draft.weights.map((row:{value:string})=>row.value));
       setDraftNote("작성 중이던 목표 설정을 불러왔어요.");
     }catch{setDraftNote("이 브라우저에서 초안을 읽을 수 없어요.");}
   });
   return ()=>{stopped=true;};
 },[draftKey,rows,accounts,universeHash,policyRevision,approvalId,restoreHolds]);
 useEffect(()=>{
   if(!draftKey || !editedSinceSubmit || !restored.current || stale) return;
   try{
     const raw=sessionStorage.getItem(draftKey);
     if(raw && JSON.parse(raw).policyRevision>policyRevision){queueMicrotask(()=>setStale(true));return;}
     if(!dirty){sessionStorage.removeItem(draftKey);return;}
     sessionStorage.setItem(draftKey,JSON.stringify({universeHash,policyRevision,approvalId,candidates,removed,holds:holdEdits,
       weights:rows.map((r,i)=>({id:r.assetId,value:weights[i]}))}));
   }catch{queueMicrotask(()=>setDraftNote("초안을 보관하지 못해 입력이 현재 화면에만 남아요."));}
 },[editedSinceSubmit,weights,candidates,removed,holdEdits,dirty,rows,draftKey,policyRevision,approvalId,universeHash,stale]);
 const [attempted,setAttempted]=useState(false);
 const isInvalid=(i:number)=>parsed[i]===null && (!!values[i].trim() || attempted);
 const invalidCount=parsed.filter((_,i)=>isInvalid(i)).length;
 const firstInvalid=invalidCount ? parsed.findIndex((_,i)=>isInvalid(i)) : parsed.findIndex(value=>value===null);
 const hasEntered=parsed.some((value,i)=>value!==null && !removed.includes(all[i].assetId));
 const entered=parsed.reduce<number>((sum,value)=>value===null?sum:sum+value,0);
 const over=entered>10000;
 const remaining=!hasEntered ? '합계를 100%로 맞춰 주세요' : over ? targetInputPercent(entered-10000)+'% 초과' :
   entered<10000 ? '남은 비중 '+targetInputPercent(10000-entered)+'%' :
   total===null ? "빈 비중을 입력해 주세요" : "100%로 맞춰졌어요";
 const feedback=editedSinceSubmit?(dirty?'저장 전':'입력을 되돌렸어요.'):state.message??(dirty?'저장 전':'');
 function edited(){setDraftNote("");setEditedSinceSubmit(true);setSelectionNotice('');}
 const select=(instrument:OnboardingInstrument)=>{
  const account=accounts.find(a=>a.id===accountId);if(!account)return;
  const same=(r:{accountId:string;market:string;currency:string;ticker:string|null})=>r.accountId===account.id&&r.market===instrument.market&&r.currency===instrument.currency&&r.ticker===instrument.ticker;
  const restore=rows.find(r=>same(r)&&r.heldAssetId===null&&removed.includes(r.assetId));
  if(restore){setRemoved(old=>old.filter(id=>id!==restore.assetId));edited();return;}
  if(all.some(r=>same(r)&&!removed.includes(r.assetId))){setSelectionNotice('같은 계좌의 종목이 이미 목표에 있습니다.');return;}
  setCandidates(old=>[...old,{...instrument,accountId:account.id,accountName:account.name,weight:''}]);edited();
 };
 return <CairnForm ref={actionResetRef} onReset={actionResetOnReset} action={action} className={styles.form} data-target-dirty={dirty} aria-busy={pending} onSubmit={event=>{
  const submitter=(event.nativeEvent as SubmitEvent).submitter;
  if(pending || stale){event.preventDefault();return;}
  if (submitter?.getAttribute("value")!=="revoke" && !holdsOnly && !valid) {
   event.preventDefault();
   setAttempted(true);
   const target=firstInvalid>=0 ? event.currentTarget.elements.namedItem("targetWeight:"+firstInvalid) : event.currentTarget.querySelector("[data-target-summary]");
   if(target instanceof HTMLElement)target.focus();
   return;
  }
  setEditedSinceSubmit(false);
 }}>
  <input type="hidden" name="approvalId" value={state.approvalId??""}/><input type="hidden" name="policyRevision" value={state.policyRevision??policyRevision}/><input type="hidden" name="scope" value={scopeKey}/><input type="hidden" name="universeHash" value={universeHash}/><input type="hidden" name="approvalRevision" value={state.approvalRevision??approvalRevision}/><input type="hidden" name="rowCount" value={all.length}/><input type="hidden" name="candidates" value={JSON.stringify(candidates.map(r=>({accountId:r.accountId,instrumentId:r.id})))}/><input type="hidden" name="removed" value={JSON.stringify(removed)}/>
  {(draftNote||stale) && <p role="status" style={{gridColumn:"1/-1"}}>{stale?"저장한 목표가 변경됐어요. 새로고침한 뒤 다시 확인해 주세요.":draftNote}</p>}
  <section className={styles.total} aria-label="목표 합계와 승인 상태" data-target-summary tabIndex={-1}>
   <div className={styles.totalValue}><span>{total===null?'입력한 비중 합계':'목표 합계'}</span><strong data-valid={valid} data-over={over}>{hasEntered?targetInputPercent(entered)+'%':invalidCount?'입력 확인':'입력 전'}</strong></div>
   <div className={styles.totalStatus}>
    <p className={styles.rule} data-over={over} aria-live="polite">{remaining}</p>
    {invalidCount>0&&<CairnButton variant="secondary" className={styles.errorLink} type="button" disabled={pending} aria-label={'입력 오류 '+invalidCount+'개 · '+all[firstInvalid].assetName+' 입력으로 이동'} onClick={event=>{const input=event.currentTarget.form?.elements.namedItem('targetWeight:'+firstInvalid) as HTMLInputElement|null;input?.focus();}}>입력 확인 {invalidCount}종목</CairnButton>}
    <CairnStatus as="p" className={styles.feedback} role="status" aria-live="polite" data-target-action-state={pending?'pending':editedSinceSubmit?(dirty?'dirty':'reset'):state.status!=='idle'?state.status:dirty?'dirty':'idle'}>{pending?'저장 중…':feedback || (hasSavedPolicy?'저장된 목표':'저장 전')}</CairnStatus>
   </div>
   <CairnButton variant="primary" className={styles.save} type="submit" name="intent" value={holdsOnly?'buy-hold':'approve'} disabled={pending||stale||all.length===removed.length}>{pending?'저장 중':holdsOnly?'추가매수 설정 저장':'목표비중 저장'}</CairnButton>

  </section>
  <TargetApprovalControls revision={state.approvalRevision??approvalRevision} pending={pending}/>
  <div className={styles.editor}>
   <div className={styles.editorHeading}><CairnSectionTitle level="h3">종목별 목표</CairnSectionTitle><CairnButton variant="secondary" type="button" disabled={pending||!dirty} onClick={()=>{setAttempted(false);setWeights(initial);setCandidates([]);setRemoved([]);holds.reset();edited();}}>입력 되돌리기</CairnButton></div>
   <p>추가매수 보류를 켜면 해당 종목의 매수를 건너뜁니다. 목표 비중과 매도 설정은 유지됩니다.</p>
   <div className={styles.columns} aria-hidden="true"><span>종목 · 계좌</span><span>목표 비중</span></div>
   <ol className={styles.rows}>{all.map((r,i)=>{
    const hidden=i<rows.length&&removed.includes(r.assetId),buyable=r.buyability==='buyable',invalid=isInvalid(i),id='target-weight-'+i;
    if(hidden)return <li key={r.assetId} hidden><input type="hidden" name={'targetWeight:'+i} value="0"/></li>;
    return <li className={styles.row} key={r.assetId}>
     <div className={styles.identity}><CairnField htmlFor={id}>{instrumentLabel({...r, name:r.assetName})}</CairnField><p>{r.accountName}{r.ticker?' · '+r.ticker:''}</p>{r.heldAssetId===null&&<small>미보유 목표</small>}</div>
     <CairnField className={styles.weight} htmlFor={id}><span className={styles.visuallyHidden}>목표 비중</span><div><CairnInput id={id} name={'targetWeight:'+i} type="text" inputMode="decimal" autoComplete="off" value={buyable?values[i]:'0'} disabled={pending||!buyable} aria-invalid={invalid||undefined} aria-describedby={invalid?id+'-error':undefined} onChange={e=>{const value=e.target.value;if(i<rows.length)setWeights(old=>old.map((v,at)=>at===i?value:v));else setCandidates(old=>old.map((v,at)=>at===i-rows.length?{...v,weight:value}:v));edited();}}/><b>%</b></div>{!buyable&&<input type="hidden" name={'targetWeight:'+i} value="0"/>}</CairnField>
     {invalid&&<p className={styles.warning} id={id+'-error'}>0~100 사이, 소수점 둘째 자리까지 입력하세요.</p>}
     {!buyable&&<p className={styles.summaryNote}>이 종목은 목표 0%만 설정할 수 있습니다.</p>}
     <div className={styles.rowDetails}>
      <TargetBuyHoldField {...holds.field(r)} index={i} disabled={pending} label="추가매수 보류"/>
      <details className={styles.evidence}><summary>평가액·종목 근거</summary><p>현재 확인 평가액 (KRW): {r.currentValueKrw===null?'—':String(r.currentValueKrw)} · {r.heldAssetId===null?'현재 보유가 없는 목표입니다. 자산이나 거래를 생성하지 않습니다.':'소유 계좌의 보유 자료'}</p></details>
      {r.heldAssetId===null&&<CairnButton variant="ghost" className={styles.remove} type="button" disabled={pending} onClick={()=>{holds.discard(r);if(i<rows.length)setRemoved(old=>[...old,r.assetId]);else setCandidates(old=>old.filter((_,at)=>at!==i-rows.length));edited();}}>목표에서 제외</CairnButton>}
     </div>
    </li>;
   })}</ol>
   {accounts.length>0&&<details className={styles.add}><summary>목표 종목 추가</summary><CairnField>계좌<CairnSelect value={accountId} disabled={pending} onChange={e=>setAccountId(e.target.value)}>{accounts.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}</CairnSelect></CairnField><OnboardingInstrumentSearch privateQuery manualEntryAvailable={false} onSelect={select} disabled={pending||all.length>=64}/><CairnStatus as="p" role="status">{selectionNotice}</CairnStatus></details>}
  </div>
 </CairnForm>;
}
