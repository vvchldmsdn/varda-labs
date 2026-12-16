import assert from 'node:assert/strict';
import { before, after, it } from 'node:test';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { importWithPorts } from './helpers/import-with-ports.mjs';

const pg=new PGlite();
const date='2026-08-16',cutoff='2026-08-15T22:04:00.000Z',captured='2026-08-15T22:05:00.000Z';
before(async()=>{
  await pg.exec('CREATE ROLE varda_tenant_app');
  const entries=JSON.parse(readFileSync('drizzle/meta/_journal.json','utf8')).entries;
  for(const {tag} of entries)await pg.exec(readFileSync(`drizzle/${tag}.sql`,'utf8'));
  if(!entries.some(row=>row.tag==='0063_holdings_snapshot_revision_repair'))await pg.exec(readFileSync('drizzle/0063_holdings_snapshot_revision_repair.sql','utf8'));
  await pg.query("select set_trade_reliability_mode('compatible','Synthetic holdings repair tests')");
  await pg.query("select set_config('app.trade_reliability_version','0059',false)");
});
after(()=>pg.close());

async function workerPorts() {
  const transport = (asTenant = false) => ({
    transaction: async build => {
      const commands = build({query: (text, params = []) => ({text, params})});
      return pg.transaction(async tx => {
        if (asTenant) await tx.exec('set local role varda_tenant_app');
        const results = [];
        for (const {text, params} of commands) results.push((await tx.query(text, params)).rows);
        return results;
      });
    }
  });
  return importWithPorts([
    'src/db/queries/native-portfolio-ledger.ts', 'src/lib/snapshots/holdings-revision-repair.ts',
    'src/lib/snapshots/durable-work.ts', 'src/lib/cairn-v2/period-attribution-sql.ts',
    'src/lib/snapshots/retry-runner.ts','src/db/queries/snapshot-progress.ts'
  ], {
    'next/server': {after:()=>{throw new Error('unexpected scheduling')}},
    '@/db/tenant-client': {getTenantSqlClient: () => transport(true)},
    '@/db/client': {db: drizzle(pg), sqlClient: {...transport(),query:async (q,params)=> (await pg.query(q,params)).rows}},
    '@/db/tenant-transaction-context': {runTenantReadTransaction: async (owner,build) => {
      const rows = await transport(true).transaction(tx => [tx.query("select set_config('app.current_user_id',$1,true)",[owner]), ...build(tx)]);
      return rows.slice(1);
    }},
  });
}

it('resumes a blocked same-day valuation once after the missing 07:00 fixing arrives',async()=>{
  const owner=randomUUID(),account=randomUUID(),date='2026-02-13';
  const [,,queue]=await workerPorts();
  const target={ownerUserId:owner,accountId:account};
  await pg.query("insert into app_users(id,status,role) values($1,'active','user')",[owner]);
  await pg.query("insert into accounts(id,canonical_owner_user_id,code,name,account_type,currency) values($1,$2,'fx_retry','FX retry','brokerage','KRW')",[account,owner]);
  await pg.query(`insert into daily_snapshot_work(canonical_owner_user_id,account_id,snapshot_date,stage,revision,status,reason,finished_at)
    values($1,$2,$3,'legacy',0,'blocked','missing_fx_rate','2026-02-12T22:01:00Z')`,[owner,account,date]);
  assert.equal(await queue.claimSnapshotWork('legacy',date,target),null);
  await pg.query(`insert into daily_valuation_fx(service_date,base_currency,quote_currency,reference_date,rate,krw_per_eur,usd_per_eur,source,policy,evidence_kind,fetched_at)
    values($1,'USD','KRW','2026-02-12',1400,1400,1,'ecb_eur_cross','ecb-eur-cross-2dp-prev-market-day-v1','closing_reference','2026-02-12T22:05:00Z')`,[date]);
  const claim=await queue.claimSnapshotWork('legacy',date,target);
  assert.equal(claim.accountId,account);
  await queue.finishSnapshotWork(claim,'blocked','missing_fx_rate');
  assert.equal(await queue.claimSnapshotWork('legacy',date,target),null);
});

