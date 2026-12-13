import assert from 'node:assert/strict';
import {test} from 'node:test';
import {importWithPorts} from './helpers/import-with-ports.mjs';
import {createNativePortfolioState,applyNativeEvent,projectNativeInvestmentEvent,resolveNativeTrade,nativeCostAmounts} from '../src/lib/native-portfolio-ledger.ts';
import {investmentEventKey} from '../src/lib/native-investment-basis.ts';
import {tradeEntryKey,saveTradeEntry,readTradeEntry,clearTradeEntry} from '../src/lib/trade-entry-draft.ts';
import {editLedgerDraft,freshLedgerKindDraft,applyTradePhotoFields,selectNewInstrument} from '../src/lib/ledger-form-draft.ts';
import {existingPhotoFillTrades} from '../src/lib/trade-photo-ledger.ts';
import {correctionDraft,tradeCorrectionChanges} from '../src/lib/trade-correction-draft.ts';
const [input] = await importWithPorts(['src/components/native-trade-input.ts'],{});
const at='2026-10-01T00:00:00Z';

test('fractional drafts keep the KRW order, USD consideration and actual settlement independent',()=>{
  const fields={tradeKind:'fractional',inputMode:'execution',orderAmountKrw:'20000',quantity:'0.75',price:'10'};
  for(const side of ['buy','sell']){
    const trade=input.tradeInputFromFields(side,fields,'USD','asset');
    assert.deepEqual(trade.fractionalOrder,{amountKrw:'20000'});
    assert.equal(trade.settlementStatus,'unconfirmed');
    assert.equal(input.tradeCashAmount(trade),null);
    assert.deepEqual(input.tradeConsideration(trade),{amount:'7.5',currency:'USD'});
    assert.equal(trade.fee,undefined);
    const changed=input.tradeInputFromFields(side,{...fields,orderAmountKrw:'30000',reportedFxRate:'1400'},'USD','asset');
    assert.deepEqual(input.tradeConsideration(changed),input.tradeConsideration(trade));
    const draft=correctionDraft('original',{...changed,at});
    assert.equal(draft.fields.tradeKind,'fractional');
    assert.equal(draft.fields.orderAmountKrw,'30000');
    assert.equal(draft.fields.reportedFxRate,'1400');
    assert.deepEqual(tradeCorrectionChanges({...trade,at},{...changed,at}).map(x=>x.en),['KRW order amount','Reported exchange rate']);
  }
  const settled=input.tradeInputFromFields('buy',{...fields,inputMode:'total',total:'10620',settlementCurrency:'KRW'},'USD','asset');
  assert.deepEqual(input.tradeConsideration(settled),{amount:'7.5',currency:'USD'});
  assert.deepEqual(input.tradeCashAmount(settled).cash,{amount:'10620',currency:'KRW'});
  assert.throws(()=>input.tradeInputFromFields('buy',{...fields,quantity:'0.12345678'},'USD','asset'),/invalid_quantity/);
  assert.throws(()=>resolveNativeTrade({...settled,settlement:undefined,price:'10'}),/settlement_required/);
});

test('fractional gross and net default to the displayed currency and cannot reuse amounts across currencies',()=>{
  for(const side of ['buy','sell']) for(const unit of ['USD','KRW']) {
    const edit=(fields,key,value)=>editLedgerDraft(fields,side,key,value,unit);
    const parse=fields=>input.tradeInputFromFields(side,fields,unit,'asset');
    const initial=edit({inputMode:'execution',quantity:'0.1',price:'100'},'tradeKind','fractional');
    let fields=edit({...initial,orderAmountKrw:'14000'},'inputMode','total');
    fields=edit(fields,'total','10');
    assert.deepEqual(parse(fields).settlement,{amount:'10',currency:unit});
    fields={...edit(fields,'inputMode','net'),netTotal:side==='buy'?'11':'9',fee:'1',tax:'0'};
    assert.deepEqual(parse(fields).settlement,{amount:'10',currency:unit});
    assert.throws(()=>parse({...fields,settlementCurrency:'EUR'}),/invalid_currency/);
    const changed=edit(fields,'settlementCurrency',unit==='USD'?'KRW':'USD');
    for(const key of ['total','netTotal','fee','tax']) assert.equal(changed[key],'');
    assert.throws(()=>parse({...changed,fee:'0',tax:'0'}),/invalid_amount/);
    assert.throws(()=>parse(edit(changed,'inputMode','total')),/invalid_amount/);
    assert.equal(changed.orderAmountKrw,'14000');
    assert.equal(changed.price,'100');
    assert.equal(changed.quantity,'0.1');
  }
});

