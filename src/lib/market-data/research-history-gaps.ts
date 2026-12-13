import { simulationExpectedServiceDates } from '../shared-domain/simulation-market-calendar.ts';
import { SIMULATION_MARKET_PERIOD_POLICY } from '../shared-domain/simulation-research-horizon.ts';
import { shiftRiskDate } from '../shared-domain/portfolio-risk-calendar.ts';
import { MARKET_COLLECTION_POLICY, type CollectionInput } from './collection-policy.ts';
import { CLOSE_GAP_LOOKBACK_DAYS } from './close-gap-policy.ts';

// Once per history cron, inspect a rotating sample of shared instrument keys.
// Leave both the daily work and the provider's pacing/claim policy unchanged.
export const RESEARCH_HISTORY_LIMITS = { instruments: 32, windows: 4 } as const;

export function researchSessions(market: 'korea' | 'us', serviceDate: string, long=false) {
  if(long)return simulationExpectedServiceDates([market],'2015-12-21',serviceDate).map(day=>shiftRiskDate(day,-1));
  const count = Math.max(...SIMULATION_MARKET_PERIOD_POLICY.allowedSteps) + 1;
  return simulationExpectedServiceDates([market], shiftRiskDate(serviceDate, -800), serviceDate)
    .slice(-count).map(day => shiftRiskDate(day, -1));
}

type Query = (statement: string, parameters: unknown[]) => Promise<Record<string, unknown>[]>;

export async function hasHistoryCompanions(query: Query) {
  return (await query("select to_regclass('cairn_market.simulation_prices') is not null as installed", []))[0]?.installed === true;
}

// Reconsider a protected window only if every recorded conflict was with an
// import which is still unbound. Never reset the original terminal job.
const recoverableImport = `j.status='failed' and j.last_code='paired_history_protected_v2'
  and right(j.key,12)<>':research_v1'
  and (select bool_and(coalesce(d->>'reason' in ('protected_existing_provenance','provider_identity_mismatch')
    and d#>>'{candidate,ticker}'=j.ticker and d#>>'{candidate,market}'=j.market
    and exists(select 1 from history h where h.market=j.market and h.ticker=j.ticker
      and h.day::text=d#>>'{candidate,priceDate}' and h.unbound),false))
    from market_data_sync_runs r cross join lateral jsonb_array_elements(r.metadata_json->'comparisons') d
    where r.job_type='kis_paired_history_conflict' and r.metadata_json->>'claimKey'=j.key) is true`;