it('replays late buys and sells against saved holdings marks, including dates outside daily discovery', async () => {
  const owner = randomUUID(), account = randomUUID(), asset = randomUUID(), code = 'late_fills';
  const tenant = { ownerUserId: owner, role: 'user' };
  const [ledger, repair, queue, read] = await workerPorts();
  await pg.query("insert into app_users(id,status,role) values($1,'active','user')",[owner]);
  await pg.query("insert into accounts(id,canonical_owner_user_id,code,name,account_type,currency) values($1,$2,$3,'Late fills','brokerage','KRW')",[account,owner,code]);
  await pg.query("insert into assets(id,canonical_owner_user_id,account_id,account,name,ticker,market,currency,asset_type,quantity,current_price) values($1,$2,$3,$4,'Synthetic','SYN','korea','KRW','stock',10,999)",[asset,owner,account,code]);

  for (const [day, price] of [['2020-05-01',90], ['2020-05-03',100], ['2020-05-04',100], ['2020-05-05',100], ['2020-05-06',120], ['2020-05-11',120]]) {
    const args = [owner, account, code, day, day+'T07:00:00+09:00', price];
    await pg.query(`insert into daily_portfolio_snapshots(canonical_owner_user_id,account_id,account,snapshot_date,source,num_assets,total_market_value,cycle_end_at,captured_at,description)
      values($1,$2,$3,$4,'varda_manual_daily_snapshot',1,10*$6::numeric,$5,$5,'snapshot_status=complete; expected_positions=1')`, args);
    await pg.query(`insert into daily_position_snapshots(canonical_owner_user_id,account_id,account,snapshot_date,source,cycle_end_at,captured_at,asset_id,asset_name,ticker,market,currency,source_type,price_source,price_basis,quantity,total_quantity,unit_price,market_value_krw)
      values($1,$2,$3,$4,'varda_manual_daily_snapshot',$5,$5,$7,'Synthetic','SYN','korea','KRW','listed','synthetic_close','official_close',10,10,$6,10*$6::numeric)`, [...args, asset]);
  }
  const write = request => ledger.writeNativeMutation(tenant, request);
  const first = await write({accountId:account,operationId:randomUUID(),expectedSequence:null,
    opening:{at:'2020-05-01T02:00:00Z',cash:{KRW:'1000',USD:'0'},positions:[{assetId:asset,currency:'KRW',quantity:'10',costLots:null}]}});
  assert.equal(first.status, 'created');
  for (const [type, day, quantity, sequence] of [['sell','2020-05-03','2',0],['buy','2020-05-04','1',1]]) {
    const request = {accountId:account,operationId:randomUUID(),expectedSequence:sequence,
      event:{type,at:day+'T02:00:00Z',quantity,currency:'KRW',assetId:asset,price:'100',
        fee:{amount:'0',currency:'KRW'},tax:{amount:'0',currency:'KRW'}}};
    assert.equal((await write(request)).status,'created');
    assert.equal((await write(request)).status,'existing');
    assert.equal((await write({...request, history:{notInOpening:true,reason:'Changed payload'}})).status,'conflict');
  }
  const visibleHoldings = () => pg.transaction(async tx => {
    await tx.exec('set local role varda_tenant_app');
    await tx.query("select set_config('app.current_user_id',$1,true)",[owner]);
    return (await tx.query(read.PERFORMANCE_ENDS_SQL, [account,'2020-04-30','2020-05-11'])).rows.map(row=>row.date);
  });
  assert.deepEqual(await visibleHoldings(), ['2020-04-30','2020-05-02'], 'the chart hides stale later valuations before work runs');
  for (const date of ['2020-05-04', '2020-05-05', '2020-05-06', '2020-05-11']) {
    const work = await queue.claimSnapshotWork('legacy', '2020-06-01');
    assert.equal(work?.snapshotDate, date);
    const result = await queue.snapshotFence.run(work, () => repair.repairHoldingsSnapshotRevisions(tenant,date,code,false));
    assert.deepEqual(result, {status:'ready',repaired:1});
    assert.equal(await queue.finishValuedSnapshot(work), true);
  }
  assert.equal(await queue.claimSnapshotWork('legacy', '2020-06-01'), null);
  assert.deepEqual(await visibleHoldings(), ['2020-04-30','2020-05-02','2020-05-03','2020-05-04','2020-05-05','2020-05-10']);
  const rows = await pg.query(`select p.quantity::float8 as quantity, s.total_market_value::float8 as value,
    (s.closing_performance->>'dailyReturnPct')::float8 as earned, s.closing_performance->>'reason' as gap
    from daily_position_snapshots p join daily_portfolio_snapshots s using(account_id,snapshot_date,source,canonical_owner_user_id)
    where s.canonical_owner_user_id=$1 and s.account_id=$2 order by s.snapshot_date`, [owner,account]);
  assert.deepEqual(rows.rows.map(r=>[r.quantity,r.value]), [[10,900],[10,1000],[8,800],[9,900],[9,1080],[9,1080]]);
  const [, , sale, purchase, marketGain, missingPriorDay] = rows.rows;
  assert.equal(sale.earned, 0);
  assert.equal(purchase.earned, 0);
  assert.ok(Math.abs(marketGain.earned - 20) < 1e-8);
  assert.equal(missingPriorDay.earned,null);
  assert.equal(missingPriorDay.gap,'valuation');
});