test('changing instruments or their currency discards both mode drafts and their currency-specific evidence',()=>{
  const draft={at,assetId:'new',currency:'USD',ticker:'A',name:'A',assetType:'stock',tradeKind:'fractional',
    quantity:'0.1',price:'60',orderAmountKrw:'10000',inputMode:'total',total:'6',reportedFxRate:'1400',fee:'1',tax:'0',
    'general.price':'70','general.total':'7','general.inputMode':'total'};
  for(const changed of [
    editLedgerDraft(draft,'buy','currency','KRW','USD'),
    editLedgerDraft({...draft,assetId:'usd'},'buy','assetId','krw','USD'),
    selectNewInstrument(draft,{name:'B',ticker:'B',assetType:'stock',currency:'KRW'}),
  ]) {
    assert.equal(changed.at,at);
    assert.equal(changed.tradeKind,'fractional');
    for(const key of ['quantity','price','orderAmountKrw','total','fee','tax','reportedFxRate','general.price','general.total']) assert.equal(changed[key],undefined);
    assert.throws(()=>input.tradeInputFromFields('buy',changed,'KRW','asset'),/invalid_amount/);
  }
});

test('historical sells can select a closed position without inheriting confirmations or amounts',()=>{
  const previous={assetId:'held',historyMode:'yes',quantity:'3',notInOpening:'yes',afterEventId:'old',reason:'old'};
  const changed=editLedgerDraft(previous,'sell','assetId','closed','USD');
  assert.equal(changed.historyMode,'yes');
  assert.equal(changed.assetId,'closed');
  for(const key of ['quantity','notInOpening','afterEventId','reason']) assert.equal(changed[key],undefined);
});

test('fractional corrections keep both exact execution inputs and reject conflicts',()=>{
  const original={type:'buy',assetId:'asset',currency:'USD',at,quantity:'0.1',price:'60.123456',
    fractionalOrder:{amountKrw:'10000'},executionTotal:{amount:'6.0123456',currency:'USD'},settlementStatus:'unconfirmed'};
  const {fields}=correctionDraft('original',original);
  const parse=extra=>input.tradeInputFromFields('buy',{...fields,...extra},'USD','asset');
  const corrected=parse({memo:'changed'});
  assert.deepEqual(corrected.executionTotal,original.executionTotal);
  assert.deepEqual(corrected.executionUnitPrice,{amount:original.price,currency:'USD'});
  assert.equal(input.tradeCashAmount(corrected),null);
  assert.deepEqual(tradeCorrectionChanges(original,{...corrected,at}).map(x=>x.en),['Memo']);
  assert.throws(()=>parse({price:'60'}),/execution_evidence_conflict/);
  assert.throws(()=>parse({price:''}),/invalid_fractional_order/);
  assert.throws(()=>parse({replaces:''}),/invalid_input/);
});

test('settlement keeps the exact execution and uses only the reported debit or credit',()=>{
  for (const type of ['buy','sell']) {
    const original={type,assetId:'asset',currency:'USD',at,quantity:'5.031004',price:'77.8453',
      fractionalOrder:{amountKrw:'521000'},settlementStatus:'unconfirmed'};
    const {fields}=correctionDraft('trade',original,true);
    const net=type==='buy'?'391.74':'391.54';
    const settled=input.tradeInputFromFields(type,{...fields,inputMode:'net',netTotal:net,fee:'0.1',tax:'0'},'USD','asset');
    assert.equal(settled.executionUnitPrice.amount,'77.8453');
    assert.deepEqual(settled.fractionalOrder,{amountKrw:'521000'});
    assert.equal(resolveNativeTrade(settled).calculatedConsideration.amount,'391.6400156812');
    assert.equal(input.tradeCashAmount(settled).gross.amount,'391.64');
    assert.equal(input.tradeCashAmount(settled).cash.amount,net);
    assert.throws(()=>input.tradeInputFromFields(type,{...fields,total:'391.63'},'USD','asset'),/execution_evidence_conflict/);
  }
  const original={type:'buy',assetId:'asset',currency:'USD',at,quantity:'1.005',executionTotal:{amount:'10.054',currency:'USD'},settlementStatus:'unconfirmed'};
  const {fields}=correctionDraft('trade',original,true);
  const corrected=input.tradeInputFromFields('buy',{...fields,total:'10.05'},'USD','asset');
  assert.deepEqual(corrected.executionTotal,original.executionTotal);
  assert.equal(corrected.executionUnitPrice,undefined);
  assert.equal(corrected.fee,undefined);
  assert.equal(corrected.tax,undefined);
});

