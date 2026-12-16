import 'server-only';
import { sqlClient } from '@/db/client';
import { enqueueFinalUsCloses, enqueueRawCloseCollection, enqueueMarketCollection, enqueueResearchHistory } from './collection-queue';
import { drainMarketCollection, scheduleMarketCollection } from './collection-worker';
import { closeIdentity, planCloseGapJobs, type CloseInstrument } from './close-gap-policy';
import { closeCalendarReferenceDateForAsset, resolveSnapshotCycle } from '../snapshots/market-calendar';
import { isFinalizedKisPriceEvidence } from '../shared-domain/market-data/kis-history-finalization';
import { hasHistoryCompanions, researchHistoryGaps } from './research-history-gaps';
import { forecastEnabled } from '../forecast/enabled';

export function scheduleRecentCloseCollection(deadline: number){
  scheduleMarketCollection(()=>runRecentCloseCollection({deadline}));
}
/** Machine authority: derive a shared, deduplicated universe from active accounts.
 * Independent of valuation preflight, account cash, UI visits, and cycle claims.
 * The durable queue retains provider failures for the next scheduled invocation. */
export async function runRecentCloseCollection({now=new Date(),deadline=Date.now()+120000,includeResearchHistory=false}:{
  now?:Date;deadline?:number;includeResearchHistory?:boolean
}={}){
  const rows=await sqlClient.query(`select distinct upper(trim(a.ticker)) as ticker,a.market,a.currency
    from assets a join accounts c on c.id=a.account_id and c.canonical_owner_user_id=a.canonical_owner_user_id
    where c.is_active and c.account_type<>'cash' and a.archived_at is null and a.ticker is not null
    and a.asset_type in ('stock','etf','pension','commodity')
    and (a.market='us' and a.currency='USD' or a.market='korea' and a.currency='KRW')`);
  const longResearch=includeResearchHistory&&forecastEnabled();
  if(longResearch)for(const instrument of [{market:'korea',currency:'KRW',ticker:'069500'},{market:'us',currency:'USD',ticker:'VOO'}]){
    if(!rows.some(row=>row.market===instrument.market&&row.ticker===instrument.ticker&&row.currency===instrument.currency))rows.push(instrument);
  }
  const first=await sqlClient.query(`select ticker,market,currency,min(date)::text as first_date from asset_price_snapshots
    where is_sample=false and close_price>0 and source like 'kis_%' group by ticker,market,currency`);
  const earliest=new Map(first.map(p=>[closeIdentity(p as CloseInstrument,''),String(p.first_date)]));
  // No pre-listing inference: new instruments start at their first known close.
  const targets=(rows as CloseInstrument[]).map(t=>({...t,firstCloseDate:earliest.get(closeIdentity(t,''))??
    closeCalendarReferenceDateForAsset(t,resolveSnapshotCycle(now).snapshotDate)}));
  const companions=await hasHistoryCompanions((query,params)=>sqlClient.query(query,params));
  // Primary keys are unchanged. Raw coverage still uses key presence only.
  const prices=await sqlClient.query(`select ticker,market,currency,date::text,close_price,source,is_sample,
    adjusted_close_price,adjusted_close_basis,adjusted_close_provider,adjusted_close_source,adjusted_close_fetched_at,
    provider_symbol,provider_exchange,fetched_at from ${companions?'cairn_market.simulation_prices':'asset_price_snapshots'}
    where date between ($1::date-interval '45 days') and $1::date`,[now.toISOString().slice(0,10)]);
  const present=new Set(prices.map(p=>closeIdentity(p as CloseInstrument,String(p.date))));
  const jobs=planCloseGapJobs(targets,present,now);
  for(let i=0;i<jobs.length;i+=40)await enqueueRawCloseCollection(jobs.slice(i,i+40));
  // Research needs the provider-adjusted companion as well as the raw close.
  // Earlier paired writes could leave the provisional US raw receipt intact
  // when the price matched. The adjusted receipt cannot stand in for the raw one.
  const pairedPresent=new Set(prices.filter(p=>p.is_sample===false && Number(p.close_price)>0 &&
    Number(p.adjusted_close_price)>0 && p.adjusted_close_basis==='provider_adjusted_close_v1' &&
    p.adjusted_close_provider==='kis' && String(p.adjusted_close_source).endsWith(':adjusted_v1') &&
    p.adjusted_close_fetched_at && p.provider_symbol && p.provider_exchange && p.fetched_at &&
    (p.market!=='us' || isFinalizedKisPriceEvidence({market:p.market,currency:String(p.currency),priceDate:String(p.date)},p.fetched_at as Date)) &&
    isFinalizedKisPriceEvidence({market:String(p.market),currency:String(p.currency),priceDate:String(p.date)},p.adjusted_close_fetched_at as Date)
  ).map(p=>closeIdentity(p as CloseInstrument,String(p.date))));
  const serviceDate = resolveSnapshotCycle(now).snapshotDate;
  const finals: { ticker: string; priceDate: string }[] = [];
  for (const target of targets) {
    if (target.market !== 'us' || target.currency !== 'USD' || !/^[A-Z0-9][A-Z0-9.-]{0,19}$/.test(target.ticker)) continue;
    const priceDate = closeCalendarReferenceDateForAsset(target, serviceDate);
    const key = closeIdentity(target, priceDate);
    if (priceDate < target.firstCloseDate || pairedPresent.has(key)) continue;
    // Never enqueue the provisional day into an earlier 90-day bucket. The
    // afternoon wake uses an isolated claim, including when the raw row is absent.
    pairedPresent.add(key);
    if (isFinalizedKisPriceEvidence({ ...target, priceDate }, now)) finals.push({ ticker: target.ticker, priceDate });
  }
  for (let i=0; i<finals.length; i+=40) await enqueueFinalUsCloses(finals.slice(i,i+40));
  const pairedJobs=planCloseGapJobs(targets,pairedPresent,now).map(job=>({
    kind:'history' as const,ticker:job.ticker,market:job.market,currency:job.currency,
    startDate:job.startDate!,endDate:job.endDate!,
  }));
  for(let i=0;i<pairedJobs.length;i+=40)await enqueueMarketCollection(pairedJobs.slice(i,i+40));
  let researchQueuedCount=0, researchPlanningFailed=false;
  if(includeResearchHistory && deadline-Date.now()>15000){
    try {
      const gaps=await researchHistoryGaps((query,params)=>sqlClient.query(query,params),resolveSnapshotCycle(now).snapshotDate,companions,longResearch);
      if(gaps.length)researchQueuedCount=(await enqueueResearchHistory(gaps)).queuedCount;
    } catch {
      // A research-planning failure must never strand the recent closes.
      researchPlanningFailed=true;
    }
  }
  const remaining=Math.min(120000,deadline-Date.now());
  const result=remaining>=5000 ? await drainMarketCollection({partition:{provider:'kis',historyOnly:true},budgetMs:remaining,maximumJobs:40}):{status:'deferred'};
  return {queuedCount:jobs.length,pairedQueuedCount:pairedJobs.length+finals.length,researchQueuedCount,researchPlanningFailed,...result};
}