it('a revision exactly at the exclusive native cutoff cannot supersede the preceding repair', async () => {
  const [ledger, , queue] = await workerPorts();
  const owner = randomUUID(), account = randomUUID(), asset = randomUUID(), code = 'exclusive_native';
  const tenant = {ownerUserId:owner,role:'user'};
  await pg.query("insert into app_users(id,status,role) values($1,'active','user')",[owner]);
  await pg.query("insert into accounts(id,canonical_owner_user_id,code,name,account_type,currency) values($1,$2,$3,'Native cutoff','brokerage','KRW')",[account,owner,code]);
  await pg.query("insert into assets(id,canonical_owner_user_id,account_id,account,name,ticker,market,currency,asset_type,quantity,current_price) values($1,$2,$3,$4,'Synthetic','NAT','korea','KRW','stock',1,10)",[asset,owner,account,code]);
  const opening = await ledger.writeNativeMutation(tenant, {
    accountId:account, operationId:randomUUID(),expectedSequence:null,
    opening:{at:'2020-04-30T23:00:00Z',cash:{KRW:'100',USD:'0'},positions:[{assetId:asset,currency:'KRW',quantity:'1',costLots:null}]}
  });
  assert.equal(opening.status, 'created');
  for (const [marker, at] of [[1,'2020-05-01T21:59:59.999Z'], [2,'2020-05-01T22:00:00.000Z']]) {
    const result = await ledger.writeNativeMutation(tenant, {accountId:account,operationId:randomUUID(),expectedSequence:marker-1,
      event:{type:'buy',at,assetId:asset,quantity:'1',currency:'KRW',price:'10'},history:{notInOpening:true,reason:'Late fill'}});
    assert.equal(result.status,'created');
  }
  await queue.discoverSnapshotWork('native', '2020-05-03');
  const cutoffWork = await queue.claimSnapshotWork('native', '2020-06-01');
  assert.equal(cutoffWork.snapshotDate,'2020-05-02');
  assert.equal(cutoffWork.revision,1);
  await queue.finishSnapshotWork(cutoffWork,'completed',null);
  const following = await queue.claimSnapshotWork('native', '2020-06-01');
  assert.equal(following.snapshotDate,'2020-05-03');
  assert.equal(following.revision,2);
});

async function fixture(){
  const owner=randomUUID(),other=randomUUID(),account=randomUUID(),asset=randomUUID(),portfolio=randomUUID(),position=randomUUID();
  const code=`test_${account.slice(0,8)}`;
  await pg.query("insert into app_users(id,status,role) values($1,'active','user'),($2,'active','user')",[owner,other]);
  await pg.query("insert into accounts(id,canonical_owner_user_id,code,name,account_type,currency) values($1,$2,$3,'Synthetic account','brokerage','KRW')",[account,owner,code]);
  await pg.query("insert into assets(id,canonical_owner_user_id,account_id,account,name,ticker,market,currency,asset_type,quantity,current_price) values($1,$2,$3,$4,'Synthetic stock','TEST','korea','KRW','stock',8,999)",[asset,owner,account,code]);
  await pg.query(`insert into daily_portfolio_snapshots(id,canonical_owner_user_id,account_id,snapshot_date,account,source,total_market_value,total_cost,num_assets,cycle_end_at,captured_at,description)
    values($1,$2,$3,$4,$5,'varda_manual_daily_snapshot',1000,800,1,$6,$7,'snapshot_status=complete; native_revision=0; expected_positions=1')`,[portfolio,owner,account,date,code,cutoff,captured]);
  await pg.query(`insert into daily_position_snapshots(id,canonical_owner_user_id,account_id,asset_id,snapshot_date,account,source,asset_name,ticker,market,currency,source_type,price_source,price_basis,quantity,total_quantity,unit_price,market_value_krw,cost_krw,cycle_end_at,captured_at)
    values($1,$2,$3,$4,$5,$6,'varda_manual_daily_snapshot','Synthetic stock','TEST','korea','KRW','listed','retained_fixture','cutoff',10,10,100,1000,800,$7,$8)`,[position,owner,account,asset,date,code,cutoff,captured]);
  const state={version:1,accountId:account,startedAt:'2026-08-01T00:00:00Z',at:'2026-08-15T20:00:00Z',sequence:1,cash:{KRW:'999999',USD:'0'},positions:[{assetId:asset,currency:'KRW',quantity:'8',costLots:[{amount:'640',currency:'KRW',at:'2026-08-01T00:00:00Z',source:'fixture',remaining:{n:'1',d:'1'}}]}]};
  const effective=[{accountId:account,data:{event:{type:'opening',at:state.startedAt},state:{...state,sequence:0,at:state.startedAt}}},{accountId:account,data:{event:{type:'sell',at:state.at},state}}];
  const revision=async(marker=1,affected=state.at)=>pg.query(`insert into native_ledger_revisions(canonical_owner_user_id,account_id,operation_id,marker_sequence,affected_at,recorded_at,reason,effective_entries)
    values($1,$2,$3,$4,$5,'2026-08-20T00:00:00Z','Synthetic correction',$6)`,[owner,account,randomUUID(),marker,affected,JSON.stringify(effective)]);
  await revision();
  const ledger={accountsComplete:true,entriesComplete:true,accounts:[{id:account,state,revision:1}],entries:effective};
  let beforeTransaction=null,failWrite=false,ledgerReads=0;
  const sqlClient={query:async(text,params=[]) => (await pg.query(text,params)).rows,transaction:async build=>{
    const commands=build({query:(text,params=[])=>({text,params})});
    if(beforeTransaction){const action=beforeTransaction;beforeTransaction=null;await action();}
    return pg.transaction(async tx=>{
      const results=[];
      for(const command of commands){
        if(failWrite&&/^update "daily_portfolio_snapshots"/.test(command.text))await tx.query('select 1/0');
        results.push((await tx.query(command.text,command.params)).rows);
      }
      return results;
    });
  }};
  const [repair]=await importWithPorts(['src/lib/snapshots/holdings-revision-repair.ts'],{
    '@/db/client':{db:drizzle(pg),sqlClient},
    '@/db/queries/native-portfolio-ledger':{readNativeLedger:async(tenant,id)=>{ledgerReads++;assert.equal(tenant.ownerUserId,owner);assert.equal(id,account);return ledger;}},
  });
  const read=async()=>({portfolio:(await pg.query('select to_jsonb(s) as row from daily_portfolio_snapshots s where id=$1',[portfolio])).rows[0].row,
    positions:(await pg.query('select to_jsonb(s) as row from daily_position_snapshots s where account_id=$1 order by id',[account])).rows.map(row=>row.row),
    archive:(await pg.query('select to_jsonb(s) as row from holdings_snapshot_repair_archive s where account_id=$1 order by revision',[account])).rows.map(row=>row.row)});
  return {owner,other,account,asset,code,portfolio,position,ledger,revision,read,run:(dryRun=false,tenant=owner)=>repair.repairHoldingsSnapshotRevisions({ownerUserId:tenant,role:'user'},date,code,dryRun),runAll:()=>repair.repairHoldingsSnapshotRevisions({ownerUserId:owner,role:'user'},date,'all',false),
    race:action=>{beforeTransaction=action;},fail:()=>{failWrite=true;},reads:()=>ledgerReads};
}

