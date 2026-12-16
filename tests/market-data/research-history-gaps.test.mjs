import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {importWithPorts} from '../helpers/import-with-ports.mjs';
import {normalizeCollectionJobs} from '../../src/lib/market-data/collection-policy.ts';

const [planner]=await importWithPorts(['src/lib/market-data/research-history-gaps.ts'],{});
const serviceDate='2026-12-13';
test('only a dedicated history wake plans research after recent work, and still drains if planning fails',async()=>{
  const calls=[];
  let installed=false;
  const [collector]=await importWithPorts(['src/lib/market-data/close-gap-collection.ts'],{
    '@/db/client':{sqlClient:{query:async sql=>{
      if(sql.includes('with active as')){calls.push('research');throw Error('test_planning_error');}
      if(sql.includes('to_regclass'))return [{installed}];
      if(sql.includes('from cairn_market.simulation_prices'))return [{
        market:'korea',currency:'KRW',ticker:'123456',date:'2026-12-11',is_sample:false,
        close_price:100,adjusted_close_price:97,adjusted_close_provider:'kis',
        adjusted_close_basis:'provider_adjusted_close_v1',adjusted_close_source:'kis_domestic_itemchartprice:adjusted_v1',
        provider_symbol:'123456',provider_exchange:'KRX',fetched_at:now,adjusted_close_fetched_at:now,
      }];
      return sql.includes('from assets')?[{market:'korea',currency:'KRW',ticker:'123456'}]:[];
    }}},
    '@/lib/market-data/collection-queue':{
      enqueueFinalUsCloses:async()=>assert.fail('no US listings'),
      enqueueRawCloseCollection:async()=>calls.push('raw'),
      enqueueMarketCollection:async()=>calls.push('paired'),
      enqueueResearchHistory:async()=>assert.fail('no research despite failed planning'),
    },
    '@/lib/market-data/collection-worker':{
      scheduleMarketCollection:()=>assert.fail('unexpected schedule'),
      drainMarketCollection:async()=>{calls.push('drain');return {status:'idle'};},
    },
  });
  const now=new Date('2026-12-13T05:15:00Z');
  await collector.runRecentCloseCollection({now});
  assert.deepEqual(calls.splice(0),['raw','paired','drain']);
  const result=await collector.runRecentCloseCollection({now,includeResearchHistory:true});
  assert.deepEqual(calls.splice(0),['raw','paired','research','drain']);
  assert.equal(result.researchPlanningFailed,true);
  installed=true;
  await collector.runRecentCloseCollection({now});
  assert.deepEqual(calls,['drain'],'a stored companion avoids duplicate recent history requests');
});
test('a provisional raw receipt still needs a paired refresh after the adjusted price was confirmed',async()=>{
  const now=new Date('2026-12-16T05:15:00Z');
  const target={market:'us',currency:'USD',ticker:'TEST'};
  const price={...target,date:'2026-12-15',is_sample:false,provider_symbol:'TEST',provider_exchange:'AMS',
    close_price:105,source:'kis_overseas_dailyprice:AMS',fetched_at:'2026-12-16T01:10:00Z',
    adjusted_close_price:95,adjusted_close_basis:'provider_adjusted_close_v1',adjusted_close_provider:'kis',
    adjusted_close_source:'kis_overseas_dailyprice:AMS:adjusted_v1',adjusted_close_fetched_at:'2026-12-16T05:02:00Z'};
  const jobs=[];
  const [collector]=await importWithPorts(['src/lib/market-data/close-gap-collection.ts'],{
    '@/db/client':{sqlClient:{query:async sql=>{
      if(sql.includes('to_regclass'))return [{installed:false}];
      if(sql.includes('from assets'))return [target];
      if(sql.includes('min(date)'))return [{...target,first_date:price.date}];
      return [price];
    }}},
    '@/lib/market-data/collection-queue':{
      enqueueRawCloseCollection:async()=>assert.fail('the raw row already exists'),
      enqueueFinalUsCloses:async batch=>jobs.push(...batch),
      enqueueMarketCollection:async()=>assert.fail('do not widen the provisional day'),
      enqueueResearchHistory:async()=>assert.fail('unexpected research job'),
    },
    '@/lib/market-data/collection-worker':{scheduleMarketCollection:()=>assert.fail('unexpected schedule'),drainMarketCollection:async()=>({status:'idle'})},
  });
  await collector.runRecentCloseCollection({now});
  assert.deepEqual(jobs.splice(0),[{ticker:target.ticker,priceDate:price.date}]);
  await collector.runRecentCloseCollection({now:new Date('2026-12-16T04:59:59Z')});
  assert.deepEqual(jobs,[]);
  price.fetched_at='2026-12-16T05:01:00Z';
  await collector.runRecentCloseCollection({now});
  assert.deepEqual(jobs,[]);
});
test('bounded history recovery uses 505 local close dates and respects owned holdings, prior work and protected rows',async()=>{
  const pg=new PGlite();
  try {
    const query=async(sql,params)=>(await pg.query(sql,params)).rows;
    const plan=()=>planner.researchHistoryGaps(query,serviceDate);
    await assert.rejects(planner.researchHistoryGaps(query,'2028-01-02'),/research_calendar_unavailable/);
    assert.ok(planner.researchSessions('us',serviceDate,true).length>2400);
    const dates=planner.researchSessions('us',serviceDate);
    assert.equal(dates.length,505);
    assert.equal(dates.at(-1),'2026-12-11');
    assert.equal(planner.researchSessions('korea',serviceDate).length,505);
    await pg.exec(`
      create table accounts(id int,canonical_owner_user_id int,is_active boolean,account_type text);
      create table app_users(id int,status text,role text);
      create table assets(account_id int,canonical_owner_user_id int,market text,currency text,ticker text,
        quantity int,asset_type text,archived_at timestamp);
      create table asset_price_snapshots(market text,currency text,ticker text,date date,source text,
        provider_symbol text,provider_exchange text,is_sample boolean,close_price numeric,adjusted_close_price numeric,
        adjusted_close_provider text default 'kis',adjusted_close_basis text default 'provider_adjusted_close_v1',
        adjusted_close_source text default 'kis_overseas_dailyprice:NAS:adjusted_v1',adjusted_close_fetched_at timestamp default now());
      create table market_collection_jobs(ticker text,market text,key text,start_date date,end_date date,status text default 'done',last_code text);
      create table market_data_sync_runs(job_type text,metadata_json jsonb);
      insert into app_users values(1,'active','user'),(2,'disabled','admin');
      insert into accounts values(1,1,true,'brokerage'),(2,2,true,'brokerage');
      insert into assets values(1,1,'us','USD','X',1,'etf',null),(1,1,'us','USD','X',2,'etf',null),
        (2,2,'us','USD','INACTIVE',1,'stock',null),(1,1,'us','USD','SOLD',0,'stock',null),
        (1,2,'us','USD','WRONG',1,'stock',null),(1,1,'us','USD','HIDDEN',1,'etf',now());
    `);
    await query(`insert into asset_price_snapshots select distinct market,currency,ticker,d,
      'kis_overseas_dailyprice:NAS',ticker,'NAS',false,100,100 from assets cross join unnest($1::date[]) d`,[dates.slice(-91)]);
    const gaps=await plan();
    assert.deepEqual(await planner.researchHistoryGaps(query,serviceDate,false,true),gaps);
    assert.deepEqual(gaps.map(row=>row.ticker),['X']);
    assert.equal(gaps[0].endDate,dates.at(-92));
    const [job]=normalizeCollectionJobs(gaps);
    await query('insert into market_collection_jobs values($1,$2,$3,$4,$5)',[job.ticker,job.market,job.key,job.startDate,job.endDate]);
    assert.deepEqual(await plan(),[]);
    await pg.exec('truncate market_collection_jobs');
    await query(`insert into asset_price_snapshots values('us','USD','X',$1,'yahoo',null,null,false,100,null)`,[job.startDate]);
    assert.deepEqual(await plan(),[]);
    await pg.exec(`create schema cairn_market;
      create view cairn_market.simulation_prices as select * from asset_price_snapshots;
      create view cairn_market.unbound_imports as select market,currency,ticker,date from asset_price_snapshots where source='yahoo';`);
    assert.equal((await plan())[0].endDate,dates.at(-92),'a separate KIS pair can supplement unbound imports');
    await query("insert into market_collection_jobs values($1,$2,$3,$4,$5,'failed','paired_history_protected_v2')",
      [job.ticker,job.market,job.key,job.startDate,job.endDate]);
    assert.deepEqual(await plan(),[],'a protected window needs independent conflict evidence');
    const conflict={reason:'protected_existing_provenance',candidate:{ticker:job.ticker,market:job.market,priceDate:job.startDate}};
    await query("insert into market_data_sync_runs values('kis_paired_history_conflict',$1)",
      [JSON.stringify({claimKey:job.key,comparisons:[conflict]})]);
    assert.equal((await plan())[0].endDate,job.endDate);
    await pg.exec("update market_collection_jobs set key=key||':research_v1'");
    assert.deepEqual(await plan(),[],'no second attempt against a protected research window');
    await pg.exec("truncate market_collection_jobs");
    await pg.exec("update asset_price_snapshots set source='manual' where source='yahoo'");
    assert.deepEqual(await plan(),[],'manual observations still block their bucket');
    await pg.exec("delete from asset_price_snapshots where source='manual'");
    await query(`insert into asset_price_snapshots select 'us','USD','X',d,'kis_overseas_dailyprice:NAS','X','NAS',false,100,100
      from unnest($1::date[]) d`,[dates.slice(0,-91)]);
    assert.deepEqual(await plan(),[]);
    await query("update asset_price_snapshots set adjusted_close_price=null where date=$1 and ticker='X'",[dates[200]]);
    assert.equal((await plan())[0].endDate,dates[200]);
    await pg.exec(`insert into assets select 1,1,'us','USD','T'||n,1,'etf',null from generate_series(1,50) n;
      insert into asset_price_snapshots select market,currency,ticker,'2026-10-13','kis_overseas_dailyprice:NAS',
      ticker,'NAS',false,100,null from assets where ticker like 'T%'`);
    assert.equal(normalizeCollectionJobs(await plan()).length,4);
    await pg.exec(`insert into market_collection_jobs select 'OLD'||n,'us','kis:history:paired_v1:OLD'||n,'2026-08-01','2026-09-01','pending'
      from generate_series(1,4) n`);
    assert.deepEqual(await plan(),[]);
  } finally {await pg.close();}
});
