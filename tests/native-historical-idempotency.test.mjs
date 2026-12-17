import assert from 'node:assert/strict';
import { it } from 'node:test';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { importWithPorts } from './helpers/import-with-ports.mjs';

it('historical retry resolves an operation committed between preflight and replay reads', async () => {
  const pg=new PGlite();
  try {
    await pg.exec('CREATE ROLE varda_tenant_app');
    for(const {tag} of JSON.parse(readFileSync('drizzle/meta/_journal.json','utf8')).entries) await pg.exec(readFileSync(`drizzle/${tag}.sql`,'utf8'));
    await pg.exec('GRANT USAGE ON SCHEMA public TO varda_tenant_app');
    const owner=randomUUID(),account=randomUUID(),asset=randomUUID();
    await pg.query("insert into app_users(id,status,role) values($1,'active','user')",[owner]);
    await pg.query("insert into accounts(id,canonical_owner_user_id,code,name,account_type,currency) values($1,$2,'retry','Synthetic retry','brokerage','USD')",[account,owner]);
    await pg.query("insert into assets(id,canonical_owner_user_id,account_id,account,name,ticker,market,currency,asset_type,quantity,current_price) values($1,$2,$3,'retry','Synthetic unit','RETRY','us','USD','stock',10,100)",[asset,owner,account]);
    let beforeHistory;
    const transport={transaction:async build=>{
      const commands=build({query:(text,params=[])=>({text,params})});
      if(beforeHistory&&commands.some(row=>row.text.includes('from effective_native_ledger_entries'))) {
        const action=beforeHistory;beforeHistory=null;await action();
      }
      return pg.transaction(async tx=>{
        await tx.exec('set local role varda_tenant_app');
        const rows=[];for(const q of commands)rows.push((await tx.query(q.text,q.params)).rows);return rows;
      });
    }};
    const [ledger,records]=await importWithPorts(['src/db/queries/native-portfolio-ledger.ts','src/db/queries/native-ledger-records.ts'],{'@/db/tenant-client':{getTenantSqlClient:()=>transport}});
    const tenant={ownerUserId:owner,role:'user'},write=input=>ledger.writeNativeMutation(tenant,input);
    assert.equal((await write({operationId:randomUUID(),accountId:account,expectedSequence:null,opening:{at:'2026-08-01T00:00:00Z',cash:{KRW:'0',USD:'1000'},positions:[{assetId:asset,currency:'USD',quantity:'10',costLots:null}]}})).status,'created');
    assert.equal((await write({operationId:randomUUID(),accountId:account,expectedSequence:0,event:{type:'sell',at:'2026-08-03T00:00:00Z',assetId:asset,currency:'USD',quantity:'3',settlement:{currency:'USD',amount:'330'},fee:{currency:'USD',amount:'0'},tax:{currency:'USD',amount:'0'}}})).status,'created');
    await pg.query("select set_trade_reliability_mode('compatible','Synthetic race rehearsal')");
    const request={operationId:randomUUID(),accountId:account,expectedSequence:1,event:{type:'buy',at:'2026-08-02T00:00:00Z',assetId:asset,currency:'USD',quantity:'2',settlement:{currency:'USD',amount:'200'},fee:{currency:'USD',amount:'0'},tax:{currency:'USD',amount:'0'}},history:{reason:'Synthetic missing trade',notInOpening:true}};
    // The outer request has already completed its exact-op preflight. Commit
    // the same operation before its full history query: the formerly flaky gap.
    beforeHistory=async()=>assert.equal((await write(request)).status,'created');
    const retry=await write(request);
    assert.deepEqual(retry,{status:'existing'},`race result: ${JSON.stringify(retry)}`);
    assert.equal((await write({...request,event:{...request.event,quantity:'3'}})).status,'conflict');
    const value=await ledger.readNativeLedger(tenant,account);
    assert.equal(value.accounts[0].state.positions[0].quantity,'9');
    assert.equal(value.accounts[0].state.cash.USD,'1130');
    assert.equal((await pg.query('select count(*)::int n from native_ledger_revisions where account_id=$1',[account])).rows[0].n,1);
    assert.equal((await pg.query('select count(*)::int n from event_ledger_entries where native_operation_id=$1',[request.operationId])).rows[0].n,1);
    // The initial ten shares fall short of the second sale if this purchase
    // is deleted or reduced. The first sale remains possible in either case.
    const sale={operationId:randomUUID(),accountId:account,expectedSequence:2,
      event:{type:'sell',at:'2026-08-04T00:00:00Z',assetId:asset,currency:'USD',quantity:'9',settlement:{currency:'USD',amount:'990'}}};
    assert.equal((await write(sale)).status,'created');
    const snapshot=()=>ledger.readNativeLedger(tenant,account);
    const before=await snapshot(),saleRow=before.entries.find(row=>row.operationId===sale.operationId);
    const erase=(replaces,expectedSequence)=>({operationId:randomUUID(),accountId:account,expectedSequence,
      history:{replaces,notInOpening:true,reason:'Invalid entry',void:true}});
    for(const input of [erase(request.operationId,3),{...request,expectedSequence:3,operationId:randomUUID(),
      event:{...request.event,quantity:'1'},history:{...request.history,replaces:request.operationId}}]){
      const result=await write(input);
      assert.equal(result.reason,'insufficient_quantity');
      assert.deepEqual(result.issue,{id:saleRow.id,date:'2026-08-04',type:'sell',assetId:asset,quantity:'9',shortage:input.history.void?'2':'1'});
      assert.deepEqual(await snapshot(),before);
    }
    const voidSale=erase(saleRow.id,3);
    assert.equal((await write(voidSale)).status,'created');
    assert.equal((await write(voidSale)).status,'existing');
    assert.equal((await write(erase(saleRow.id,4))).status,'conflict');
    assert.deepEqual(await records.readNativeTradeSuccessor(tenant,account,saleRow.id),{voided:true});
    assert.equal(await records.readNativeTradeForCorrection(tenant,account,saleRow.id),null);
    assert.equal((await pg.query('select count(*)::int n from event_ledger_entries where id=$1',[saleRow.id])).rows[0].n,1);
    assert.equal((await snapshot()).accounts[0].state.cash.USD,'1130');
    const revised={...request,expectedSequence:4,operationId:randomUUID(),event:{...request.event,memo:'corrected'},
      history:{...request.history,replaces:request.operationId}};
    assert.equal((await write(revised)).status,'created');
    assert.equal((await write(erase(request.operationId,5))).status,'conflict');
    assert.equal((await records.readNativeTradeSuccessor(tenant,account,request.operationId)).id,revised.operationId);
    assert.equal((await write(erase(revised.operationId,5))).status,'created');
    assert.deepEqual(await records.readNativeTradeSuccessor(tenant,account,request.operationId),{voided:true});
    const lastSale=(await snapshot()).entries.find(row=>row.data.event.type==='sell');
    assert.equal((await write(erase(lastSale.id,6))).status,'created');
    const opening=await snapshot();
    assert.equal(opening.entries.length,1);assert.equal(opening.entries[0].data.state.sequence,0);
    assert.equal(opening.accounts[0].state.sequence,7);assert.equal(opening.accounts[0].state.cash.USD,'1000');
    assert.equal(opening.accounts[0].state.positions[0].quantity,'10');
    assert.equal((await write({...sale,operationId:randomUUID(),expectedSequence:7})).status,'created');
  } finally {await pg.close();}
});
