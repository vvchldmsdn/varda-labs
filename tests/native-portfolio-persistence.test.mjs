import assert from 'node:assert/strict';
import { after, it } from 'node:test';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { Decimal } from '../src/lib/money.ts';
import {buildNativeCutoffEvidence} from '../src/lib/snapshots/native-cutoff-evidence.ts';
import {writeKisPairedHistory} from '../src/lib/market-data/kis-paired-history-write.ts';
import { importWithPorts } from './helpers/import-with-ports.mjs';
import { addNativeReliabilityFixtureTables } from './helpers/native-reliability-fixture.mjs';

const owner='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', other='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const account='11111111-1111-4111-8111-111111111111', peer='22222222-2222-4222-8222-222222222222', foreign='33333333-3333-4333-8333-333333333333', asset='44444444-4444-4444-8444-444444444444';
const at='2026-09-01T00:00:00Z', later='2026-09-02T00:00:00Z';
const clocks = new WeakMap();
function setNow(t, at) { let clock = clocks.get(t); if (!clock) { clock = { at }; clocks.set(t, clock); t.mock.method(Date, 'now', () => Date.parse(clock.at)); } clock.at = at; }
let database;
after(async()=>{ await database?.close(); });

const ddl=`
create table live_price_quotes(ticker text,market text,currency text,provider text,source text,quote_type text,status text,price numeric,price_as_of timestamptz,fetched_at timestamptz);
create table fx_rates(usdkrw numeric,date date,observed_at timestamptz,fetched_at timestamptz,source text,rate_kind text,status text,is_sample boolean default false);
create table asset_price_snapshots(ticker text,market text,currency text,close_price numeric,source text,date date,fetched_at timestamptz,is_sample boolean default false,provider_symbol text,provider_exchange text);

create table app_users(id uuid primary key,status text not null,role text default 'user');
create table accounts(id uuid primary key,canonical_owner_user_id uuid,code text not null,name text not null,is_active boolean default true,updated_at timestamptz default now());
create table assets(id uuid primary key,created_by_id text,canonical_owner_user_id uuid,account_id uuid,account text not null,name text,ticker text,market text,currency text,asset_type text,quantity numeric(20,6) not null default 0,current_price numeric(20,4),average_cost numeric(20,4),price_source text,price_status text,price_as_of timestamptz,price_fetched_at timestamptz,price_quote_type text,archived_at timestamptz,updated_at timestamptz default now());
create table event_ledger_entries(id uuid primary key,canonical_owner_user_id uuid,event_date date not null,event_type text not null,source text,recorded_at timestamptz,rule_version text,account text,account_id uuid,asset_id uuid,legacy_asset_id varchar(24) not null,asset_name text not null,before_value text not null,after_value text not null,is_sample boolean not null default false);
create table daily_portfolio_snapshots(id uuid primary key default gen_random_uuid(),canonical_owner_user_id uuid,snapshot_date date,account text,account_id uuid,source text not null default 'base44_import',rule_version text,is_sample boolean not null default false,captured_at timestamptz);
create unique index snapshot_owner_date_account_source on daily_portfolio_snapshots(canonical_owner_user_id,snapshot_date,account,source) where canonical_owner_user_id is not null;
`;
async function fixture(withApi=false) {
  const pg=database??=new PGlite();
  await pg.exec("drop schema public cascade; create schema public; do $$ begin if not exists(select 1 from pg_roles where rolname='varda_tenant_app') then create role varda_tenant_app; end if; end $$;"+ddl);
  await addNativeReliabilityFixtureTables(pg);
  // The edit API reads statement evidence under the same snapshot validity
  // guards as history. This compact fixture skips the recovery migrations.
  await pg.exec(`alter table daily_portfolio_snapshots add column closing_performance jsonb,
    add column created_at timestamptz default now(), add column updated_at timestamptz default now();
    create table broker_recovery_batches(canonical_owner_user_id uuid,account_id uuid,manifest jsonb,recorded_at timestamptz);
    alter table broker_recovery_batches enable row level security;
    create policy recovery_owner on broker_recovery_batches for select to varda_tenant_app
      using(canonical_owner_user_id=nullif(current_setting('app.current_user_id',true),'')::uuid);
    grant select on broker_recovery_batches to varda_tenant_app;`);
  await pg.exec(readFileSync(new URL('../drizzle/0050_native_portfolio_ledger.sql',import.meta.url),'utf8'));
  for (const migration of ['0045_investment_plans','0052_native_legacy_lifecycle_guard','0056_native_tenant_mutation','0057_native_settlement_cutoff','0059_trade_daily_reliability','0060_snapshot_cutoff_observations','0067_daily_valuation_fx']) {
    const sql = readFileSync(new URL(`../drizzle/${migration}.sql`,import.meta.url),'utf8');
    // Freeze the database clock alongside this September fixture. Preserve the
    // real 35-day retention guard instead of depending on the developer's date.
    await pg.exec(migration === '0060_snapshot_cutoff_observations'
      ? sql.replaceAll('statement_timestamp()', "TIMESTAMPTZ '2026-09-02T00:00:00Z'") : sql);
  }
  await pg.query(`insert into daily_valuation_fx(service_date,base_currency,quote_currency,reference_date,rate,krw_per_eur,usd_per_eur,source,policy,evidence_kind,fetched_at)
    values ('2026-09-02','USD','KRW','2026-09-01',1400,1400,1,'ecb_eur_cross','ecb-eur-cross-2dp-prev-market-day-v1','closing_reference','2026-09-01T22:00:00Z')`);
  await pg.exec('grant usage on schema public to varda_tenant_app; grant select on live_price_quotes,fx_rates to varda_tenant_app');
  for(const table of ['accounts','assets','event_ledger_entries','daily_portfolio_snapshots']) await pg.exec(`alter table ${table} enable row level security; alter table ${table} force row level security; create policy tenant_select on ${table} for select to varda_tenant_app using(canonical_owner_user_id = nullif(current_setting('app.current_user_id',true),'')::uuid); grant select on ${table} to varda_tenant_app;`);
  await pg.query("insert into app_users(id,status) values($1,'active'),($2,'active')",[owner,other]);
  await pg.query("insert into accounts(id,canonical_owner_user_id,code,name) values($1,$4,'one','One'),($2,$4,'two','Two'),($3,$5,'foreign','Foreign')",[account,peer,foreign,owner,other]);
  await pg.query("insert into event_ledger_entries values($1,$2,'2026-08-01','legacy','base44_import',now(),null,'one',$3,null,'legacy-asset','Original','before','after',false,null,null,null)",[randomUUID(),owner,account]);
  await pg.exec('alter table event_ledger_entries add column created_at timestamptz not null default now()');
  const legacy=(await pg.query("select * from event_ledger_entries where source='base44_import'")).rows;
  let beforeWrite=null;
  const batches=[];
  const transport=(tenant)=>({query:async(text,params=[])=>{assert.equal(tenant,false);return (await pg.query(text,params)).rows;},transaction:async(build,options)=>{
    const commands=build({query:(text,params=[])=>({text,params})}); batches.push({tenant,commands,options});
    if(beforeWrite && (!tenant || commands.some(c=>c.text.includes('apply_native_portfolio_tenant_mutation')))) { const effect=beforeWrite; beforeWrite=null; await effect(pg,commands); }
    return pg.transaction(async tx=>{
      if(tenant) await tx.exec('set local role varda_tenant_app');
      const rows=[]; for(const command of commands) rows.push((await tx.query(command.text,command.params)).rows); return rows;
    });
  }});
  let authenticated=true, subject='verified-one';
  const [queries,projection,valuation,snapshots,cutoff,route]=await importWithPorts(['src/db/queries/native-portfolio-ledger.ts','src/lib/native-portfolio-projection.ts','src/lib/currency-tracked-portfolio.ts','src/db/queries/native-portfolio-snapshots.ts','src/db/queries/native-cutoff-evidence.ts',...(withApi?['src/app/api/portfolio/ledger/route.ts']:[])],{
    '@/db/tenant-client':{getTenantSqlClient:()=>transport(true)}, '@/db/client':{sqlClient:transport(false),db:drizzle(pg)},
    '@/lib/auth/current-session-subject':{readCurrentSessionSubject:async()=>authenticated?{state:'authenticated',provider:'neon',providerSubject:subject}:{state:'unauthenticated'}},
    '@/lib/auth/current-tenant-context':{resolveCurrentTenantContext:async()=>({ok:true,tenantContext:{ownerUserId:owner}})},
    'next/server':{after:()=>{}},
    '@/lib/snapshots/trade-repair':{notifyTradeSnapshotRepair:()=>{}},
  });
  async function open(accountId=account, cash={KRW:'0',USD:'0'},positions=[]) {
    const input={operationId:randomUUID(),accountId,expectedSequence:null,opening:{at,cash,positions}};
    assert.equal((await queries.writeNativeMutation({ownerUserId:owner},input)).status,'created'); return input;
  }
  async function mutate(operation,accountId=account,extra={}) {
    const ledger=await queries.readNativeLedger({ownerUserId:owner},accountId);
    const input={operationId:randomUUID(),accountId,expectedSequence:ledger.accounts[0].state.sequence,event:{at:later,...operation},...extra};
    return {input,result:await queries.writeNativeMutation({ownerUserId:owner},input)};
  }
  async function evidence(time=at,price='100',reporting='USD',fxRate='1400',accountId=account) {
    const ledger=await queries.readNativeLedger({ownerUserId:owner},accountId);
    const positions=ledger.accounts[0].assets.filter(a=>!a.archived).map(a=>({id:a.id,ownerId:owner,accountId,name:'Actual test stock',observation:{quantity:a.quantity,price,currency:a.currency,at:time,basis:'raw',source:'test raw quote'}}));
    return projection.attachNativeLedgerEvidence({ownerId:owner,reporting,asOf:time,current:{at:time,source:'test raw quote',scopeComplete:false,positions},history:[],trades:null,fx:[{base:'USD',quote:'KRW',rate:fxRate,observedAt:time,fetchedAt:time,kind:'daily_reference',source:'test fixture'}],maxFxAgeMs:0,maxPriceAgeMs:0},ledger,'account');
  }
  return {pg,queries,projection,valuation,snapshots,cutoff,route,evidence,open,mutate,batches,legacy,setBeforeWrite(fn){beforeWrite=fn;},setIdentity(nextSubject,active=true){subject=nextSubject;authenticated=active;}};
}