test('returning to general mode omits fractional-only evidence and restores both mode drafts',()=>{
  const initial={inputMode:'execution',quantity:'4',price:'11',orderPrice:'12'};
  let fields=editLedgerDraft(initial,'buy','tradeKind','fractional','USD');
  fields={...fields,orderAmountKrw:'20000',reportedFxRate:'1400',quantity:'0.75',price:'10'};
  fields=editLedgerDraft(fields,'buy','tradeKind','general','USD');
  const trade=input.tradeInputFromFields('buy',fields,'USD','asset');
  assert.equal(trade.quantity,'4');
  assert.equal(trade.price,'11');
  assert.equal(trade.orderUnitPrice.amount,'12');
  assert.equal(trade.fractionalOrder,undefined);
  fields=editLedgerDraft(fields,'buy','tradeKind','fractional','USD');
  assert.equal(fields.quantity,'0.75');
  assert.equal(fields.orderAmountKrw,'20000');
});
const opening=()=>createNativePortfolioState({accountId:'account',at,cash:{KRW:'0',USD:'0'},positions:[]}).state;
const fill=(type,quantity,total)=>({id:'fill',sequence:1,at:'2026-10-02T00:00:00Z',source:'synthetic',...input.tradeInputFromFields(type,{inputMode:'execution_total',quantity,executionTotal:total,memo:'실제 체결 확인'},'USD','asset')});

test('applying a reviewed photo preserves decimals without inheriting old cash, fees or a correction target',()=>{
  const previous={assetId:'old',at,assetType:'etf',quantity:'7',inputMode:'net',netTotal:'100',fee:'2',tax:'1',memo:'old draft',replaces:'old-entry',historyMode:'yes',notInOpening:'yes',afterEventId:'old-order',reason:'old reason'};
  const photo={quantity:'0.896567',price:'701.263896',executionTotal:'',inputMode:'execution',timePrecision:'date_only',tradeDate:'2026-10-02',currency:'USD'};
  const fields=applyTradePhotoFields(previous,'asset',photo);
  assert.equal(fields.at,at);assert.equal(fields.quantity,'0.896567');assert.equal(fields.historyMode,'yes');
  for(const key of ['netTotal','fee','tax','memo','replaces','notInOpening','afterEventId','reason'])assert.equal(fields[key],undefined);
  assert.equal(previous.quantity,'7');assert.equal(previous.netTotal,'100');
  const event=input.tradeInputFromFields('buy',fields,'USD','asset');
  assert.equal(event.settlementStatus,'unconfirmed');assert.equal(event.price,'701.263896');assert.equal(event.settlement,undefined);assert.equal(event.fee,undefined);
  const total=applyTradePhotoFields(previous,'asset',{...photo,price:'',inputMode:'execution_total',executionTotal:'10'});
  assert.equal(input.tradeInputFromFields('buy',total,'USD','asset').executionTotal.amount,'10');
});