it('repairs retained historical holdings evidence once and archives exact before-images without changing financial source rows',async()=>{
  const f=await fixture();
  const originalReturn = {version:1,date:'2026-08-15',currency:'KRW',dailyReturnPct:10};
  await pg.query('update daily_portfolio_snapshots set closing_performance=$2::jsonb where id=$1',[f.portfolio,JSON.stringify(originalReturn)]);
  const before=await f.read();
  const originalAssets=(await pg.query('select to_jsonb(a) as row from assets a where id=$1',[f.asset])).rows;
  assert.deepEqual(await f.run(),{status:'ready',repaired:1});
  const saved=await f.read();
  assert.equal(saved.portfolio.closing_performance,null);
  assert.deepEqual(saved.archive[0].portfolio.closing_performance,originalReturn);
  assert.equal(saved.portfolio.total_market_value,800);assert.equal(saved.portfolio.total_cost,640);assert.equal(saved.portfolio.cash_value,0);
  assert.equal(saved.positions[0].quantity,8);assert.equal(saved.positions[0].unit_price,100);assert.equal(saved.positions[0].market_value_krw,800);
  assert.equal(saved.portfolio.cycle_end_at,before.portfolio.cycle_end_at);assert.equal(saved.portfolio.captured_at,before.portfolio.captured_at);
  assert.equal(saved.archive.length,1);assert.deepEqual(saved.archive[0].portfolio,before.portfolio);assert.deepEqual(saved.archive[0].positions,before.positions);
  assert.deepEqual((await pg.query('select to_jsonb(a) as row from assets a where id=$1',[f.asset])).rows,originalAssets);
  assert.deepEqual(await f.run(),{status:'ready',repaired:0});assert.deepEqual(await f.read(),saved);
});

async function addNewHistoricalHolding(f,withClose){
  const asset=randomUUID(),ticker=`N${asset.replaceAll('-','').slice(0,12).toUpperCase()}`;
  await pg.query("insert into assets(id,canonical_owner_user_id,account_id,account,name,ticker,market,currency,asset_type,quantity,current_price) values($1,$2,$3,$4,'New historical stock',$5,'korea','KRW','stock',2,999)",[asset,f.owner,f.account,f.code,ticker]);
  f.ledger.accounts[0].state.positions.push({assetId:asset,currency:'KRW',quantity:'2',costLots:[{amount:'80',currency:'KRW',at:'2026-08-01T00:00:00Z',source:'fixture',remaining:{n:'1',d:'1'}}]});
  if(withClose)await pg.query(`insert into asset_price_snapshots(date,ticker,market,currency,close_price,adjusted_close_price,source,provider_symbol,provider_exchange,fetched_at)
    values('2026-08-14',$1,'korea','KRW',50,40,'kis_domestic_periodic',$1,'KRX','2026-08-14T08:00:00Z')`,[ticker]);
  return asset;
}