// Look back only one additional bucket beyond the first known observation.
// A failed extension must not lead to probing every year before an IPO.
// Queue history also covers shorter overlapping requests and protected conflicts.
// Leave at most four older paired jobs pending across multiple scheduled wakes.
export async function researchHistoryGaps(query: Query, serviceDate: string, installed?: boolean, long=false): Promise<CollectionInput[]> {
  const korea = researchSessions('korea', serviceDate,long);
  const us = researchSessions('us', serviceDate,long);
  if (!korea.length || !us.length) throw new Error('research_calendar_unavailable');
  // Only the market-service role can see these views. A legacy import can be
  // supplemented after a KIS pair has independently established the listing.
  const companions = installed ?? await hasHistoryCompanions(query);
  const prices = companions ? 'cairn_market.simulation_prices' : 'asset_price_snapshots';
  const lower=long?`case when (t.market,t.ticker) in (('korea','069500'),('us','VOO'))
    then least(($3::date[])[1],($4::date[])[1])
    when t.market='korea' then $8::date else $9::date end`:"least(($3::date[])[1],($4::date[])[1])";
  const eligible = companions ? `p.provider_symbol is null and exists (
    select 1 from cairn_market.unbound_imports u
    where (u.market,u.currency,u.ticker,u.date)=(p.market,p.currency,p.ticker,p.date))` : 'false';
  const rows = await query(`
    with active as (
      select distinct upper(trim(a.ticker)) as ticker,a.market,a.currency
      from assets a join accounts c on c.id=a.account_id and c.canonical_owner_user_id=a.canonical_owner_user_id
      join app_users u on u.id=c.canonical_owner_user_id and u.status='active' and u.role in ('user','admin')
      where c.is_active and c.account_type<>'cash' and a.archived_at is null and a.quantity>0
      and a.asset_type in ('stock','etf','pension','commodity')
      and upper(trim(a.ticker)) ~ '^[A-Z0-9][A-Z0-9.-]{0,19}$'
      and (a.market='us' and a.currency='USD' or a.market='korea' and a.currency='KRW')
    ), rotating as (
      select * from active order by md5(ticker||market||$1::text) limit $2
    ), targets as materialized (
      select * from rotating
      ${long?"union values ('069500','korea','KRW'), ('VOO','us','USD')":""}
    ), sessions as (
      select 'korea' as market, unnest($3::date[]) as day union all
      select 'us', unnest($4::date[])
    ), history as materialized (
      select t.*,p.date as day, p.adjusted_close_price is null as needs_pair, (${eligible}) as unbound,
        (p.is_sample=false and p.close_price>0 and p.provider_symbol=t.ticker and
        (p.adjusted_close_price is null or (p.adjusted_close_provider='kis'
          and p.adjusted_close_basis='provider_adjusted_close_v1'
          and right(p.adjusted_close_source,12)=':adjusted_v1' and p.adjusted_close_fetched_at is not null)) and
        (t.market='korea' and p.provider_exchange='KRX'
           and p.source in ('kis_domestic_itemchartprice','kis_domestic_itemchartprice:raw_v2')
         or t.market='us' and p.provider_exchange in ('NAS','NYS','AMS')
           and p.source in ('kis_overseas_dailyprice:'||p.provider_exchange,
             'kis_overseas_dailyprice:'||p.provider_exchange||':raw_v2'))) is true as compatible
      from targets t join ${prices} p using(market,currency,ticker)
      where p.date between (${lower})-$5::int and $1::date
    ), gaps as (
      select t.*,s.day, s.day-((s.day-date '1970-01-01') % $5::int) as bucket,
        min(h.day) filter(where h.compatible) over(partition by t.market,t.ticker) as first_close,
        h.day is null or (h.compatible and h.needs_pair) or
          (h.unbound and bool_or(h.compatible and not h.needs_pair) over(partition by t.market,t.ticker)) as missing
      from targets t join sessions s using(market)
      left join history h on (h.ticker,h.market,h.currency,h.day)=(t.ticker,t.market,t.currency,s.day)
      where s.day>=(${lower})
    ), bounded as (
      select *,max(day) filter(where day<first_close and day<=$6::date) over(partition by market,ticker) as prior_day
      from gaps where first_close is not null
    ), candidates as (
      select market,currency,ticker,max(day) as day,bucket
      from bounded where missing and day<=$6::date and (day>=first_close or day=prior_day)
      group by market,currency,ticker,bucket
    ), selected as (
      select distinct on (c.market,c.ticker) c.* from candidates c
      where not exists (select 1 from history h where h.market=c.market and h.ticker=c.ticker
        and h.day between c.bucket and c.day and not h.compatible and not h.unbound)
      and not exists (select 1 from market_collection_jobs j
        where j.ticker=c.ticker and j.market=c.market and starts_with(j.key,'kis:history:paired_v1:')
          and j.start_date<=c.day and j.end_date>=c.bucket
          and (${companions ? recoverableImport : 'false'}) is not true)
      order by c.market,c.ticker,c.day desc
    )
    select ticker,market,currency,day::text as date from selected
    order by day desc,md5(ticker||market||$1::text)
    limit (select greatest(0,$7::int-count(*)) from market_collection_jobs
      where status in ('pending','running') and end_date<=$6::date
        and starts_with(key,'kis:history:paired_v1:'))`,
  [serviceDate, RESEARCH_HISTORY_LIMITS.instruments, korea, us, MARKET_COLLECTION_POLICY.historyWindowDays,
    shiftRiskDate(serviceDate, -CLOSE_GAP_LOOKBACK_DAYS - 1), RESEARCH_HISTORY_LIMITS.windows,
    ...(long?[korea.at(-505),us.at(-505)]:[])]);
  // A single end date expands to the queue's fixed bucket start. Never merge
  // disjoint gaps into a full two-year download.
  return rows.map(row => ({kind:'history',ticker:String(row.ticker),market:String(row.market),
    currency:String(row.currency),startDate:String(row.date),endDate:String(row.date)}));
}
