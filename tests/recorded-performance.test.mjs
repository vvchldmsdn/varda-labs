import assert from "node:assert/strict";
import {test} from "node:test";
import {buildPeriodPerformance} from "../src/lib/cairn-v2/period-performance.ts";
import {recordedExecutions,withRecordedPerformance} from "../src/lib/cairn-v2/recorded-performance.ts";

const first="2025-03-02",second="2025-03-03",third="2025-03-04";
const krw = n => ({amount:String(n),currency:"KRW"});
function mark(date,value,quantity="10",accountId="a"){
  const positions = !value ? [] : [{assetId:"stock",quantity,currency:"KRW",marketValueKrw:value,fxRate:1}];
  return {date,accountId,source:"varda_daily_snapshot_v1",positions,expectedPositions:positions.length};
}
function pay(amount, date=second,kind="dividend"){
  const cost = ["fee","tax"].includes(kind);
  return {date,accountId:"a",event:{type:cost?"fee":"dividend",...krw(amount),cashTracking:"excluded",at:third+"T08:00:00Z",
    income:{kind,paidOn:date,...(cost?{separateExpense:true}:{})}}};
}
function leg(quantityDelta,flowKrw,fee=0,tax=0){
  return {accountId:"a",date:second,assetId:"stock",quantityDelta,flowKrw,currency:"KRW",charges:{fee:krw(fee),tax:krw(tax)}};
}
function read(observations,trades=[],receipts=[],accounts=["a"],holdings=true){
  const base = buildPeriodPerformance({start:first,end:observations.at(-1).date},{
    observations,trades,accounts:accounts.map(id=>({id,holdings})),cashFlows:[],
  });
  const before = structuredClone(base);
  const result = withRecordedPerformance(base,{observations,trades,receipts,accounts});
  assert.deepEqual(base,before);
  return result.points.at(-1);
}
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-9, String(a)+" ≠ "+b);
test("multi-day marks keep the prior link, intermediate dividend, weighted buys and no false daily rate",()=>{
  const marks=[mark(first,100000),mark(third,110000)];
  const base=read(marks);
  near(base.recorded.returnPct,10);
  const net=read(marks,[],[pay(850)]).recorded;
  near(net.returnPct,10.85);assert.equal(net.netProfit,10850);assert.equal(net.dailyReturnPct,null);
  near(read([marks[0],mark(third,160000,"15")],[leg(5,50000)],[pay(850)]).recorded.returnPct,10850/125000*100);
  assert.equal(read([marks[0],{...mark(second,90000),expectedPositions:2},marks[1]]).recorded,undefined);
});
test("previous expense becomes ambiguous after the underlying trade acquires a matching charge",()=>{
  const rows=[mark(first,100000),mark(second,150000,"15")], cost=pay(100,second,"fee");
  assert.equal(read(rows,[leg(5,50000,100)],[cost]).recorded.netProfit,null);
  cost.event.income.separatePayment=true;
  assert.equal(read(rows,[leg(5,50000,100)],[cost]).recorded.netProfit,-200);
});

test("approved principal keeps only an unambiguous effective fill's independent costs",()=>{
  const key="a/"+second, replaced=new Set([key]);
  const rows=[mark(first,100000),mark(second,150000,"15")];
  const original={...leg("5.00000000",50000,100),price:10000};
  const approved={...leg(5,50000),price:10000,charges:undefined};
  const merge=(source,target=[approved])=>recordedExecutions(source,replaced,target,new Map());
  const snapshot=structuredClone([original,approved]);
  const effective=merge([original]);
  assert.equal(effective.length,1);
  const {recorded:r}=read(rows,effective);
  assert.deepEqual([r.profit,r.costs,r.netProfit,r.missingCosts],[0,100,-100,0]);
  assert.deepEqual([original,approved],snapshot);
  assert.equal(read(rows,effective,[pay(100,second,"fee")]).recorded.uncertain,true);
  for (const patch of [{quantityDelta:-5},{quantityDelta:5.00000001},{assetId:"other"},
      {currency:"USD"},{price:10001},{price:null},{splitRatio:{n:"5",d:"1"}}]) {
    assert.equal(merge([{...original,...patch}])[0].charges,undefined);
  }
  assert.equal(merge([original,{...original,charges:undefined}])[0].charges,undefined);
  assert.ok(merge([original],[approved,{...approved}]).every(t=>!t.charges));
  const other={...original,price:11000,charges:{fee:krw(55)}};
  assert.deepEqual(merge([original,other],[{...approved,price:11000},approved])
    .map(t=>t.charges.fee.amount),["55","100"]);
  for (const patch of [{accountId:"other"},{date:third}]) {
    const unrelated={...original,...patch};
    assert.deepEqual(merge([unrelated]),[unrelated,approved]);
    assert.equal(recordedExecutions([unrelated],new Set([key,unrelated.accountId+"/"+unrelated.date]),
      [approved],new Map())[0].charges,undefined);
  }
});

