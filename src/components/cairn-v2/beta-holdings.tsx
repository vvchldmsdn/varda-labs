'use client';
import { useVisitChoice } from "./visit-context";
import { useI18n } from "@/components/i18n/locale-provider";
import { Button as CairnButton, EmptyState, ActionContent, ActionGroup, FactList, InfoDisclosure, Status as CairnStatus } from "@/components/cairn-ui";

import { DetailHeader } from './ui/molecules';
import Link from 'next/link';
import {useLayoutEffect,useTransition} from 'react';
import {useSearchParams,useRouter} from 'next/navigation';
import {domainQueryContext} from '@/lib/cairn-v2/read-service';
import {blankHoldings,holdingsKey,holdingsHref,type HoldingsRead} from '@/lib/cairn-v2/holding-contract';
import {blankDomainView} from '@/lib/cairn-v2/read-contract';
import {betaHref,betaReadHref} from '@/lib/cairn-v2/navigation';
import {BetaShell} from './beta-shell';
import {useBetaReadFreshness} from './beta-provider';
import {CairnSelect} from './reused/cairn-select';
import {HoldingsTable} from './holdings-table';
import styles from './holdings.module.css';

export function BetaHoldings({read}:{read:HoldingsRead}) {
  const {t}=useI18n();
  const search=useSearchParams(),router=useRouter(),context=domainQueryContext(search.toString()),freshness=useBetaReadFreshness();
  const [pending,startTransition]=useTransition(),observed=freshness?.observed,epoch=freshness?.epoch;
  useLayoutEffect(()=>{observed?.(read.readReceipt,read.readEpoch)},[read.readReceipt,read.readEpoch,observed,epoch]);
  const visible=pending||holdingsKey(context)!==read.queryKey||freshness?.store.blocked(read.readReceipt,read.readEpoch)?blankHoldings(context,'loading','사용자·범위·통화를 다시 확인하는 중'):read;
  const [filter,setFilter]=useVisitChoice('holding-filter','active');
  const active=visible.rows.filter(row=>row.archivedAt===null),archived=visible.rows.filter(row=>row.archivedAt!==null);
  const rows=filter==='active'?active:filter==='archived'?archived:visible.rows;
  const navigate=(next:typeof context)=>startTransition(()=>router.push(holdingsHref(next,freshness?.store.pendingEpoch()),{scroll:false}));
  const shell=blankDomainView(visible.state==='loading'?'loading':visible.state==='unauthorized'?'unauthorized':'ready',visible.message);shell.domain!.scopes=visible.scopes;
  const readable=visible.state==='ready'||visible.state==='partial';
  return <BetaShell context={context} setContext={navigate} readView={shell} workspace="holdings" originalPath="/portfolio/holdings">
    <section className={styles.workspace} id="stored-holdings" data-holdings-state={visible.state}>
      <DetailHeader title="보유종목" description={<>저장된 수량·가격 기준{context.currency==='USD'?' · USD로 재환산하지 않습니다.':''}</>} />
      {!readable&&<CairnStatus as="p" role="status">{visible.message}</CairnStatus>}
      {readable&&<>
        <div className={styles.filter}><CairnSelect label="보유 기록 보기" value={filter} options={[{value:'active',label:'보유 중'},{value:'archived',label:'보관 기록'},{value:'all',label:'확인 기록 전체'}]} onValueChange={next=>{if(['active','archived','all'].includes(next))setFilter(next)}}/>
        </div>
        {visible.excludedHoldingCount>0&&<CairnStatus as="p" role="status">
          {t(`확인된 보유 ${active.length}건 · 확인 필요 ${visible.excludedHoldingCount}건`,`${active.length} confirmed holdings · ${visible.excludedHoldingCount} need review`)}
        </CairnStatus>}
        {visible.excludedHoldingCount>0&&<CairnButton variant="secondary" type="button" onClick={()=>startTransition(()=>router.refresh())}>{t("보유 자료 다시 확인","Recheck holdings")}</CairnButton>}
        {rows.length ? <HoldingsTable rows={rows}/> : <EmptyState
          title={visible.excludedHoldingCount>0
            ? t("선택한 조건에서 확인된 기록이 없어요.","No confirmed records match this filter.")
            : t("선택한 조건의 보유 기록이 없어요.","No holdings match this filter.")}
          action={visible.rows.length>0&&<CairnButton type="button" variant="secondary" onClick={()=>setFilter('all')}>{t("확인 기록 전체 보기","Show all confirmed records")}</CairnButton>}
        />}
      </>}
      {visible.state==='unavailable'&&<CairnButton variant="secondary" className={styles.retry} type="button" onClick={()=>startTransition(()=>router.refresh())}>보유 근거 다시 조회</CairnButton>}
      <ActionGroup label="관련 자산"><Link prefetch={false} href={betaReadHref(betaHref('/beta/portfolio/structure',context),freshness?.store.pendingEpoch())}>
        <ActionContent title="현재 보유 평가·비중 보기" />
      </Link></ActionGroup>
      <InfoDisclosure summary="포함 범위와 읽기 기준" className={styles.evidence}>
        <FactList rows={[
          {label:"대상",value:"활성 계좌 · 계좌와 보유 기록별 표시"},
          {label:"범위 기준일",value:visible.serviceDate??"확인 전"},
          {label:"저장 가격",value:"등록 통화 기준"},
          {label:"조회 시각",value:visible.readAt??"확인 전"}
        ]}/>
        <p>보관하면 목록에서만 숨겨요. 원본 수량·가격과 변경 시각은 종목별 기록 근거에서 확인할 수 있어요.</p>
      </InfoDisclosure>
    </section>
  </BetaShell>;
}
