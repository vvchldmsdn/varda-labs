import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTradePhoto, tradePhotoNumber, tradePhotoDate } from '../src/lib/trade-photo.ts';
import { normalizeBrokerageContrast } from '../src/lib/brokerage-photo-contrast.ts';
import { importIssue, preparePhotoTrade, samePhotoTrade, savePhotoTrades, photoCommands, validPhotoCommands, PhotoSaveError, photoOrderingEntries } from '../src/lib/trade-photo-import.ts';
import { applyNativeEvent, projectNativeInvestmentEvent, resolveNativeTrade } from '../src/lib/native-portfolio-ledger.ts';
import { Decimal } from '../src/lib/money.ts';
const line=(text,x,y,w=130)=>({text,confidence:95,bbox:{x0:x,y0:y,x1:x+w,y1:y+25}});
const detail=()=>[line('매수 소수점',50,200),line('마이크로소프트',50,270,300),line('주문일시',50,500),line('2026.10.26 12:47',580,500,300),line('주문수량',50,600),line('0.637204주',700,600),line('체결가격',50,700),line('527.92USD',700,700),line('체결수량',50,800),line('0.633088주',700,800),line('체결금액',50,900),line('334.22USD',700,900),line('결제금액',50,1100),line('467,000원',700,1100)];
test('detail reads actual fill quantity/price, not order quantity or settlement cash',()=>{
 const {rows}=parseTradePhoto([...detail(),line('10월 28일 체결금액의 결제가 완료됩니다.',100,400,700)],1000,2000);assert.equal(rows.length,1);
 assert.deepEqual(rows[0],{label:'마이크로소프트',side:'buy',fractional:true,orderKrw:'',date:'',quantity:'0.633088',price:'527.92',currency:'USD',gross:'334.22',priceSource:'reported'});
});
test('photo extraction retains eight digits without truncating longer fill quantities',()=>{
 const extract=value=>parseTradePhoto(detail().map(cell=>cell.text==='0.633088주'?{...cell,text:value+'주'}:cell),1000,2000).rows[0];
 assert.equal(extract('0.12345678').quantity,'0.12345678');
 assert.equal(extract('0.123456789')?.quantity || '', '');
});
test('local screenshot preparation keeps gray text visible on dark and light app backgrounds',()=>{
 for (const [background,ink] of [[30,180],[248,180]]) {
  const image=new Uint8ClampedArray([background,background,background,255,background,background,background,255,ink,ink,ink,255]);
  normalizeBrokerageContrast(image);
  assert.ok(image[0]-image[8]>=140);
  assert.deepEqual([image[3],image[7],image[11]],[255,255,255]);
 }
});
test('trade receipt reads prefixed prices and explicit fill dates without guessing a dollar currency',()=>{
 const receipt=(unit,total)=>[...detail().map(l=>({...l,text:l.text==='527.92USD'?unit:l.text==='334.22USD'?total:l.text})),
    line('체결일시',50,1000),line('2026.10.27',700,1000)];
 for (const [unit,total,currency,gross] of [['USD 527.92','$334.22','USD','334.22'],['$527.92','US$334.22','USD','334.22'],
  ['$527.92','$334.22','','334.22'],['₩527.92','￦334.22','KRW','334.22'],['$527.92','334.22원','',''],['US$527.92','334.22원','USD','']]) {
  const [trade]=parseTradePhoto(receipt(unit,total),1000,2000).rows;
  assert.deepEqual([trade.price,trade.gross,trade.currency,trade.date,trade.quantity],['527.92',gross,currency,'2026-10-27','0.633088']);
 }
 const completed=receipt('CAD 527.92','CAD 334.22').map(l=>l.text==='매수 소수점'?{...l,text:'매수 완료'}:l);
 assert.equal(parseTradePhoto(completed,1000,2000).rows.length,0);
 const badDate=receipt('527.92USD','334.22USD').map(l=>l.text==='2026.10.27'?{...l,text:'2026.02.30'}:l);
 assert.equal(parseTradePhoto(badDate,1000,2000).rows[0].date,'');
});
test('a known OCR miss in an isolated quantity label requires execution-money evidence from the same trade',()=>{
 const receipt=detail().map(l=>l.text==='체결수량'?{...l,text:'세 결 수량'}:l);
 assert.equal(parseTradePhoto(receipt,1000,2000).rows[0].quantity,'0.633088');
 assert.equal(parseTradePhoto(receipt.filter(l=>!['체결가격','체결금액'].includes(l.text)),1000,2000).rows.length,0);
 assert.equal(parseTradePhoto(receipt.map(l=>l.text==='세 결 수량'?{...l,text:'미체결수량'}:l),1000,2000).rows.length,0);
});
test('completed and executed headings require positive fill quantity and actual fill price or amount',()=>{
 for(const heading of ['매수 완료','매도 완료','매수 체결','매수완료','매도체결']){
  const lines=detail().map(l=>l.text==='매수 소수점'?{...l,text:heading}:l);
  const result=parseTradePhoto(lines,1000,2000);
  assert.equal(result.rows.length,1,heading);
  assert.equal(result.rows[0].side,heading.startsWith('매도')?'sell':'buy');
  assert.equal(result.rows[0].quantity,'0.633088');assert.equal(result.rows[0].price,'527.92');
  assert.equal(parseTradePhoto(lines.filter(l=>!['0.633088주'].includes(l.text)),1000,2000).rows.length,0);
  assert.equal(parseTradePhoto(lines.filter(l=>!['527.92USD','334.22USD'].includes(l.text)),1000,2000).rows.length,0);
 }
});
test('a completed heading may carry exact fill total without inventing a repeating unit price',()=>{
 const result=parseTradePhoto([line('매수 완료',50,200),line('VOO',50,300),line('체결수량',450,450),line('체결금액',700,450),line('3주',450,500),line('10.00USD',700,500)],1000,2000);
 assert.equal(result.rows.length,1);assert.equal(result.rows[0].quantity,'3');assert.equal(result.rows[0].gross,'10');assert.equal(result.rows[0].price,'');
});
test('receipt-processing-completed markers on one status strip create one reviewed fill only',()=>{
 const strip=[line('매수 접수',50,200),line('매수 처리',350,201),line('매수 완료',650,199)];
 const body=detail().slice(1);
 const result=parseTradePhoto([...strip,...body],1000,2000);
 assert.equal(result.rows.length,1);assert.equal(result.rows[0].label,'마이크로소프트');assert.equal(result.rows[0].quantity,'0.633088');
 assert.equal(parseTradePhoto([...strip,...body.filter(l=>l.text!=='0.633088주')],1000,2000).rows.length,0);
 assert.equal(parseTradePhoto([...strip.slice(0,2),...body],1000,2000).rows.length,0);
 const splitLabels=[line('매수',50,200),line('매수',350,200),line('매수',650,200),line('접수',50,235),line('처리',350,235),line('완료',650,235)];
 const splitResult=parseTradePhoto([...splitLabels,...body],1000,2000);
 assert.equal(splitResult.rows.length,1);assert.equal(splitResult.rows[0].label,'마이크로소프트');
});
test('available and pending headings are not fills and prevent borrowing a following card’s values',()=>{
 for(const heading of ['매수 가능','매도가능','매수 접수','매도 처리','매수 대기']){
  assert.equal(parseTradePhoto(detail().map(l=>l.text==='매수 소수점'?{...l,text:heading}:l),1000,2000).rows.length,0,heading);
 }
 const incomplete=[line('매수 완료',50,100),line('VOO',50,150),line('체결수량',50,200)];
 const pending=detail().map(l=>({...l,text:l.text==='매수 소수점'?'매수 접수':l.text,bbox:{...l.bbox,y0:l.bbox.y0+200,y1:l.bbox.y1+200}}));
 assert.equal(parseTradePhoto([...incomplete,...pending],1000,2200).rows.length,0);
});
test('explicit partial-fill cancellation admits only its positive executed quantity',()=>{
 const partial=detail().map(l=>l.text==='매수 소수점'?{...l,text:'매수 일부체결 취소'}:l);
 const result=parseTradePhoto(partial,1000,2000);
 assert.equal(result.rows.length,1);assert.equal(result.rows[0].quantity,'0.633088');
 for(const replacement of ['0주','O.633088주']){
  const invalid=partial.map(l=>l.text==='0.633088주'?{...l,text:replacement}:l);
  assert.equal(parseTradePhoto(invalid,1000,2000).rows.length,0);
 }
 assert.equal(parseTradePhoto(partial.filter(l=>!['527.92USD','334.22USD'].includes(l.text)),1000,2000).rows.length,0);
 assert.equal(parseTradePhoto([...partial,line('미체결',50,1200)],1000,2000).rows.length,0);
 assert.equal(parseTradePhoto([...partial,line('미체결수량',50,1200),line('0주',700,1200)],1000,2000).rows.length,1);
 // A cancellation with no explicit partial-fill status remains ambiguous.
 assert.equal(parseTradePhoto(partial.map(l=>l.text==='매수 일부체결 취소'?{...l,text:'매수 취소완료'}:l),1000,2000).rows.length,0);
});
test('list derives execution average from fill columns, never uses the limit order price',()=>{
 const result=parseTradePhoto([line('매수 정정',50,200),line('2026.09.21',750,200),line('VXUS',50,270),line('주문',50,450),line('체결수량',450,450),line('체결금액',700,450),line('86.6800USD X 7주',50,500,300),line('7주',450,500),line('606.6900USD',700,500)],1000,2000);
 assert.equal(result.rows[0].price,'86.67');assert.equal(result.rows[0].priceSource,'derived');
});
test('unfilled amended orders and cancelled orders are excluded; held balance is not a fill',()=>{
 const list=[line('매수 정정',50,200),line('VXUS',50,300),line('체결수량',450,450),line('체결금액',700,450),line('0주',450,500),line('0.0000USD',700,500)];
 assert.equal(parseTradePhoto(list,1000,2000).excluded,1);
 assert.equal(parseTradePhoto(detail().map(l=>l.text==='매수 소수점'?{...l,text:'매수 자동취소'}:l),1000,2000).rows.length,0);
 assert.equal(parseTradePhoto([line('보유수량',700,300),line('VOO',50,500),line('6.525621',700,500)],1000,2000).rows.length,0);
});
test('recurring averages and unread numbers stay empty; no rounding or O-to-zero repair',()=>{
 const result=parseTradePhoto([line('매수',50,200),line('VOO',50,300),line('체결수량',450,450),line('체결금액',700,450),line('3주',450,500),line('10.00USD',700,500)],1000,2000);
 assert.equal(result.rows[0].price,'');
 for(const value of ['O.10709','1e5','-1','0','1,23','1.0000001'])assert.equal(tradePhotoNumber(value,6),null);
 assert.equal(tradePhotoDate('2026.02.30'),'');
});
test('multiple cards remain distinct and clipped order-only cards do not become trades',()=>{
 const shifted=detail().map(l=>({...l,bbox:{...l.bbox,y0:l.bbox.y0+1500,y1:l.bbox.y1+1500},text:l.text==='매수 소수점'?'매도 소수점':l.text}));
 assert.deepEqual(parseTradePhoto([...detail(),...shifted],1000,4000).rows.map(r=>r.side),['buy','sell']);
 assert.equal(parseTradePhoto([line('매수',50,100),line('주문수량',450,300),line('3주',450,350)],1000,1000).rows.length,0);
});
const accountId='11111111-1111-4111-8111-111111111111',assetId='22222222-2222-4222-8222-222222222222';
const row=(patch={})=>({key:'r1',operationId:'33333333-3333-4333-8333-333333333333',accountId,assetId,label:'VOO',side:'buy',date:'2026-10-26',quantity:'0.010709',price:'701.263896',currency:'USD',gross:'',priceSource:'reported',verified:true,afterEventId:'',status:'review',...patch});
function context(){return {sessionKey:'a'.repeat(64),serverNow:'2026-10-28T12:00:00Z',canWrite:true,complete:true,entries:[],accounts:[{id:accountId,name:'A',active:true,state:{version:1,accountId,startedAt:'2026-09-01T00:00:00Z',at:'2026-09-01T00:00:00Z',sequence:0,cash:{KRW:'100',USD:'20'},positions:[{assetId,quantity:'1',currency:'USD',costLots:[{amount:'700',currency:'USD',at:'2026-09-01T00:00:00Z',source:'user_native_ledger',remaining:{n:'1',d:'1'}}]}]},assets:[{id:assetId,name:'VOO',ticker:'VOO',quantity:'1',currency:'USD',market:'us',assetType:'etf',archived:false}]}]};}
test('reviewed fractional execution preserves exact product and does not deduct cash',()=>{
 const c=context(),r=row(),m=preparePhotoTrade(r,c,[r]);
 assert.equal(m.event.dateEvidence.precision,'date_only');assert.equal(m.history.notInOpening,true);
 assert.equal(m.event.settlement,undefined);
 assert.equal(resolveNativeTrade(m.event).calculatedConsideration.amount,'7.509835062264');
 const before=JSON.stringify(c.accounts[0].state);
 const buy=applyNativeEvent(c.accounts[0].state,{...m.event,id:'buy',sequence:1,source:'user_native_ledger'});
 assert.equal(buy.ok,true);assert.deepEqual(buy.next.cash,{KRW:'100',USD:'20'});assert.equal(buy.next.positions[0].quantity,'1.010709');assert.deepEqual(buy.cashLegs,[]);
 const sell=applyNativeEvent(buy.next,{...m.event,type:'sell',id:'sell',sequence:2,at:'2026-10-27T10:00:00.000Z',dateEvidence:{...m.event.dateEvidence,reportedDate:'2026-10-27'},source:'user_native_ledger'});
 assert.equal(sell.ok,true);assert.equal(sell.next.positions[0].quantity,'1');assert.deepEqual(sell.next.cash,buy.next.cash);assert.deepEqual(sell.cashLegs,[]);assert.equal(JSON.stringify(c.accounts[0].state),before);
});
test('opening, future dates, missing identity/currency and incomplete history fail closed',()=>{
 for(const [patch,expected] of [[{date:'2026-09-01'},'included_in_opening'],[{date:'2026-10-29'},'invalid_date'],[{assetId:'wrong'},'instrument_required'],[{currency:'KRW'},'currency_mismatch'],[{verified:false},'review_required']])assert.equal(importIssue(row(patch),context()),expected);
 const c=context();c.complete=false;assert.equal(importIssue(row(),c),'incomplete_history');
 c.complete=true;c.accounts[0].state=null;assert.equal(importIssue(row(),c),'opening_required');
});
test('flat-price investment projection keeps buy and sell principal out of profit',()=>{
 const c=context(),r=row(),state=c.accounts[0].state;state.positions[0].costLots[0].amount=r.price;
 const m=preparePhotoTrade(r,c,[r]),event={...m.event,id:'buy',sequence:1,source:'user_native_ledger'};
 const buy=projectNativeInvestmentEvent(state,event);assert.equal(buy.ok,true);
 const cost=lots=>lots.reduce((sum,lot)=>sum.add(Decimal.from(lot.amount).mul(lot.remaining.n).div(lot.remaining.d)),Decimal.from(0));
 assert.equal(Decimal.from(buy.next.positions[0].quantity).mul(r.price).sub(cost(buy.next.positions[0].costLots)).toExactString(),'0');
 const sell=projectNativeInvestmentEvent(buy.next,{...event,type:'sell',id:'sell',sequence:2});assert.equal(sell.ok,true);
 assert.equal(Decimal.from(sell.realized.proceeds.amount).sub(cost(sell.realized.disposedCostLots)).toExactString(),'0');
 assert.deepEqual(sell.next.cash,state.cash);
});
test('duplicates compare exact quantity across screenshots and complete saved history',()=>{
 const a=row(),b=row({key:'r2',operationId:'other',quantity:'0.0107090',price:'701.2638960'}),c=context();
 assert.equal(samePhotoTrade(a,b),true);assert.equal(importIssue(a,c,[a,b]),'duplicate_photo');
 c.entries=[{id:'old',operationId:'old',accountId,assetId,type:'buy',date:a.date,at:'2026-10-26T10:00:00Z',quantity:a.quantity}];
 assert.equal(importIssue(a,c,[a]),'duplicate_record');
 b.accountId='another';assert.equal(samePhotoTrade(a,b),false);
});
test('same service-day ordering includes overnight exact fills and explicit queued predecessor',()=>{
 const a=row(),b=row({key:'r2',operationId:'other',quantity:'2'}),c=context();
 c.entries=[{id:'night',operationId:'night',accountId,assetId,type:'sell',date:'2026-10-27',at:'2026-10-26T20:00:00Z',quantity:'1'}];
 assert.equal(photoOrderingEntries(a,c.entries).length,1);assert.equal(importIssue(a,c,[a]),'ordering_required');
 c.entries=[];assert.equal(importIssue(b,c,[a,b]),null);
 b.side='sell';assert.equal(importIssue(b,c,[a,b]),'ordering_required');b.afterEventId='queue:r1';assert.equal(importIssue(b,c,[a,b]),null);
 const third={...b,key:"r3",quantity:"3",operationId:"third"};
 assert.equal(importIssue(third,c,[a,b,third]),"duplicate_order_slot");
 third.afterEventId="queue:r2";assert.equal(importIssue(third,c,[a,b,third]),null);
 assert.throws(()=>preparePhotoTrade(b,c,[a,b]),/ordering_required/);
});

