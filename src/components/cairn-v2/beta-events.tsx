'use client';
import {useI18n} from '@/components/i18n/locale-provider';
import {recordReadStatus} from '@/lib/record-read-status';
import { EmptyState, InfoDisclosure, FactList, ActionGroup, ActionContent, Button as CairnButton, Status as CairnStatus } from "@/components/cairn-ui";

import { DatedRecordControls } from './dated-record-controls';
import Link from 'next/link';
import {useLayoutEffect,useState,useTransition} from 'react';
import {useSearchParams,useRouter} from 'next/navigation';
import {domainQueryContext} from '@/lib/cairn-v2/read-service';
import {blankEvents,eventKey,type EventRead} from '@/lib/cairn-v2/event-contract';
import {type BetaContext} from '@/lib/cairn-v2/navigation';
import {blankDomainView} from '@/lib/cairn-v2/read-contract';
import {BetaShell} from './beta-shell';
import {useBetaReadFreshness} from './beta-provider';
import {EventTable,EventEvidence} from './event-table';
import {continueEventHref,historyReturnHref} from '@/lib/cairn-v2/history-return';
import styles from './events.module.css';
import {nativeLedgerRecordsHref,NATIVE_RECORD_ID} from '@/lib/native-ledger-records';
export function BetaEvents({read}:{read:EventRead}){
 const {t,locale}=useI18n();
 const search=useSearchParams(),router=useRouter(),freshness=useBetaReadFreshness();const context=domainQueryContext(search.toString()),dates=search.getAll('date'),date=dates.length===1?dates[0]:dates.length?dates:undefined;
 const [pending,startTransition]=useTransition();const observed=freshness?.observed,epoch=freshness?.epoch;
 useLayoutEffect(()=>{observed?.(read.readReceipt,read.readEpoch)},[read.readReceipt,read.readEpoch,observed,epoch]);
 const visible=pending||eventKey(context,date??null)!==read.queryKey||freshness?.store.blocked(read.readReceipt,read.readEpoch)?blankEvents(context,typeof date==='string'?date:null,'loading','날짜·사용자·조회 범위를 다시 확인하는 중'):read;
 const [draft,setDraft]=useState<{query:string,value:string}|null>(null);const query=search.toString(),input=draft?.query===query?draft.value:typeof date==='string'?date:'';
 const navigate=(next:BetaContext,nextDate:string|string[]|undefined)=>startTransition(()=>router.push(continueEventHref(next,nextDate,freshness?.store.pendingEpoch(),new URLSearchParams(search.toString())),{scroll:false}));
 const shell=blankDomainView(visible.state==='loading'?'loading':visible.state==='unauthorized'?'unauthorized':'ready',visible.message);shell.domain!.scopes=visible.scopes;
 const recordAccount=context.scope.startsWith('account:')?context.scope.slice(8):undefined;
 const recordsLink=context.mode==='domain'&&visible.scopes.some(scope=>scope.key===context.scope)&&(context.scope==='all'||recordAccount&&NATIVE_RECORD_ID.test(recordAccount))
   ? <ActionGroup label={t("관련 거래 기록","Related transactions")}><Link prefetch={false} href={nativeLedgerRecordsHref(recordAccount,context.currency,true)}>
       <ActionContent title={t("전체 거래 기록 보기","View transaction records")} description={t("직접 입력한 거래를 계좌별로 조회해요.","Browse recorded transactions by account.")}/>
     </Link></ActionGroup> : null;
 const needsReview=visible.rows.filter(row=>row.evidenceStatus!=='complete').length;
 const readFinished=['ready','partial','empty'].includes(visible.state);
 return <BetaShell context={context} setContext={next=>navigate(next,date)} readView={shell} workspace="history" originalPath="/history"><section className={styles.workspace} id="date-events" data-events-state={visible.state}>
 <DatedRecordControls title={t("날짜별 기록","Dated records")}
   backHref={historyReturnHref(context,date,freshness?.store.pendingEpoch(),new URLSearchParams(search.toString()))}
   date={input} pending={pending} onChange={value=>setDraft({query,value})} onApply={()=>navigate(context,input)}/>
 {!readFinished && <CairnStatus as="p" role="status">{recordReadStatus(visible.state,locale)}</CairnStatus>}
 {readFinished && visible.rows.length===0 ? <EmptyState
   title={visible.rowLimitExceeded
     ? t('최근 100건에서 이날 기록을 찾지 못했어요.','No records for this date were found in the latest 100 entries.')
     : t('조회한 기록에 이날 내역이 없어요.','No records for this date in this selection.')}
   action={recordsLink}
 /> : <>
   {visible.rows.length>0&&<>
     <p className={styles.summary}>{t(`${visible.date} · ${visible.rows.length}건 · 매매 ${visible.rows.filter(r=>r.eventKind==='trade').length}건`,`${visible.date} · ${visible.rows.length} records · ${visible.rows.filter(r=>r.eventKind==='trade').length} trades`)}</p>
     {visible.rowLimitExceeded&&<p className={styles.muted}>{t('선택 범위의 최근 100건 중 이날 기록만 표시해요.','Showing matches from the latest 100 records across this scope.')}</p>}
     {needsReview>0&&<CairnStatus as="p" role="status">{t(`이날 기록 ${needsReview}건의 근거를 확인해 주세요.`,`Check the evidence for ${needsReview} records on this date.`)}</CairnStatus>}
     <EventTable rows={visible.rows}/>
   </>}
   {recordsLink}
 </>}
 {visible.state==='unavailable'&&<CairnButton variant="secondary" type="button" onClick={()=>startTransition(()=>router.refresh())}>{t('이벤트 다시 조회','Reload events')}</CairnButton>}
 <InfoDisclosure className={styles.evidence} summary={t('조회 범위와 날짜 기준','Coverage and dates')}>
   <FactList rows={[
     {label:t('기록일','Record date'),value:t('저장된 날짜 기준이에요. 기록 시각과 체결 시각은 다를 수 있어요.','The saved date is used. Recording and execution times can differ.')},
     {label:t('조회 범위','Coverage'),value:t('선택 범위에서 최근 100건까지 · 매매와 종목 추가·제외','Up to 100 recent trades and holding additions or removals across this scope')},
     {label:t('대상 계좌','Accounts'),value:visible.includedAccounts.join(', ')||t('확인 전','Unconfirmed')},
     {label:t('금액','Amount'),value:t('저장된 원화 금액','Saved amounts in KRW')},
   ]}/>
   <InfoDisclosure summary={t('기술 정보','Technical details')}>
     <p>{t('모델의 숫자와 밀리초 단위 UTC 시각을 표시해요. 원본 소수나 밀리초 이하의 정밀도는 제공되지 않아요.','Model numbers and UTC milliseconds are shown. Source decimal and submillisecond precision is unavailable.')}</p>
     {visible.readAt&&<p>{t('조회 시각','Read at')} {visible.readAt}</p>}
     {visible.rows.length>0&&<EventEvidence rows={visible.rows}/>}
   </InfoDisclosure>
 </InfoDisclosure>
 </section></BetaShell>;
}