test("a fractional receipt at broker cent precision uses only reported or verified closing FX for costs",()=>{
  const key="a/"+second;
  const rows=[mark(first,100000),mark(second,101500,"10.3")];
  for (const row of rows) row.positions[0].currency="USD";
  const approved={...leg(.3,1500),currency:"USD",price:1/.3,fxRate:1500,charges:undefined};
  const charge={fee:{currency:"USD",amount:"0.10"}};
  function result(charges,rates,price=3.33) {
    const original={...approved,quantityDelta:"0.300",price,flowKrw:1298.7,fxRate:1300,closingFx:true,charges};
    const effective=recordedExecutions([original],new Set([key]),[approved],new Map([[key,new Set(rates)]]));
    return read(rows,effective).recorded;
  }
  const r=result(charge,[1400]);
  assert.deepEqual([r.buys,r.costs,r.missingCosts,r.estimated,r.netProfit],[1500,140,1,true,-140]);
  assert.equal(result({...charge,reportedFxRate:"1350"},[1400]).costs,135);
  assert.equal(result({...charge,conflictingFx:true},[1400]).netProfit,null);
  assert.equal(result(charge,[1400,1390]).missingFx,true);
  assert.equal(result(charge,[]).netProfit,null);
  assert.equal(result(charge,[1400],3.35).missingCosts,2);
  const tiny={...approved,quantityDelta:0.00001,price:1000};
  assert.equal(recordedExecutions([{...tiny,price:500,charges:charge}],new Set([key]),
    [tiny],new Map())[0].charges,undefined);
  const duplicate=[{...approved,charges:charge},{...approved,price:3.33,charges:charge}];
  assert.equal(recordedExecutions(duplicate,new Set([key]),[approved],new Map())[0].charges,undefined);
});

test("do not deduct a separately entered calendar-day expense twice for a pre-cutoff fill",()=>{
  const trade=leg(5,50000,100);
  trade.charges.paymentDate=third;
  const rows=[mark(first,100000),mark(second,150000,"15"),mark(third,150000,"15")];
  const cost=pay(100,third,"fee");
  assert.equal(read(rows,[trade],[cost]).recorded.uncertain,true);
  assert.equal(read(rows,[trade],[cost]).recorded.netProfit,null);
  cost.event.income.separatePayment=true;
  assert.equal(read(rows,[trade],[cost]).recorded.netProfit,-200);
});

