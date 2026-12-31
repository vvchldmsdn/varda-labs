import {readFileSync} from 'node:fs';
import {it} from 'node:test';import assert from 'node:assert/strict';import {PGlite} from '@electric-sql/pglite';import {writeKisPairedHistory} from '../src/lib/market-data/kis-paired-history-write.ts';
it('persists the existing and candidate raw evidence in the same paired-write statement',async()=>{
 const db=new PGlite();try{
 await db.exec(`create role varda_tenant_app;create table market_collection_jobs(key text,claim_token uuid,status text,leased_until timestamptz,ticker text,market text,currency text,start_date date,end_date date);
 create table asset_price_snapshots(id serial,legacy_base44_id text,ticker text,market text,currency text,date date,close_price numeric,close_price_krw numeric,fx_rate numeric,updated_at timestamptz,adjusted_close_price numeric,adjusted_close_basis text,adjusted_close_provider text,adjusted_close_source text,adjusted_close_fetched_at timestamptz,provider_symbol text,provider_exchange text,fetched_at timestamptz,source text,is_sample boolean,unique(market,currency,ticker,date));
 create table market_data_sync_runs(id serial,job_type text,mode text,status text,started_at timestamptz,finished_at timestamptz,source text,requested_count int,success_count int,failed_count int,metadata_json jsonb);`);
 await db.exec(readFileSync(new URL('../scripts/lib/install-kis-history-pairs.sql',import.meta.url),'utf8'));
 await db.exec("set role varda_tenant_app");
 for (const name of ["kis_history_pairs","unbound_imports","simulation_prices"]) {
   await assert.rejects(db.query("select * from cairn_market."+name+" limit 1"), /permission denied/);
 }
 await db.exec("reset role");
 const claim={key:'kis:history:paired_v1:test',claimToken:'11111111-1111-4111-8111-111111111111'};
 await db.query("insert into market_collection_jobs values($1,$2,'running',now()+interval '1 hour','SYN','us','USD','2026-07-31','2026-07-31')",[claim.key,claim.claimToken]);
 const row={ticker:'SYN',market:'us',currency:'USD',priceDate:'2026-07-31',closePrice:'100',adjustedClosePrice:'99',adjustedCloseBasis:'provider_adjusted_close_v1',adjustedCloseProvider:'kis',adjustedCloseSource:'kis_overseas_dailyprice:NAS:adjusted_v1',adjustedCloseFetchedAt:new Date('2026-08-01T12:00:00Z'),providerSymbol:'SYN',providerExchange:'NAS',fetchedAt:new Date('2026-08-01T12:00:00Z'),source:'kis_overseas_dailyprice:NAS:raw_v2',status:'ok',isSample:false};
 const query=async(q,p)=>(await db.query(q,p)).rows;
 assert.equal((await writeKisPairedHistory(query,claim,[row])).insertedCount,1);
 const mismatch=await writeKisPairedHistory(query,claim,[{...row,closePrice:'101'}]);assert.equal(mismatch.conflictCount,1);assert.equal(mismatch.results[0].reason,'raw_revision_requires_matching_requery');
 const evidence=(await db.query('select metadata_json from market_data_sync_runs')).rows[0].metadata_json.comparisons[0];assert.equal(Number(evidence.existing.closePrice),100);assert.equal(Number(evidence.candidate.closePrice),101);assert.equal(evidence.existing.providerSymbol,'SYN');assert.equal(evidence.existing.providerExchange,'NAS');
 assert.equal(Number((await db.query('select close_price from asset_price_snapshots')).rows[0].close_price),100);
 const legacy = {...row, priceDate:'2026-07-30',closePrice:'83',adjustedClosePrice:'77'};
 await db.exec(`insert into asset_price_snapshots(ticker,market,currency,date,close_price,adjusted_close_price,is_sample,source,legacy_base44_id)
 values ('SYN','us','USD','2026-07-30',91,90,false,'yahoo','legacy')`);
 assert.equal((await writeKisPairedHistory(query,claim,[legacy],[],true)).conflictCount,1);
 await db.exec("update market_collection_jobs set start_date='2026-07-30'");
 assert.equal((await writeKisPairedHistory(query,claim,[legacy],[],true)).insertedCount,1);
 const pair=(await db.query("select * from cairn_market.simulation_prices where date='2026-07-30'")).rows;
 assert.equal(pair.length,1);
 assert.equal(Number(pair[0].close_price),83);
 assert.equal(Number(pair[0].adjusted_close_price),77);
 assert.equal(pair[0].adjusted_close_source,legacy.adjustedCloseSource);
 assert.equal(Number((await db.query("select close_price from asset_price_snapshots where date='2026-07-30'")).rows[0].close_price),91);
 assert.equal((await writeKisPairedHistory(query,claim,[{...legacy,adjustedClosePrice:'80'}],[],true)).conflictCount,1);
 for(const [market,currency,source,eligible] of [
   ['us','USD','kis_overseas_dailyprice',true],['us','USD','kis_backfill',true],
   ['korea','KRW','naver_sise_json_backfill',true],['korea','KRW','kis_backfill',true],
   ['us','USD','naver_sise_json_backfill',false],['korea','KRW','kis_overseas_dailyprice',false],
   ['us','KRW','kis_backfill',false],['us','USD','manual',false],
 ]) {
   await db.query("update asset_price_snapshots set market=$1,currency=$2,source=$3 where date='2026-07-30'",[market,currency,source]);
   const eligibleRow=async()=> (await db.query("select count(*)::int as n from cairn_market.unbound_imports where date='2026-07-30'")).rows[0].n;
   assert.equal(await eligibleRow(),Number(eligible));
   if(eligible) for(const field of ['provider_symbol','adjusted_close_basis']){
     await db.exec("update asset_price_snapshots set "+field+"='known' where date='2026-07-30'");
     assert.equal(await eligibleRow(),0);
     await db.exec("update asset_price_snapshots set "+field+"=null where date='2026-07-30'");
   }
 }
 await db.exec("update asset_price_snapshots set source='manual' where date='2026-07-30'");
 assert.equal(Number((await db.query("select close_price from cairn_market.simulation_prices where date='2026-07-30'")).rows[0].close_price),91);
 assert.equal((await writeKisPairedHistory(query,claim,[legacy],[],true)).conflictCount,1);
 await db.query("update market_collection_jobs set leased_until=now()-interval '1 second'");assert.equal((await writeKisPairedHistory(query,claim,[row])).failedCount,1);assert.equal((await db.query('select * from market_data_sync_runs')).rows.length,4);
 }finally{await db.close();}
});
