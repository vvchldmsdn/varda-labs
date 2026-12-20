import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { buildMonthlyValuation, monthlyWindow } from "../src/lib/cairn-v2/monthly-valuation.ts";
import { importWithPorts } from "./helpers/import-with-ports.mjs";

const range = { start: "2025-06-01", end: "2025-06-30" };
const active = new Date("2025-06-05T07:00:00+09:00");
const complete = new Date("2025-07-01T07:00:00+09:00");
const p = (date, quantity, marketValueKrw, extra = {}) => ({
  date, accountId: "one", source: "varda_manual_daily_snapshot", expectedPositions: 1,
  positions: [{ assetId: "stock", currency: "KRW", quantity, marketValueKrw, fxRate: 1 }], ...extra,
});
const buy = { accountId: "one", assetId: "stock", date: range.start, currency: "KRW", quantityDelta: "1", price: 100 };
const opening = p("2025-05-31", "1", 100);
function month(observations, trades = [], payouts = [], now = active) {
  return buildMonthlyValuation(monthlyWindow(range, now), "one", { accounts: [{id:"one"}], observations, trades }, payouts);
}
const near = (value, expected) => assert.ok(typeof value === "number" && Math.abs(value - expected) < 1e-8, String(value));

test("month links each actual close, separates buys and sales and adds net income only on its paid interval", () => {
  const marks = [opening, p("2025-06-01", "2", 220), p("2025-06-02", "1.5", 195)];
  const events = [buy, { ...buy, date: "2025-06-02", quantityDelta: "-0.5", price: 120 },
    { ...buy, date: "2025-06-03" }];
  const payments = [
    {paidOn:"2025-05-31",netKrw:null}, {paidOn:"2025-06-01",netKrw:"3.25"},
    {paidOn:"2025-06-01",netKrw:"6.75"}, {paidOn:"2025-06-02",netKrw:"5"},
    {paidOn:"2025-06-03",netKrw:null},
  ];
  const r = month(marks, events, payments);
  assert.deepEqual(r.issues, []);
  assert.deepEqual([r.openingDate, r.closingDate, r.openingValueKrw, r.closingValueKrw], ["2025-05-31","2025-06-02",100,195]);
  assert.deepEqual([r.buysKrw,r.sellsKrw,r.netBuyKrw,r.profitKrw], [100,60,40,55]);
  near(r.returnPct, (1.2 * (255 / 220) - 1) * 100);
  near(r.incomeReturnPct, (1.3 * (260 / 220) - 1) * 100);
  const unknown = month(marks, events, [{paidOn:range.start,netKrw:null}]);
  assert.equal(unknown.incomeReturnPct, null);
  assert.equal(unknown.returnPct, r.returnPct);
  assert.equal(month(marks, events, []).incomeReturnPct, r.returnPct);
});

test("the last day is not closed before the next 07:00 KST, and an older close never replaces a past month end", () => {
  const early = new Date("2025-07-01T06:59:59.999+09:00");
  const marks = [opening, p("2025-06-29","1",200), p(range.end,"1",210)];
  assert.equal(month(marks, [], [], early).closingValueKrw, null);
  assert.equal(month(marks.slice(0,2), [], [], complete).closingDate, null);
  const report = month(marks, [], [], complete);
  assert.equal(report.profitKrw, 110);
  near(report.returnPct, 110);
  assert.equal(report.estimated, true);
  assert.equal(month(marks, [], [], new Date("2025-06-01T07:00:00+09:00")).closingDate, null);
  assert.throws(() => monthlyWindow({start:"2025-05-01",end:range.end}, complete), RangeError);
});