test("gross fills and independent net settlement match, exclude opening events and withhold once",()=>{
  const receipt = pay(850);
  Object.assign(receipt.event.income,{gross:"1000",withholding:"150"});
  const trades=[leg(5,50000,100),leg(-3,-30000,40,60),{...leg(3,50000),date:first}];
  const point=read([mark(first,100000),mark(second,125000,"12")],trades,[receipt,pay(1500,first)]);
  const {profit,netProfit,income,costs,returnPct}=point.recorded;
  assert.deepEqual([profit,netProfit,income,costs],[5000,5650,850,200]);
  assert.equal(netProfit,125000-100000-50100+29900+850);
  near(point.returnPct,5);near(returnPct,5.65);
});
test("on the pay date a 1% fall and 1,000 net give zero, then compound from securities only",()=>{
  const rows=[mark(first,100000),mark(second,99000)];
  const p=read(rows,[],[pay(1000,second,"distribution")]);
  near(p.dailyReturnPct,-1);near(p.recorded.dailyReturnPct,0);
  assert.equal(p.recorded.closing,99000);
  const later=read([...rows,mark(third,108900)],[],[pay(1000),pay(100,third,"tax")]);
  near(later.recorded.returnPct,10-100/99000*100);
  assert.equal(later.recorded.netProfit,9800);
});
test("USD net does not lose withholding twice, unresolved FX and unsupported payments are never zero",()=>{
  const receipt=pay("8.50");
  receipt.event.currency="USD";
  receipt.event.income.withholding="1.50";
  const result=()=>read([mark(first,100000),mark(second,100000)],[],[receipt]).recorded;
  assert.equal(result().netProfit,null); assert.equal(result().returnPct,null);
  assert.equal(receipt.event.amount,"8.50");
  receipt.fixing="1400";
  assert.equal(result().income,11900);
  receipt.event.income.actualKrw="11899";
  assert.equal(result().income,11899);
  receipt.event.income.kind="forecast";
  assert.equal(result().netProfit,null);
});
test("payment after sale with no opening capital adds to profit but not return",()=>{
  const p=read([mark(first,100000),mark(second,0),mark(third,0)],[leg(-10,-100000)],[pay(850,third)]);
  assert.equal(p.recorded.netProfit,850);
  assert.equal(p.recorded.closing,0);
  assert.equal(p.recorded.dailyReturnPct,null);
  assert.equal(p.recorded.returnPct,null);
});
test("reinvestment is a separate fractional buy, unknown costs differ from confirmed zero",()=>{
  const rows=[mark(first,100000),mark(second,100850,"10.085")];
  const buy=leg("0.085",850);
  const p = read(rows,[buy],[pay(850)]);
  assert.equal(p.recorded.netProfit,850);
  assert.equal(p.recorded.costs,0);
  delete buy.charges;
  const missing = read(rows,[buy]);
  assert.equal(missing.recorded.costs,null);
  assert.equal(missing.recorded.missingCosts,2);
  assert.equal(missing.recorded.returnPct,missing.returnPct);
  buy.charges={fee:{amount:"0.10",currency:"USD"},tax:krw(0)};
  assert.equal(read(rows,[buy]).recorded.netProfit,null);
  buy.charges.reportedFxRate="1400";
  assert.equal(read(rows,[buy]).recorded.netProfit,-140);
  assert.equal(read(rows,[{...buy,quantityDelta:1}]).recorded,undefined);
  assert.equal(read(rows,[]).recorded,undefined);
});
test("same-amount distinct payments, adjustment, date move, void, split, cash and mixed evidence",()=>{
  const rows=[mark(first,100000),mark(second,100000)];
  const result=r=>read(rows,[],r).recorded;
  assert.equal(result([pay(850),pay(850)]).income,1700);
  assert.equal(result([pay(900)]).income,900);
  assert.equal(result([pay(900,third)]).income,0);
  const moved=pay(900,third);
  assert.equal(read([...rows,mark(third,100000)],[],[moved]).recorded.income,900);
  moved.event.income.void=true;
  assert.equal(read([...rows,mark(third,100000)],[],[moved]).recorded.income,0);
  assert.equal(read(rows,[],[pay(100)],["a"],false).recorded,undefined);
  const two=[...rows,mark(first,200000,"10","b"),mark(second,210000,"10","b")];
  const receipt=pay(850);
  receipt.event.income.withholding="150";
  const separate={...pay(150,second,"tax"),accountId:"b"};
  assert.equal(read(two,[],[receipt,separate],["a","b"]).recorded.netProfit,10700);
  assert.equal(read(two,[],[pay(850),{...pay(999),accountId:"archived"}],["a","b"]).recorded.netProfit,10850);
  const split={...leg(null,null),splitRatio:{n:"2",d:"1"}};
  assert.equal(read([rows[0],mark(second,100000,"20")],[split]).recorded?.profit,0);
  rows[1].positions[0].adjusted=true;
  assert.equal(read(rows,[],[pay(100)]).recorded,undefined);
});
