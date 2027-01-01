'use client';
import { invalidateBetaVisits } from "@/lib/cairn-v2/visit-memory";
import { instrumentLabel } from "@/lib/instrument-display";
import { useI18n } from '@/components/i18n/locale-provider';
import {nativeLedgerRecordsHref,NATIVE_RECORD_ID} from '@/lib/native-ledger-records';
import { InfoDisclosure, FactList, StatusPill, ActionGroup, ActionContent, Button as CairnButton, SectionTitle as CairnSectionTitle, Status as CairnStatus } from "@/components/cairn-ui";
import { Plus, Wallet } from 'lucide-react';

import { DetailHeader } from './ui/molecules';
import { RecoveryJourneyLink as Link } from '@/components/recovery/recovery-return';
import { carryRecoveryFragment } from '@/lib/recovery-navigation';
import {useCallback,useLayoutEffect,useMemo,useRef,useState,useTransition,type FormEvent,type ReactNode} from 'react';
import {useRouter,useSearchParams} from 'next/navigation';
import {correctBetaHolding,archiveBetaHolding,restoreBetaHolding} from '@/app/beta/portfolio/holdings/manage/actions';
import {saveBetaGroup,archiveBetaGroup} from '@/app/beta/portfolio/groups/actions';
import {HoldingStateCorrectionForm} from '@/components/holding-state-correction-form';
import {HoldingArchiveForm,HoldingRestoreForm} from '@/components/holding-lifecycle-forms';
import {PortfolioGroupCreateForm,PortfolioGroupEditor} from '@/components/portfolio-group-management';
import {domainQueryContext} from '@/lib/cairn-v2/read-service';
import {blankDomainView} from '@/lib/cairn-v2/read-contract';
import {ownedManagementKey,ownedManagementHref,ownedManagementGeneration,type OwnedManagementRead} from '@/lib/cairn-v2/owned-management-contract';
import {onboardingHref} from '@/lib/cairn-v2/onboarding-contract';
import {holdingsHref} from '@/lib/cairn-v2/holding-contract';
import {BetaShell,focusDetailHeading} from './beta-shell';
import {useBetaExistingCrudAvailable,useBetaReadFreshness} from './beta-provider';
import styles from './owned-management.module.css';
import {ManagementWorkbench} from './management-workbench';