async function regularBaseline(f,t,legacySpot=false) {
  const boundary='2026-09-01T22:00:00.000Z';
  setNow(t,boundary);
  const initial=await f.evidence(boundary);
  initial.current.boundary='before';initial.current.source='native_ledger_cutoff_v2';
  initial.fx[0].fixing = { id:'fixture', serviceDate:'2026-09-02', referenceDate:'2026-09-01', cutoffAt:boundary, policy:'test', evidenceKind:'closing_reference' };
  assert.equal((await f.snapshots.saveNativeCutoffSnapshots({ownerUserId:owner},initial,'2026-09-02',boundary)).created,1);
  if (legacySpot) {
    const rate = {...initial.fx[0]};
    delete rate.fixing;
    await f.pg.query("update daily_portfolio_snapshots set native_evidence=jsonb_set(native_evidence,'{fx}',$1::jsonb)",[JSON.stringify([{...rate,kind:'spot'}])]);
  }
}

it('rejects eight-place writes before 0077 and preserves the same operation through migration',async()=>{
  const f=await fixture(); await f.open(account,{KRW:'0',USD:'1000'});
  const input={operationId:randomUUID(),accountId:account,expectedSequence:0,
    event:{at:later,type:'buy',assetId:asset,quantity:'0.00000001',price:'1000000',currency:'USD'},
    newAsset:{id:asset,name:'Precision',ticker:'TEST',market:'us',currency:'USD',assetType:'stock'}};
  const submit=()=>f.queries.writeNativeMutation({ownerUserId:owner},input);
  assert.deepEqual(await submit(),{status:'invalid',reason:'quantity_precision_unavailable'});
  assert.equal((await f.pg.query('select count(*)::int as n from assets where id=$1',[asset])).rows[0].n,0);
  await f.pg.exec('alter table assets alter column quantity type numeric(22,8)');
  const saved=await submit();
  assert.equal(saved.status,'created',saved.reason);
  assert.equal((await submit()).status,'existing');
  assert.equal((await f.pg.query('select quantity::text as q from assets where id=$1',[asset])).rows[0].q,'0.00000001');
});

it('executes the actual SQL writer, tenant reads, engine and projection against fixed ledger amounts',async()=>{
  const f=await fixture(); await f.open();
  assert.equal((await f.mutate({type:'deposit',amount:'2000',currency:'USD'})).result.status,'created');
  assert.equal((await f.mutate({type:'buy',assetId:asset,quantity:'10',price:'100',currency:'USD',fee:{amount:'2',currency:'USD'}},account,{newAsset:{id:asset,name:'Actual test stock',ticker:'TEST',market:'us',currency:'USD',assetType:'stock'}})).result.status,'created');
  assert.equal((await f.mutate({type:'sell',assetId:asset,quantity:'4',price:'110',currency:'USD',fee:{amount:'1',currency:'USD'}})).result.status,'created');
  assert.equal((await f.mutate({type:'withdraw',amount:'200',currency:'USD'})).result.status,'created');
  const ledger=await f.queries.readNativeLedger({ownerUserId:owner},account),state=ledger.accounts[0].state;
  assert.equal(state.cash.USD,'1237'); assert.equal(state.positions[0].quantity,'6');
  assert.deepEqual(state.positions[0].costLots[0].remaining,{n:'3',d:'5'});
  assert.equal((await f.pg.query('select quantity::text as quantity from assets where id=$1',[asset])).rows[0].quantity,'6.000000');
  const base={ownerId:owner,reporting:'USD',asOf:later,current:{at:later,source:'actual test quote',scopeComplete:false,positions:[{id:asset,ownerId:owner,accountId:account,name:'Actual test stock',observation:{quantity:'6',price:'110',currency:'USD',at:later,basis:'raw',source:'test quote'}}]},history:[],trades:null,fx:[{base:'USD',quote:'KRW',rate:'1400',observedAt:later,fetchedAt:later,kind:'daily_reference',source:'test'}],maxFxAgeMs:0,maxPriceAgeMs:0};
  const projected=f.projection.attachNativeLedgerEvidence(base,ledger,'account');
  const value=f.valuation.buildTrackedCurrencyPortfolio(projected);
  assert.equal(value.current.total,'1897'); assert.equal(value.current.positions.find(row=>row.id===asset).cost,'600');
  assert.equal(value.performanceReturn,null,'an opening is not a fabricated historical valuation');
  assert.equal(projected.cashFlows.filter(leg=>leg.kind==='external').reduce((sum,leg)=>sum+Number(leg.delta),0),1800);
  assert.deepEqual((await f.pg.query("select * from event_ledger_entries where source='base44_import'")).rows,f.legacy);
  assert.ok(f.batches.filter(batch=>!batch.tenant).every(batch=>batch.commands[2].text.includes('pg_advisory_xact_lock')));
});

it('keeps owner/RLS read boundaries and denies direct tenant mutation authority',async()=>{
  const f=await fixture(); await f.open();
  assert.deepEqual((await f.queries.readNativeLedger({ownerUserId:other},account)).accounts,[]);
  assert.deepEqual((await f.queries.readNativeLedger({ownerUserId:other},account)).entries,[]);
  const request={operationId:randomUUID(),accountId:account,expectedSequence:0,event:{type:'deposit',at:later,amount:'100',currency:'USD'}};
  assert.equal((await f.queries.writeNativeMutation({ownerUserId:other},request)).status,'conflict');
  await assert.rejects(f.pg.transaction(async tx=>{await tx.exec('set local role varda_tenant_app'); await tx.query("select apply_native_portfolio_mutation($1,$2,'{}','[]')",[owner,randomUUID()]);}),/permission denied/);
  await assert.rejects(f.pg.transaction(async tx=>{await tx.exec('set local role varda_tenant_app'); await tx.query("update accounts set name='bad' where id=$1",[account]);}),/permission denied/);
});

it('makes identical retries idempotent and stale/colliding requests conflict',async()=>{
  const f=await fixture(); const initial=await f.open();
  assert.equal((await f.queries.writeNativeMutation({ownerUserId:owner},initial)).status,'existing');
  const {input,result}=await f.mutate({type:'deposit',amount:'10',currency:'USD'}); assert.equal(result.status,'created');
  assert.equal((await f.queries.writeNativeMutation({ownerUserId:owner},input)).status,'existing');
  assert.equal((await f.queries.writeNativeMutation({ownerUserId:owner},{...input,event:{...input.event,amount:'11'}})).status,'conflict');
  assert.equal((await f.queries.writeNativeMutation({ownerUserId:owner},{...input,operationId:randomUUID()})).status,'conflict');
  const data=await f.queries.readNativeLedger({ownerUserId:owner},account); assert.equal(data.entries.length,2); assert.equal(data.accounts[0].state.cash.USD,'10');
});

it('fences a committed competing event between tenant read and the SQL lock',async()=>{
  const f=await fixture(); await f.open();
  f.setBeforeWrite(async()=>{ assert.equal((await f.mutate({type:'deposit',amount:'1',currency:'USD'})).result.status,'created'); });
  assert.equal((await f.mutate({type:'deposit',amount:'10',currency:'USD'})).result.status,'conflict');
  const ledger=await f.queries.readNativeLedger({ownerUserId:owner},account);
  assert.equal(ledger.entries.length,2); assert.equal(ledger.accounts[0].state.cash.USD,'1');
});

it('commits both transfer legs together and rolls both back if either insert fails',async()=>{
  const f=await fixture(); await f.open(account,{KRW:'0',USD:'300'}); await f.open(peer);
  let id=randomUUID();
  assert.equal((await f.mutate({type:'transfer',direction:'out',amount:'100',currency:'USD',transferId:id,peerAccountId:peer},account,{operationId:id})).result.status,'created');
  let ledger=await f.queries.readNativeLedger({ownerUserId:owner});
  assert.deepEqual(ledger.accounts.filter(a=>a.state).map(a=>a.state.cash.USD),['200','100']);
  assert.equal(ledger.entries.filter(e=>e.operationId===id).length,2);
  await f.pg.exec(`create function reject_peer_entry() returns trigger language plpgsql as $$ begin if NEW.account_id='${peer}'::uuid and NEW.native_sequence=2 then raise exception 'test_peer_insert_failure'; end if; return NEW; end $$; create trigger reject_peer before insert on event_ledger_entries for each row execute function reject_peer_entry();`);
  id=randomUUID(); await assert.rejects(f.mutate({type:'transfer',direction:'out',amount:'50',currency:'USD',transferId:id,peerAccountId:peer},account,{operationId:id}),/test_peer_insert_failure/);
  ledger=await f.queries.readNativeLedger({ownerUserId:owner});
  assert.deepEqual(ledger.accounts.filter(a=>a.state).map(a=>a.state.cash.USD),['200','100']);
  assert.equal(ledger.entries.filter(e=>e.operationId===id).length,0);
  id=randomUUID(); assert.equal((await f.mutate({type:'transfer',direction:'out',amount:'10',currency:'USD',transferId:id,peerAccountId:foreign},account,{operationId:id})).result.status,'invalid');
});