test('photo duplicate evidence is scoped to the account and uses execution currency and Korean trade dates',()=>{
  const buy={type:'buy',at:'2026-11-04T16:00:00Z',assetId:'VOO',quantity:'0.896567',currency:'USD',price:'701.263896'};
  const rows=existingPhotoFillTrades([
    {accountId:'A',event:buy}, {accountId:'B',event:buy},
    {accountId:'A',event:{type:'deposit',at:buy.at,amount:'10'}},
    {accountId:'A',event:{...buy,price:undefined,dateEvidence:{reportedDate:'2026-11-04'},executionTotal:{amount:'628.91',currency:'USD'}}},
    {accountId:'A',event:{...buy,price:undefined,executionTotal:{amount:'1000000',currency:'KRW'},executionUnitPrice:{amount:'1000',currency:'KRW'}}},
  ],'A');
  assert.equal(rows.length,3);assert.equal(rows[0].date,'2026-11-05');assert.equal(rows[0].price,'701.263896');
  assert.equal(rows[1].date,'2026-11-04');assert.equal(rows[1].executionTotal,'628.91');
  assert.equal(rows[2].executionTotal,undefined);assert.equal(rows[2].price,undefined);
});

test('settlement controls return to the explicit execution total without using a retained per-share price',()=>{
  const original={inputMode:'execution_total',quantity:'0.896567',executionTotal:'628.91',price:'10',memo:'retained'};
  let fields=editLedgerDraft(original,'buy','inputMode','net','USD');
  fields=editLedgerDraft(fields,'buy','inputMode','total','USD');
  fields=editLedgerDraft(fields,'buy','settlementMode','none','USD');
  assert.equal(fields.inputMode,'execution_total');assert.equal(fields.executionTotal,'628.91');
  const event=input.tradeInputFromFields('buy',fields,'USD','asset');
  assert.equal(event.executionTotal.amount,'628.91');assert.equal(event.price,undefined);assert.equal(event.settlement,undefined);
  fields=editLedgerDraft(fields,'buy','inputMode','execution','USD');
  fields=editLedgerDraft(fields,'buy','inputMode','net','USD');
  fields=editLedgerDraft(fields,'buy','settlementMode','none','USD');
  assert.equal(fields.inputMode,'execution');assert.equal(fields.price,'10');
});

test('exchange direction swaps amounts in their currencies and discards a fee in the old debit currency',()=>{
  const original={currency:'USD',amount:'12.34',credit:'17000',fee:'0.12'};
  const changed=editLedgerDraft(original,'exchange','currency','KRW','USD');
  assert.equal(changed.amount,'17000');assert.equal(changed.credit,'12.34');assert.equal(changed.fee,'');
  const back=editLedgerDraft(changed,'exchange','currency','USD','USD');
  assert.equal(back.amount,'12.34');assert.equal(back.credit,'17000');
  assert.equal(original.fee,'0.12');
});