type ActionState={status:string;message:string|null};
function useManagementContinuation<T extends ActionState>(action:(previous:T,data:FormData)=>Promise<T>,generation:string,current:React.MutableRefObject<string>,onSuccess:()=>void){return useCallback(async(previous:T,data:FormData)=>{const result=await action(previous,data);if(result.status==='success'&&current.current===generation)onSuccess();return result;},[action,generation,current,onSuccess]);}
export function BetaOwnedManagement({read}:{read:OwnedManagementRead}){
 const {locale,t}=useI18n();
 const search=useSearchParams(),router=useRouter(),query=search.toString();
 const context=useMemo(()=>domainQueryContext(query),[query]),freshness=useBetaReadFreshness(),available=useBetaExistingCrudAvailable();
 const headingRef=useRef<HTMLHeadingElement>(null),focusAfter=useRef<string|null>(null),previousReceipt=useRef(read.readReceipt);
 const [pending,startTransition]=useTransition(),observed=freshness?.observed,epoch=freshness?.epoch,store=freshness?.store;
 useLayoutEffect(()=>{observed?.(read.readReceipt,read.readEpoch)},[read.readReceipt,read.readEpoch,observed,epoch]);
 const blocked=pending||ownedManagementKey(read.kind,context)!==read.queryKey||!!store?.blocked(read.readReceipt,read.readEpoch);
 const readable=!blocked&&['ready','partial','empty'].includes(read.state),enabled=available&&readable;
 const generation=ownedManagementGeneration(read.kind,context,store?.pendingEpoch()??read.readEpoch,read.readReceipt),current=useRef(generation);
 useLayoutEffect(()=>{current.current=generation},[generation]);
 const refresh=useCallback((moveFocus=false)=>{const nextEpoch=crypto.randomUUID();if(moveFocus)focusAfter.current=nextEpoch;if (moveFocus) invalidateBetaVisits();store?.begin(nextEpoch);startTransition(()=>router.replace(carryRecoveryFragment(ownedManagementHref(read.kind,context,nextEpoch),location.hash),{scroll:false}));},[read.kind,context,router,store]);
 const afterSuccess=useCallback(()=>refresh(true),[refresh]);
 useLayoutEffect(()=>{if(!blocked&&readable&&focusAfter.current===read.readEpoch){focusDetailHeading(headingRef.current);focusAfter.current=null;}},[blocked,readable,read.readEpoch]);
 useLayoutEffect(()=>{if(previousReceipt.current!==read.readReceipt){previousReceipt.current=read.readReceipt;if(!blocked&&readable&&document.activeElement===document.body)focusDetailHeading(headingRef.current);}},[read.readReceipt,blocked,readable]);
 const correct=useManagementContinuation(correctBetaHolding,generation,current,afterSuccess),archive=useManagementContinuation(archiveBetaHolding,generation,current,afterSuccess),restore=useManagementContinuation(restoreBetaHolding,generation,current,afterSuccess),saveGroup=useManagementContinuation(saveBetaGroup,generation,current,afterSuccess),archiveGroup=useManagementContinuation(archiveBetaGroup,generation,current,afterSuccess);
 const state=blocked?'loading':read.state,message=blocked?'사용자·조회 범위를 다시 확인하는 중':read.message;
 const shell=blankDomainView(state==='loading'?'loading':state==='unauthorized'?'unauthorized':'ready',message);shell.domain!.scopes=blocked?[]:read.scopes;
 const navigate=(next:typeof context)=>startTransition(()=>router.push(carryRecoveryFragment(ownedManagementHref(read.kind,next,store?.pendingEpoch()),location.hash),{scroll:false}));
 const recordAccount=context.scope.startsWith('account:')?context.scope.slice(8):undefined;
 const requestedEditor=read.kind==='groups'?search.get('groupEditor'):null;
 const missingEditor=requestedEditor!==null&&requestedEditor!=='create'&&!read.groups?.groups.some(group=>group.id===requestedEditor);
 const showLedger=readable&&context.mode==='domain'&&read.scopes.some(scope=>scope.key===context.scope)&&(context.scope==='all'||recordAccount&&NATIVE_RECORD_ID.test(recordAccount));
 const preventBlocked=(event:FormEvent)=>{if(!enabled)event.preventDefault()};
 return <BetaShell context={context} setContext={navigate} readView={shell} workspace={read.kind==='groups'?'groups':'holdings'} originalPath={read.kind==='groups'?'/portfolio/groups':'/portfolio/holdings'}>
  <section className={styles.workspace} id={read.kind==='groups'?'group-management':'holdings-management'} data-owned-management-state={state} data-owned-management-kind={read.kind} aria-busy={blocked}>
   <DetailHeader title={read.kind==='groups'?t('자산 그룹 관리','Manage groups'):t('보유 관리','Manage holdings')} headingProps={{ref:headingRef,tabIndex:-1}} actions={<>{read.kind==='holdings'&&enabled&&<Link prefetch={false} href={onboardingHref(context,store?.pendingEpoch())}>{t("보유종목 추가","Add holding")}</Link>}{read.kind==='holdings'&&<Link prefetch={false} href={holdingsHref(context,store?.pendingEpoch())}>{t("저장 보유 근거","Holding details")}</Link>}</>} />
   {(blocked||!['ready','partial'].includes(state))&&<CairnStatus as="p" role="status">{message}</CairnStatus>}
   {read.kind==='holdings' && readable && <p className={styles.muted}>
     {t("현재 수량과 평균 매입가를 수정해요. ","Edit current quantity and average cost. ")}
     {showLedger ? <Link prefetch={false} href={nativeLedgerRecordsHref(recordAccount,context.currency,true)}>{t("과거 매매는 거래 기록에서 정정","Correct past trades in transaction records")}</Link> : t("과거 매매는 거래 기록에서 정정해 주세요.","Correct past trades in transaction records.")}
   </p>}
   {!available&&<p>{t("이 실행 환경에서는 관리 요청을 보낼 수 없습니다.","Changes cannot be saved in this environment.")}</p>}
   {!blocked&&state==='partial'&&<p className={styles.warning}>{t(`제외된 보유 자료 ${read.excludedHoldingCount}개 · 확인한 행만 표시하며 전체 자료로 간주하지 않습니다.`,`Excluded holding records: ${read.excludedHoldingCount}. Only verified rows are shown. This list is incomplete.`)}</p>}
   {!blocked&&state==='unavailable'&&<CairnButton variant="secondary" className={styles.retry} type="button" onClick={()=>refresh()}>{t("관리 자료 다시 조회","Reload data")}</CairnButton>}
   {!blocked&&state==='unauthorized'&&<Link prefetch={false} href={ownedManagementHref(read.kind,{...context,scope:'all'},store?.pendingEpoch())}>{t("전체 범위에서 접근 다시 확인","Check access across all accounts")}</Link>}
   <div className={styles.reusedForms} inert={!enabled} aria-hidden={!readable} hidden={!readable} onSubmitCapture={preventBlocked} key={generation}>
    {missingEditor&&readable&&<p role="status">{t("해당 그룹을 찾을 수 없어요. 그룹을 다시 선택해 주세요.","This group is unavailable. Select another group.")}</p>}
    {read.kind==='groups'&&read.groups&&<ManagementWorkbench initialItem={missingEditor?'create':requestedEditor} locale={locale} label={t("그룹","Group")} create={<section className={styles.create}><CairnSectionTitle level="h3">{t("새 그룹 만들기","Create group")}</CairnSectionTitle><GroupSelectionEvidence><PortfolioGroupCreateForm accounts={read.groups.accounts} assets={read.groups.assets} action={saveGroup}/></GroupSelectionEvidence></section>} items={read.groups.groups.map(group=>({id:group.id,name:group.name,meta:t(`계좌 ${group.accountIds.length}개 · 종목 ${group.assetIds.length}개`,`${group.accountIds.length} accounts · ${group.assetIds.length} holdings`),group:t('저장된 그룹','Saved groups'),content:<><CairnSectionTitle level="h3">{group.name}</CairnSectionTitle><GroupSelectionEvidence accounts={group.accountIds.length} assets={group.assetIds.length}><PortfolioGroupEditor key={group.id+':'+group.updatedAt} accounts={read.groups!.accounts} assets={read.groups!.assets} group={group} saveAction={saveGroup} archiveAction={archiveGroup}/></GroupSelectionEvidence></>}))}/>}
    {read.kind==='holdings'&&<ManagementWorkbench locale={locale} label={t("보유 기록","Holding")} items={[...read.holdings.filter(row=>!row.archivedAt),...read.holdings.filter(row=>row.archivedAt)].map(row=>({id:row.holdingId,name:instrumentLabel(row),meta:row.accountName+' · '+(row.ticker??t('티커 없음','No ticker'))+' · '+row.currency,group:row.archivedAt?t('종료·보관 기록','Archived holdings'):t('보유 중','Current holdings'),content:<article className={styles.holding} key={row.holdingId+':'+row.updatedAt}>
     <CairnSectionTitle level="h3">{instrumentLabel(row)}<small>{row.accountName} · {row.ticker??t('티커 없음','No ticker')} · {row.market==='korea'?t('한국','Korea'):row.market==='us'?t('미국','US'):row.market} · {row.currency}{row.archivedAt?t(' · 보관 기록',' · Archived'):''}</small></CairnSectionTitle>
     <dl className={styles.facts}><div><dt>{t('보유 수량','Quantity')}</dt><dd>{row.quantity}</dd></div><div><dt>{t('평균 매입가','Average cost')} ({row.currency})</dt><dd>{row.averageCost??t('미등록','Not recorded')}</dd></div></dl>
     <div className={styles.holdingActions}>{row.archivedAt?<HoldingRestoreForm holdingId={row.holdingId} updatedAt={row.updatedAt} action={restore}/>:<><HoldingStateCorrectionForm holdingId={row.holdingId} updatedAt={row.updatedAt} quantity={row.quantity} averageCost={row.averageCost} currency={row.currency} action={correct}/><HoldingArchiveForm holdingId={row.holdingId} updatedAt={row.updatedAt} action={archive}/></>}</div>
    </article>}))}/>}

   </div>
   {readable&&<ActionGroup label={t("자산 관리 이어가기","Manage assets")} className={styles.related}>{read.kind==='holdings'&&enabled?<Link prefetch={false} href={onboardingHref(context,store?.pendingEpoch())}><ActionContent icon={<Plus size={22}/>} title={t("보유 종목 추가","Add holding")} description={t("새로운 종목 등록","Register a new holding")} /></Link>:<Link prefetch={false} href={holdingsHref(context,store?.pendingEpoch())}><ActionContent icon={<Wallet size={22}/>} title={t("보유 종목 확인","Review holdings")} description={t("내 자산과 수량 보기","View assets and quantities")} /></Link>}</ActionGroup>}
   {readable&&<InfoDisclosure className={styles.evidence} summary={read.kind==='groups'?t("그룹 관리 기준","Group details"):t("수정·보관 기준","Edits and archiving")}>
     <FactList rows={read.kind==='groups' ? [
       {label:t("그룹 구성","Membership"),value:t("빈 그룹도 만들 수 있어요. 같은 계좌와 종목을 함께 선택하면 중복을 제외해요.","Empty groups are allowed. Overlapping accounts and holdings are counted once.")},
       {label:t("그룹 삭제","Removing a group"),value:t("계좌와 보유 내역, 과거 구성은 남지만 삭제한 그룹은 복원할 수 없어요.","Accounts, holdings and history remain. Removed groups cannot be restored.")},
     ] : [
       {label:t("현재 보유 정보 수정","Edit current holdings"),value:t("과거 거래와 현금 흐름은 그대로 유지해요.","Past trades and cash flows stay unchanged.")},
       {label:t("보유 종료","Close holding"),value:t("수량, 원가와 과거 기록을 보존해요.","Quantity, cost and past records are retained.")},
     ]}/>
   </InfoDisclosure>}
  </section>
 </BetaShell>;
}

function GroupSelectionEvidence({children,accounts=0,assets=0}:{children:ReactNode;accounts?:number;assets?:number}) {
 const {t}=useI18n();
 const [selection,setSelection]=useState({accounts,assets,edited:false});
 return <div onChangeCapture={event=>{
   const target=event.target;
   if(!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)||!target.form||target.name==='archiveConfirmed')return;
   const data=new FormData(target.form);
   const edited=Array.from(target.form.elements).some(el=>
     el instanceof HTMLInputElement ? el.type==='checkbox' ? el.checked!==el.defaultChecked : el.value!==el.defaultValue :
     el instanceof HTMLTextAreaElement && el.value!==el.defaultValue);
   setSelection({accounts:data.getAll('accountId').length,assets:data.getAll('assetId').length,edited});
 }}>
   {selection.edited && <p className={styles.selection} aria-live="polite">
     <StatusPill>{t('저장 전','Unsaved')}</StatusPill>
     <span>{t('계좌','Accounts')} <b>{selection.accounts}</b></span>
     <span>{t('개별 종목','Holdings')} <b>{selection.assets}</b></span>
   </p>}
   {children}
 </div>;
}