it('fences both transfer accounts against recorded snapshots without inventing a peer gain',async(t)=>{
  setNow(t,later);
  const f=await fixture();
  const opening=await f.open(account,{KRW:'0',USD:'300'}); await f.open(peer,{KRW:'0',USD:'100'});
  assert.equal((await f.snapshots.saveNativeSnapshots({ownerUserId:owner},await f.evidence(later,'100','USD','1400',peer))).created,1);
  const original=(await f.pg.query('select native_evidence from daily_portfolio_snapshots')).rows[0].native_evidence;
  for(const eventAt of ['2026-09-01T23:00:00Z',later]) {
    const id=randomUUID(), writes=f.batches.filter(batch=>!batch.tenant).length;
    const {result}=await f.mutate({type:'transfer',at:eventAt,direction:'out',amount:'50',currency:'USD',transferId:id,peerAccountId:peer},account,{operationId:id});
    assert.deepEqual(result,{status:'invalid',reason:'event_precedes_recorded_snapshot'});
    assert.equal(f.batches.filter(batch=>!batch.tenant).length,writes,'the loaded peer snapshot blocks the application writer');
    assert.equal((await f.queries.readNativeLedger({ownerUserId:owner})).entries.filter(entry=>entry.operationId===id).length,0);
  }
  setNow(t,'2026-09-02T01:00:00Z');
  let report=f.valuation.buildTrackedCurrencyPortfolio(await f.evidence('2026-09-02T01:00:00Z','100','USD','1400',peer));
  assert.equal(report.current.total,'100'); assert.equal(report.performanceReturn,null,'intraday evidence is not a daily baseline');
  const id=randomUUID(), valid=await f.mutate({type:'transfer',at:'2026-09-02T00:30:00Z',direction:'out',amount:'50',currency:'USD',transferId:id,peerAccountId:peer},account,{operationId:id});
  assert.equal(valid.result.status,'created');
  report=f.valuation.buildTrackedCurrencyPortfolio(await f.evidence('2026-09-02T01:00:00Z','100','USD','1400',peer));
  assert.equal(report.current.total,'150'); assert.equal(report.performanceReturn,null,'no performance is invented without a daily baseline');
  assert.deepEqual((await f.pg.query('select native_evidence from daily_portfolio_snapshots')).rows[0].native_evidence,original);
  setNow(t,'2026-09-03T00:00:00Z');
  assert.equal((await f.snapshots.saveNativeSnapshots({ownerUserId:owner},await f.evidence('2026-09-03T00:00:00Z','100','USD','1400',peer))).created,1);
  assert.equal((await f.queries.writeNativeMutation({ownerUserId:owner},valid.input)).status,'existing','an identical committed transfer remains idempotent after a later snapshot');
  assert.equal((await f.queries.writeNativeMutation({ownerUserId:owner},opening)).status,'existing');
});

it('rechecks every changed account after a snapshot commits between the tenant read and mutation lock',async(t)=>{
  for(const capturedAccount of [account,peer]) {
    setNow(t,later);
    const f=await fixture(); await f.open(account,{KRW:'0',USD:'300'}); await f.open(peer,{KRW:'0',USD:'100'});
    const capture=await f.evidence(later,'100','USD','1400',capturedAccount);
    f.setBeforeWrite(async()=>{
      assert.equal((await f.snapshots.saveNativeSnapshots({ownerUserId:owner},capture)).created,1);
    });
    const id=randomUUID();
    const operation=capturedAccount===account
      ? {type:'deposit',at:'2026-09-01T23:00:00Z',amount:'50',currency:'USD'}
      : {type:'transfer',at:'2026-09-01T23:00:00Z',direction:'out',amount:'50',currency:'USD',transferId:id,peerAccountId:peer};
    const {result}=await f.mutate(operation,account,{operationId:id});
    assert.deepEqual(result,{status:'invalid',reason:'event_precedes_recorded_snapshot'});
    const ledger=await f.queries.readNativeLedger({ownerUserId:owner});
    assert.deepEqual(ledger.accounts.map(row=>row.state.cash.USD),['300','100']);
    assert.equal(ledger.entries.filter(entry=>entry.operationId===id).length,0,'neither transfer leg may commit');
    assert.equal(ledger.snapshots.length,1);
    setNow(t,'2026-09-02T01:00:00Z');
    const report=f.valuation.buildTrackedCurrencyPortfolio(await f.evidence('2026-09-02T01:00:00Z','100','USD','1400',capturedAccount));
    assert.equal(report.current.total,capturedAccount===account?'300':'100');
    assert.equal(report.performanceReturn,null,'the intraday record cannot acquire phantom investment gain');
  }
});

it('accepts later explicit costs without manufacturing earlier transaction history',async()=>{
  const f=await fixture();
  await f.pg.query("insert into assets(id,canonical_owner_user_id,account_id,account,currency,quantity,name,ticker) values($1,$2,$3,'one','USD',10,'Existing','EXIST')",[asset,owner,account]);
  await f.open(account,{KRW:'0',USD:'0'},[{assetId:asset,currency:'USD',quantity:'10',costLots:null}]);
  assert.equal((await f.mutate({type:'cost_basis',assetId:asset,costLots:[{amount:'1000',currency:'USD',at,source:'user_native_ledger',remaining:{n:'1',d:'1'}}]})).result.status,'created');
  const ledger=await f.queries.readNativeLedger({ownerUserId:owner},account);
  assert.equal(ledger.entries[0].data.state.positions[0].costLots,null);
  assert.equal(ledger.accounts[0].state.positions[0].costLots[0].amount,'1000');
  assert.deepEqual(ledger.entries.map(row=>row.data.event.type),['opening','cost_basis']);
  assert.equal((await f.pg.query('select average_cost from assets where id=$1',[asset])).rows[0].average_cost,null);
});

it('rejects legacy archival of a nonzero native holding without changing its ledger',async()=>{
  const f=await fixture();
  await f.pg.query("insert into assets(id,canonical_owner_user_id,account_id,account,currency,quantity,name,ticker) values($1,$2,$3,'one','USD',10,'Existing','EXIST')",[asset,owner,account]);
  await f.open(account,{KRW:'0',USD:'0'},[{assetId:asset,currency:'USD',quantity:'10',costLots:null}]);
  await assert.rejects(f.pg.query('update assets set archived_at=now() where id=$1',[asset]),/native_ledger_required/);
  assert.equal((await f.pg.query('select archived_at from assets where id=$1',[asset])).rows[0].archived_at,null);
  assert.equal((await f.queries.readNativeLedger({ownerUserId:owner},account)).accounts[0].state.cash.USD,'0');
  assert.equal((await f.queries.readNativeLedger({ownerUserId:owner},account)).accounts[0].state.positions[0].quantity,'10');
});

it('keeps native snapshot evidence opt-in, non-sample and tenant-scoped',async()=>{
  const f=await fixture();
  await assert.rejects(f.pg.query("insert into daily_portfolio_snapshots(id,canonical_owner_user_id,account_id,native_evidence) values($1,$2,$3,'{}')",[randomUUID(),owner,account]),/snapshot_native_evidence_check/);
  await f.pg.query("insert into daily_portfolio_snapshots(id,canonical_owner_user_id,account_id,source,native_evidence,captured_at) values($1,$2,$3,'native_ledger_v1','{\"version\":1}',now())",[randomUUID(),owner,account]);
  assert.equal((await f.queries.readNativeLedger({ownerUserId:owner},account)).snapshots.length,1);
  assert.equal((await f.queries.readNativeLedger({ownerUserId:other},account)).snapshots.length,0);
});

it('persists the real first capture once and recalculates USD +10% versus KRW -1% from dated SQL snapshots',async(t)=>{
  setNow(t,later);
  const f=await fixture();
  await f.pg.query("insert into assets(id,canonical_owner_user_id,account_id,account,currency,quantity,name,ticker) values($1,$2,$3,'one','USD',10,'Existing','EXIST')",[asset,owner,account]);
  await f.open(account,{KRW:'0',USD:'0'},[{assetId:asset,currency:'USD',quantity:'10',costLots:null}]);
  setNow(t,at);
  const initial=await f.evidence();
  assert.equal((await f.snapshots.saveNativeSnapshots({ownerUserId:owner},initial)).created,1);
  const original=(await f.pg.query('select native_evidence from daily_portfolio_snapshots')).rows[0].native_evidence;
  assert.equal((await f.snapshots.saveNativeSnapshots({ownerUserId:owner},initial)).created,0);
  const revised=await f.evidence(at,'999');
  assert.equal((await f.snapshots.saveNativeSnapshots({ownerUserId:owner},revised)).created,0);
  assert.deepEqual((await f.pg.query('select native_evidence from daily_portfolio_snapshots')).rows[0].native_evidence,original);
  assert.equal(f.valuation.buildTrackedCurrencyPortfolio(await f.evidence(later)).movement,null,'intraday captures never substitute for daily baselines');
  await regularBaseline(f,t);
  setNow(t,later);
  for(const [currency,total,change] of [['USD','1100','100'],['KRW','1386000','-14000']]) {
    const next=await f.evidence(later,'110',currency,'1260');
    const result=f.valuation.buildTrackedCurrencyPortfolio(next);
    assert.equal(result.current.total,total); assert.equal(result.movement.attribution.investmentChange,change);
    assert.equal(result.performanceReturn.status,'ready');
    assert.ok(Math.abs(result.performanceReturn.totalReturn-(currency==='USD'?0.1:-0.01))<1e-12);
    assert.equal(Number(result.current.total)/Number(result.history[0].total)-1,currency==='USD'?0.10000000000000009:-0.010000000000000009);
  }
  assert.equal((await f.snapshots.saveNativeSnapshots({ownerUserId:owner},initial)).status,'stale');
  assert.equal((await f.snapshots.saveNativeSnapshots({ownerUserId:other},await f.evidence(later))).created,0);
});

it('does not snapshot a sequence changed after valuation was read',async(t)=>{
  setNow(t,at);
  const f=await fixture(); await f.open(account,{KRW:'0',USD:'1000'});
  const capture=await f.evidence();
  f.setBeforeWrite(async()=>{ assert.equal((await f.mutate({type:'deposit',amount:'1',currency:'USD',at})).result.status,'created'); });
  assert.equal((await f.snapshots.saveNativeSnapshots({ownerUserId:owner},capture)).created,0);
  assert.equal((await f.pg.query('select count(*)::int as n from daily_portfolio_snapshots')).rows[0].n,0);
});