test("a missing opening preserves a documented fill without fabricating performance, and a zero opening prevents a false rate", () => {
  const missing = month([p(range.start, "1", 110)], [buy]);
  assert.deepEqual(missing.issues, ["opening"]);
  assert.equal(missing.buysKrw, 100);
  assert.equal(missing.openingValueKrw, null);
  assert.equal(missing.profitKrw, null);
  const fresh = month([{...opening, expectedPositions:0, positions:[]}, p(range.start, "1", 110)], [buy]);
  assert.deepEqual(fresh.issues, ["capital"]);
  assert.equal(fresh.profitKrw, 10);
  assert.equal(fresh.returnPct, null);
  assert.equal(fresh.incomeReturnPct, null);
  const empty = month([], []);
  assert.equal(empty.netBuyKrw, null);
});

test("a multi-day Modified Dietz bridge weights every trade and blocks incomplete or inconsistent evidence", () => {
  const close = p("2025-06-02","2",230);
  const span = month([opening, close], [buy]);
  near(span.returnPct, 20); // 30 / (100 + 100 * 1/2)
  assert.equal(span.estimated, true);
  const incomplete = p(range.start, "2", 210, {expectedPositions:2});
  const rejected = month([opening, incomplete, close], [buy]);
  assert.ok(rejected.issues.includes("valuation"));
  assert.equal(rejected.profitKrw, null);
  assert.equal(rejected.returnPct, null);
  for (const trades of [[], [{ ...buy, quantityDelta: "1.00000001" }], [{...buy, price:null}], [{...buy,currency:"USD"}]]) {
    const missing = month([opening, close], trades);
    assert.ok(missing.issues.includes("trade"));
    assert.equal(missing.buysKrw, null);
    assert.equal(missing.profitKrw, null);
  }
  assert.deepEqual(month([opening, {...close, accountId:"other"}], [buy]).issues, ["scope"]);
  assert.deepEqual(month([opening, close, close], [buy]).issues, ["valuation"]);
  assert.deepEqual(month([opening, {...close, source:"base44_import"}], [buy]).issues, ["scope"]);
});

test("approved trades replace raw events, and account-wide dividends do not enter an excluded basket", async () => {
  const asset = { assetId:"stock", name:"Security", market:"us", ticker:"SEC", currency:"USD" };
  const receipt = {
    version:1, date:range.start, basis:"invested_assets_excluding_cash", currency:"KRW",
    returnPct:60, dailyReturnPct:10, segment:opening.date, reviewEstimated:true, reviewEvidenceHash:"a".repeat(64),
    excludedLabels:["Excluded"], excludedTickers:["OUT"],
    reviewedTrades:[{...asset,key:"USD:SEC",quantityDelta:1,price:100,fxRate:1250,flowKrw:125000}],
  };
  const close = (date, quantity, fxRate, marketValueKrw) => ({
    date, account_id:"one", expected_positions:1, source:"varda_manual_daily_snapshot", close_value:marketValueKrw,
    positions:[{...asset,quantity,fxRate,marketValueKrw}],
  });
  const ends = [close(opening.date,1,1200,120000), {...close(range.start,2,1300,286000),canonical_receipt:receipt}];
  const events = [{date:range.start,account_id:"one",asset_id:"stock",event_type:"buy",currency:"USD",price:"100",quantity_delta:"1"}];
  const scopes = [{date:range.start,receipt}];
  const [{readMonthlyValuation}] = await importWithPorts(["src/lib/cairn-v2/monthly-valuation-read.ts"], {
    "@/db/tenant-transaction-context": { runTenantReadTransaction: async () => [[{id:"one"}],ends,events,[],scopes] },
    "@/lib/cairn-v2/period-performance-market-read": { readPerformanceMarks: () => assert.fail("unexpected current read") },
  });
  const read = payouts => readMonthlyValuation({tenantContext:{ownerUserId:"owner"},scope:{kind:"account",accountId:"one"},
    range,now:active,payouts});
  const approved = await read([{paidOn:range.start,netKrw:"20"}]);
  assert.deepEqual(approved.issues, ["coverage"]);
  assert.equal(approved.incomeReturnPct,null);
  assert.equal(approved.reviewed,true);
  assert.equal(approved.estimated,true);
  assert.equal(approved.buysKrw,125000);
  assert.equal(approved.profitKrw,41000);
  near(approved.returnPct, 41000/120000*100);
  assert.deepEqual((await read([{paidOn:"2025-06-02",netKrw:null}])).issues,[]);
  delete receipt.reviewedTrades;
  assert.equal((await read([])).buysKrw,null);
  delete ends[1].canonical_receipt;
  scopes.length = 0;
  const translated = await read([]);
  assert.equal(translated.buysKrw,130000);
  assert.equal(translated.estimated,true);
  ends[1].portfolio_usd_krw = 1200;
  assert.deepEqual((await read([])).issues, ["trade"]);
});

