import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {importWithPorts} from '../tests/helpers/import-with-ports.mjs';
import {sqlTransport} from './krw-usd-rc-rehearsal.mjs';

export async function runReliabilityLimitCases({admin,tenant,report}) {
 const [ledger]=await importWithPorts(['src/db/queries/native-portfolio-ledger.ts'],{'@/db/tenant-client':{getTenantSqlClient:()=>sqlTransport(tenant,new Set())}});
 const owner=randomUUID(),context={ownerUserId:owner,role:'user'},accountIds=Array.from({length:9},()=>randomUUID()),asset=randomUUID();
 // Synthetic fixture writes are explicitly stamped; the mutation under test
 // goes through the real tenant writer, RLS reader and shared replay engine.
 const seed=await admin.connect();
 try {
  await seed.query('BEGIN');await seed.query("select set_config('app.trade_reliability_version','0059',true)");
  await seed.query("insert into app_users(id,status,role) values($1,'active','user')",[owner]);
  for(const [i,id] of accountIds.entries()) await seed.query("insert into accounts(id,canonical_owner_user_id,code,name,account_type,currency) values($1,$2,$3,'Synthetic limit account','brokerage','USD')",[id,owner,`limit-${i}`]);
  await seed.query("insert into assets(id,canonical_owner_user_id,account_id,account,name,ticker,market,currency,asset_type,quantity,current_price) values($1,$2,$3,'limit-0','Synthetic limit unit','LIMIT','us','USD','stock',10,100)",[asset,owner,accountIds[0]]);
  await seed.query('COMMIT');
 } catch(e){await seed.query('ROLLBACK');throw e;} finally{seed.release();}
 for(const id of accountIds) assert.equal((await ledger.writeNativeMutation(context,{operationId:randomUUID(),accountId:id,expectedSequence:null,opening:{at:'2001-01-01T00:00:00Z',cash:{KRW:'0',USD:'1000'},positions:id===accountIds[0]?[{assetId:asset,currency:'USD',quantity:'10',costLots:null}]:[]}})).status,'created');
 for(let i=0;i<8;i++) {
  const operationId=randomUUID(),state=(await ledger.readNativeLedger(context,accountIds[i])).accounts[0].state;
  assert.equal((await ledger.writeNativeMutation(context,{operationId,accountId:accountIds[i],expectedSequence:state.sequence,event:{type:'transfer',transferId:operationId,direction:'out',peerAccountId:accountIds[i+1],at:`2001-01-${String(i+3).padStart(2,'0')}T00:00:00Z`,currency:'USD',amount:'10'}})).status,'created');
 }
 const input=state=>({operationId:randomUUID(),accountId:accountIds[0],expectedSequence:state.sequence,event:{type:'buy',at:'2001-01-02T00:00:00Z',assetId:asset,currency:'USD',quantity:'1',settlement:{currency:'USD',amount:'100'},fee:{currency:'USD',amount:'0'},tax:{currency:'USD',amount:'0'}},history:{notInOpening:true,reason:'Synthetic bounds verification'}});
 const before=await ledger.readNativeLedger(context);
 const result=await ledger.writeNativeMutation(context,input(before.accounts.find(a=>a.id===accountIds[0]).state));
 assert.equal(result.status,'created');
 const after=await ledger.readNativeLedger(context);
 for (const prior of before.accounts) {
  const current=after.accounts.find(a=>a.id===prior.id).state;
  assert.equal(current.sequence,prior.state.sequence+1);
  assert.equal(current.cash.USD,prior.id===accountIds[0]?'890':prior.state.cash.USD);
 }
 assert.equal(after.accounts.find(a=>a.id===accountIds[0]).state.positions[0].quantity,'11');
 report.cases.push({name:'nine-connected-accounts-replayed-atomically',status:'PASS'});

 // Seed a coherent ledger above the former cap. Every deposit must remain
 // effective after a preceding purchase is inserted automatically.
 const isolatedAccount=randomUUID(),isolatedAsset=randomUUID(),c=await admin.connect();
 try {
  await c.query('BEGIN');await c.query("select set_config('app.trade_reliability_version','0059',true)");
  await c.query("insert into accounts(id,canonical_owner_user_id,code,name,account_type,currency) values($1,$2,'limit-records','Synthetic record limit','brokerage','USD')",[isolatedAccount,owner]);
  await c.query("insert into assets(id,canonical_owner_user_id,account_id,account,name,ticker,market,currency,asset_type,quantity,current_price) values($1,$2,$3,'limit-records','Synthetic record unit','LIMIT2','us','USD','stock',10,100)",[isolatedAsset,owner,isolatedAccount]);
  await c.query('COMMIT');
 } catch(e){await c.query('ROLLBACK');throw e;} finally{c.release();}
 assert.equal((await ledger.writeNativeMutation(context,{operationId:randomUUID(),accountId:isolatedAccount,expectedSequence:null,opening:{at:'2001-01-01T00:00:00Z',cash:{KRW:'0',USD:'1000'},positions:[{assetId:isolatedAsset,currency:'USD',quantity:'10',costLots:null}]}})).status,'created');
 const state=(await ledger.readNativeLedger(context,isolatedAccount)).accounts[0].state,bulk=await admin.connect();
 try {
  await bulk.query('BEGIN');await bulk.query("select set_config('app.trade_reliability_version','0059',true)");
  const at='2001-01-12T00:00:00Z';
  const rows=Array.from({length:500},(_,i)=>{
   const id=randomUUID(),sequence=i+1;
   const event={type:'deposit',at,currency:'USD',amount:'1',sequence,id,source:'user_native_ledger'};
   return {event,state:{...state,at,sequence,cash:{...state.cash,USD:String(1000+sequence)}},effect:{cashLegs:[{currency:'USD',delta:'1',kind:'external'}]},request:{synthetic:true}};
  });
  await bulk.query(`insert into event_ledger_entries(canonical_owner_user_id,account_id,account,asset_name,before_value,after_value,event_date,event_type,source,native_operation_id,native_sequence,native_data)
   select $1,$2,'limit-records','Synthetic record limit',coalesce(lag(r->>'state') over (order by n),$4),r->>'state','2001-01-12','native_deposit','native_ledger_v1',(r#>>'{event,id}')::uuid,n,r
   from jsonb_array_elements($3::jsonb) with ordinality x(r,n)`,[owner,isolatedAccount,JSON.stringify(rows),JSON.stringify(state)]);
  await bulk.query('update accounts set native_state=$1::jsonb where id=$2 and canonical_owner_user_id=$3',[JSON.stringify(rows.at(-1).state),isolatedAccount,owner]);
  await bulk.query('COMMIT');
 } catch(e){await bulk.query('ROLLBACK');throw e;} finally{bulk.release();}
 const request=input({sequence:500});request.accountId=isolatedAccount;request.event.assetId=isolatedAsset;delete request.history;
 assert.equal((await ledger.writeNativeMutation(context,request)).status,'created');
 const updated=await ledger.readNativeLedger(context,isolatedAccount);
 assert.equal(updated.entries.length,502);assert.equal(updated.accounts[0].state.cash.USD,'1400');
 assert.equal(updated.accounts[0].state.positions[0].quantity,'11');
 assert.equal((await ledger.writeNativeMutation(context,request)).status,'existing');
 report.cases.push({name:'over-500-records-preserved-with-no-truncated-replay',status:'PASS'});
}