it('rejects legacy quantity divergence before a native snapshot is stored',async(t)=>{
  setNow(t,at);
  const f=await fixture();
  await f.pg.query("insert into assets(id,canonical_owner_user_id,account_id,account,currency,quantity,name) values($1,$2,$3,'one','USD',10,'Existing')",[asset,owner,account]);
  await f.open(account,{KRW:'0',USD:'0'},[{assetId:asset,currency:'USD',quantity:'10',costLots:null}]);
  const capture=await f.evidence();
  await assert.rejects(f.pg.query('update assets set quantity=11 where id=$1',[asset]),/native_ledger_required/);
  assert.equal((await f.snapshots.saveNativeSnapshots({ownerUserId:owner},capture)).created,1);
});

it('includes income and fees in investment gain and excludes withdrawal from SQL-backed movement',async(t)=>{
  setNow(t,at);
  const f=await fixture(); await f.open(account,{KRW:'0',USD:'2000'});
  await regularBaseline(f,t);
  setNow(t,later);
  assert.equal((await f.mutate({type:'buy',assetId:asset,quantity:'10',price:'100',currency:'USD',fee:{amount:'2',currency:'USD'}},account,{newAsset:{id:asset,name:'Actual test stock',ticker:'TEST',market:'us',currency:'USD',assetType:'stock'}})).result.status,'created');
  assert.equal((await f.mutate({type:'sell',assetId:asset,quantity:'4',price:'110',currency:'USD',fee:{amount:'1',currency:'USD'}})).result.status,'created');
  assert.equal((await f.mutate({type:'withdraw',amount:'200',currency:'USD'})).result.status,'created');
  assert.equal((await f.mutate({type:'dividend',amount:'5',currency:'USD',assetId:asset})).result.status,'created');
  const result=f.valuation.buildTrackedCurrencyPortfolio(await f.evidence(later,'110'));
  assert.equal(result.current.total,'1902');
  assert.equal(result.movement.reason,null);
  assert.equal(result.movement.attribution.investmentChange,'102');
  assert.equal(result.movement.attribution.valuationChange,'-98');
  assert.equal(result.movement.attribution.assetTradeFlow,'-200');
  const a=result.movement.attribution;
  assert.equal(a.otherCashReturn,'2');
  assert.equal(a.positions.find(row=>row.id===asset).change,'100');
  assert.equal(result.performanceReturn.status,'ready');
  assert.ok(Math.abs(result.performanceReturn.totalReturn-0.051)<1e-12);
  assert.equal(Decimal.from(a.price).add(a.exchange).add(a.assetTradeFlow).add(a.otherCashReturn).compare(a.valuationChange),0);
  assert.equal(Decimal.from(a.price).add(a.exchange).add(a.otherCashReturn).compare(a.investmentChange),0);
});

it('applies an actual split and dividend once using original SQL quantities and raw prices',async(t)=>{
  setNow(t,at);
  const f=await fixture();
  await f.pg.query("insert into assets(id,canonical_owner_user_id,account_id,account,currency,quantity,name) values($1,$2,$3,'one','USD',10,'Existing')",[asset,owner,account]);
  await f.open(account,{KRW:'0',USD:'0'},[{assetId:asset,currency:'USD',quantity:'10',costLots:null}]);
  await regularBaseline(f,t);
  setNow(t,later);
  assert.equal((await f.mutate({type:'split',assetId:asset,ratio:{n:'2',d:'1'}})).result.status,'created');
  assert.equal((await f.mutate({type:'dividend',assetId:asset,amount:'10',currency:'USD'})).result.status,'created');
  const evidence=await f.evidence(later,'50');
  const result=f.valuation.buildTrackedCurrencyPortfolio(evidence);
  assert.equal(result.current.total,'1010'); assert.equal(result.history[0].total,'1000');
  assert.equal(result.movement.reason,null);
  assert.equal(result.movement.attribution.price,'0'); assert.equal(result.movement.attribution.otherCashReturn,'10');
  assert.equal(result.movement.attribution.investmentChange,'10');
  assert.equal(Number(evidence.history[0].positions.find(row=>row.id===asset).observation.quantity),10);
  assert.equal(Number(evidence.current.positions.find(row=>row.id===asset).observation.quantity),20);
});

it('captures cash-only owners on the existing daily job without provider calls and retries idempotently',async()=>{
  const f=await fixture(); await f.open(account,{KRW:'0',USD:'2000'});
  const [job]=await importWithPorts(['src/lib/snapshots/native-daily-job.ts'],{
    '@/db/client':{db:drizzle(f.pg),sqlClient:{query:()=>{throw new Error('durable work not requested');}}},
    '@/db/queries/native-cutoff-evidence':f.cutoff,
    '@/db/queries/native-portfolio-snapshots':f.snapshots,
  });
  const run = (options = {}) => job.runNativeDailySnapshotJob({now:new Date('2026-09-02T00:00:00Z'),snapshotDate:'2026-09-02',...options});
  const missingFixing=await run({snapshotDate:'2026-09-03',now:new Date('2026-09-03T00:00:00Z'),dryRun:false});
  assert.equal(missingFixing.created,0);
  let result=await run(); assert.equal(result.dryRun,true); assert.equal(result.targetCount,1); assert.equal(result.created,0);
  assert.equal((await f.pg.query('select count(*)::int as n from daily_portfolio_snapshots')).rows[0].n,0);
  result=await run({dryRun:false}); assert.equal(result.created,1); assert.equal(result.failedCount,0);
  assert.equal((await run({dryRun:false})).created,0);
  await f.pg.query("update app_users set status='disabled' where id=$1",[owner]);
  assert.equal((await job.runNativeDailySnapshotJob()).targetCount,0);
});

it('keeps closed empty account history and rejects further account writes',async(t)=>{
  setNow(t,at); const f=await fixture(); await f.open(account,{KRW:'0',USD:'1000'});
  await regularBaseline(f,t);
  setNow(t,later); await f.mutate({type:'withdraw',amount:'1000',currency:'USD'});
  await f.pg.query('update accounts set is_active=false,updated_at=$2 where id=$1',[account,later]);
  const ledger=await f.queries.readNativeLedger({ownerUserId:owner},account);
  assert.equal(ledger.accounts[0].active,false); assert.equal(ledger.snapshots.length,1);
  const evidence=await f.evidence(later);
  const result=f.valuation.buildTrackedCurrencyPortfolio(evidence);
  assert.equal(result.current.total,'0'); assert.equal(result.movement.attribution.investmentChange,'0');
  assert.equal(result.movement.attribution.assetTradeFlow,'-1000');
  assert.deepEqual(evidence.nativeSequences,{});
  assert.equal((await f.mutate({type:'deposit',amount:'1',currency:'USD'})).result.status,'inactive');
});

it('retains the observed spot FX from an immutable capture without replacing it with today FX',async(t)=>{
  setNow(t,at); const f=await fixture(); await f.open(account,{KRW:'1400000',USD:'1000'});
  await regularBaseline(f,t,true);
  setNow(t,later);
  const result=f.valuation.buildTrackedCurrencyPortfolio(await f.evidence(later,'100','USD','1260'));
  assert.equal(result.history[0].total,'2000');
  assert.ok(Math.abs(Number(result.current.total)-(1000+1400000/1260))<1e-10);
  assert.equal(result.movement.reason,null);
  const saved=(await f.pg.query('select native_evidence from daily_portfolio_snapshots')).rows[0].native_evidence;
  assert.equal(saved.fx[0].rate,'1400'); assert.equal(saved.fx[0].kind,'spot');
});

it('does not let missing or stale evidence occupy the immutable daily snapshot slot',async(t)=>{
  setNow(t,at);
  const f=await fixture();
  await f.pg.query("insert into assets(id,canonical_owner_user_id,account_id,account,currency,quantity,name) values($1,$2,$3,'one','USD',10,'Existing')",[asset,owner,account]);
  await f.open(account,{KRW:'1400000',USD:'0'},[{assetId:asset,currency:'USD',quantity:'10',costLots:null}]);
  const missingFx=await f.evidence(); missingFx.fx=[];
  assert.equal((await f.snapshots.saveNativeSnapshots({ownerUserId:owner},missingFx)).status,'incomplete');
  const stalePrice=await f.evidence(); stalePrice.current.positions[0].observation.priceObservedAt='2026-08-01T00:00:00Z';
  assert.equal((await f.snapshots.saveNativeSnapshots({ownerUserId:owner},stalePrice)).status,'incomplete');
  assert.equal((await f.pg.query('select count(*)::int as n from daily_portfolio_snapshots')).rows[0].n,0);
  assert.equal((await f.snapshots.saveNativeSnapshots({ownerUserId:owner},await f.evidence())).created,1);
});

