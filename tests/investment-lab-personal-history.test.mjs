import { test } from "node:test";
import assert from "node:assert/strict";
import { importWithPorts } from "./helpers/import-with-ports.mjs";
import { personalObservations } from "../src/lib/investment-lab-personal-history.ts";

const day = i=>new Date(Date.parse("2025-11-25")+i*86400000).toISOString().slice(0,10);
const hash="b".repeat(64);
const positions=[{key:"USD:VXUS",name:"ETF",currency:"USD",market:"us",ticker:"VXUS",quantity:1,price:10,fxRate:1300,valueKrw:13000}];
const points=Array.from({length:383},(_,i)=>({date:day(i),valueKrw:13000,returnPct:0,dailyReturnPct:0,
  estimated:false,positions,segment:day(0),excludedTickers:[]}));

test("383 independent days preserve per-account approvals, exclusions, returns and missing members",()=>{
  const approvals=new Map([["a",{hash,history:{points,excludedTickers:[],excludedLabels:[]}}]]);
  const rows=[],marks=[];
  for(const [i,p] of points.entries()) {
    const common={snapshotDate:p.date,accountId:"a",account:"brokerage",source:"varda_manual_daily_snapshot"};
    const receipt={version:1,date:day(i-1),currency:"KRW",basis:"invested_assets_excluding_cash",reviewEvidenceHash:hash,
      reviewEstimated:false,returnPct:0,dailyReturnPct:0,segment:day(-1),excludedLabels:[],excludedTickers:[]};
    rows.push({...common,ruleVersion:"broker_account_review_close_v1",numAssets:1,totalMarketValue:13000,receipt});
    marks.push({...common,quantity:1,marketValueKrw:13000,unitPrice:10,market:"us",currency:"USD",ticker:"VXUS",markFx:1300});
    if(i!==381) {
      const other={...common,accountId:"b",account:"second"};
      rows.push({...other,ruleVersion:"varda-manual-daily-snapshot-v1",numAssets:1,totalMarketValue:100});
      marks.push({...other,marketValueKrw:100});
    }
  }
  const input={rows,whole:rows,marks,selected:marks,expected:()=>["a","b"],approvals};
  const history=personalObservations(input);
  assert.equal(history.points.length,383);
  assert.equal(history.excludedDays,1);
  assert.equal(history.points[381].valueKrw,null);
  assert.equal(history.points[381].components[0].returnPct,0);
  assert.equal(history.points[0].returnPct,null);
  assert.equal(history.points[0].valueKrw,13100);
  assert.equal(new Set(history.points[0].components.map(p=>p.ruleVersion)).size,2);
  rows[0].receipt.reviewEvidenceHash="c".repeat(64);
  rows[2].receipt.excludedTickers=["VXUS"];
  marks[4].markFx=1400;
  rows[6].receipt.segment=day(0);
  rows[8].receipt.returnPct=5;
  assert.equal(personalObservations(input).excludedDays,6);
});

test("review page boundaries refuse a missing ordinal, date or changed publication",async()=>{
  const [read]=await importWithPorts(["src/db/queries/account-history-review.ts"],{
    "@/db/tenant-transaction-context":{runTenantReadTransaction:()=>assert.fail()},
  });
  const row={account_id:"a",evidence_hash:hash,captured_revision:17,start_date:day(0),end_date:day(382),excluded_labels:[]};
  const first={...row,first_point:1,last_point:366,points:points.slice(0,366)};
  const last={...row,first_point:367,last_point:383,points:points.slice(366)};
  assert.equal(read.joinReviewPages([first,last]).points.length,383);
  for(const patch of [{first_point:368},{captured_revision:18},{evidence_hash:"c".repeat(64)},{points:points.slice(365,382)}])
    assert.equal(read.joinReviewPages([first,{...last,...patch}]),null);
});

test("1,001 frozen close ids are projected once in bounded reads and a missing row fails closed",async()=>{
  const ids=Array.from({length:1001},(_,i)=>String(i));
  const sizes=[];
  let missing=false;
  const [query]=await importWithPorts(["src/db/queries/investment-lab-native-events.ts"],{
    "@/db/client":{db:{}},
    "@/lib/investment-lab-cutoff":{projectLabCutoff:(_owner,row)=>row.id},
    "@/db/tenant-client":{getTenantSqlClient:()=>({transaction:async build=>{
      const [,page]=build({query:(_sql,args)=>args[1]});sizes.push(page.length);
      return [[],page.filter(id=>!missing || id!=="430").map(id=>({id}))];
    }})},
  });
  assert.deepEqual((await query.loadLabNativeCutoffs({ownerUserId:"a"},ids)).map(r=>r.snapshotId),ids);
  assert.deepEqual(sizes,[250,250,250,250,1]);
  missing=true;
  await assert.rejects(()=>query.loadLabNativeCutoffs({ownerUserId:"a"},ids),/incomplete/);
});

test("managed value is a component of the same observation only in its selected scope",()=>{
  const row={snapshotDate:day(0),accountId:"a",account:"irp",source:"varda_manual_daily_snapshot",
    ruleVersion:"varda-manual-daily-snapshot-v1",numAssets:2,totalMarketValue:500};
  const marks=[{...row,marketValueKrw:300,assetName:"Fount 일임서비스",market:"korea",currency:"KRW",assetType:"etf"},
    {...row,marketValueKrw:200,assetName:"QA"}];
  const input={rows:[row],marks,expected:()=>["a"],approvals:new Map()};
  const whole=personalObservations({...input,whole:[row],selected:marks}).points[0];
  assert.equal(whole.valueKrw,500);
  assert.equal(whole.components[0].fountValueKrw,300);
  const subset=personalObservations({...input,whole:[],selected:[marks[1]]}).points[0];
  assert.equal(subset.valueKrw,200);
  assert.equal(subset.components[0].fountValueKrw,undefined);
});
