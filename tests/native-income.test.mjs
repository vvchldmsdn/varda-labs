import assert from "node:assert/strict";
import {test} from "node:test";
import {createHash} from "node:crypto";
import {validIncomeEvent,incomeMonth,summarizeIncome,closedIncomeKrw} from "../src/lib/native-income.ts";
import {importWithPorts} from "./helpers/import-with-ports.mjs";

const accountId="11111111-1111-4111-8111-111111111111";
const event={type:"dividend",at:"2026-09-30T15:00:00Z",currency:"USD",amount:"1.01",cashTracking:"excluded",
  income:{kind:"distribution",paidOn:"2026-10-01",withholding:"0"}};

test("income evidence requires a real payment day, safe minor units, and no tracked cash",()=>{
  assert.equal(validIncomeEvent(event),true);
  for(const invalid of [{cashTracking:undefined},{amount:"0"},{amount:"1.001"},{currency:"KRW"},{type:"fee"},
    {at:"2026-09-30T14:59:59Z"},{amount:"1e5"},{amount:"9007199254740992"}])
    assert.equal(validIncomeEvent({...event,...invalid}),false);
  for(const invalid of [{paidOn:"2026-02-29"},{kind:"deposit"},{withholding:"-1"},{withholding:null},{extra:"ignored"}])
    assert.equal(validIncomeEvent({...event,income:{...event.income,...invalid}}),false);
  assert.deepEqual(incomeMonth("2024-02","2026-09-23"),{start:"2024-02-01",end:"2024-02-29"});
  assert.equal(incomeMonth("2027-01","2026-09-23"),null);
  assert.equal(incomeMonth("2026-00","2026-09-23"),null);
});

test("net USD fixes are applied once, and missing FX, unknown basis and later payouts stay separate",()=>{
  const base={kind:"dividend",currency:"USD",asset:null,paidOn:"2026-08-01",amount:"1.11",withholding:"0.20"};
  const {items,totals}=summarizeIncome([base,{...base,currency:"KRW",amount:"500",withholding:null},
    {...base,paidOn:"2026-08-02"},{...base,kind:"legacy",paidOn:"2026-08-03"}],new Map([[base.paidOn,"1351.25"]]));
  assert.deepEqual(totals,[{currency:"USD",net:"2.22"},{currency:"KRW",net:"500"}]);
  assert.equal(closedIncomeKrw(items,base.paidOn),1999.8875);
  assert.equal(closedIncomeKrw(items,"2026-08-02"),null);
  assert.equal(closedIncomeKrw([items[3]],"2026-08-03"),null);
  assert.equal(closedIncomeKrw([],null),null);
});

test("month route enforces subject, exact account, stable sequence and no owner override",async()=>{
  const key="account:"+accountId;
  const session=createHash("sha256").update("native-ledger\0neon_auth\0person").digest("hex");
  let allowed=true,changed=false,reads=0;
  const [route]=await importWithPorts(["src/app/api/portfolio/ledger/month/route.ts"],{
    "@/lib/auth/current-session-subject":{readCurrentSessionSubject:async()=>({state:"authenticated",provider:"neon_auth",providerSubject:"person"})},
    "@/lib/auth/current-tenant-context":{resolveCurrentTenantContext:async()=>({ok:true,tenantContext:{ownerUserId:"owner"}})},
    "@/db/queries/portfolio-analysis-scopes":{getReadOnlyTenantPortfolioAnalysisScopeContext:async()=>({state:"ready",
      resolution:{state:"resolved",scope:{kind:"account",accountId,key:allowed?key:"all"}}})},
    "@/db/queries/native-income":{readIncomeMonth:async(tenant,id,range)=>{
      assert.equal(id,accountId); assert.equal(tenant.ownerUserId,"owner");reads++;
      return {sequence:changed&&!range?4:3,stamp:"version",income:summarizeIncome([],new Map())};
    }},
    "@/lib/cairn-v2/monthly-valuation-read":{readMonthlyValuation:async()=>({closingDate:"2025-02-28",issues:[]})},
  });
  const get=(suffix="",header=session)=>route.GET(new Request("https://test.invalid/?month=2025-02&accountId="+accountId+"&sequence=3"+suffix,
    {headers:{"X-Cairn-Ledger":header}}));
  assert.equal(route.POST,undefined);
  assert.equal((await get("&owner=other")).status,400);
  assert.equal((await get("&month=2025-02")).status,400);
  assert.equal((await get("","other")).status,409);
  allowed=false;assert.equal((await get()).status,404);assert.equal(reads,0);
  allowed=true;changed=true;assert.equal((await get()).status,409);
  changed=false;const result=await get();assert.equal(result.status,200);
  assert.match(result.headers.get("cache-control"),/private, no-store/);
  assert.equal((await result.json()).incomeKrw,0);
});