test("a final USD sale uses only the verified native fixing for its own closing frame", async () => {
  const frame = (date, serviceDate, rate, quantity) => {
    const at=date+"T22:00:00.000Z";
    const fixing={serviceDate,cutoffAt:at,referenceDate:date};
    return {date,account_id:"one",frame_at:at,frame_complete:true,
      native_fx:[{base:"USD",quote:"KRW",rate,source:"test",observedAt:at,fetchedAt:at,kind:"daily_reference",fixing}],
      positions:quantity ? [{id:"stock",ownerId:"owner",accountId:"one",name:"Stock",ticker:"XYZ",market:"us",
        observation:{currency:"USD",quantity,price:"100",at,basis:"raw",source:"test"}}] : []};
  };
  const ends=[frame(opening.date,range.start,"1300","1"),frame(range.start,"2025-06-02","1400",null)];
  const events=[{account_id:"one",asset_id:"stock",event_type:"sell",currency:"USD",date:range.start,price:"110",quantity_delta:"-1"}];
  const [{readMonthlyValuation}]=await importWithPorts(["src/lib/cairn-v2/monthly-valuation-read.ts"],{
    "@/db/tenant-transaction-context":{runTenantReadTransaction:async()=>[[{id:"one"}],ends,events,[],[]]},
    "@/lib/cairn-v2/period-performance-market-read":{readPerformanceMarks:()=>assert.fail("unexpected live read")},
  });
  const read=()=>readMonthlyValuation({tenantContext:{ownerUserId:"owner"},scope:{kind:"account",accountId:"one"},range,now:active,payouts:[]});
  const result=await read();
  assert.deepEqual([result.closingValueKrw,result.sellsKrw,result.netBuyKrw,result.profitKrw],[0,154000,-154000,24000]);
  near(result.returnPct,24000/130000*100);
  ends[1].native_fx.push({...ends[1].native_fx[0],rate:"1450"});
  assert.equal((await read()).profitKrw,null);
  ends[1].native_fx=ends[0].native_fx;
  assert.equal((await read()).profitKrw,null);
});