const second=()=>row({key:'r2',operationId:'44444444-4444-4444-8444-444444444444',date:'2026-10-27',quantity:'2'});
function portFixture() {
 let retained=null,committed=false,failed=false;const posts=[],lookups=[];
 return {posts,lookups,get pending(){return retained}, set committed(value){committed=value},set failed(value){failed=value},
   port:{pending:()=>retained,remember:v=>{retained=structuredClone(v)},forget:()=>{retained=null},
    lookup:async v=>{lookups.push(v);return committed?'existing':'unconfirmed';},
    post:async v=>{posts.push(structuredClone(v));if(failed)throw new PhotoSaveError('unavailable',failed==='definite');}}};
}
test('photo processing retains KRW budget but never order or settlement dates as a fill date',()=>{
 const lines=[...detail(),line("원 화 주 문 금 액 100,000 원",50,410),line("결제일 2026.10.28",50,1200)];
 const [draft]=parseTradePhoto(lines,1000,2000).rows;
 assert.equal(draft.date,'');assert.equal(draft.orderKrw,'100000');
 const r=row({...draft,date:"2026-10-27"});
 const trade=preparePhotoTrade(r,context(),[r]).event;
 assert.deepEqual(trade.fractionalOrder,{amountKrw:'100000'});
 assert.equal(trade.settlementStatus,'unconfirmed');assert.equal(trade.settlement,undefined);
 assert.equal(importIssue({...r,orderKrw:""},context()),'invalid_fractional_order');
 assert.equal(importIssue({...r,orderKrw:"0"},context()),'invalid_fractional_order');
 assert.equal(importIssue({...r,orderKrw:"12.1"},context()),'invalid_fractional_order');
 assert.equal(importIssue({...r,orderKrw:"1,000"},context()),null);
 const c=context();c.serverNow='2026-10-27T00:00:00Z';
 assert.equal(importIssue(r,c),null,'date-only does not require a time after 07:00 KST');
});
test('one batch is retained before writing and retransmitted unchanged only after a negative lookup',async()=>{
 const f=portFixture(),commands=photoCommands([row(),second()],context);
 f.failed=true;
 await assert.rejects(savePhotoTrades(commands,f.port),/unavailable/);
 assert.deepEqual(f.pending,commands);assert.equal(f.posts.length,1);assert.equal(f.posts[0].length,2);
 await assert.rejects(savePhotoTrades([commands[0]],f.port),/recovery_pending/);
 f.failed=false;await savePhotoTrades(commands,f.port);
 assert.deepEqual(f.posts[1],f.posts[0]);assert.deepEqual(f.lookups,[commands]);assert.equal(f.pending,null);
});
test('complete-on-server unknown-response recovery checks all commands and avoids another write',async()=>{
 const f=portFixture(),commands=photoCommands([row(),second()],context);
 f.port.remember(commands);f.committed=true;await savePhotoTrades(commands,f.port);
 assert.equal(f.posts.length,0);assert.deepEqual(f.lookups,[commands]);assert.equal(f.pending,null);
});
test('whole-queue preflight refuses incomplete evidence, forged fields, repeated ids or invalid scopes',async()=>{
 assert.throws(()=>photoCommands([row(),{...second(),verified:false}],context),/review_required/);
 const commands=photoCommands([row(),second()],context),f=portFixture();
 for(const forged of [{verified:false},{quantity:'1e4'},{currency:"EUR"},{operationId:commands[0].operationId},{ownerId:accountId},{rawText:"private"},{orderKrw:"1.5"}]){
   const invalid=[commands[0],{...commands[1],...forged}];
   assert.equal(validPhotoCommands(invalid),false);
   await assert.rejects(savePhotoTrades(invalid,f.port),/invalid_request/);
 }
 assert.equal(f.posts.length,0);
 const b={...second(),accountId:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'},base=context();
 const accounts=[base.accounts[0],{...base.accounts[0],id:b.accountId,state:{...base.accounts[0].state,accountId:b.accountId}}];
 assert.throws(()=>photoCommands([row(),b],()=>({...base,scopeAccountId:accountId,accounts})),/history_not_loaded/);
 assert.throws(()=>photoCommands([row(),b],id=>({...base,scopeAccountId:id,accounts,complete:id!==b.accountId})),/incomplete_history/);
 assert.equal(photoCommands([row(),b],id=>({...base,scopeAccountId:id,accounts})).length,2);
});
test('definitive rejection clears only the current request and retains editable input',async()=>{
 const f=portFixture(),commands=photoCommands([row(),second()],context),before=JSON.stringify(commands);
 f.failed='definite';await assert.rejects(savePhotoTrades(commands,f.port),/unavailable/);
 assert.equal(f.pending,null);assert.equal(JSON.stringify(commands),before);
});
test('write admission denial releases editable rows, but denied status checks and unknown outcomes retain the request',async()=>{
 const f=portFixture(),commands=photoCommands([row()],context);
 const denied=()=>{throw PhotoSaveError.fromResponse(403,"write_unavailable");};
 await assert.rejects(savePhotoTrades(commands,{...f.port,post:denied}),/write_unavailable/);
 assert.equal(f.pending,null);
 await assert.rejects(savePhotoTrades(commands,{...f.port,post:()=>{throw PhotoSaveError.fromResponse(503);}}),/unavailable/);
 assert.deepEqual(f.pending,commands);
 await assert.rejects(savePhotoTrades(commands,{...f.port,lookup:denied}),/write_unavailable/);
 assert.deepEqual(f.pending,commands);
 assert.equal(f.posts.length,0);
 await assert.rejects(savePhotoTrades(commands,{...f.port,post:denied}),/write_unavailable/);
 assert.equal(f.pending,null);
});
