'use client';
import { parseMoneyInput } from '@/lib/money';
import { PlanProjection } from './plan-projection';
import type {UserAllocationBasis} from '@/lib/user-allocation-comparison';
import { DetailHeader } from './ui/molecules';
import {Field as CairnField, Select as CairnSelect, Status as CairnStatus} from '@/components/cairn-ui';
import {T} from '@/components/i18n/localized-text';
import { carryRecoveryFragment } from '@/lib/recovery-navigation';
import { ContributionNextSteps } from '@/components/additional-contribution/contribution-journey';
import Link from 'next/link';
import {useLayoutEffect,useMemo,useRef,useState,useSyncExternalStore,useTransition} from 'react';
import {useRouter,useSearchParams} from 'next/navigation';
import {domainQueryContext} from '@/lib/cairn-v2/read-service';
import {blankDomainView} from '@/lib/cairn-v2/read-contract';
import {remainingWorkspaceHref,remainingWorkspaceQueryKey,type RemainingWorkspaceRead} from '@/lib/cairn-v2/remaining-workspace-contract';
import {betaHref,betaReadHref} from '@/lib/cairn-v2/navigation';
import {useV42} from './v42/mobile';
import {useV38Mobile} from './use-v38-mobile';
import {NativeLedgerView} from './reused/native-ledger-view';
import {betaLedgerNavigation} from './reused/native-ledger-navigation';
import {SavedPlanLibrary} from './reused/saved-plan-library';
import {useBetaExistingCrudAvailable,useBetaReadFreshness} from './beta-provider';
import {BetaShell} from './beta-shell';
import styles from './remaining-workspace.module.css';
import {JournalTabs} from './journal-tabs';
function subscribeToFragment(notify:()=>void) {
 window.addEventListener('hashchange',notify);
 window.addEventListener('popstate',notify);
 return ()=>{window.removeEventListener('hashchange',notify);window.removeEventListener('popstate',notify)};
}
export function BetaRemainingWorkspace({read,projection,reason,projectionOwner,unavailableHoldings}:{read:RemainingWorkspaceRead;projection?:UserAllocationBasis;reason?:string;unavailableHoldings?:string[];projectionOwner?:string}){
 const [projectionDraft,setProjectionDraft]=useState<{key:string;amount:string;allocation:string}|null>(null);
 const [saved,setSaved]=useState<{epoch:string;queryKey:string}|null>(null);
 const router=useRouter(),search=useSearchParams(),query=search.toString(),context=useMemo(()=>domainQueryContext(query),[query]),freshness=useBetaReadFreshness(),store=freshness?.store,observed=freshness?.observed,available=useBetaExistingCrudAvailable(),[pending,start]=useTransition();
 useLayoutEffect(()=>{observed?.(read.readReceipt,read.readEpoch)},[observed,read.readReceipt,read.readEpoch,freshness?.epoch]);
 const blocked=pending||remainingWorkspaceQueryKey(read.kind,query)!==read.queryKey||!!store?.blocked(read.readReceipt,read.readEpoch),ready=!blocked&&available&&read.state==='ready';
 const generation=JSON.stringify([read.queryKey,read.readReceipt,read.readEpoch]),current=useRef(generation);useLayoutEffect(()=>{current.current=generation;return()=>{current.current='unmounted'}},[generation]);
 const accounts = read.scopes.filter(scope=>scope.key.startsWith('account:'));
 const scopedAccountId = context.scope.startsWith('account:') ? context.scope.slice(8)
   : context.scope === 'all' && accounts.length === 1 && !read.selection.accountId ? accounts[0].key.slice(8) : undefined;
 const choosingTradeAccount = read.kind === 'ledger' && !read.selection.accountId && !scopedAccountId
   && (read.selection.action === 'buy' || read.selection.action === 'sell');
 const move=(next:typeof context)=>{
  const selection = choosingTradeAccount
    ? { action:read.selection.action, accountId:next.scope.startsWith('account:') ? next.scope.slice(8) : undefined }
    : read.selection.accountId && next.scope === 'account:' + read.selection.accountId ? read.selection : undefined;
  setSaved(null);
  current.current='navigation';
  start(()=>router.push(carryRecoveryFragment(remainingWorkspaceHref(read.kind,next,store?.pendingEpoch(),selection),location.hash),{scroll:false}));
 };
 const shell=blankDomainView(blocked?'loading':read.state,read.message);shell.domain!.scopes=blocked?[]:read.scopes;
 const home=betaReadHref(betaHref('/beta',context),store?.pendingEpoch());
 // A new read receipt recomputes the result. Reuse only this owner's inputs for the same route and account.
 const draftKey=JSON.stringify([projectionOwner ?? read.readReceipt,read.queryKey,context.cashAmountKrw]);
 const draft=projectionDraft?.key===draftKey ? projectionDraft : undefined;
 const budget=draft?.amount ?? (typeof context.cashAmountKrw==='string'?context.cashAmountKrw:'1,000,000');
 const allocation=draft && projection?.rows.some(row=>row.buyable && row.allocationKey===draft.allocation) ? draft.allocation : 'ratio';
 const budgetKrw=parseMoneyInput(budget,'KRW');
 const contributionAmount = budgetKrw!==null && budgetKrw>0 && budgetKrw<=100_000_000_000 ? String(budgetKrw) : undefined;
 const journalLanding = useSyncExternalStore(subscribeToFragment,()=>location.hash==='#choose-record-account',()=>true);
 const selectLedgerAccount = choosingTradeAccount || (journalLanding && read.kind==='ledger' && !read.selection.accountId && !scopedAccountId);
 const entryLink=useSyncExternalStore(subscribeToFragment,()=>location.hash==='#beta-record-entry',()=>false);
 const tension=useV42();
 const recordsOnly=useV38Mobile()!==false && !entryLink && !read.selection.action;
 const ledgerSelection = read.selection.accountId || !scopedAccountId ? read.selection : {...read.selection,accountId:scopedAccountId};
 const journalContext = ledgerSelection.accountId ? {...context,scope:`account:${ledgerSelection.accountId}` as const} : context;
 const historyHref = betaReadHref(betaHref("/beta/history",journalContext),store?.pendingEpoch());
 const ledgerNavigation=betaLedgerNavigation(context,store?.pendingEpoch(),ledgerSelection);
 const refreshingSaved = saved?.queryKey===read.queryKey && !ready;
 const onLedgerSaved=()=>{
  if(current.current!==generation||store?.blocked(read.readReceipt,read.readEpoch))return;
  const epoch=crypto.randomUUID();
  setSaved({epoch,queryKey:read.queryKey});
  store?.begin(epoch);
  start(()=>router.replace(carryRecoveryFragment(remainingWorkspaceHref('ledger',context,epoch,read.selection),location.hash),{scroll:false}));
 };
 return <BetaShell contributionAmount={read.kind==="plans" && ready ? contributionAmount : undefined} workspace={read.kind} context={context} setContext={move} readView={shell} originalPath={read.kind==='ledger'?'/portfolio/ledger':'/plans'}>
  <section className={styles.workspace} id={read.kind==='ledger'?'trade-ledger':'saved-plans'} data-remaining-kind={read.kind} data-remaining-state={blocked?'loading':read.state} aria-busy={blocked}>
   {ready && tension && recordsOnly && <JournalTabs active={read.kind} context={journalContext} selection={ledgerSelection}/>}
   {!ready && <DetailHeader title={read.kind==='ledger'?'거래 기록':'저장된 투자계획'} actions={<Link prefetch={false} href={home}>홈으로</Link>} />}
   {refreshingSaved && read.state!=='unauthorized' && <CairnStatus as="p" tone="success" role="status"><T ko="기록했어요." en="Recorded." /></CairnStatus>}
   {(blocked||read.state!=='ready')&&<p role="status">{blocked?<T ko="불러오는 중…" en="Loading…" />:read.message}</p>}

   {ready&&saved&&saved.epoch===read.readEpoch&&saved.queryKey===read.queryKey&&<CairnStatus as="p" tone="success" role="status"><T ko="기록했어요. 아래 거래 목록에서 확인할 수 있어요." en="Recorded. You can review it in the transaction list below." /></CairnStatus>}
   {ready && selectLedgerAccount && <div id="choose-record-account" className={styles.accountChoice}>
     {accounts.length ? <CairnField>
       {choosingTradeAccount ? <T ko="어느 계좌의 거래인가요?" en="Which account is this trade for?" /> : <T ko="계좌" en="Account" />}
       <CairnSelect value="" onChange={event=>move({...context,scope:event.currentTarget.value})}>
         <option value="" disabled><T ko="계좌 선택" en="Choose an account" /></option>
         {accounts.map(scope=><option key={scope.key} value={scope.key}>{scope.label}</option>)}
       </CairnSelect>
     </CairnField> : <Link prefetch={false} href={ledgerNavigation.accountsHref}><T ko="거래를 기록할 계좌 추가" en="Add an account to record trades" /></Link>}
   </div>}
   {ready && selectLedgerAccount && !choosingTradeAccount && <p><Link prefetch={false} href={betaReadHref(betaHref("/beta/history",context),store?.pendingEpoch())}><T ko="이 범위의 평가 기록 보기 →" en="View valuation history →" /></Link></p>}
   {read.kind==='plans'?<div hidden={!ready} inert={!ready} aria-hidden={!ready}>
    <SavedPlanLibrary generation={generation} suspended={!ready} projectionOwner={projectionOwner} projection={ready && <>
     <PlanProjection key={generation} amount={budget} allocation={allocation} basis={projection}
      onAmountChange={amount => setProjectionDraft({key:draftKey,amount,allocation})}
      onAllocationChange={next => setProjectionDraft({key:draftKey,amount:budget,allocation:next})}
      reason={reason} unavailableHoldings={unavailableHoldings} context={context}/>
     {contributionAmount && <ContributionNextSteps compact amountOnly
      journey={{scope:context.scope,currency:'KRW',reportingCurrency:context.currency,beta:true,amount:contributionAmount}}/>}
    </>}/>
   </div>:<div key={generation} hidden={!ready} inert={!ready} aria-hidden={!ready}>
    {ready&&!selectLedgerAccount&&<div onInputCapture={()=>setSaved(null)}>
     <NativeLedgerView embedded recordsOnly={recordsOnly} scopedAccountId={scopedAccountId}
      journalVisit={store && {memory:store.visits, scopeKey:read.queryKey}}
      onSwitchAccount={accountId => move({...context,scope:"account:"+accountId})}
      homeHref={home} reportingCurrency={context.currency} {...ledgerNavigation} initialSelection={ledgerSelection}
      onSaved={onLedgerSaved}/>
    </div>}
    {tension && ready && !selectLedgerAccount && recordsOnly && !ledgerSelection.action && <Link className="txHistoryLink" prefetch={false}
     href={historyHref}>
     <T ko="평가액 이력" en="Valuation history"/><span aria-hidden>›</span>
    </Link>}
   </div>}

  </section>
 </BetaShell>;
}