test("monthly DAL values securities under tenant RLS, excludes cash and a noncash dividend and invalidates a revised cutoff", async () => {
  const pg = new PGlite();
  try {
    await pg.exec("create role varda_tenant_app");
    for (const {tag} of JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")).entries) {
      await pg.exec(readFileSync("drizzle/" + tag + ".sql", "utf8"));
    }
    await pg.query("select set_trade_reliability_mode('compatible','Monthly test fixture')");
    await pg.query("select set_config('app.trade_reliability_version','0059',false)");
    const owner = randomUUID(), other = randomUUID(), id = randomUUID(), asset = randomUUID();
    const tenantContext = { ownerUserId: owner, role: "user" };
    const client = {
      transaction: build => pg.transaction(async tx => {
        await tx.exec("set local role varda_tenant_app");
        const results = [];
        for (const [sql, args] of build({query: (sql,args) => [sql,args]})) results.push((await tx.query(sql,args)).rows);
        return results;
      }),
    };
    const [{ readMonthlyValuation }, { writeNativeMutation }, {readIncomeMonth}, {readNativeLedgerRecords}, {readPeriodPerformance}] = await importWithPorts([
      "src/lib/cairn-v2/monthly-valuation-read.ts", "src/db/queries/native-portfolio-ledger.ts",
      "src/db/queries/native-income.ts","src/db/queries/native-ledger-records.ts",
      "src/lib/cairn-v2/period-attribution-read.ts",
    ], {
      "@/db/tenant-client": { getTenantSqlClient: () => client },
      "@/db/queries/daily-valuation-fx": { readValuationFixings: () => assert.fail("unexpected FX for KRW") },
      "@/lib/cairn-v2/period-performance-market-read": { readPerformanceMarks: () => assert.fail("unexpected current read") },
    });
    await pg.query("insert into app_users(id,status,role) values($1,'active','user'),($2,'active','user')",[owner,other]);
    await pg.query("insert into accounts(id,canonical_owner_user_id,code,name,account_type,currency) values($1,$2,'test','Test','brokerage','KRW')",[id,owner]);
    await pg.query("insert into assets(id,canonical_owner_user_id,account_id,account,name,ticker,market,currency,asset_type,quantity,current_price) values($1,$2,$3,'test','Security','SEC','korea','KRW','stock',1,999)",[asset,owner,id]);
    const write = async (expectedSequence, fields) => {
      const result = await writeNativeMutation(tenantContext, {accountId:id, operationId:randomUUID(), expectedSequence, ...fields});
      assert.deepEqual(result, {status:"created"});
    };
    await write(null, {opening:{at:"2025-05-30T01:00:00Z", cash:{KRW:"10000",USD:"0"},
      positions:[{assetId:asset,quantity:"1",currency:"KRW",costLots:null}]}});
    const fill = {type:"buy",currency:"KRW",assetId:asset,quantity:"1",price:"100"};
    await write(0, {event:{...fill,at:"2025-05-31T22:00:00.000Z"}});
    await write(1, {event:{type:"dividend",at:"2025-06-01T10:00:00Z",assetId:asset,currency:"KRW",
      amount:"5",cashTracking:"excluded",income:{kind:"dividend",paidOn:range.start}}});
    await write(2, {event:{...fill,at:"2025-06-01T22:00:00.000Z"}});
    for (const [day,at,q,price] of [["2025-06-01","2025-05-31T22:00:00Z","1","100"],["2025-06-02","2025-06-01T22:00:00Z","2","110"]]) {
      const holding = {id:asset,kind:"holding",accountId:id,ownerId:owner,name:"Security",ticker:"SEC",market:"korea",
        observation:{at,quantity:q,price,currency:"KRW",basis:"raw",source:"test"}};
      const cash = {...holding,kind:"cash",id:"cash",observation:{...holding.observation,quantity:"10000",price:"1"}};
      const evidence = {version:1,revision:0,fx:[],frame:{at,boundary:"before",scopeComplete:true,positions:[holding,cash]}};
      await pg.query("insert into daily_portfolio_snapshots(canonical_owner_user_id,account_id,account,source,snapshot_date,captured_at,native_evidence) values($1,$2,'test','native_ledger_cutoff_v2',$3,$4,$5)",
        [owner,id,day,at,JSON.stringify(evidence)]);
    }
    const receipts = await readIncomeMonth(tenantContext, id, range);
    // The current tenant role cannot SELECT shared daily_valuation_fx.
    // A cash-inclusive account must not receive a second dividend series.
    const cashSeries = await readPeriodPerformance({tenantContext,scope:{kind:"account",accountId:id},range,
      now:active,includeLive:false,includeRecorded:true});
    assert.equal(cashSeries.basis,"portfolio_including_cash");
    assert.ok(cashSeries.points.every(point=>!point.recorded));
    assert.equal(receipts.sequence,3);
    assert.deepEqual(receipts.income.totals,[{currency:"KRW", net:"5"}]);
    assert.equal(await readIncomeMonth({ownerUserId:other},id,range),null);
    const read = (extra = {}) => readMonthlyValuation({tenantContext,scope:{kind:"account",accountId:id},range,now:active,
      payouts:receipts.income.items, ...extra});
    const r = await read();
    assert.deepEqual(r.issues, []);
    assert.deepEqual([r.openingValueKrw,r.closingValueKrw,r.buysKrw,r.profitKrw], [100,220,100,20]);
    near(r.returnPct,20);
    near(r.incomeReturnPct,25);
    assert.deepEqual((await read({tenantContext:{ownerUserId:other}})).issues, ["scope"]);
    await assert.rejects(read({scope:{kind:"all"}}), /account_required/);
    await write(3, {event:{...fill,at:"2025-06-01T02:00:00Z"}, history:{notInOpening:true,reason:"Late fill"}});
    const revised = await read();
    assert.equal(revised.openingValueKrw, 100);
    assert.equal(revised.closingValueKrw, null);
    assert.equal(revised.profitKrw, null);
    const sequence = (await readIncomeMonth(tenantContext,id)).sequence;
    const input = {accountId:id,operationId:randomUUID(),expectedSequence:sequence,event:{
      type:"dividend",assetId:asset,at:"2025-07-10T02:00:00.000Z",amount:"15",currency:"KRW",cashTracking:"excluded",
      income:{paidOn:"2025-06-30",kind:"distribution",withholding:"0"}}};
    assert.equal((await writeNativeMutation(tenantContext,{...input,event:{...input.event,assetId:randomUUID()}})).status,"invalid");
    assert.equal((await writeNativeMutation(tenantContext,input)).status,"created");
    assert.equal((await writeNativeMutation(tenantContext,input)).status,"existing");
    assert.equal((await writeNativeMutation(tenantContext,{...input,operationId:randomUUID()})).status,"conflict");
    const updated = await readIncomeMonth(tenantContext,id,range);
    assert.deepEqual(updated.income.totals,[{currency:"KRW",net:"20"}]);
    const filtered = await readNativeLedgerRecords(tenantContext,id,{from:range.end,to:range.end});
    assert.equal(filtered.records.length,1);
    assert.equal(filtered.records[0].reportedDate,"2025-06-30");
    assert.deepEqual(filtered.records[0].income,input.event.income);
    const reportedDate="2025-07-11";
    const dateEvidence={precision:"date_only",reportedDate,timeZone:"Asia/Seoul",policy:"service_day_midpoint"};
    const purchase={accountId:id,operationId:randomUUID(),expectedSequence:updated.sequence,
      event:{...fill,at:reportedDate+"T10:00:00.000Z",dateEvidence}};
    assert.equal((await writeNativeMutation(tenantContext,purchase)).status,"created");
    const state = async () => (await pg.query("select native_state from accounts where id=$1",[id])).rows[0].native_state;
    const prior=await state();
    const early={...input,operationId:randomUUID(),expectedSequence:prior.sequence,
      event:{...input.event,at:reportedDate+"T01:00:00.000Z"}};
    assert.deepEqual(await writeNativeMutation(tenantContext,early),{status:"invalid",reason:"similar_income"});
    early.event.income={...early.event.income,separatePayment:true};
    assert.equal((await writeNativeMutation(tenantContext,early)).status,"created");
    assert.equal((await writeNativeMutation(tenantContext,early)).status,"existing");
    assert.deepEqual(await state(),{...prior,sequence:prior.sequence+1});
    assert.deepEqual((await readIncomeMonth(tenantContext,id,range)).income.totals,[{currency:"KRW",net:"35"}]);

    // Immutable receipt history, owner isolation, two tabs and cash-inclusive
    // state. The linked purchase and base valuation are never booked twice.
    const first="2025-05-31", second="2025-07-10";
    const rowsOn=async day=>(await readNativeLedgerRecords(tenantContext,id,{from:day,to:day})).records;
    const netOn=async day=>(await readIncomeMonth(tenantContext,id,{start:day,end:day})).income.totals[0]?.net ?? "0";
    const linked=(await rowsOn(reportedDate)).find(row=>row.type==="buy").id;
    const make=async(amount,paidOn,extra={},type="dividend")=>({
      accountId:id, operationId:randomUUID(), expectedSequence:(await state()).sequence,
      event:{type,at:"2025-08-01T03:00:00Z",cashTracking:"excluded",currency:"KRW",amount,assetId:asset,
        income:{kind:type,paidOn,...extra}},
    });
    const save=payload=>writeNativeMutation(tenantContext,payload);
    const evidence={broker:"TEST",reference:"A/1",reinvestmentId:linked};
    const create=await make("850",first,{...evidence,source:"photo",photoReviewed:true,gross:"1000",withholding:"150",otherDeduction:"0"});
    assert.equal((await save({...create,event:{...create.event,income:{...create.event.income,reinvestmentId:randomUUID()}}})).reason,"invalid_reinvestment");
    assert.equal((await save(create)).status,"created");
    assert.equal((await save(create)).status,"existing");
    assert.equal(await netOn(first),"850");
    assert.equal((await save(await make("150",first,{kind:"tax",separateExpense:true},"fee"))).reason,"similar_income");
    const target=async day=>(await rowsOn(day)).find(row=>row.income?.reference==="A/1").id;
    const original=await target(first);
    const change=await make("900",first,{...evidence,replaces:original});
    assert.notEqual((await writeNativeMutation({ownerUserId:other},change)).status,"created");
    assert.equal((await save(change)).status,"created");
    assert.equal((await save({...change,operationId:randomUUID()})).status,"conflict");
    assert.equal((await save(await make("999",first,{replaces:original}))).status,"conflict");
    assert.equal(await netOn(first),"900");
    const move=await make("900",second,{...evidence,replaces:await target(first)});
    assert.equal((await save(move)).status,"created");
    assert.equal(await netOn(first),"0");
    assert.equal(await netOn(second),"900");
    assert.equal((await save(await make("850",first,{source:"photo",photoReviewed:true}))).reason,"similar_income");
    assert.equal((await save(await make("900",second,{source:"photo",photoReviewed:true}))).reason,"similar_income");
    const reattached=await make("900",second,{source:"photo",photoReviewed:true});
    delete reattached.event.assetId;
    assert.equal((await save(reattached)).reason,"similar_income");
    assert.equal((await save(await make("900",second,{...evidence,broker:"test",separatePayment:true}))).reason,"income_reference_used");
    const remove=await make("900",second,{...evidence,replaces:await target(second),void:true});
    assert.equal((await save(remove)).status,"created");
    assert.equal((await save(remove)).status,"existing");
    assert.equal(await netOn(second),"0");
    assert.equal((await rowsOn(second)).some(row=>row.income),false);
    assert.equal((await save(await make("100",second,{kind:"tax",separateExpense:true},"fee"))).status,"created");
    const tax=(await rowsOn(second)).find(row=>row.income?.kind==="tax");
    assert.equal(tax.amounts[0].amount,"100");
    assert.equal((await save(await make("900",second,{withholding:"100",gross:"1000"}))).reason,"similar_income");
    assert.equal((await save(await make("100",second,{kind:"tax",separateExpense:true,replaces:tax.id,void:true},"fee"))).status,"created");
    assert.equal((await rowsOn(second)).some(row=>row.income),false);
    assert.equal((await pg.query("select count(*)::int as count from event_ledger_entries where native_data#>>'{event,income,reference}'='A/1'")).rows[0].count,4);
    assert.deepEqual((await state()).positions,prior.positions);
    assert.deepEqual((await state()).cash,prior.cash);
  } finally { await pg.close(); }
});