it('reconstructs a missing historical holding only from its exact identity-backed KIS raw close',async()=>{
  const f=await fixture(),asset=await addNewHistoricalHolding(f,true);
  assert.deepEqual(await f.run(),{status:'ready',repaired:1});
  const saved=await f.read(),position=saved.positions.find(row=>row.asset_id===asset);
  assert.equal(saved.portfolio.total_market_value,900);assert.equal(saved.portfolio.total_cost,720);assert.equal(saved.portfolio.num_assets,2);
  assert.equal(position.quantity,2);assert.equal(position.unit_price,50);assert.equal(position.market_value_krw,100);
  assert.equal(position.price_date,'2026-08-14');assert.equal(position.price_source,'kis_domestic_periodic');
  assert.equal(position.price_basis,'official_close');assert.equal(position.cycle_end_at, saved.portfolio.cycle_end_at);
  assert.equal(Number((await pg.query('select current_price from assets where id=$1',[asset])).rows[0].current_price),999);
});

it('blocks missing historical price atomically instead of borrowing the current asset price',async()=>{
  const f=await fixture(),asset=await addNewHistoricalHolding(f,false),before=await f.read();
  assert.deepEqual(await f.run(),{status:'blocked',reason:'missing_revision_price_evidence',assetIds:[asset]});
  assert.deepEqual(await f.read(),before);
});

it('rejects raw historical rows without a valid collection receipt or provider symbol without altering snapshots',async()=>{
  for(const assignment of ['fetched_at=NULL',"provider_symbol='   '"]){
    const f=await fixture(),asset=await addNewHistoricalHolding(f,true);
    await pg.query(`update asset_price_snapshots set ${assignment} where ticker=(select ticker from assets where id=$1)`,[asset]);
    const before=await f.read();
    assert.deepEqual(await f.run(),{status:'blocked',reason:'missing_revision_price_evidence',assetIds:[asset]},assignment);
    assert.deepEqual(await f.read(),before,assignment);
  }
});

it('includes a reconstructed USD holding in dollar exposure using the original snapshot FX',async()=>{
  const f=await fixture(),asset=await addNewHistoricalHolding(f,true);
  f.ledger.accounts[0].state.positions.find(row=>row.assetId===asset).currency='USD';
  await pg.query("update assets set market='us',currency='USD' where id=$1",[asset]);
  await pg.query("update asset_price_snapshots set market='us',currency='USD',source='kis_overseas_dailyprice:NAS',provider_exchange='NAS' where ticker=(select ticker from assets where id=$1)",[asset]);
  await pg.query('update daily_portfolio_snapshots set usdkrw=1300,fx_rate=1300 where id=$1',[f.portfolio]);
  assert.deepEqual(await f.run(),{status:'blocked',reason:'missing_revision_price_evidence',assetIds:[asset]});
  await pg.query("update asset_price_snapshots set fetched_at='2026-08-15T05:00:00Z' where ticker=(select ticker from assets where id=$1)",[asset]);
  assert.deepEqual(await f.run(),{status:'ready',repaired:1});
  const saved=await f.read(),position=saved.positions.find(row=>row.asset_id===asset);
  assert.equal(position.quantity,2);assert.equal(position.unit_price,50);assert.equal(position.fx_rate,1300);
  assert.equal(position.market_value_krw,130000);assert.equal(position.exposure_type,'US_LISTED');
  assert.equal(saved.portfolio.total_market_value,130800);
  assert.equal(saved.portfolio.usd_exposure_pct,99.388379);assert.equal(saved.portfolio.us_weight,99.388379);
});

async function addAggregate(f,count){
  const id=randomUUID();
  await pg.query(`insert into daily_portfolio_snapshots(id,canonical_owner_user_id,snapshot_date,account,source,total_market_value,total_cost,num_assets,cycle_end_at,captured_at,updated_at,description)
    values($1,$2,$3,'all','varda_manual_daily_snapshot',1000,800,1,$4,$5,$5,$6)`,[id,f.owner,date,cutoff,captured,`snapshot_status=complete; accounts=${count}; native_revision=0`]);
  return {id,read:async()=>(await pg.query('select to_jsonb(s) as row from daily_portfolio_snapshots s where id=$1',[id])).rows[0].row,
    archives:async()=>(await pg.query('select portfolio,positions from holdings_snapshot_repair_archive where portfolio_id=$1',[id])).rows};
}

it('rebuilds and archives the all-account row after its complete account set is repaired',async()=>{
  const f=await fixture(),aggregate=await addAggregate(f,1),before=await aggregate.read();
  assert.deepEqual(await f.runAll(),{status:'ready',repaired:1});
  const saved=await aggregate.read();assert.equal(saved.total_market_value,800);assert.equal(saved.total_cost,640);
  assert.equal(saved.captured_at,before.captured_at);assert.equal(saved.cycle_end_at,before.cycle_end_at);
  assert.match(saved.description,/accounts=1/);assert.match(saved.description,/native_revision=1/);
  const archives=await aggregate.archives();assert.equal(archives.length,1);assert.deepEqual(archives[0].portfolio,before);assert.deepEqual(archives[0].positions,[]);
  assert.deepEqual(await f.runAll(),{status:'ready',repaired:0});assert.deepEqual(await aggregate.read(),saved);
});

