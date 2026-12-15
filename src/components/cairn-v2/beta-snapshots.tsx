'use client';
import {useI18n} from '@/components/i18n/locale-provider';
import {recordReadStatus} from '@/lib/record-read-status';
import { InfoDisclosure, FactList, ActionGroup, ActionContent, Button as CairnButton, Status as CairnStatus } from "@/components/cairn-ui";

import { DatedRecordControls } from './dated-record-controls';
import Link from 'next/link';
import {useLayoutEffect,useState,useTransition} from 'react';
import {useSearchParams,useRouter} from 'next/navigation';
import {domainQueryContext} from '@/lib/cairn-v2/read-service';
import {blankSnapshots,snapshotKey,continueSnapshotHref,type SnapshotRead,type SnapshotKind} from '@/lib/cairn-v2/snapshot-contract';
import {type BetaContext} from '@/lib/cairn-v2/navigation';
import {blankDomainView} from '@/lib/cairn-v2/read-contract';
import {historyReturnHref} from '@/lib/cairn-v2/history-return';
import {BetaShell} from './beta-shell';
import {useBetaReadFreshness} from './beta-provider';
import {SnapshotSummary,SnapshotWarnings,AccountSnapshotTable,PositionSnapshotTable,SnapshotEvidence} from './snapshot-table';
import styles from './snapshots.module.css';
export function BetaSnapshots({read}:{read:SnapshotRead}){
 const {t,locale}=useI18n();
 const search=useSearchParams(),router=useRouter(),freshness=useBetaReadFreshness(),query=search.toString(),context=domainQueryContext(query);
 const dates=search.getAll('date'),date=dates.length===1?dates[0]:dates.length?dates:undefined;
 const [pending,startTransition]=useTransition(),observed=freshness?.observed,epoch=freshness?.epoch;
 useLayoutEffect(()=>{observed?.(read.readReceipt,read.readEpoch)},[read.readReceipt,read.readEpoch,observed,epoch]);
 const visible=pending||snapshotKey(context,date??null,read.kind)!==read.queryKey||freshness?.store.blocked(read.readReceipt,read.readEpoch)?blankSnapshots(context,read.kind,typeof date==='string'?date:null,'loading','사용자·범위·저장 날짜를 다시 확인하는 중'):read;
 const [draft,setDraft]=useState<{query:string;value:string}|null>(null);
 const input=draft?.query===query?draft.value:typeof date==='string'?date:visible.date??'';
 const href=(next:BetaContext,nextDate:string|string[]|undefined,kind:SnapshotKind=read.kind)=>continueSnapshotHref(next,nextDate,freshness?.store.pendingEpoch(),new URLSearchParams(query),kind);
 const navigate=(next:BetaContext,nextDate:string|string[]|undefined)=>startTransition(()=>router.push(href(next,nextDate),{scroll:false}));
 const shell=blankDomainView(visible.state==='loading'?'loading':visible.state==='unauthorized'?'unauthorized':'ready',visible.message);shell.domain!.scopes=visible.scopes;
 const model=visible.accounts??visible.positions;
 return <BetaShell context={context} setContext={next=>navigate(next,date)} readView={shell} workspace="history" originalPath={read.kind==='accounts'?'/portfolio/portfolio-snapshots':'/portfolio/position-snapshots'}>
 <section className={styles.workspace} id="stored-valuations" data-snapshots-state={visible.state}>
 <DatedRecordControls snapshot title={read.kind==='accounts'?t('저장된 평가','Stored valuations'):t('저장된 종목 평가','Stored holdings')}
   backHref={historyReturnHref(context,typeof date==='string'?date:visible.date,freshness?.store.pendingEpoch(),new URLSearchParams(query),'storage')}
   latestHref={read.kind==='accounts'?href(context,undefined):undefined}
   date={input} pending={pending} onChange={value=>setDraft({query,value})} onApply={()=>navigate(context,input)}/>
 <p className={styles.muted}>{t('저장 당시 평가 · KRW','Valuation as saved · KRW')}{context.currency==='USD'?t(' · 현재 환율로 USD 환산하지 않음',' · not converted to USD at current FX'):''}</p>
 {visible.state!=='ready'&&<CairnStatus as="p" role="status">{recordReadStatus(visible.state,locale)}</CairnStatus>}
 {visible.accounts&&<SnapshotSummary model={visible.accounts}/>}
 {visible.positions&&<p>{t('저장 기준일','Snapshot date')} <strong>{visible.positions.snapshotDate}</strong> · {t('확인 계좌','Accounts covered')} {visible.positions.coveredAccounts.length} / {visible.positions.expectedAccounts.length} · {t(`${visible.positions.positions.length}개 종목 기록`,`${visible.positions.positions.length} holding records`)}</p>}
 {model&&<SnapshotWarnings model={model}/>}
 {visible.accounts&&<AccountSnapshotTable model={visible.accounts}/>}
 {visible.positions&&<PositionSnapshotTable model={visible.positions}/>}
 {model&&visible.date&&<ActionGroup label={t('같은 날 평가','Valuations on this date')}>
   <Link prefetch={false} href={href(context,visible.date,read.kind==='accounts'?'positions':'accounts')}>
     <ActionContent title={read.kind==='accounts'?t('같은 날 종목별 평가','Holding valuations on this date'):t('같은 날 계좌별 평가','Account valuations on this date')} description={visible.date}/>
   </Link>
 </ActionGroup>}
 {visible.state==='unavailable'&&<CairnButton variant="secondary" type="button" onClick={()=>startTransition(()=>router.refresh())}>{t('저장 평가 다시 조회','Reload snapshots')}</CairnButton>}
 <InfoDisclosure className={styles.evidence} summary={t('포함 범위와 저장 근거','Coverage and stored evidence')}>
   <FactList rows={[
     {label:t('저장 날짜','Snapshot date'),value:visible.date??t('확인 전','Unconfirmed')},
     {label:t('대상 계좌','Eligible accounts'),value:model?.expectedAccounts.join(', ')||visible.expectedAccounts.join(', ')||t('확인된 계좌 없음','No verified accounts')},
     {label:t('제외 기준','Exclusions'),value:t('현금 계좌, 보관 계좌, 투자자산을 모두 매도한 계좌는 제외해요.','Cash, archived and fully sold accounts are excluded.')},
   ]}/>
   <p>{t('다른 날짜의 평가액을 섞거나 빠진 금액을 0으로 채우지 않아요.','Values from other dates are kept separate. Missing amounts stay unknown.')}</p>
   {model&&<InfoDisclosure summary={t('저장 원본과 기술 정보','Saved records and technical details')}>
     <SnapshotEvidence model={model}/>
     {visible.readAt&&<p>{t('조회 시각','Read at')} {visible.readAt}</p>}
   </InfoDisclosure>}
 </InfoDisclosure>
 </section></BetaShell>;
}
