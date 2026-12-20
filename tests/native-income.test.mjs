import assert from "node:assert/strict";
import {test} from "node:test";
import {createHash} from "node:crypto";
import {validIncomeEvent,incomeMonth,summarizeIncome,closedIncomeKrw,incomeKrw} from "../src/lib/native-income.ts";
import {incomePhotoCandidate} from "../src/lib/native-income-photo.ts";
import {correctionReceipt,editReceipt,receiptEvent} from "../src/lib/native-income-form.ts";
import {createNativePortfolioState,applyNativeEvent} from "../src/lib/native-portfolio-ledger.ts";
import {importWithPorts} from "./helpers/import-with-ports.mjs";

const accountId="11111111-1111-4111-8111-111111111111";
const event={type:"dividend",at:"2026-09-30T15:00:00Z",currency:"USD",amount:"1.01",cashTracking:"excluded",
  income:{kind:"distribution",paidOn:"2026-10-01",withholding:"0"}};

test("one actual payment is a review-only photo candidate; no trade, estimate, balance or projected asset increase",()=>{
  const today="2026-10-01", photo="ETF 분배금\n지급일 2026.09.17\n세전금액 1,000원\n원천징수 150원\n실수령액 850원";
  const draft=incomePhotoCandidate(photo,today);
  assert.deepEqual(draft,{incomeKind:"distribution",paidOn:"2026-09-17",incomeSource:"photo",gross:"1000",withholding:"150",amount:"850",currency:"KRW"});
  for (const input of ["매수 체결","잔고","주당","예상","배당락","분할","주식 배당","자본 환급",photo])
    assert.equal(incomePhotoCandidate(input+"\n"+photo,today),null);
  for (const input of [photo.replace("850원","850"),photo.replace("850원","851원"),photo.replace("850원","850 USD"),photo.replace("09.17","10.02")])
    assert.equal(incomePhotoCandidate(input,today),null);
  assert.throws(()=>receiptEvent(draft,event.at,"KRW","850"),/invalid_income/);
  const reviewed=editReceipt(draft,"photoConfirmed","yes");
  const entry=receiptEvent(reviewed,event.at,"KRW","850");
  assert.equal(entry.income.source,"photo");
  assert.equal(incomeKrw(entry),"850");
  assert.equal(editReceipt(reviewed,"amount","900").photoConfirmed,undefined);
  const row={id:accountId,amounts:[{kind:"amount",amount:"850",currency:"KRW"}],income:entry.income};
  const voided=receiptEvent(correctionReceipt(row,"void"),event.at,"KRW","850");
  assert.equal(voided.income.replaces,accountId);
  assert.equal(incomeKrw(voided),null);
  assert.equal(incomePhotoCandidate("미국 배당\n입금일 2026-09-15\n세후 수령액 8.50 USD",today).amount,"8.50");
  for (const amount of ["850", "8350", "8.5"]) {
    assert.equal(incomePhotoCandidate("미국 배당\n입금일 2026-09-15\n세후 수령액 "+amount+" USD",today),null);
  }
});

test("payment evidence distinguishes zero, gross, unknown deductions, original currency, FX and actual won",()=>{
  const usd={...event,amount:"8.50",income:{...event.income,gross:"10",withholding:"1.50",otherDeduction:"0"}};
  assert.equal(validIncomeEvent(usd),true);
  assert.equal(incomeKrw(usd),null);
  assert.equal(incomeKrw(usd,"1350"),"11475");
  assert.equal(incomeKrw({...usd,income:{...usd.income,reportedFxRate:"1400"}},"1350"),"11900");
  assert.equal(incomeKrw({...usd,income:{...usd.income,actualKrw:"11800"}},"1350"),"11800");
  for (const extra of [{gross:"9.99"},{gross:"10.01"},{actualKrw:"100",reportedFxRate:"1350"},
    {actualKrw:"0"},{reportedFxRate:"0"},{replaces:"bad"},{reference:"ref"},{void:true},{source:"photo"}])
    assert.equal(validIncomeEvent({...usd,income:{...usd.income,...extra}}),false);
  const old={paidOn:"2026-08-01",actualKrw:"1234",reportedFxRate:"1400",reinvestmentId:accountId,separatePayment:"yes"};
  assert.deepEqual(editReceipt(old,"paidOn","2026-09-01"),{paidOn:"2026-09-01"});
  const cost={incomeKind:"tax",paidOn:"2026-09-01"};
  assert.throws(()=>receiptEvent(cost,event.at,"KRW","100"),/invalid_income/);
  assert.equal(receiptEvent({...cost,separateExpense:"yes"},event.at,"KRW","100").type,"fee");
});

test("post-sale receipts and standalone expenses leave cash-excluded holdings, cost and shares unchanged",()=>{
  const started=createNativePortfolioState({accountId,cashTracking:"excluded",at:"2026-01-01T00:00:00Z",positions:[]});
  assert.ok(started.ok);
  let state=started.state;
  for (const entry of [
    {type:"buy",assetId:accountId,currency:"KRW",quantity:"1",price:"1000"},
    {type:"sell",assetId:accountId,currency:"KRW",quantity:"1",price:"1100"},
    {type:"dividend",assetId:accountId,currency:"KRW",amount:"850",cashTracking:"excluded",income:{kind:"dividend",paidOn:"2026-01-04"}},
    {type:"fee",assetId:accountId,currency:"KRW",amount:"20",cashTracking:"excluded",income:{kind:"fee",paidOn:"2026-01-05",separateExpense:true}},
  ]) {
    const result=applyNativeEvent(state,{...entry,sequence:state.sequence+1,id:"op"+state.sequence,
      at:"2026-01-0"+(state.sequence+2)+"T00:00:00Z",source:"test"});
    assert.ok(result.ok,result.reason);
    if (entry.income) {
      assert.deepEqual(result.next.positions,state.positions);
      assert.deepEqual(result.cashLegs,[]);
      assert.deepEqual(result.next.cash,state.cash);
    }
    state=result.next;
  }
});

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
