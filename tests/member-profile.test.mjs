import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { NextRequest } from "next/server.js";
import { importWithPorts } from "./helpers/import-with-ports.mjs";
import { removeMemberDrafts } from "../src/lib/cairn-v2/clear-private-data.ts";

test("member closure only clears owned financial drafts, preserving the theme and other logins", () => {
  const keys = {ledger:"e".repeat(64),holding:"f".repeat(64)};
  const keep = ["other-app","cairn-theme","cairn:pending-trade:v1:"+"a".repeat(64)];
  const values = [...keep,"cairn:trade-entry:v1:"+keys.ledger+":all:new:buy",
    "cairn:trade-photo:v1:"+keys.ledger,"cairn:pending-trade:v1:"+keys.ledger,
    "cairn:holding-draft:v2:"+keys.holding+":account"];
  removeMemberDrafts({get length(){return values.length;},key:i=>values[i],removeItem:key=>values.splice(values.indexOf(key),1)},keys);
  assert.deepEqual(values,keep);
});

test("a cached Neon identity cannot recreate a member after the live session disappears or changes", async () => {
  let writes=0;
  const freshChecks=[];
  let live;
  const [onboarding]=await importWithPorts(["src/lib/auth/self-service-tenant-onboarding-write.ts"],{
    "@/db/client":{sqlClient:{transaction(){writes++;throw new Error("unexpected write");}}},
    "@/lib/auth/current-session-subject":{readCurrentSessionSubject:async()=>({
      state:"authenticated",provider:"neon_auth",providerSubject:"closed"
    })},
    "@/lib/auth/current-neon-session":{readCurrentNeonSession:async fresh=>{freshChecks.push(fresh);return live;}},
  });
  const form=new FormData();
  form.set("confirmation","create_empty_portfolio");
  for (const candidate of [
    {state:"unauthenticated"},
    {state:"unavailable"},
    {state:"read",data:{user:{id:"other",emailVerified:true},session:{userId:"other",id:"new"}}},
    {state:"read",data:{user:{id:"closed",emailVerified:true},session:{userId:"other",id:"new"}}},
  ]) {
    live=candidate;
    assert.equal((await onboarding.createCurrentSessionTenant(form)).status,"unauthorized");
  }
  assert.deepEqual(freshChecks,[true,true,true,true]);
  assert.equal(writes,0);
});