it('retains the original all-account row when a required member is missing',async()=>{
  const f=await fixture(),aggregate=await addAggregate(f,2),before=await aggregate.read();
  const result=await f.runAll();assert.equal(result.status,'blocked');assert.equal(result.reason,'revision_aggregate_members_incomplete');
  assert.equal((await f.read()).portfolio.total_market_value,800,'The complete owned account repair can commit independently');
  assert.deepEqual(await aggregate.read(),before);assert.deepEqual(await aggregate.archives(),[]);
});

it('archives successive aggregate repairs when a different account revision does not change the owner maximum marker',async()=>{
  const f=await fixture(),peer=randomUUID(),peerPortfolio=randomUUID(),peerCode=`peer_${peer.slice(0,8)}`;
  await f.revision(10);f.ledger.accounts[0].revision=10;
  await pg.query("insert into accounts(id,canonical_owner_user_id,code,name,account_type,currency) values($1,$2,$3,'Synthetic second account','brokerage','KRW')",[peer,f.owner,peerCode]);
  await pg.query(`insert into daily_portfolio_snapshots(id,canonical_owner_user_id,account_id,snapshot_date,account,source,total_market_value,total_cost,num_assets,cycle_end_at,captured_at,description)
    values($1,$2,$3,$4,$5,'varda_manual_daily_snapshot',100,80,1,$6,$7,'snapshot_status=complete; native_revision=0')`,[peerPortfolio,f.owner,peer,date,peerCode,cutoff,captured]);
  const aggregate=await addAggregate(f,2);
  assert.deepEqual(await f.runAll(),{status:'ready',repaired:1});
  assert.equal((await aggregate.read()).total_market_value,900);
  // Another account has independently committed its repaired member snapshot.
  // Its first marker is lower than the first account's marker 10.
  await pg.query(`insert into native_ledger_revisions(canonical_owner_user_id,account_id,operation_id,marker_sequence,affected_at,recorded_at,reason,effective_entries)
    values($1,$2,$3,1,'2026-08-15T20:00:00Z',clock_timestamp(),'Synthetic second-account correction',$4)`,[f.owner,peer,randomUUID(),JSON.stringify(f.ledger.entries.map(row=>({...row,accountId:peer,data:{...row.data,state:{...row.data.state,accountId:peer}}})))]);
  await pg.query("update daily_portfolio_snapshots set total_market_value=80,total_cost=64,description='snapshot_status=complete; native_revision=1' where id=$1",[peerPortfolio]);
  assert.deepEqual(await f.runAll(),{status:'ready',repaired:0});
  assert.equal((await aggregate.read()).total_market_value,880);
  assert.deepEqual((await pg.query('select revision from holdings_snapshot_repair_archive where portfolio_id=$1 order by revision',[aggregate.id])).rows.map(row=>row.revision),[2,3]);
  assert.equal((await pg.query('select max(marker_sequence)::int as marker from native_ledger_revisions where canonical_owner_user_id=$1',[f.owner])).rows[0].marker,10);
});

it('keeps another owner and dry-run entirely read-only',async()=>{
  const f=await fixture(),before=await f.read();
  assert.deepEqual(await f.run(false,f.other),{status:'ready',repaired:0});assert.equal(f.reads(),0);
  assert.deepEqual(await f.run(true),{status:'blocked',reason:'snapshot_revision_repair_pending'});
  assert.deepEqual(await f.read(),before);
});

it('rejects a revision committed after the repair read and preserves the original snapshot',async()=>{
  const f=await fixture(),before=await f.read();f.race(()=>f.revision(2));
  await assert.rejects(f.run(),/division by zero/);assert.deepEqual(await f.read(),before);
});

it('rejects a concurrently changed position instead of replacing its new evidence',async()=>{
  const f=await fixture();f.race(()=>pg.query('update daily_position_snapshots set unit_price=200 where id=$1',[f.position]));
  await assert.rejects(f.run(),/division by zero/);
  const after=await f.read();assert.equal(after.archive.length,0);assert.equal(after.portfolio.total_market_value,1000);
  assert.equal(after.positions[0].quantity,10);assert.equal(after.positions[0].unit_price,200);
});

it('rolls back archive, position replacement and portfolio change together after a write failure',async()=>{
  const f=await fixture(),before=await f.read();f.fail();
  await assert.rejects(f.run(),/division by zero/);assert.deepEqual(await f.read(),before);
});