it('enforces real API authentication, session continuity, origin and body ownership with durable duplicate handling',async(t)=>{
  const oldMode=process.env.NATIVE_LEDGER_ROLLOUT, oldOwners=process.env.NATIVE_LEDGER_QA_OWNERS;
  t.after(()=>{for(const [key,value] of [['NATIVE_LEDGER_ROLLOUT',oldMode],['NATIVE_LEDGER_QA_OWNERS',oldOwners]]) { if(value===undefined) delete process.env[key]; else process.env[key]=value; }});
  delete process.env.NATIVE_LEDGER_ROLLOUT;
  const f=await fixture(true);
  const request=(method,body,origin='https://local.test')=>new Request('https://local.test/api/portfolio/ledger',{method,headers:{origin,'content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
  f.setIdentity('verified-one',false);
  assert.equal((await f.route.GET(request('GET'))).status,401);
  f.setIdentity('verified-one');
  const get=await f.route.GET(request('GET')); assert.equal(get.status,200); assert.equal(get.headers.get('cache-control'),'private, no-store');
  const {sessionKey,serverNow}=await get.json();
  assert.ok(Number.isFinite(Date.parse(serverNow)) && Date.parse(serverNow)<=Date.now(),'ledger GET supplies an uncached server clock observation');
  const mutation={operationId:randomUUID(),accountId:account,expectedSequence:null,opening:{at,cash:{KRW:'0',USD:'0'},positions:[]}};
  assert.equal((await f.route.POST(request('POST',{sessionKey,mutation},'https://foreign.test'))).status,400);
  assert.equal((await f.route.POST(request('POST',{sessionKey,mutation,ownerUserId:other}))).status,400);
  assert.equal((await f.route.POST(request('POST',{sessionKey,mutation:{...mutation,ownerUserId:other}}))).status,400);
  f.setIdentity('verified-two'); assert.equal((await f.route.POST(request('POST',{sessionKey,mutation}))).status,409);
  f.setIdentity('verified-one',false); assert.equal((await f.route.POST(request('POST',{sessionKey,mutation}))).status,401);
  f.setIdentity('verified-one');
  assert.equal((await f.route.POST(request('POST',{sessionKey,mutation}))).status,503);
  assert.equal((await f.queries.readNativeLedger({ownerUserId:owner},account)).entries.length,0);
  process.env.NATIVE_LEDGER_ROLLOUT='qa'; process.env.NATIVE_LEDGER_QA_OWNERS=owner;
  const future=await f.route.POST(request('POST',{sessionKey,mutation:{...mutation,operationId:randomUUID(),opening:{...mutation.opening,at:new Date(Date.now()+60_000).toISOString()}}}));
  assert.equal(future.status,400);assert.equal((await future.json()).error,'invalid_time','server writer still rejects future timestamps without a device-clock grace period');
  const created=await f.route.POST(request('POST',{sessionKey,mutation})); assert.equal(created.status,201);
  assert.equal((await created.json()).snapshot,'scheduled','a transaction must never create an intraday daily baseline');
  assert.equal((await f.route.POST(request('POST',{sessionKey,mutation}))).status,200);
  assert.equal((await f.queries.readNativeLedger({ownerUserId:owner},account)).entries.length,1);
  const trade={operationId:randomUUID(),accountId:account,expectedSequence:0,
    event:{type:'buy',at:later,assetId:asset,currency:'USD',quantity:'0.0151',price:'12.3456',settlementStatus:'unconfirmed'},
    newAsset:{id:asset,name:'Synthetic test',market:'us',assetType:'stock',currency:'USD',ticker:'U1'}};
  for (const ticker of [123,['U1']]) {
    const invalid={...trade,newAsset:{...trade.newAsset,ticker}};
    assert.equal((await f.route.POST(request('POST',{sessionKey,mutation:invalid}))).status,400);
  }
  assert.equal((await f.route.POST(request('POST',{sessionKey,mutation:trade}))).status,201);
  const stored=(await f.queries.readNativeLedger({ownerUserId:owner},account)).entries.find(row=>row.operationId===trade.operationId);
  const read={sessionKey,action:'readRecord',accountId:account,recordId:stored.id};
  const actual=await f.route.POST(request('POST',read));assert.equal(actual.status,200);
  const row=await actual.json();assert.equal(row.id,stored.id);assert.equal(row.event.price,'12.3456');
  assert.equal(row.sessionKey,sessionKey);assert.equal(row.request,undefined);
  assert.equal((await f.route.POST(request('POST',{...read,accountId:foreign}))).status,404);
  assert.equal((await f.route.POST(request('POST',{...read,mutation}))).status,400);
  assert.equal((await f.route.POST(request('POST',{...read,sessionKey:'stale'}))).status,409);
  assert.equal((await f.route.POST(request('POST',read,'https://foreign.test'))).status,400);
});

it('returns independently ordered form hints without exporting historical states, even across account ties',async()=>{
  const f=await fixture(true);
  await f.pg.query(`insert into event_ledger_entries(id,canonical_owner_user_id,event_date,event_type,source,recorded_at,account,account_id,asset_name,before_value,after_value,native_sequence,native_operation_id,native_data)
    select gen_random_uuid(),a.canonical_owner_user_id,'2026-09-01',kind,'native_ledger_v1',
      '2026-09-01'::timestamptz+(n/3)*interval '1 second',a.code,a.id,'','','',n,gen_random_uuid(),
      jsonb_build_object('request',jsonb_build_object('secret','excluded'),'state',jsonb_build_object('padding',repeat('x',2048)),
        'event',jsonb_build_object('type',kind,'at','2026-09-01T00:00:00Z','quantity',n::text,'currency','USD'))
    from accounts a cross join generate_series(1,340) n cross join lateral (
      select case when n > 70 then 'deposit' when n % 2=0 then 'buy' else 'sell' end as kind
    ) kinds`);
  const full=await f.queries.readNativeLedger({ownerUserId:owner},undefined,{includeSnapshots:false});
  const response=await f.route.GET(new Request('https://local.test/api/portfolio/ledger'));
  assert.equal(response.status,200);
  const result=await response.json();
  assert.deepEqual(result.accounts.map(row=>row.id),[account,peer]);
  assert.equal(result.ordering.length,500);
  assert.equal(result.trades.length,100);
  assert.deepEqual(result.ordering,full.entries.slice(-500).map(({id,accountId,data:{event:{at,type}}})=>({id,accountId,at,type})));
  assert.deepEqual(result.trades,full.entries.filter(row=>['buy','sell'].includes(row.data.event.type)).slice(-100)
    .map(({id,accountId,data:{event}})=>({id,accountId,event})));
  assert.ok(result.ordering.every(row=>row.type==='deposit'));
  const batch=f.batches.at(-1);
  assert.equal(batch.tenant,true);
  assert.deepEqual(batch.options,{isolationLevel:'RepeatableRead',readOnly:true});
  assert.equal(batch.commands.length,3);
  const hints=batch.commands[2];
  const exported=(await f.pg.query(hints.text,hints.params)).rows;
  assert.deepEqual(exported,[{complete:true,ordering:result.ordering,trades:result.trades}]);
  assert.ok(JSON.stringify(exported).length*10<JSON.stringify(full.entries).length);
});

it('keeps current cash, quantity, costs and new writes after the native event window is exceeded',async(t)=>{
  setNow(t,later);
  const f=await fixture();
  await f.pg.query("insert into assets(id,canonical_owner_user_id,account_id,account,currency,quantity,name) values($1,$2,$3,'one','USD',10,'Existing')",[asset,owner,account]);
  const opening=await f.open(account,{KRW:'0',USD:'250'},[{assetId:asset,currency:'USD',quantity:'10',costLots:[{amount:'600',currency:'USD',at:'2026-08-01T00:00:00Z',source:'user_native_ledger',remaining:{n:'1',d:'1'}}]}]);
  // Deterministic historical deposits: independent expected cash = 250 + 10,001.
  // Seed only the isolated database; actual application writer is used below.
  await f.pg.query(`insert into event_ledger_entries(id,canonical_owner_user_id,event_date,event_type,source,recorded_at,account,account_id,asset_name,before_value,after_value,native_sequence,native_operation_id,native_data)
    select gen_random_uuid(),$1::uuid,'2026-09-01','deposit','native_ledger_v1',$3::timestamptz+n*interval '1 second','one',$2::uuid,'','','',n,operation,
      jsonb_build_object('request',jsonb_build_object('operationId',operation),'event',jsonb_build_object('type','deposit','at',$3::timestamptz+n*interval '1 second','amount','1','currency','USD'),
        'state',jsonb_set(jsonb_set(jsonb_set(a.native_state,'{sequence}',to_jsonb(n)),'{at}',to_jsonb(to_char(($3::timestamptz+n*interval '1 second') at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'))),'{cash,USD}',to_jsonb((250+n)::text)),
        'effect',jsonb_build_object('cashLegs',jsonb_build_array(jsonb_build_object('currency','USD','delta','1','kind','external'))))
    from accounts a cross join generate_series(1,10001) n cross join lateral (select gen_random_uuid() as operation where n>0) op where a.id=$2::uuid`,[owner,account,at]);
  await f.pg.query("update accounts set native_state=(select native_data->'state' from event_ledger_entries where account_id=$1 and native_sequence=10001) where id=$1",[account]);
  let ledger=await f.queries.readNativeLedger({ownerUserId:owner},account);
  assert.equal(ledger.accountsComplete,true); assert.equal(ledger.entriesComplete,false); assert.equal(ledger.historyComplete,false);
  assert.deepEqual(ledger.entries,[]); assert.deepEqual(ledger.snapshots,[]);
  const query=f.batches.at(-1).commands[2];
  const exported=(await f.pg.query(query.text,query.params)).rows;
  assert.deepEqual(exported,[{complete:false,rows:[]}],'over-cap query returns metadata, not 10,001 full-state JSON objects');
  const form=await f.queries.readNativeLedgerForm({ownerUserId:owner});
  assert.equal(form.entriesComplete,false);
  assert.deepEqual(form.ordering,[]);assert.deepEqual(form.trades,[]);
  assert.equal(form.accounts[0].state.cash.USD,'10251');
  const importAll=await f.queries.readNativeImportLedger({ownerUserId:owner});assert.equal(importAll.entriesComplete,false);
  const importPeer=await f.queries.readNativeImportLedger({ownerUserId:owner},peer);assert.equal(importPeer.entriesComplete,true);assert.ok(importPeer.accounts.every(a=>a.id!==foreign));assert.ok(importPeer.entries.every(e=>e.accountId===peer));
  const importOwn=await f.queries.readNativeImportLedger({ownerUserId:owner},account);assert.equal(importOwn.entriesComplete,false);
  let evidence=await f.evidence(later), report=f.valuation.buildTrackedCurrencyPortfolio(evidence);
  assert.equal(report.current.total,'11251'); assert.equal(report.current.positions.find(p=>p.id===asset).cost,'600');
  assert.equal(evidence.current.positions.find(p=>p.id===asset).observation.quantity,'10.000000');
  assert.equal(evidence.ledgerComplete,true); assert.equal(evidence.cashFlows,undefined); assert.equal(evidence.trades,null);
  assert.equal(evidence.realizedTradesComplete,false); assert.equal(evidence.realizedTrades,null);
  assert.equal(report.performanceReturn,null); assert.equal(report.realizedPnl.total,null); assert.deepEqual(report.history,[]);
  const beforeWrite=f.batches.length;
  const input={operationId:randomUUID(),accountId:account,expectedSequence:10001,event:{type:'deposit',at:later,amount:'5',currency:'USD'}};
  assert.deepEqual(await f.queries.writeNativeMutation({ownerUserId:owner},input),{status:'created'});
  const preflight=f.batches[beforeWrite];
  assert.deepEqual(preflight.commands[1].params[1],[account]);
  assert.ok(preflight.commands[2].text.includes('native_operation_id=$2::uuid'));
  assert.equal((await f.queries.writeNativeMutation({ownerUserId:owner},input)).status,'existing');
  assert.equal((await f.queries.writeNativeMutation({ownerUserId:owner},opening)).status,'existing','old retry remains discoverable beyond the historical window');
  assert.equal((await f.queries.writeNativeMutation({ownerUserId:owner},{...input,event:{...input.event,amount:'6'}})).status,'conflict');
  assert.equal((await f.queries.writeNativeMutation({ownerUserId:other},input)).status,'conflict');
  evidence=await f.evidence(later); report=f.valuation.buildTrackedCurrencyPortfolio(evidence);
  assert.equal(report.current.total,'11256');
  assert.equal((await f.snapshots.saveNativeSnapshots({ownerUserId:owner},evidence)).created,1,'missing history does not prevent a new complete capture');
  ledger=await f.queries.readNativeLedger({ownerUserId:owner},account);
  assert.equal(ledger.accounts[0].state.cash.USD,'10256'); assert.equal(ledger.accounts[0].state.sequence,10002);
});

it('does not let the snapshot window or account-list cap prevent scoped current reads and writes',async(t)=>{
  setNow(t,later);
  const f=await fixture();
  const old='2023-01-01T00:00:00Z';
  const opening={operationId:randomUUID(),accountId:account,expectedSequence:null,opening:{at:old,cash:{KRW:'0',USD:'100'},positions:[]}};
  assert.equal((await f.queries.writeNativeMutation({ownerUserId:owner},opening)).status,'created');
  const base=(await f.evidence(old)).current;
  await f.pg.query(`insert into daily_portfolio_snapshots(canonical_owner_user_id,snapshot_date,account,account_id,source,captured_at,native_evidence)
    select $1::uuid,($3::timestamptz+n*interval '1 day')::date,'one',$2::uuid,'native_ledger_v1',$3::timestamptz+n*interval '1 day',
      jsonb_build_object('version',1,'sequence',0,'fx','[]'::jsonb,'frame',jsonb_set($4::jsonb,'{at}',to_jsonb(($3::timestamptz+n*interval '1 day')::text)))
    from generate_series(1,1001) n`,[owner,account,old,JSON.stringify(base)]);
  let ledger=await f.queries.readNativeLedger({ownerUserId:owner},account);
  assert.equal(ledger.historyComplete,true); assert.equal(ledger.entriesComplete,true); assert.equal(ledger.entries.length,1);
  assert.equal(ledger.snapshots.length,1001);
  assert.equal(new Set(ledger.snapshots.map(row=>row.evidence.frame.at)).size,1001);
  const range=await f.queries.readNativeLedger({ownerUserId:owner},account,{snapshotFrom:'2023-01-10',snapshotTo:'2023-01-19'});
  assert.equal(range.historyComplete,true);assert.equal(range.snapshots.length,10);
  let evidence=await f.evidence(later),report=f.valuation.buildTrackedCurrencyPortfolio(evidence);
  assert.equal(report.current.total,'100'); assert.equal(report.performanceReturn,null); assert.deepEqual(report.history,[]);
  assert.equal((await f.mutate({type:'deposit',amount:'25',currency:'USD'})).result.status,'created');
  await f.pg.query("insert into accounts(id,canonical_owner_user_id,code,name) select gen_random_uuid(),$1::uuid,'bounded-'||n,'Bounded' from generate_series(1,205) n",[owner]);
  const all=await f.queries.readNativeLedger({ownerUserId:owner});
  assert.equal(all.accountsComplete,false); assert.equal(all.accounts.length,200);
  const incomplete=f.projection.attachNativeLedgerEvidence({ownerId:owner,reporting:'USD',asOf:later,current:{at:later,source:'test',scopeComplete:false,positions:[]},history:[],trades:null,fx:[],maxFxAgeMs:0,maxPriceAgeMs:0},all,'all');
  assert.equal(f.valuation.buildTrackedCurrencyPortfolio(incomplete).current.total,null,'bounded accounts are not presented as the full portfolio');
  assert.equal((await f.mutate({type:'deposit',amount:'10',currency:'USD'})).result.status,'created');
  evidence=await f.evidence(later); report=f.valuation.buildTrackedCurrencyPortfolio(evidence);
  assert.equal(report.current.total,'135'); assert.equal((await f.snapshots.saveNativeSnapshots({ownerUserId:owner},evidence)).created,1);
  ledger=await f.queries.readNativeLedger({ownerUserId:owner},account);
  assert.equal(ledger.accountsComplete,true); assert.equal(ledger.accounts[0].state.cash.USD,'135');
  const rejected=await f.mutate({type:'deposit',amount:'1',currency:'USD',at:'2026-09-01T23:00:00Z'});
  assert.deepEqual(rejected.result,{status:'invalid',reason:'event_precedes_recorded_snapshot'});
});

it('rejects an oversized historical JSON payload before returning it without losing current state',async()=>{
  const f=await fixture(); await f.open(account,{KRW:'0',USD:'250'});
  // Exercise the expanded JSON byte limit independently of the row count. This
  // synthetic historical padding is never part of a browser mutation contract.
  await f.pg.query("update event_ledger_entries set native_data=native_data||jsonb_build_object('synthetic_padding',repeat('x',17*1024*1024)) where account_id=$1 and native_data is not null",[account]);
  const ledger=await f.queries.readNativeLedger({ownerUserId:owner},account);
  assert.equal(ledger.entriesComplete,false); assert.equal(ledger.accounts[0].state.cash.USD,'250');
  const query=f.batches.at(-1).commands[2];
  assert.deepEqual((await f.pg.query(query.text,query.params)).rows,[{complete:false,rows:[]}]);
  const form=await f.queries.readNativeLedgerForm({ownerUserId:owner});
  assert.equal(form.entriesComplete,false);assert.equal(form.accounts[0].state.cash.USD,'250');
  assert.deepEqual(form.ordering,[]);assert.deepEqual(form.trades,[]);
  assert.equal((await f.mutate({type:'deposit',amount:'1',currency:'USD'})).result.status,'created');
  assert.equal(f.valuation.buildTrackedCurrencyPortfolio(await f.evidence(later)).current.total,'251');
});


it('persists native settlement, exact fractional quantities, archive/rebuy identity and atomic retries',async()=>{
  const f=await fixture(); await f.open(account,{KRW:'1000000',USD:'50'});
  const buy={type:'buy',assetId:asset,quantity:'0.411494',currency:'USD',settlement:{amount:'420000',currency:'KRW'}};
  const instrument={id:asset,name:'Fractional stock',ticker:'FRACT',market:'us',currency:'USD',assetType:'stock'};
  const first=await f.mutate(buy,account,{newAsset:instrument}); assert.equal(first.result.status,'created');
  assert.equal((await f.queries.writeNativeMutation({ownerUserId:owner},first.input)).status,'existing');
  let ledger=await f.queries.readNativeLedger({ownerUserId:owner},account);
  assert.deepEqual(ledger.accounts[0].state.cash,{KRW:'580000',USD:'50'});
  assert.equal(ledger.entries.at(-1).data.effect.execution.average,null);
  assert.equal((await f.mutate({...buy,type:'sell'})).result.status,'created');
  ledger=await f.queries.readNativeLedger({ownerUserId:owner},account); assert.equal(ledger.accounts[0].assets[0].archived,true);
  const nextId=randomUUID();
  assert.equal((await f.mutate({...buy,assetId:nextId},account,{newAsset:{...instrument,id:nextId}})).result.status,'created');
  ledger=await f.queries.readNativeLedger({ownerUserId:owner},account);
  assert.equal(ledger.accounts[0].assets.length,1); assert.equal(ledger.accounts[0].assets[0].id,asset); assert.equal(ledger.accounts[0].assets[0].archived,false);
  assert.equal(ledger.entries.at(-1).data.event.assetId,asset);
  const attack=await f.mutate({...buy,assetId:randomUUID()}); assert.equal(attack.result.status,'invalid');
});

it('captures the same exclusive 07:00 state after 07:00/07:05/07:30/08:00 worker delays',async()=>{
  const f=await fixture(); await f.open(account,{KRW:'0',USD:'1000'});
  const boundary='2026-09-01T22:00:00.000Z';
  assert.equal((await f.mutate({type:'deposit',amount:'100',currency:'USD',at:'2026-09-01T21:59:59.999Z'})).result.status,'created');
  assert.equal((await f.mutate({type:'deposit',amount:'50',currency:'USD',at:boundary})).result.status,'created');
  assert.equal((await f.mutate({type:'deposit',amount:'25',currency:'USD',at:'2026-09-01T22:00:00.001Z'})).result.status,'created');
  assert.equal((await f.mutate({type:'deposit',amount:'20',currency:'USD',at:'2026-09-01T22:05:00Z'})).result.status,'created');
  for(const capturedAt of [boundary,'2026-09-01T22:05:00Z','2026-09-01T22:30:00Z','2026-09-01T23:00:00Z']) {
    const evidence=await f.cutoff.readNativeCutoffEvidence({ownerUserId:owner},account,'2026-09-02',capturedAt);
    assert.equal(evidence.current.at,boundary); assert.equal(evidence.current.boundary,'before');
    assert.equal(evidence.nativeSequences[account],1);
    assert.equal(f.valuation.buildTrackedCurrencyPortfolio(evidence).current.total,'1100');
  }
  const capturedAt='2026-09-01T22:30:00Z';
  const evidence=await f.cutoff.readNativeCutoffEvidence({ownerUserId:owner},account,'2026-09-02',capturedAt);
  assert.deepEqual(await f.snapshots.saveNativeCutoffSnapshots({ownerUserId:owner},evidence,'2026-09-02',capturedAt),{status:'ready',created:1});
  assert.equal((await f.snapshots.saveNativeCutoffSnapshots({ownerUserId:owner},evidence,'2026-09-02',capturedAt)).created,0);
  const projected=await f.evidence('2026-09-02T00:00:00Z');
  const report=f.valuation.buildTrackedCurrencyPortfolio(projected);
  assert.equal(report.current.total,'1195'); assert.equal(report.movement.valuationChange,'95');
  assert.equal(report.movement.attribution.investmentChange,'0'); assert.equal(report.performanceReturn.totalReturn,0);
  const saved=(await f.pg.query("select captured_at,native_evidence from daily_portfolio_snapshots where source='native_ledger_cutoff_v2'")).rows[0];
  assert.equal(new Date(saved.captured_at).toISOString(),new Date(capturedAt).toISOString());
  assert.equal(saved.native_evidence.frame.at,boundary);
});

it('fences a historical write strictly before cutoff but accepts an exact-boundary event',async()=>{
  const f=await fixture(); await f.open(account,{KRW:'0',USD:'100'});
  const cutoff='2026-09-01T22:00:00.000Z',now='2026-09-01T22:30:00.000Z';
  const evidence=await f.cutoff.readNativeCutoffEvidence({ownerUserId:owner},account,'2026-09-02',now);
  assert.equal((await f.snapshots.saveNativeCutoffSnapshots({ownerUserId:owner},evidence,'2026-09-02',now)).created,1);
  assert.equal((await f.mutate({type:'deposit',amount:'1',currency:'USD',at:'2026-09-01T21:59:59.999Z'})).result.reason,'event_precedes_recorded_snapshot');
  assert.equal((await f.mutate({type:'deposit',amount:'1',currency:'USD',at:cutoff})).result.status,'created');
});

it('uses a pre-cutoff holding quantity even after a later full sale, with no current-price backfill',async()=>{
  const f=await fixture(); await f.open(account,{KRW:'0',USD:'1000'});
  const now='2026-09-02T04:30:00.000Z';
  await f.mutate({type:'buy',assetId:asset,quantity:'2',price:'100',currency:'USD',at:'2026-09-01T21:00:00Z'},account,{newAsset:{id:asset,name:'Test',ticker:'TEST',market:'us',currency:'USD',assetType:'stock'}});
  await f.pg.query("insert into asset_price_snapshots values('TEST','us','USD',110,'kis_overseas_dailyprice:NAS','2026-09-01','2026-09-02T04:01:00Z',false,'TEST','NAS')");
  await f.mutate({type:'sell',assetId:asset,quantity:'2',price:'111',currency:'USD',at:'2026-09-01T22:05:00Z'});
  const evidence=await f.cutoff.readNativeCutoffEvidence({ownerUserId:owner},account,'2026-09-02',now);
  assert.equal(evidence.current.positions.find(p=>p.id===asset).observation.quantity,'2');
  assert.equal(f.valuation.buildTrackedCurrencyPortfolio(evidence).current.total,'1020');
  await f.pg.query("delete from asset_price_snapshots");
  await f.pg.query("insert into live_price_quotes values('TEST','us','USD','kis','kis_test','close','ok',110,'2026-09-01T22:05:00Z','2026-09-01T22:06:00Z')");
  const missing=await f.cutoff.readNativeCutoffEvidence({ownerUserId:owner},account,'2026-09-02',now);
  assert.equal(f.valuation.buildTrackedCurrencyPortfolio(missing).current.complete,false);
  assert.equal((await f.snapshots.saveNativeCutoffSnapshots({ownerUserId:owner},missing,'2026-09-02',now)).status,'incomplete');
});

it('retains old capture evidence but chooses canonical cutoff when v1 captures coexist',async(t)=>{
  for(const captureAt of ['2026-09-01T22:00:00.000Z','2026-09-01T22:05:00.000Z']) {
    const f=await fixture();await f.open(account,{KRW:'0',USD:'100'});
    const boundary='2026-09-01T22:00:00.000Z',later='2026-09-01T22:05:00.000Z';
    if(captureAt!==boundary) await f.mutate({type:'deposit',amount:'50',currency:'USD',at:'2026-09-01T22:01:00.000Z'});
    setNow(t,captureAt);
    assert.equal((await f.snapshots.saveNativeSnapshots({ownerUserId:owner},await f.evidence(captureAt))).created,1);
    const original=(await f.pg.query("select native_evidence from daily_portfolio_snapshots where source='native_ledger_v1'")).rows;
    if(captureAt===boundary) {setNow(t,later);await f.mutate({type:'deposit',amount:'50',currency:'USD',at:'2026-09-01T22:01:00.000Z'});}
    setNow(t,later);
    const cutoff=await f.cutoff.readNativeCutoffEvidence({ownerUserId:owner},account,'2026-09-02',later);
    assert.equal((await f.snapshots.saveNativeCutoffSnapshots({ownerUserId:owner},cutoff,'2026-09-02',later)).created,1);
    setNow(t,'2026-09-02T00:00:00Z');
    const result=f.valuation.buildTrackedCurrencyPortfolio(await f.evidence('2026-09-02T00:00:00Z'));
    assert.equal(result.current.total,'150');assert.equal(result.movement.valuationChange,'50');assert.equal(result.movement.attribution.investmentChange,'0');
    assert.deepEqual((await f.pg.query("select native_evidence from daily_portfolio_snapshots where source='native_ledger_v1'")).rows,original);
  }
});

it('does not resurrect a rejected corporate-action price from an old frozen capture',async()=>{
  const f=await fixture();await f.open(account,{KRW:'0',USD:'1000'});
  await f.mutate({type:'buy',assetId:asset,quantity:'2',price:'100',currency:'USD',at:'2026-09-01T01:00:00Z'},account,{newAsset:{id:asset,name:'Test',ticker:'TEST',market:'us',currency:'USD',assetType:'stock'}});
  const ledger=await f.queries.readNativeLedger({ownerUserId:owner},account);
  const base=await f.evidence('2026-09-01T21:00:00Z');
  const historical={version:1,sequence:1,fx:[],frame:structuredClone(base.current)};
  const row=base.current.positions.find(p=>p.id===asset);row.observation=null;row.evidenceReason='corporate_actions_pending';
  ledger.snapshots.push({accountId:account,evidence:historical});
  const cutoff=buildNativeCutoffEvidence(base,ledger,'2026-09-02','2026-09-01T22:30:00Z');
  assert.equal(cutoff.current.positions.find(p=>p.id===asset).observation,null);
  assert.equal(f.valuation.buildTrackedCurrencyPortfolio(cutoff).current.complete,false);
});

it('keeps 10 × 105 × the shared fixing of 1400 at the cutoff after cache replacement, even with an official close of 100',async()=>{
  const f=await fixture();await f.open(account,{KRW:'0',USD:'1000'});
  await f.mutate({type:'buy',assetId:asset,quantity:'10',price:'100',currency:'USD',at:'2026-09-01T21:00:00Z'},account,{newAsset:{id:asset,name:'Test',ticker:'TEST',market:'us',currency:'USD',assetType:'stock'}});
  await f.pg.query("insert into live_price_quotes values('TEST','us','USD','kis','kis_overseas_price:NAS','live','ok',105,'2026-09-01T21:59:00Z','2026-09-01T21:59:00Z')");
  await f.pg.query("insert into fx_rates(usdkrw,date,observed_at,fetched_at,source,rate_kind,status) values(1300,'2026-09-02',null,'2026-09-01T21:59:00Z','kis_overseas_price_detail:NAS',null,'ok')");
  await f.pg.query("insert into asset_price_snapshots values('TEST','us','USD',100,'kis_overseas_dailyprice:NAS','2026-09-01','2026-09-02T04:05:00Z',false,'TEST','NAS')");
  // A delayed worker reads actual preserved receipts after the live caches move.
  await f.pg.query("update live_price_quotes set price=110,price_as_of='2026-09-01T22:20:00Z',fetched_at='2026-09-01T22:20:00Z'");
  await f.pg.query("update fx_rates set usdkrw=1310,fetched_at='2026-09-01T22:20:00Z'");
  const capturedAt='2026-09-02T04:20:01Z';
  const evidence=await f.cutoff.readNativeCutoffEvidence({ownerUserId:owner},account,'2026-09-02',capturedAt);
  assert.equal(f.valuation.buildTrackedCurrencyPortfolio({...evidence,reporting:'KRW'}).current.total,'1470000');
  assert.equal(f.valuation.buildTrackedCurrencyPortfolio({...evidence,reporting:'USD'}).current.total,'1050');
  assert.equal((await f.snapshots.saveNativeCutoffSnapshots({ownerUserId:owner},evidence,'2026-09-02',capturedAt)).created,1);
  const original=(await f.pg.query('select native_evidence from daily_portfolio_snapshots')).rows[0].native_evidence;
  const retry=await f.cutoff.readNativeCutoffEvidence({ownerUserId:owner},account,'2026-09-02','2026-09-02T05:00:00Z');
  assert.equal((await f.snapshots.saveNativeCutoffSnapshots({ownerUserId:owner},retry,'2026-09-02','2026-09-02T05:00:00Z')).created,0);
  assert.deepEqual((await f.pg.query('select native_evidence from daily_portfolio_snapshots')).rows[0].native_evidence,original);
  assert.equal(original.frame.positions.find(row=>row.id===asset).observation.price,'105.000000000000');
  assert.equal(original.fx[0].fixing.serviceDate,'2026-09-02');
  assert.equal(original.fx[0].fixing.referenceDate,'2026-09-01');
  assert.equal(original.fx[0].fetchedAt,'2026-09-01T22:00:00.000Z');
});

it('rebuilds a missing market cutoff from a late verified close without a new trade or quote request', async t => {
  t.mock.timers.enable({ apis:['Date'], now: Date.parse('2026-09-02T22:10:00Z') });
  const f = await fixture();
  await f.open(account, { KRW:'0', USD:'1000' });
  await f.mutate({ type:'buy', assetId:asset, quantity:'5', price:'100', currency:'USD', at:'2026-09-01T21:00:00Z' },
    account, { newAsset:{ id:asset, name:'Synthetic', ticker:'TEST', market:'us', currency:'USD', assetType:'stock' } });
  await f.pg.query("insert into fx_rates(usdkrw,date,observed_at,fetched_at,source,rate_kind,status) values(1300,'2026-09-02',null,'2026-09-01T21:59:00Z','kis_overseas_price_detail:NAS',null,'ok')");
  let outcome;
  const [job] = await importWithPorts(['src/lib/snapshots/native-daily-job.ts'], {
    '@/db/client':{ db:drizzle(f.pg) },
    '@/db/queries/native-cutoff-evidence':f.cutoff,
    '@/db/queries/native-portfolio-snapshots':f.snapshots,
    './durable-work':{ runSnapshotWork:async (_stage, snapshotDate, execute) => {
      outcome = await execute({ownerUserId:owner, role:'user', accountId:account, snapshotDate});
      return {targetCount:1, writtenCount:Number(outcome.status === 'completed'), blockedCount:Number(outcome.status === 'blocked'), failedCount:0};
    } },
  });
  const run = () => job.runNativeDailySnapshotJob({dryRun:false, durable:true, snapshotDate:'2026-09-02'});
  await run();
  assert.deepEqual(outcome,{status:'blocked',reason:'missing_cutoff_price_evidence'});
  assert.equal((await f.pg.query('select count(*)::int as count from daily_portfolio_snapshots')).rows[0].count,0);
  await f.pg.query("insert into asset_price_snapshots values('TEST','us','USD',105,'kis_overseas_dailyprice:NAS','2026-09-01','2026-09-02T08:00:00Z',false,'TEST','NAS')");
  await run();
  assert.equal(outcome.status,'completed');
  await run();
  const rows = (await f.pg.query('select native_evidence from daily_portfolio_snapshots')).rows;
  assert.equal(rows.length,1);
  const observation = rows[0].native_evidence.frame.positions.find(item=>item.id===asset).observation;
  assert.equal(Number(observation.quantity),5);
  assert.equal(Number(observation.price),105);
  assert.equal(observation.priceReferenceDate,'2026-09-01');
  assert.equal(observation.priceFetchedAt,'2026-09-02T08:00:00.000Z');
  assert.equal(observation.priceObservedAt,undefined);
  assert.equal(observation.at,'2026-09-01T22:00:00.000Z');
});

it('waits for a new, finalized raw US receipt even when an adjusted companion exists and the raw price is unchanged', async t => {
  setNow(t,'2026-09-02T08:00:00Z');
  const f=await fixture();
  await f.open(account,{KRW:'0',USD:'1000'});
  await f.mutate({type:'buy',assetId:asset,quantity:'10',price:'100',currency:'USD',at:'2026-09-01T21:00:00Z'},
    account,{newAsset:{id:asset,name:'Synthetic',ticker:'TEST',market:'us',currency:'USD',assetType:'etf'}});
  const query=async(sql,params)=>(await f.pg.query(sql,params)).rows;
  const read=async (capturedAt='2026-09-02T08:00:00Z')=>
    (await f.cutoff.readNativeCutoffEvidence({ownerUserId:owner},account,'2026-09-02',capturedAt))
      .current.positions.find(p=>p.id===asset).observation;
  await f.pg.exec(readFileSync(new URL('../drizzle/0043_powerful_living_tribunal.sql',import.meta.url),'utf8'));
  await f.pg.exec(`
    create table market_data_sync_runs(id uuid default gen_random_uuid(),job_type text,mode text,status text,started_at timestamptz,
      finished_at timestamptz,source text,requested_count int,success_count int,failed_count int,metadata_json jsonb);
    alter table asset_price_snapshots add unique(market,currency,ticker,date),add column id uuid default gen_random_uuid(),
      add column close_price_krw numeric,add column fx_rate numeric,add column updated_at timestamptz,
      add column adjusted_close_price numeric,add column adjusted_close_provider text,add column adjusted_close_source text,
      add column adjusted_close_basis text,add column adjusted_close_fetched_at timestamptz;
    insert into asset_price_snapshots(ticker,market,currency,close_price,source,date,fetched_at,provider_symbol,provider_exchange,
      adjusted_close_price,adjusted_close_provider,adjusted_close_source,adjusted_close_basis,adjusted_close_fetched_at)
    values('TEST','us','USD',105,'kis_overseas_dailyprice:AMS','2026-09-01','2026-09-02T01:10:00Z','TEST','AMS',
      95,'kis','kis_overseas_dailyprice:AMS:adjusted_v1','provider_adjusted_close_v1','2026-09-02T04:01:00Z');
    insert into live_price_quotes values('TEST','us','USD','kis','kis_overseas_price:AMS','live','ok',110,
      '2026-09-01T22:02:00Z','2026-09-01T22:02:00Z');
  `);
  assert.equal(await read(),null);
  const claim={key:'kis:history:paired_v1:us:USD:TEST:2026-09-01:2026-09-01',claimToken:randomUUID()};
  await query(`insert into market_collection_jobs(key,kind,ticker,market,currency,start_date,end_date,status,leased_until,claim_token)
    values($1,'history','TEST','us','USD','2026-09-01','2026-09-01','running',clock_timestamp()+interval '1 minute',$2)`,
    [claim.key,claim.claimToken]);
  const row={ticker:'TEST',market:'us',currency:'USD',priceDate:'2026-09-01',closePrice:'105',source:'kis_overseas_dailyprice:AMS:raw_v2',
    providerSymbol:'TEST',providerExchange:'AMS',fetchedAt:new Date('2026-09-02T04:10:00Z'),status:'ok',isSample:false,
    adjustedClosePrice:'95',adjustedCloseBasis:'provider_adjusted_close_v1',adjustedCloseProvider:'kis',
    adjustedCloseSource:'kis_overseas_dailyprice:AMS:adjusted_v1',adjustedCloseFetchedAt:new Date('2026-09-02T04:10:02Z')};
  assert.equal((await writeKisPairedHistory(query,claim,[{...row,closePrice:'106'}])).conflictCount,1);
  assert.equal(await read(),null);
  assert.equal((await writeKisPairedHistory(query,claim,[row])).updatedCount,1);
  assert.equal(await read('2026-09-02T04:09:59Z'),null);
  const observation=await read();
  assert.equal(observation.price,'105');
  assert.equal(observation.priceFetchedAt,row.fetchedAt.toISOString());
  assert.equal(observation.source,row.source);
  assert.equal(observation.priceObservedAt,undefined);
  await writeKisPairedHistory(query,claim,[{...row,fetchedAt:new Date('2026-09-02T05:10:00Z'),adjustedCloseFetchedAt:new Date('2026-09-02T05:10:02Z')}]);
  assert.deepEqual(await read(),observation);
  const audits=await query("select metadata_json from market_data_sync_runs where job_type='kis_raw_close_finalized'");
  assert.equal(audits.length,1);
  const [receipt]=audits[0].metadata_json.receipts;
  assert.equal(Date.parse(receipt.previousFetchedAt),Date.parse('2026-09-02T01:10:00Z'));
  assert.equal(Date.parse(receipt.fetchedAt),row.fetchedAt.getTime());
  assert.equal(receipt.previousSource,'kis_overseas_dailyprice:AMS');
  for(const [source,symbol,exchange] of [[row.source,'OTHER','AMS'],[row.source,'TEST','NAS'],[row.adjustedCloseSource,'TEST','AMS']]) {
    await query('update asset_price_snapshots set source=$1,provider_symbol=$2,provider_exchange=$3',[source,symbol,exchange]);
    assert.equal(await read(),null);
  }
});

it('does not choose between retained 105 and cache 110 for the same receipt; only a verified close can replace the conflict',async()=>{
  const f=await fixture();await f.open(account,{KRW:'0',USD:'1000'});
  await f.mutate({type:'buy',assetId:asset,quantity:'10',price:'100',currency:'USD',at:'2026-09-01T21:00:00Z'},account,{newAsset:{id:asset,name:'Test',ticker:'TEST',market:'us',currency:'USD',assetType:'stock'}});
  await f.pg.query("insert into live_price_quotes values('TEST','us','USD','kis','kis_overseas_price:NAS','live','ok',105,'2026-09-01T21:59:00Z','2026-09-01T21:59:00Z')");
  await f.pg.query("update live_price_quotes set price=110 where ticker='TEST'");
  const capturedAt='2026-09-02T04:20:00Z';
  const read=()=>f.cutoff.readNativeCutoffEvidence({ownerUserId:owner},account,'2026-09-02',capturedAt);
  const conflict=await read();
  assert.equal(conflict.current.positions.find(row=>row.id===asset).observation,null);
  assert.equal(conflict.current.positions.find(row=>row.id===asset).evidenceReason,'price_observation_conflict');
  assert.equal(f.valuation.buildTrackedCurrencyPortfolio(conflict).current.total,null);
  assert.equal((await f.snapshots.saveNativeCutoffSnapshots({ownerUserId:owner},conflict,'2026-09-02',capturedAt)).status,'incomplete');
  await f.pg.query("insert into asset_price_snapshots values('TEST','us','USD',100,'kis_overseas_dailyprice:NAS','2026-09-01','2026-09-02T04:05:00Z',false,'TEST','NAS')");
  const fallback=await read();
  assert.equal(f.valuation.buildTrackedCurrencyPortfolio(fallback).current.total,'1000');
  assert.equal(fallback.current.positions.find(row=>row.id===asset).observation.timestampBasis,'daily_close');
});