test('trade fee currency changes require new costs and new record types do not inherit amounts or corrections',()=>{
  const original={currency:'USD',inputMode:'execution_total',quantity:'0.896567',executionTotal:'628.91',fee:'2',tax:'1',assetId:'asset',at,historyMode:'yes',notInOpening:'yes',replaces:'old'};
  let fields=editLedgerDraft(original,'buy','settlementCurrency','KRW','USD');
  fields=editLedgerDraft(fields,'buy','inputMode','total','USD');
  assert.equal(fields.fee,'');assert.equal(fields.tax,'');assert.equal(fields.quantity,original.quantity);
  fields=editLedgerDraft({...fields,fee:'100'},'buy','settlementMode','none','USD');assert.equal(fields.fee,'');
  const exchange=freshLedgerKindDraft(original,'exchange');
  for(const key of ['fee','quantity','executionTotal','historyMode','notInOpening','replaces','assetId'])assert.equal(exchange[key],undefined);
  assert.equal(exchange.at,at);assert.equal(exchange.currency,'USD');
});
test('total-only fractional execution preserves exact consideration without price or cash fabrication',()=>{
  const event=fill('buy','0.896567','628.91');
  assert.equal(event.price,undefined);assert.equal(event.settlement,undefined);assert.equal(event.settlementStatus,'unconfirmed');
  assert.equal(event.memo,'실제 체결 확인');
  assert.equal(resolveNativeTrade(event).executionUnitPrice,null);
  const durable=applyNativeEvent(opening(),event),projection=projectNativeInvestmentEvent(opening(),event);
  assert.equal(durable.ok,true);assert.equal(projection.ok,true);
  assert.deepEqual(durable.cashLegs,[]);assert.deepEqual(durable.next.cash,{KRW:'0',USD:'0'});
  assert.equal(durable.next.positions[0].quantity,'0.896567');
  assert.equal(nativeCostAmounts(projection.next.positions[0].costLots)[0].amount.toExactString(),'628.91');
});
test('total-only proportional sale uses actual proceeds and retains unknown basis',()=>{
  const buy=projectNativeInvestmentEvent(opening(),fill('buy','2','100')).next;
  const sale=projectNativeInvestmentEvent(buy,{...fill('sell','1','60'),id:'sale',sequence:2});
  assert.equal(sale.ok,true);assert.equal(sale.realized.proceeds.amount,'60');
  assert.equal(nativeCostAmounts(sale.realized.disposedCostLots)[0].amount.toExactString(),'50');
  const unknown=structuredClone(buy);unknown.positions[0].costLots=null;
  assert.equal(projectNativeInvestmentEvent(unknown,{...fill('sell','1','60'),id:'unknown-sale',sequence:2}).realized.disposedCostLots,null);
});
test('execution total rejects mixed currencies, conflicts, nonpositive values and oversells',()=>{
  const event=fill('buy','2','100');
  for(const changed of [{executionTotal:{amount:'100',currency:'KRW'}},{price:'60'},{settlementStatus:undefined},{executionTotal:{amount:'0',currency:'USD'}},{memo:'x'.repeat(301)}]) assert.throws(()=>resolveNativeTrade({...event,...changed}));
  assert.equal(resolveNativeTrade({...event,price:'50'}).calculatedConsideration.amount,'100');
  const buy=applyNativeEvent(opening(),event).next;
  assert.equal(applyNativeEvent(buy,{...fill('sell','2.000001','100'),sequence:2}).reason,'insufficient_quantity');
});
test('changing total changes economic identity while memo changes do not',()=>{
  const event=fill('buy','2','100');
  assert.notEqual(investmentEventKey(event),investmentEventKey({...event,executionTotal:{amount:'200',currency:'USD'}}));
  assert.equal(investmentEventKey(event),investmentEventKey({...event,memo:'changed note'}));
});
test('unsubmitted drafts resume exact inputs only for their subject and scope, and expire',()=>{
  const map=new Map(),storage={getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};
  const key=tradeEntryKey('a'.repeat(64),{accountId:'A',assetId:'VOO',action:'buy'});
  const draft={at:1000,accountId:'A',kind:'buy',fields:{assetId:'VOO',quantity:'0.896567',price:'701.263896',memo:'draft'}};
  assert.equal(saveTradeEntry(storage,key,draft),true);assert.deepEqual(readTradeEntry(storage,key,1001),draft);
  assert.equal(readTradeEntry(storage,tradeEntryKey('b'.repeat(64),{accountId:'A',assetId:'VOO',action:'buy'}),1001),null);
  assert.equal(readTradeEntry(storage,tradeEntryKey('a'.repeat(64),{accountId:'B',assetId:'VOO',action:'buy'}),1001),null);
  assert.equal(readTradeEntry(storage,key,86401001),null);assert.equal(map.size,0);
  saveTradeEntry(storage,key,draft);clearTradeEntry(storage,key);assert.equal(map.size,0);
  assert.equal(saveTradeEntry(null,key,draft),false);
});

test('correction draft retains a separate owner-scoped original through reload',()=>{const map=new Map(),storage={getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};const key=tradeEntryKey('a'.repeat(64),{accountId:'A',action:'buy'});const draft={at:1000,accountId:'A',kind:'sell',fields:{replaces:'old',quantity:'1'},suspended:{kind:'buy',fields:{quantity:'0.896567',price:'701.263896',memo:'new'}}};assert.equal(saveTradeEntry(storage,key,draft),true);assert.deepEqual(readTradeEntry(storage,key,1001),draft);assert.equal(readTradeEntry(storage,tradeEntryKey('b'.repeat(64),{accountId:'A',action:'buy'}),1001),null);draft.suspended.fields.replaces='bad';saveTradeEntry(storage,key,draft);assert.equal(readTradeEntry(storage,key,1001),null);});