it('keeps repair archives immutable and inaccessible to the ordinary tenant role',async()=>{
  const f=await fixture();await f.run();
  await assert.rejects(pg.query('update holdings_snapshot_repair_archive set revision=99 where account_id=$1',[f.account]),/snapshot_archive_immutable/);
  const before=(await pg.query('select * from holdings_snapshot_repair_archive where account_id=$1',[f.account])).rows;
  assert.ok(before.length>0);
  // Since 0075 deletion requires the same transaction's verified member closure.
  await assert.rejects(pg.query('delete from holdings_snapshot_repair_archive where account_id=$1',[f.account]),
    {code:'N0002',message:'member_evidence_required'});
  assert.deepEqual((await pg.query('select * from holdings_snapshot_repair_archive where account_id=$1',[f.account])).rows,before);
  await assert.rejects(pg.transaction(async tx=>{await tx.exec('set local role varda_tenant_app');await tx.query('select * from holdings_snapshot_repair_archive');}),/permission denied/);
});

it('enqueues old saved dates at the actual delayed execution cutoff but excludes later trades and peer accounts',async()=>{
  const f=await fixture();
  // The saved date is intentionally much older than the three-day discovery window.
  assert.ok(Date.now()-Date.parse(date)>3*86400000);
  let rows=(await pg.query('select snapshot_date,stage,revision from daily_snapshot_work where account_id=$1',[f.account])).rows;
  assert.equal(rows.length,1);assert.equal(rows[0].snapshot_date.toISOString().slice(0,10),date);assert.equal(rows[0].stage,'legacy');assert.equal(rows[0].revision,1);
  // Nominal 07:00 is 22:00Z: actual execution was 22:04Z, so 22:03Z must enqueue.
  await f.revision(2,'2026-08-15T22:03:00Z');await f.revision(3,'2026-08-15T22:04:00Z');await f.revision(4,'2026-08-15T22:04:00.001Z');
  rows=(await pg.query('select revision from daily_snapshot_work where account_id=$1 order by revision',[f.account])).rows;
  assert.deepEqual(rows.map(row=>row.revision),[1,2,3]);
  assert.equal((await pg.query('select count(*)::int n from daily_snapshot_work where canonical_owner_user_id=$1',[f.other])).rows[0].n,0);
});