test("profile route, isolated RLS export and atomic closure with a synthetic Neon schema",async t=>{
  const pg = new PGlite();
  t.after(()=>pg.close());
  await pg.exec("create role varda_tenant_app");
  for(const {tag} of JSON.parse(readFileSync("drizzle/meta/_journal.json","utf8")).entries) {
    await pg.exec(readFileSync("drizzle/"+tag+".sql","utf8"));
  }
  await pg.exec(`
    create schema neon_auth;
    create table neon_auth."user"(id uuid primary key,"emailVerified" boolean not null);
    create table neon_auth.account("userId" uuid references neon_auth."user" on delete cascade);
    create table neon_auth.session(id uuid primary key,"userId" uuid references neon_auth."user" on delete cascade,
      "expiresAt" timestamptz default now()+interval '1 hour',"createdAt" timestamptz default now());
    create function reject_test_closure() returns trigger language plpgsql as $$
      begin raise exception 'synthetic_failure'; end $$;
    create trigger reject_provider_delete before delete on neon_auth."user" for each row execute function reject_test_closure();
  `);
  const owner=randomUUID(),other=randomUUID(),account=randomUUID(),asset=randomUUID(),subject=randomUUID(),session=randomUUID();
  await pg.query("insert into app_users(id,status) values ($1,'active'),($2,'active')",[owner,other]);
  await pg.query("insert into auth_identities(app_user_id,provider,provider_subject) values ($1,'neon_auth',$2),($3,'naver','second')",[owner,subject,other]);
  await pg.query('insert into neon_auth."user" values($1,true)',[subject]);
  await pg.query('insert into neon_auth.account values($1)',[subject]);
  await pg.query('insert into neon_auth.session(id,"userId") values($1,$2),(gen_random_uuid(),$2)',[session,subject]);
  await pg.query(`insert into accounts(id,canonical_owner_user_id,code,name,account_type)
    values($1,$2,'case01','Primary','brokerage'),(gen_random_uuid(),$3,'case02','Other person','brokerage')`,[account,owner,other]);
  await pg.query(`insert into account_history_reviews(canonical_owner_user_id,account_id,evidence_hash,captured_revision,start_date,end_date,excluded_labels,points,evidence)
    values($1,$2,repeat('a',64),0,current_date,current_date,'{}','[{}]','{"version":1,"basis":"reviewed_holdings_excluding_cash","currency":"KRW"}')`,[owner,account]);
  await pg.query(`insert into assets(id,canonical_owner_user_id,account_id,account,name,ticker,market,currency,quantity)
    values($1,$2,$3,'case01','Example','SYN','us','USD',2.123456)`,[asset,owner,account]);
  await pg.query(`insert into holding_onboarding_evidence(canonical_owner_user_id,account_id,asset_id,quantity,currency,price_source,balance_date,recorded_at)
    values($1,$2,$3,2.123456,'USD','pending_onboarding',date '2025-01-01',now())`,[owner,account,asset]);
  await pg.query(`insert into event_ledger_entries(canonical_owner_user_id,account_id,event_date,event_type,asset_name,before_value,after_value,legacy_asset_id,price,quantity_delta)
     values($1,$2,current_date,'buy','SYN','','','legacy',12.3456,2.123456)`,[owner,account]);
  await pg.query(`insert into holdings_snapshot_repair_archive(canonical_owner_user_id,account_id,portfolio_id,revision,portfolio,positions,snapshot_date)
     values($1,$2,gen_random_uuid(),1,'{}','[]',current_date)`,[owner,account]);
  await pg.query("insert into daily_snapshot_work(canonical_owner_user_id,account_id,snapshot_date,stage) values($1,$2,current_date,'legacy')",[owner,account]);
  const query = async (sql,args=[]) => (await pg.query(sql,args)).rows;
  const batch = async (tx,build) => {
    const result=[];
    for(const {sql,args} of build({query:(sql,args=[])=>({sql,args})})) result.push((await tx.query(sql,args)).rows);
    return result;
  };
  const sqlClient={query,transaction:build=>pg.transaction(tx=>batch(tx,build))};
  const runTenantReadTransaction=(id,build)=>pg.transaction(async tx=>{
    await tx.exec("set local role varda_tenant_app");
    await tx.query("select set_config('app.current_user_id',$1,true)",[id]);
    return batch(tx,build);
  });
  let signedIn=true,createdAt=new Date(),activeOwner=owner;
  const [profile,api] = await importWithPorts(["src/lib/auth/member-profile.ts","src/app/api/profile/route.ts"],{
    "@/db/client":{sqlClient},
    "@/db/tenant-transaction-context":{runTenantReadTransaction},
    "@/lib/shared-backend/runtime":{readSharedBackendRuntime:async()=>({betaAccess:"service",mutations:true})},
    "@/lib/auth/current-session-subject":{readCurrentSessionSubject:async()=>signedIn
      ? {state:"authenticated",provider:"neon_auth",providerSubject:subject}:{state:"unauthenticated"}},
    "@/lib/auth/current-neon-session":{readCurrentNeonSession:async()=>({state:"read",data:{
      user:{id:subject,emailVerified:true},session:{userId:subject,id:session,createdAt}}})},
    "@/lib/auth/current-tenant-context":{resolveCurrentTenantContext:async()=>({ok:true,tenantContext:{ownerUserId:activeOwner,role:"user"}})},
  });
  const post = (body,origin="https://local.test")=>api.POST(new NextRequest("https://local.test/api/profile",{
    method:"POST",headers:{origin,"content-type":"application/json",cookie:"__Secure-neon-auth.session_token=synthetic"},
    body:JSON.stringify(body),
  }));
  const member=await profile.currentMember();
  const summary=await profile.readMemberSummary(member);
  assert.deepEqual([summary.holdings,summary.trades],[1,1]);
  const binding=summary.binding, receipt="a".repeat(64), command={action:"delete",binding,confirm:true,receipt};
  const file = await post({action:"export",binding});
  assert.equal(file.status,200);
  assert.match(file.headers.get("cache-control"),/no-store/);
  const data = await file.json();
  assert.equal(data.accounts.length,1);
  assert.equal(data.initialHoldings[0].balance_date,"2025-01-01");
  assert.equal(data.initialHoldings[0].average_cost,null);
  assert.equal(Number(data.initialHoldings[0].quantity),2.123456);
  assert.equal(data.legacyTradeRecords.length,1);
  for(const value of [owner,other,subject,"Other person","provider_subject","native_data","settings"]) {
    assert.equal(JSON.stringify(data).includes(value),false);
  }
  for(const invalid of [{...command,owner}, {...command,confirm:false},{...command,receipt:"short"}]) {
    assert.equal((await post(invalid)).status,400);
  }
  assert.equal((await post(command,"https://other.test")).status,400);
  signedIn=false;
  assert.equal((await post(command)).status,409);
  signedIn=true;
  activeOwner=other;
  assert.equal((await post(command)).status,409);
  activeOwner=owner;
  const original=createdAt;
  createdAt=new Date(Date.now()-600_000);
  assert.equal((await post({...command,binding:(await profile.currentMember()).binding})).status,401);
  createdAt=original;
  await assert.rejects(pg.exec("delete from holdings_snapshot_repair_archive"),{code:"N0002"});
  await pg.exec("set role varda_tenant_app");
  await assert.rejects(pg.exec("select * from cairn_profile.revocations"),{code:"42501"});
  await pg.exec("reset role");
  await pg.query("insert into auth_identities(app_user_id,provider,provider_subject) values($1,'naver','also')",[owner]);
  assert.equal((await (await post(command)).json()).status,"linked_accounts");
  await pg.exec("delete from auth_identities where provider_subject='also'");
  const failed=await post(command);
  assert.equal(failed.status,503);
  assert.equal(failed.headers.has("set-cookie"),false);
  assert.equal(await profile.closureCommitted(receipt),false);
  assert.equal((await query("select * from daily_snapshot_work")).length,1);
  assert.equal((await query("select * from accounts")).length,2);
  await pg.exec('drop trigger reject_provider_delete on neon_auth."user"');
  const deleted=await post(command);
  assert.equal((await deleted.json()).status,"deleted");
  assert.match(deleted.headers.get("set-cookie"),/__Secure-neon-auth.session_token=;/);
  assert.match(deleted.headers.get("set-cookie"),/__Host-varda.naver.session-token=;/);
  assert.equal(await profile.closureCommitted(receipt),true);
  signedIn=false;
  const recovered=await post({action:"status",receipt});
  assert.equal((await recovered.json()).status,"deleted");
  assert.equal(recovered.headers.has("set-cookie"),false);
  for(const table of ['neon_auth."user"','neon_auth.session','neon_auth.account','assets','event_ledger_entries',
    'holding_onboarding_evidence','holdings_snapshot_repair_archive','daily_snapshot_work','cairn_profile.erasing']){
    assert.equal((await query("select * from "+table)).length,0,table);
  }
  assert.deepEqual(await query("select canonical_owner_user_id from accounts"),[{canonical_owner_user_id:other}]);
  await assert.rejects(query("insert into accounts(canonical_owner_user_id,code,name,account_type) values($1,'late','Delayed','brokerage')",[owner]),{code:"23503"});
  const naver={owner:other,provider:"naver",subject:"second",signedInAt:new Date().toISOString(),sessionId:null};
  assert.equal(await profile.closeMember(naver,"b".repeat(64)),"deleted");
  const newOwner=randomUUID();
  await pg.query("insert into app_users(id,status) values ($1,'active')",[newOwner]);
  await assert.rejects(query("insert into auth_identities(app_user_id,provider,provider_subject) values($1,'naver','second')",[newOwner]),{code:"42501"});
  await pg.query("select set_config('app.naver_signin_at',(now()+interval '1 second')::text,false)");
  await pg.query("insert into auth_identities(app_user_id,provider,provider_subject) values($1,'naver','second')",[newOwner]);
});