it('repairs the saved VXUS close through the scoped provider-free runner and read-only progress after a lost response',async()=>{
  const owner=randomUUID(),account=randomUUID(),asset=randomUUID(),code='fraction';
  const tenant={ownerUserId:owner,role:'user'};
  const [ledger,,queue,,retry,progress]=await workerPorts();
  await pg.query("insert into app_users(id,status,role) values($1,'active','user')",[owner]);
  await pg.query("insert into accounts(id,canonical_owner_user_id,code,name,account_type,currency) values($1,$2,$3,'Fraction','brokerage','KRW')",[account,owner,code]);
  await pg.query("insert into assets(id,canonical_owner_user_id,account_id,account,name,ticker,market,currency,asset_type,quantity,current_price) values($1,$2,$3,$4,'Synthetic','VXUS','us','USD','etf',10,90)",[asset,owner,account,code]);
  for (const day of ['2026-12-09','2026-12-10','2026-12-11','2026-12-12']) {
    const args=[owner,account,code,day,day+'T07:00:00+09:00'];
    await pg.query(`insert into daily_portfolio_snapshots(canonical_owner_user_id,account_id,account,snapshot_date,source,num_assets,total_market_value,cycle_end_at,captured_at,description,usdkrw,fx_rate,rule_version)
      values($1,$2,$3,$4,'varda_manual_daily_snapshot',1,1040000,$5,$5,'snapshot_status=complete; expected_positions=1',1300,1300,'varda-manual-daily-snapshot-v1')`,args);
    await pg.query(`insert into daily_position_snapshots(canonical_owner_user_id,account_id,account,snapshot_date,source,cycle_end_at,captured_at,asset_id,asset_name,ticker,market,currency,source_type,price_source,price_basis,quantity,total_quantity,unit_price,market_value_krw,fx_rate)
      values($1,$2,$3,$4,'varda_manual_daily_snapshot',$5,$5,$6,'Synthetic','VXUS','us','USD','listed','synthetic_close','official_close',10,10,80,1040000,1300)`,[...args,asset]);
  }
  const write=input=>ledger.writeNativeMutation(tenant,input);
  const opened=await write({accountId:account,operationId:randomUUID(),expectedSequence:null,
    opening:{at:'2026-12-09T02:00:00Z',cash:{KRW:'1000000',USD:'1000'},positions:[{assetId:asset,currency:'USD',quantity:'10',costLots:null}]}});
  assert.equal(opened.status,'created');
  const request={accountId:account,operationId:randomUUID(),expectedSequence:0,event:{
    type:'buy',at:'2026-12-11T10:00:00.000Z',quantity:'5.031004',assetId:asset,currency:'USD',
    fractionalOrder:{amountKrw:'521000'},executionUnitPrice:{amount:'77.8453',currency:'USD'},settlementStatus:'unconfirmed',
    dateEvidence:{precision:'date_only',reportedDate:'2026-12-11',timeZone:'Asia/Seoul',policy:'service_day_midpoint'}}};
  const saved=await write(request);
  assert.equal(saved.status,'created',saved.reason);
  assert.equal((await write(request)).status,'existing');
  const selection={tenantContext:tenant,scope:{kind:'account',accountId:account},serviceDate:'2026-12-12'};
  const status=()=>progress.getOwnedLegacySnapshotProgress(selection,true);
  assert.equal(await progress.getOwnedLegacySnapshotProgress(selection),'pending');
  assert.equal((await status()).today,'pending');
  const target={ownerUserId:owner,accountId:account};
  assert.equal(await queue.claimSnapshotWork('legacy','2026-12-12',{...target,ownerUserId:randomUUID()}),null);
  const expired=await queue.claimSnapshotWork('legacy','2026-12-12',target);
  await pg.query("update daily_snapshot_work set lease_until=clock_timestamp()-interval '1 second' where id=$1",[expired.id]);
  assert.equal((await status()).today,'failed');
  const run=await retry.runSnapshotRetry(new Date('2026-12-12T01:00:00Z'),target);
  const evidence=()=>pg.query(`select w.status,w.reason,w.generation,w.revision,w.attempts,p.quantity::float8 as qty,
    s.total_market_value::float8 as value,s.closing_performance->>'revision' as published
    from daily_snapshot_work w join daily_portfolio_snapshots s using(account_id,snapshot_date)
    join daily_position_snapshots p using(account_id,snapshot_date) where w.account_id=$1 and w.stage='legacy'
    order by w.revision desc limit 1`,[account]).then(r=>r.rows[0]);
  const updated=await evidence();
  assert.equal(run.status,'completed',JSON.stringify(updated));
  assert.equal(updated.qty,15.031004);
  assert.equal(updated.value,15.031004*80*1300);
  assert.equal(updated.published,String(updated.revision));
  assert.equal((await status()).today,'completed');
  assert.equal(await queue.finishSnapshotWork(expired,'failed','expired'),false);
  assert.equal((await evidence()).status,'completed');

  // A confirmed bank debit replaces the fill's settlement evidence. A second
  // edit wins before that worker can publish. Neither path creates a new lot.
  const correction=(replaces,expectedSequence,event)=>({
    operationId:randomUUID(),accountId:account,expectedSequence,event,
    history:{replaces,notInOpening:true,reason:'Synthetic statement correction'},
  });
  const current=async()=> (await ledger.readNativeLedger(tenant,account)).accounts[0].state;
  const filled={...request.event,settlement:{currency:'KRW',amount:'520900'}};
  delete filled.settlementStatus;
  const settle=correction(request.operationId,1,filled);
  const confirmation=await write(settle);
  assert.equal(confirmation.status,'created',JSON.stringify(confirmation));
  assert.equal((await write(settle)).status,'existing');
  assert.equal((await current()).positions[0].quantity,'15.031004');
  assert.equal((await current()).cash.KRW,'479100');
  const outdated=await queue.claimSnapshotWork('legacy','2026-12-12',target);
  assert.ok(outdated);
  const edited=correction(settle.operationId,2,{...filled,quantity:'5.01',
    executionUnitPrice:{currency:'USD',amount:'77.8'},at:'2026-12-10T10:00:00.000Z',
    dateEvidence:{...filled.dateEvidence,reportedDate:'2026-12-10'}});
  const changed=await write(edited);
  assert.equal(changed.status,'created',JSON.stringify(changed));
  assert.equal((await write({...edited,operationId:randomUUID()})).status,'conflict');
  assert.equal((await current()).positions[0].quantity,'15.01');
  assert.equal((await current()).cash.KRW,'479100');
  const repaired=await retry.runSnapshotRetry(new Date('2026-12-12T01:05:00Z'),target);
  assert.equal(repaired.status,'completed',JSON.stringify(await status()));
  const positions=async()=> (await pg.query(`select snapshot_date::text as day,quantity::float8 as qty
    from daily_position_snapshots where account_id=$1 order by snapshot_date`,[account])).rows;
  assert.deepEqual((await positions()).map(p=>p.qty),[10,10,15.01,15.01]);
  const latest=await evidence();
  assert.equal(latest.published,String(latest.revision));
  assert.ok(latest.revision > outdated.revision);
  await queue.finishValuedSnapshot(outdated);
  assert.deepEqual(await evidence(),latest);
  const remove=correction(edited.operationId,3);
  delete remove.event;
  remove.history.void=true;
  assert.equal((await write(remove)).status,'created');
  assert.equal((await current()).positions[0].quantity,'10');
  assert.equal((await current()).cash.KRW,'1000000');
  const final=await retry.runSnapshotRetry(new Date('2026-12-12T01:10:00Z'),target);
  assert.equal(final.status,'completed',JSON.stringify(await status()));
  assert.deepEqual((await positions()).map(p=>p.qty),[10,10,10,10]);
});
