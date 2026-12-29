import assert from 'node:assert/strict';
import { it } from 'node:test';
import { importUiWithPorts } from './helpers/import-ui-with-ports.mjs';
import { observeNativeLedgerClock, nativeLedgerNow, nativeLedgerLocalTime, updateNativeLedgerLocalMinute } from '../src/lib/native-ledger-clock.ts';

const SERVER = '2026-09-27T07:16:48.000Z', serverMs = Date.parse(SERVER);
const accountId = '11111111-1111-4111-8111-111111111111', assetId = '44444444-4444-4444-8444-444444444444';
const account = { id:accountId, name:'Synthetic', active:true,
  state:{sequence:0,positions:[{assetId,quantity:'10',currency:'USD',costLots:null}],cash:{KRW:'0',USD:'1000'}},
  assets:[{id:assetId,name:'Synthetic',currency:'USD',quantity:'10',ticker:'SYN'}] };
const ports = {'next/link':{default:()=>null},'@/components/app-navigation':{AppNavigation:()=>null},
  '@/components/trade-snapshot-status':{TradeSnapshotStatus:()=>null},
  '@/components/onboarding/instrument-search':{InstrumentSearch:()=>null},'@/components/native-trade-fields':{NativeTradeFields:()=>null},
  '@/components/first-visit/money-input':{MoneyInput:()=>null},
  '@/components/i18n/locale-provider':{useI18n:()=>({t:(ko,en)=>en,locale:'en'})},
  '@/components/cairn-v2/reused/onboarding-instrument-search':{OnboardingInstrumentSearch:()=>null},
  '@/components/cairn-v2/reused/native-trade-fields':{NativeTradeFields:()=>null},
  '@/components/cairn-v2/reused/money-input':{MoneyInput:()=>null},
  '@/components/cairn-v2/reused/native-locale':{useI18n:()=>({t:(ko,en)=>en,locale:'en'})}};
const [ui,betaUi,tradeAdapter] = await importUiWithPorts(['src/components/native-ledger-view.tsx','src/components/cairn-v2/reused/native-ledger-view.tsx','src/components/native-trade-input.ts'],ports);
function build(at, nowMs, extra={}) { return ui.buildNativeLedgerMutation({account,kind:'buy',fields:{at,assetId,quantity:'1',inputMode:'execution',price:'100'},lots:[],operationId:accountId,newAssetId:assetId,confirmed:false,nowMs,...extra}); }
for(const [surface,view] of [['original',ui],['beta',betaUi]]) it(surface+' confirms only starting holdings and rejects retired cash actions',()=>{
  const first={...account,state:null};
  const request={account:first,kind:'buy',fields:{at:SERVER,cashUsd:'10',cashKrw:'100'},lots:[],operationId:accountId,newAssetId:assetId,confirmed:true,nowMs:serverMs};
  assert.throws(()=>view.buildNativeLedgerMutation({...request,confirmed:false}),/opening_confirmation_required/);
  const saved=view.buildNativeLedgerMutation(request);
  assert.equal(saved.expectedSequence,null);
  assert.deepEqual(saved.opening,{at:SERVER,cashTracking:'excluded',positions:[{assetId,currency:'USD',quantity:'10',costLots:null}]});
  assert.equal(saved.event,undefined);
  for(const kind of ['deposit','withdraw','exchange','transfer']) {
    assert.throws(()=>view.buildNativeLedgerMutation({...request,account,kind}),/invalid_input/);
  }
});

function globalValue(t,name,value) { const original=Object.getOwnPropertyDescriptor(globalThis,name); Object.defineProperty(globalThis,name,{value,configurable:true,writable:true}); t.after(()=>{if(original) Object.defineProperty(globalThis,name,original);else delete globalThis[name];}); }
function deviceClock(t,offset) {const RealDate=Date; globalValue(t,'Date',class extends RealDate {constructor(...args){super(...(args.length ? args : [serverMs+offset]));} static now(){return serverMs+offset;}});}

it('uses elapsed monotonic time without adding latency or trusting device wall-clock adjustments',t=>{
  deviceClock(t,60_000);
  const observed=observeNativeLedgerClock(SERVER,2000);
  assert.equal(nativeLedgerNow(observed,3250),serverMs+1250);
  assert.equal(nativeLedgerNow(observed,1000),serverMs,'a reset monotonic source must not move the estimate into the future');
  assert.throws(()=>observeNativeLedgerClock(undefined,2000),/unavailable/);
  assert.throws(()=>nativeLedgerNow(null,2000),/unavailable/);
});

it('preserves explicitly entered timestamps and rejects future trades and cost evidence against server time',t=>{
  deviceClock(t,60_000);
  const manual='2026-09-27T07:16:40.123Z';
  assert.equal(build(manual,serverMs).event.at,manual);
  assert.throws(()=>build('2026-09-27T07:16:49.000Z',serverMs),/invalid_time/);
  assert.throws(()=>build(SERVER,serverMs,{kind:'cost_basis',lots:[{amount:'100',currency:'USD',at:'2026-09-27T07:16:49.000Z'}]}),/invalid_time/);
});

function elements(tree) {if(!tree||typeof tree!=='object')return [];if(Array.isArray(tree))return tree.flatMap(elements);return [tree,...elements(tree.props?.children)];}
function hooks() {
  const state=[],refs=[],effects=[];let s=0,r=0;
  return {begin(){s=0;r=0;effects.length=0;},effect(){effects[0]();},persist(){effects[1]();},
    remount(){effects[1]();state.length=0;refs.length=0;},react:{
    useSyncExternalStore:(_subscribe,_read,server)=>server(),
    useId:()=>'ledger-confirmation',
    useEffect:callback=>{effects.push(callback);},
    useState:initial=>{const i=s++;if(!(i in state))state[i]=typeof initial==='function'?initial():initial;return [state[i],next=>{state[i]=typeof next==='function'?next(state[i]):next;}];},
    useRef:initial=>{const i=r++;return refs[i]??=( {current:initial} );},
  }};
}
// Real view event handlers with only browser/network ports substituted. Remote
// authenticated browser QA separately covers the actual provider/session/writer.
async function harness(t,offset,{entry='src/components/native-ledger-view.tsx',compact=true,embedded=false,action='buy',reportingCurrency,mobileEntry,entrySheet,recordLookup=null,trades=[],opening=false,loseResponse=false,pendingOther=false,pendingResult,otherAccount=false,snapshotAt,postFailure={error:'conflict',status:409},onSaved,onBusyChange,ledgerRead,initialSelection={accountId,assetId,action},parkedEntries,scopedAccountId,prefill=true,lookup}={}) {
  deviceClock(t,offset);let monotonic=1000,serverNow=SERVER;const sent=[];
  const loadedAccount=opening?{...account,state:null}:snapshotAt?{...account,state:{...account.state,at:snapshotAt}}:account;
  t.mock.method(performance,'now',()=>monotonic);
  const values=new Map();globalValue(t,'localStorage',{getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)});
  if (pendingResult) {
    const sessionKey='a'.repeat(64);
    values.set('cairn:pending-trade:v1:'+sessionKey,JSON.stringify({sessionKey,savedAt:Date.now(),mutation:{
      accountId,operationId:'77777777-7777-4777-8777-777777777777',expectedSequence:0,event:{type:'buy',assetId,at:'2026-09-26T07:00:00Z',currency:'USD',quantity:'2',price:'100'},
    }}));
  }
  if(pendingOther){
    const otherId='33333333-3333-4333-8333-333333333333',sid='a'.repeat(64);
    const draft={at:Date.now(),accountId,kind:'buy',fields:{currency:'USD',assetId,quantity:'2',price:'1',inputMode:'execution',historyMode:'yes',replaces:'old',at:'2026-09-26T07:00:00Z'},suspended:{kind:'buy',fields:{currency:'USD',assetId:'new',name:'New A instrument',ticker:'NEWA',quantity:'0.896567',price:'100',inputMode:'execution',at:'2026-09-26T07:00:00Z'}}};
    const drafts=new Map([['cairn:trade-entry:v1:'+sid+':'+accountId+':'+assetId+':buy',JSON.stringify(draft)]]);
    globalValue(t,'sessionStorage',{getItem:k=>drafts.get(k)??null,setItem:(k,v)=>drafts.set(k,v),removeItem:k=>drafts.delete(k)});
    values.set('cairn:pending-trade:v1:'+sid,JSON.stringify({sessionKey:sid,mutation:{accountId:otherId,operationId:'77777777-7777-4777-8777-777777777777',expectedSequence:0,event:{type:'deposit',currency:'USD',amount:'1',at:'2026-09-26T07:00:00Z'}},savedAt:Date.now()}));
  }
  globalValue(t,'navigator',{locks:{request:async(_name,callback)=>callback()}});
  t.mock.method(globalThis,'fetch',async(_url,options)=>{
    if(options.method==='POST' && lookup && JSON.parse(options.body).operationId) {
      const body=JSON.parse(options.body);sent.push(body);return Response.json(lookup(body));
    }
    if (options.method==='POST' && pendingResult) {
      sent.push(JSON.parse(options.body));return Response.json(typeof pendingResult==="object"?pendingResult:{status:pendingResult});
    }
    if(options.method==='POST'&&JSON.parse(options.body).action==='readRecord'){
      assert.equal(_url,'/api/portfolio/ledger');
      const body=JSON.parse(options.body);
      assert.equal(body.sessionKey,'a'.repeat(64));
      if (recordLookup) return recordLookup(body);
      const id=body.recordId;
      return Response.json({...trades.find(row=>row.id===id),sessionKey:'a'.repeat(64)});
    }
    if(options.method==='POST') {const request=JSON.parse(options.body);sent.push(request);if(pendingOther||!postFailure)return Response.json({status:request.mutation?'created':'committed'});if(loseResponse){if(request.mutation)throw new Error('lost_response');return Response.json({status:'committed'});}return Response.json({error:postFailure.error,issue:postFailure.issue},{status:postFailure.status});}
    const body={serverNow,sessionKey:'a'.repeat(64),accounts:pendingOther||otherAccount?[loadedAccount,{...account,id:"33333333-3333-4333-8333-333333333333",assets:[],state:{...account.state,positions:[]}}]:[loadedAccount],canWrite:true,ordering:[],trades};
    return ledgerRead ? ledgerRead(body,options) : Response.json(body);
  });
  const h=hooks();const [view]=await importUiWithPorts([entry],{...ports,react:h.react});
  const render=()=>{h.begin();return elements(view.NativeLedgerView({compact,embedded,mobileEntry,entrySheet,reportingCurrency,initialSelection,parkedEntries,scopedAccountId,onSaved,onBusyChange}));};
  render();h.effect();await new Promise(resolve=>setImmediate(resolve));
  const findTime=()=>render().find(e=>e.props?.name==='at');
  const trade=render().find(e=>typeof e.props?.edit==='function');if(prefill && !pendingOther && !opening){trade.props.edit('quantity','1');trade.props.edit('price','100');}
  return {render,findTime,sent,advance(){monotonic+=5000;serverNow='2026-09-27T07:16:53.000Z';},
    persist(){render();h.persist();},
    remount:async next=>{render();h.remount();if(next){initialSelection=next;scopedAccountId=next.accountId;}render();h.effect();await new Promise(resolve=>setImmediate(resolve));},
    submit:async(controls=[])=>{render().find(e=>e.type==='form').props.onSubmit({preventDefault(){},currentTarget:{elements:controls}});await new Promise(resolve=>setImmediate(resolve));}};
}

function settledHoldings(body) {
  const copy=structuredClone(body);
  const row=copy.accounts[0];
  row.state.sequence=1;
  row.state.positions[0].quantity=row.assets[0].quantity='12';
  return Response.json(copy);
}
const receipt={status:'committed',operationId:'77777777-7777-4777-8777-777777777777',accountId,sequence:1,revision:0};
for (const alreadyCurrent of [false,true]) it('reconciles a pending two-share purchase with its own receipt, already current='+alreadyCurrent,async t=>{
  let reads=0;
  const h=await harness(t,0,{pendingResult:receipt,prefill:false,ledgerRead:body=>{
    if(++reads===1 && !alreadyCurrent)return Response.json(body);
    return settledHoldings(body);
  }});
  const input=h.render().find(e=>typeof e.props?.edit==='function').props;
  assert.equal(input.quantity,'12');
  assert.ok(!input.fields.quantity);
  assert.equal(reads,alreadyCurrent?1:2);
  assert.deepEqual(h.sent,[{sessionKey:'a'.repeat(64),operationId:receipt.operationId}]);
});

it('keeps the form unavailable after a confirmed operation until a fresh read succeeds',async t=>{
  let reads=0;
  const h=await harness(t,0,{pendingResult:receipt,prefill:false,ledgerRead:body=>{
    if(++reads===2)return Response.json({error:'unavailable'},{status:503});
    return reads<4?Response.json(body):settledHoldings(body);
  }});
  for(const count of [2,3]){
    assert.equal(reads,count);
    assert.ok(!h.render().some(e=>e.type==='form'));
    assert.ok(h.render().some(e=>e.type==='p'&&/Saved, but/.test(e.props.children)));
    h.render().find(e=>e.props?.children==='Review latest holdings').props.onClick();
    await new Promise(resolve=>setImmediate(resolve));
  }
  assert.equal(h.render().find(e=>typeof e.props?.edit==='function').props.quantity,'12');
  assert.deepEqual(h.sent,[{sessionKey:'a'.repeat(64),operationId:receipt.operationId}]);
});

it('does not use another account receipt to confirm or retry a pending purchase',async t=>{
  const h=await harness(t,0,{pendingResult:{...receipt,accountId:'33333333-3333-4333-8333-333333333333'},prefill:false,otherAccount:true});
  assert.ok(!h.render().some(e=>e.type==='form'));
  assert.ok(localStorage.getItem('cairn:pending-trade:v1:'+'a'.repeat(64)));
  assert.equal(h.sent.length,1);
  assert.equal(h.sent[0].mutation,undefined);
});

function draftStorage(t) {
  const drafts=new Map();
  globalValue(t,'sessionStorage',{getItem:k=>drafts.get(k)??null,setItem:(k,v)=>drafts.set(k,v),removeItem:k=>drafts.delete(k)});
  return drafts;
}
const session='a'.repeat(64), pendingKey='cairn:pending-trade:v1:'+session;
const draftKey=(id,holding='new')=>'cairn:trade-entry:v1:'+session+':'+id+':'+holding+':buy';

for (const mode of ['committed','cancelled','retire']) it('preserves the current account draft when an expired operation resolves via '+mode,async t=>{
  const drafts=draftStorage(t);
  const h=await harness(t,0,{scopedAccountId:accountId,lookup:request=>{
    if (mode==='retire') return {status:request.action==='cancel'?'cancelled':'unconfirmed',operationId:request.operationId};
    return {status:mode,operationId:request.operationId};
  }});
  const input=()=>h.render().find(e=>typeof e.props?.edit==='function').props;
  input().edit('quantity','3');
  localStorage.setItem(pendingKey,JSON.stringify({sessionKey:session,expired:true,operationId:receipt.operationId,savedAt:Date.now()-90000000}));
  await h.remount();
  if(mode==='retire'){
    h.render().find(e=>e.props?.children==='Close an unsaved request').props.onClick();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(h.sent.at(-1).action,'cancel');
  }
  h.persist();
  assert.equal(input().fields.quantity,'3');
  assert.equal(JSON.parse(drafts.get(draftKey(accountId,assetId))).fields.quantity,'3');
  assert.equal(localStorage.getItem(pendingKey),null);
  assert.ok(h.sent.every(row=>!row.mutation));
});

it('detaches a dispatched draft before a lost response and keeps another account draft through recovery',async t=>{
  const drafts=draftStorage(t);
  const other='33333333-3333-4333-8333-333333333333';
  const h=await harness(t,0,{scopedAccountId:accountId,otherAccount:true,loseResponse:true});
  const input=()=>h.render().find(e=>typeof e.props?.edit==='function').props;
  drafts.set(draftKey(other),JSON.stringify({at:Date.now(),accountId:other,kind:'buy',
    fields:{assetId:'new',ticker:'DIFFERENT',currency:'USD',quantity:'3',price:'1',inputMode:'execution'}}));
  h.persist();
  assert.ok(drafts.has(draftKey(accountId,assetId)));
  await h.submit();
  const operationId=h.sent[0].mutation.operationId;
  assert.equal(JSON.parse(localStorage.getItem(pendingKey)).mutation.operationId,operationId);
  assert.ok(!drafts.has(draftKey(accountId,assetId)));
  await h.remount({accountId:other,action:'buy'});
  assert.equal(input().fields.quantity,'3');
  assert.equal(input().fields.ticker,'DIFFERENT');
  assert.deepEqual(h.sent[1],{sessionKey:session,operationId});
  assert.equal(localStorage.getItem(pendingKey),null);
  await h.remount({accountId,assetId,action:'buy'});
  assert.ok(!input().fields.quantity);
  assert.equal(JSON.parse(drafts.get(draftKey(other))).fields.quantity,'3');
  assert.equal(h.sent.length,2);
});

it('persists the editable draft again after a definitive conflict',async t=>{
  const drafts=draftStorage(t);
  const h=await harness(t,0,{scopedAccountId:accountId});
  h.persist();await h.submit();h.persist();
  assert.equal(localStorage.getItem(pendingKey),null);
  assert.equal(JSON.parse(drafts.get(draftKey(accountId,assetId))).fields.quantity,'1');
  await h.remount();
  assert.equal(h.render().find(e=>typeof e.props?.edit==='function').props.fields.price,'100');
  assert.equal(h.sent.length,1);
});

it('keeps the two trade sides distinct when returning from the mobile method picker', async t=>{
  draftStorage(t);
  const parkedEntries={current:[]};
  const h=await harness(t,0,{entry:'src/components/cairn-v2/reused/native-ledger-view.tsx',initialSelection:{accountId,action:'buy'},
    scopedAccountId:accountId,parkedEntries,prefill:false});
  const input=()=>h.render().find(e=>typeof e.props?.edit==='function').props;
  const side=name=>h.render().find(e=>e.props?.children===name && 'aria-pressed' in e.props).props;
  input().edit('assetId',assetId);
  input().edit('quantity','3');
  side('Sell').onClick();
  assert.ok(!input().fields.quantity);
  input().edit('quantity','2');
  h.persist();
  await h.remount();
  assert.equal(side('Sell')['aria-pressed'],true);
  assert.equal(input().fields.quantity,'2');
  side('Buy').onClick();
  assert.equal(input().fields.quantity,'3');
  h.persist();
  await h.remount();
  side('Sell').onClick();
  assert.equal(input().fields.quantity,'2');
  assert.equal(h.sent.length,0);
});

it('mobile side changes seed only a new draft with the selected mode and preserve parked modes',async t=>{
  const h=await harness(t,0,{entry:'src/components/cairn-v2/reused/native-ledger-view.tsx',
    mobileEntry:true, entrySheet:{current:{acceptsSubmission:()=>true}}, parkedEntries:{current:[]},prefill:false});
  const input=()=>h.render().find(e=>typeof e.props?.edit==='function').props;
  const select=name=>h.render().find(e=>e.props?.children===name && 'aria-pressed' in e.props).props.onClick();
  select('Fractional');
  input().edit('orderAmountKrw','10000');
  select('Sell');
  assert.equal(input().fields.tradeKind,'fractional');
  assert.ok(!input().fields.orderAmountKrw);
  select('General');
  input().edit('quantity','3');
  select('Buy');
  assert.equal(input().fields.tradeKind,'fractional');
  assert.equal(input().fields.orderAmountKrw,'10000');
  select('Sell');
  assert.equal(input().fields.tradeKind,'general');
  assert.equal(input().fields.quantity,'3');
  assert.equal(h.sent.length,0);
});

it('mobile trade entry and review use grams only for the bound KRX gold instrument',async t=>{
  const h=await harness(t,0,{entry:'src/components/cairn-v2/reused/native-ledger-view.tsx',
    mobileEntry:true,entrySheet:{current:{acceptsSubmission:()=>true}},ledgerRead:body=>{
      const data=structuredClone(body);
      Object.assign(data.accounts[0].assets[0],{name:'금현물',ticker:null,assetType:'commodity',market:'korea',currency:'KRW'});
      data.accounts[0].state.positions[0].currency='KRW';
      return Response.json(data);
    }});
  assert.equal(h.render().find(e=>typeof e.props?.edit==='function').props.mobileLayout.quantityUnit,'g');
  await h.submit();
  const summary=h.render().find(e=>e.type==='section' && e.props['aria-live']==='polite' && text(e).includes('Review trade'));
  assert.match(text(summary),/Executed quantity1 g/);
  assert.equal(h.sent.length,0);
});

it('never restores another session, account, currency or removed holding when switching sides',async t=>{
  draftStorage(t);
  const sale={sessionKey:'a'.repeat(64),unit:'USD',at:Date.now(),accountId,kind:'sell',switchedSide:true,
    fields:{assetId,quantity:'9',currency:'USD'}};
  const parkedEntries={current:[
    {...sale,sessionKey:'b'.repeat(64)}, {...sale,accountId:'different'},
    {...sale,unit:'KRW'}, {...sale,fields:{...sale.fields,assetId:'removed'}},
    {...sale,at:Date.now()-86_500_000}, {...sale,switchedSide:false},
  ]};
  const h=await harness(t,0,{entry:'src/components/cairn-v2/reused/native-ledger-view.tsx',initialSelection:{accountId,action:'buy'},
    scopedAccountId:accountId,parkedEntries,prefill:false});
  const input=()=>h.render().find(e=>typeof e.props?.edit==='function').props;
  input().edit('assetId',assetId);
  h.render().find(e=>e.props?.children==='Sell' && 'aria-pressed' in e.props).props.onClick();
  assert.ok(!input().fields.quantity);
  assert.equal(parkedEntries.current.some(entry=>entry.sessionKey!==sale.sessionKey),false);
  assert.equal(h.sent.length,0);
});

it('restores a parked holding after leaving manual entry and clears the dialog drafts after saving',async t=>{
  const drafts=new Map();
  globalValue(t,'sessionStorage',{getItem:k=>drafts.get(k)??null,setItem:(k,v)=>drafts.set(k,v),removeItem:k=>drafts.delete(k)});
  const parkedEntries={current:[]};
  const h=await harness(t,0,{entry:'src/components/cairn-v2/reused/native-ledger-view.tsx',initialSelection:{accountId,action:'buy'},
    scopedAccountId:accountId,parkedEntries,prefill:false,postFailure:null});
  const input=()=>h.render().find(e=>typeof e.props?.edit==='function').props;
  input().edit('assetId',assetId);
  input().edit('quantity','3');
  input().edit('price','25.555');
  input().edit('assetId','new');
  assert.ok(!input().fields.quantity);
  await h.remount();
  assert.equal(input().fields.assetId,'new');
  input().edit('assetId',assetId);
  assert.equal(input().fields.quantity,'3');
  assert.equal(input().fields.price,'25.555');
  h.persist();
  await h.submit();
  assert.equal(h.sent[0].mutation.event.quantity,'3');
  assert.equal(parkedEntries.current.length,0);
  assert.equal(drafts.size,0);
});

it('hands a committed trade to the refreshing parent without a redundant ledger read', async t => {
  let reads=0,saved=0;
  const h=await harness(t,0,{postFailure:null,onSaved:()=>saved++,ledgerRead:body=>{
    reads++;
    return Response.json(body);
  }});
  await h.submit();
  assert.equal(saved,1);
  assert.equal(reads,1);
  assert.equal(h.sent.length,1);
});

it('releases a confirmed save before its refresh, retries only the read and ignores duplicate clicks',async t=>{
  let reads=0,finish;
  const busy=[];
  const h=await harness(t,0,{postFailure:null,onBusyChange:value=>busy.push(value),ledgerRead:(body,options)=>{
    assert.ok(options.signal instanceof AbortSignal);
    if(++reads===2)return new Promise(resolve=>{finish=resolve;});
    return Response.json(body);
  }});
  await h.submit();
  assert.deepEqual(busy,[true,false]);
  assert.equal(reads,2);
  assert.ok(!h.render().some(e=>e.type==='form'));
  finish(Response.json({error:'unavailable'},{status:503}));
  await new Promise(resolve=>setImmediate(resolve));
  assert.ok(h.render().some(e=>e.type==='p'&&/Saved, but/.test(e.props.children)));
  const retry=h.render().find(e=>e.props?.children==='Review latest holdings');
  retry.props.onClick();
  retry.props.onClick();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(reads,3);
  assert.equal(h.sent.length,1);
  assert.ok(h.render().some(e=>e.type==='form'));
  assert.ok(!h.render().find(e=>typeof e.props?.edit==='function').props.fields.quantity);
});

it('switches buy drafts by holding, account and new instrument without sharing prices or order confirmations',async t=>{
  const other='33333333-3333-4333-8333-333333333333';
  const another='22222222-2222-4222-8222-222222222222';
  const h=await harness(t,0,{compact:false,otherAccount:true,ledgerRead:body=>{
    const copy=structuredClone(body);
    copy.accounts[0].assets.push({...account.assets[0],id:another,ticker:'KR',currency:'KRW'});
    return Response.json(copy);
  }});
  const input=()=>h.render().find(e=>typeof e.props?.edit==='function').props;
  const changeAsset=id=>input().edit('assetId',id);
  const changeAccount=id=>h.render().find(e=>e.type==='select'&&[accountId,other].includes(e.props.value)).props.onChange({target:{value:id}});
  input().edit('quantity','0.12345678');
  input().edit('notInOpening','yes');
  changeAsset(another);
  assert.ok(!input().fields.quantity && !input().fields.price);
  input().edit('quantity','5');
  changeAsset(assetId);
  assert.equal(input().fields.quantity,'0.12345678');
  assert.equal(input().fields.price,'100');
  assert.ok(!input().fields.notInOpening);
  changeAccount(other);
  assert.ok(!input().fields.quantity);
  changeAccount(accountId);
  assert.equal(input().fields.quantity,'0.12345678');
  changeAsset(another);
  assert.equal(input().fields.quantity,'5');
  changeAsset('new');
  const choose=ticker=>h.render().find(e=>e.props?.privateQuery&&e.props.onSelect).props.onSelect({ticker,name:ticker,currency:'USD',assetType:'stock'});
  choose('NEW1');
  input().edit('price','999.0001');
  choose('NEW2');
  assert.ok(!input().fields.price);
  choose('NEW1');
  assert.equal(input().fields.price,'999.0001');
  input().edit('ticker','NEW2');
  assert.ok(!input().fields.price);
  input().edit('ticker','NEW1');
  assert.equal(input().fields.price,'999.0001');
  input().edit('assetType','etf');
  assert.ok(!input().fields.price);
  assert.equal(h.sent.length,0);
});

it('keeps the home sale context but no private execution amounts in the sign-in link after a 401', async t => {
  const h = await harness(t, 0, {
    embedded:true, compact:false, action:'sell', reportingCurrency:'USD', postFailure:{error:'sign_in_required', status:401},
  });
  h.render().find(e=>typeof e.props?.edit==='function').props.edit('quantity','0.12345678');
  await h.submit();
  assert.equal(h.sent[0].mutation.event.quantity, '0.12345678');
  const link = h.render().find(e => e.props?.href?.startsWith('/auth/sign-in?'));
  assert.ok(link, 'a rejected save needs a sign-in link');
  const url = new URL(link.props.href, 'https://example.org');
  assert.deepEqual([...url.searchParams], [['returnTo', '/portfolio/ledger?accountId='+accountId+'&assetId='+assetId+'&action=sell&currency=USD']]);
});

for(const entry of ['src/components/native-ledger-view.tsx','src/components/cairn-v2/reused/native-ledger-view.tsx']) it(entry+' exposes the starting holdings and timestamp without requiring cash evidence',async t=>{
  const h=await harness(t,0,{entry,opening:true});
  const tree=h.render();
  assert.doesNotMatch(text(tree),/cash|deposit|withdrawal|balance/i);
  assert.ok(text(tree).includes('10 shares'));
  const at='2026-09-26T05:00:00.000Z';
  h.findTime().props.onChange(nativeLedgerLocalTime(Date.parse(at)));
  await h.submit();
  assert.equal(h.sent.length,0);
  h.render().find(el=>el.props?.type==='checkbox').props.onChange({target:{checked:true}});
  await h.submit();
  assert.deepEqual(h.sent[0].mutation.opening,{at,cashTracking:'excluded',positions:[{assetId,currency:'USD',quantity:'10',costLots:null}]});
});

for (const pendingResult of ['committed','cancelled']) it('compact reload after '+pendingResult+' recovery starts a date-only draft',async t=>{
  const h=await harness(t,0,{entry:'src/components/cairn-v2/reused/native-ledger-view.tsx',pendingResult,entrySheet:{current:{acceptsSubmission:()=>true}}});
  assert.equal(h.sent.length,1);assert.equal(h.sent[0].mutation,undefined);
  assert.equal(h.render().find(row=>row.props?.name==='tradeDate').props.value,'2026-09-27');
  assert.equal(h.findTime(),undefined);
});

it('missing opening confirmation focuses the checkbox and only clears its own warning when checked',async t=>{
  const h=await harness(t,0,{entry:'src/components/cairn-v2/reused/native-ledger-view.tsx',opening:true});
  const checkbox=()=>h.render().find(el=>el.props?.name==='openingConfirmation');
  assert.equal(checkbox().props.required,true);
  const frames=[],calls=[];
  globalValue(t,'requestAnimationFrame',callback=>frames.push(callback));
  const checked={type:'checkbox',name:checkbox().props.name,validity:{valueMissing:true},isConnected:true,
    closest:tag=>tag==='label'?{scrollIntoView:({block})=>calls.push(block)}:null,
    focus(){document.activeElement=this;calls.push('focus');}};
  globalValue(t,'document',{activeElement:null});
  await h.submit([checked]);
  for(const frame of frames)frame();
  assert.deepEqual(calls,['focus','center']);
  assert.equal(h.sent.length,0);
  const warnings=()=>h.render().filter(row=>row.props?.role==='alert');
  assert.equal(warnings().length,1);
  assert.equal(warnings()[0].props.id,checkbox().props['aria-describedby']);
  assert.equal(checkbox().props['aria-invalid'],true);
  checkbox().props.onChange({target:{checked:true}});
  assert.equal(checkbox().props['aria-invalid'],undefined);
  assert.equal(warnings().length,0);
  h.findTime().props.onChange('2026-09-30T12:00');
  await h.submit();
  assert.match(text(warnings()),/date and time/);
  checkbox().props.onChange({target:{checked:false}});
  await h.submit([checked]);
  assert.equal(warnings().length,2);
  checkbox().props.onChange({target:{checked:true}});
  assert.equal(warnings().length,1);
  assert.match(text(warnings()),/date and time/);
  assert.equal(h.sent.length,0);
});

it('manual entry precedes the photo switch and distinguishes a past sale from current holdings',async t=>{
  const h=await harness(t,0,{entry:'src/components/cairn-v2/reused/native-ledger-view.tsx',entrySheet:{current:{acceptsSubmission:()=>true}}});
  const fields=()=>h.render().find(row=>typeof row.props?.edit==='function').props;
  h.render().find(row=>row.type==='button' && text(row)==='Sell').props.onClick();
  const tree=h.render();
  const disclosure=tree.find(row=>row.props?.summary==='Change entry method');
  assert.ok(disclosure && elements(disclosure).some(row=>row.props?.onApply));
  assert.ok(tree.findIndex(row=>row.props?.edit)<tree.indexOf(disclosure));
  assert.equal(fields().historical,false);
  fields().edit('tradeDate','2026-09-22');
  assert.equal(fields().historical,true);
  assert.equal(fields().quantity,'10');
  assert.equal(h.sent.length,0);
});

it('manual buy waits for an unresolved photo import including expired payloads, without issuing a new trade',async t=>{
  const h=await harness(t,0,{entry:"src/components/cairn-v2/reused/native-ledger-view.tsx"});
  const key="cairn:trade-photo:v1:"+"a".repeat(64)+":pending";
  const operationId="55555555-5555-4555-8555-555555555555";
  const command={operationId,accountId,assetId,side:"buy",price:"100",quantity:"1",date:"2026-09-26",currency:"USD",verified:true,expectedSequence:0,afterEventId:""};
  for(const at of [Date.now(),Date.now()-86400000]){
    localStorage.setItem(key,JSON.stringify({at,commands:[command]}));
    await h.submit();
    assert.equal(h.sent.length,0);
    assert.match(text(h.render()),/Check import/);
    assert.ok(h.render().some(el=>el.props?.href?.startsWith("/portfolio/trades/import?")));
  }
  assert.deepEqual(JSON.parse(localStorage.getItem(key)),{operationIds:[operationId]});
  localStorage.removeItem(key);
  await h.submit();
  assert.equal(h.sent.length,1);
});

it('trade review starts at its heading when the keyboard hands scrolling back to the form',async t=>{
  const entrySheet={current:{acceptsSubmission:()=>true}};
  const h=await harness(t,0,{entry:'src/components/cairn-v2/reused/native-ledger-view.tsx',entrySheet});
  const frames=[];
  globalValue(t,'requestAnimationFrame',fn=>frames.push(fn));
  const scroller=scrollTop=>({scrollTop,scrollTo({top}){this.scrollTop=top;}});
  const body=scroller(173);
  let focused=false;
  const heading={focus(){focused=true;}};
  const form={
    closest:()=>dialog,
    querySelector:selector=>selector==='[data-trade-scroll]' ? body : heading,
  };
  const dialog={...scroller(410),matches:selector=>selector==='dialog',querySelector:form.querySelector};
  h.render().find(element=>element.type==='form').props.ref.current=form;
  await h.submit();
  for(const frame of frames)frame();
  assert.equal(h.sent.length,0);
  assert.equal(focused,true);
  assert.equal(dialog.scrollTop,0);
  assert.equal(body.scrollTop,0);
});

it('abandoning confirmation during another tab’s lock never sends the previously reviewed order', async t => {
  const entrySheet={current:{acceptsSubmission:()=>true}};
  const h=await harness(t,0,{entry:'src/components/cairn-v2/reused/native-ledger-view.tsx',entrySheet});
  await h.submit();
  const back=h.render().find(e=>typeof e.props?.backStep==='function').props.backStep;
  let grant;
  const locks=navigator.locks;
  const request=locks.request;
  locks.request=async (_name,callback)=>{grant=callback;};
  await h.submit();
  back();
  await grant();
  assert.equal(h.sent.length,0);
  locks.request=request;
  h.render().find(e=>typeof e.props?.edit==='function').props.edit('quantity','2');
  await h.submit();
  assert.equal(h.sent.length,0);
  await h.submit();
  assert.equal(h.sent.length,1);
  assert.equal(h.sent[0].mutation.event.quantity,'2');
});

it('mobile trade entry reviews the exact amount before invoking the existing writer, and never sends while closing',async t=>{
  let open=true;
  const entrySheet={current:{acceptsSubmission:()=>open}};
  const h=await harness(t,0,{entry:'src/components/cairn-v2/reused/native-ledger-view.tsx',entrySheet});
  const trade=()=>h.render().find(e=>typeof e.props?.edit==='function');
  assert.equal(trade().props.fields.timePrecision,'date_only');
  assert.equal(trade().props.fields.tradeDate,'2026-09-27');
  assert.ok(!h.render().some(e=>e.type==='p' && /7 pm KST/.test(e.props.children)), '07:00 KST already started this service day');
  await h.submit();
  assert.equal(h.sent.length,0);
  assert.ok(h.render().some(e=>e.props?.['data-entry-review']!==undefined));
  open=false;
  await h.submit();
  assert.equal(h.sent.length,0);
  open=true;
  await h.submit();
  assert.equal(h.sent.length,1);
  assert.equal(h.sent[0].mutation.event.quantity,'1');
  assert.equal(h.sent[0].mutation.event.price,'100');
  assert.equal(h.sent[0].mutation.event.dateEvidence.reportedDate,'2026-09-27');
});

it('embedded ledger links use date-only evidence by default for same-day transactions', async t => {
  const h = await harness(t, 0, {entry:'src/components/cairn-v2/reused/native-ledger-view.tsx', compact:false, embedded:true});
  assert.equal(h.findTime(),undefined);
  await h.submit();
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].mutation.event.dateEvidence.reportedDate,'2026-09-27');
});

for(const offset of [60_000,-60_000]) it(`uses server-backed defaults and validation when the device is ${offset>0?'ahead':'behind'} by one minute`,async t=>{
  const h=await harness(t,offset);
  assert.equal(h.render().find(e=>typeof e.props?.edit==='function').props.fields.tradeDate,'2026-09-27');
  await h.submit();
  assert.equal(h.sent.length,1,'the client must dispatch despite its wall-clock difference');
  assert.equal(h.sent[0].mutation.event.dateEvidence.reportedDate,'2026-09-27');
});

it('retains a manually entered time through server resync and conflict retry',async t=>{
  const h=await harness(t,-60_000),manual='2026-09-27T07:16:40.123Z';
  h.render().find(e=>typeof e.props?.edit==='function').props.edit('timePrecision','exact');
  const local=nativeLedgerLocalTime(Date.parse(manual));
  h.findTime().props.onChange(local);
  await h.submit();h.advance();
  const retry=h.render().find(e=>e.type==='button'&&e.props.children==='Review latest holdings');
  assert.ok(retry, 'a settled conflict response must expose a retry control');
  retry.props.onClick();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.findTime().props.value,local);
  await h.submit();
  assert.deepEqual(h.sent.map(row=>row.mutation.event.at),[manual,manual]);
});

it('minute/date edits preserve retained event seconds and milliseconds',()=>{
  assert.equal(updateNativeLedgerLocalMinute('2026-09-28T11:19:18.123','2026-09-29T12:20'),'2026-09-29T12:20:18.123');
  assert.equal(updateNativeLedgerLocalMinute('2026-09-28T11:19','2026-09-29T12:20'),'2026-09-29T12:20:00');
  assert.equal(updateNativeLedgerLocalMinute('2026-09-28T11:19:18.123',''),'2026-09-28T11:19:18.123');
});

it('mobile trade review reopens the original fields when the ledger requires explicit same-day order', async t => {
  const entrySheet = { current: { acceptsSubmission: () => true } };
  const h = await harness(t, 0, { entry: 'src/components/cairn-v2/reused/native-ledger-view.tsx', entrySheet,
    postFailure: { error: 'historical_order_required', status: 400,issue:{preceding:[{id:accountId,label:'Previous transaction'}]} } });
  h.render().find(element => typeof element.props?.edit === 'function').props.edit('tradeDate','2026-09-26');
  const review = () => h.render().some(element => element.props?.['data-entry-review'] !== undefined);
  await h.submit();
  assert.equal(review(), true);
  assert.equal(h.sent.length, 0);
  await h.submit();
  assert.equal(h.sent.length, 1);
  const fields = h.render().find(element => typeof element.props?.edit === 'function').props.fields;
  assert.equal(fields.historyMode, undefined);
  assert.equal(fields.quantity, '1');
  assert.equal(review(), false, 'show the required order with the retained draft');
  h.render().find(element => typeof element.props?.edit === 'function').props.edit('afterEventId',accountId);
  await h.submit();
  assert.equal(h.sent.length, 1, 'review the selected predecessor before sending');
  await h.submit();
  assert.equal(h.sent[1].mutation.history.afterEventId,accountId);
});

function text(node) {if(node==null||typeof node==='boolean')return '';if(typeof node!=='object')return String(node);return Array.isArray(node)?node.map(text).join(''):text(node.props?.children);}
for(const entry of ['src/components/native-ledger-view.tsx','src/components/cairn-v2/reused/native-ledger-view.tsx']) it(entry+' empty trade fields focus the first missing input without sending a record',async t=>{
  const h=await harness(t,0,{entry}),calls=[];
  const trade=()=>h.render().find(e=>typeof e.props?.edit==='function');
  trade().props.edit('quantity','');trade().props.edit('price','');
  await h.submit(['quantity','price'].map(name=>({name,validity:{valueMissing:true},closest:()=>null,focus:()=>calls.push('focus:'+name),reportValidity:()=>calls.push('report:'+name)})));
  assert.deepEqual(calls,['focus:quantity']);
  assert.deepEqual(trade().props.requiredErrors,['quantity','price']);
  assert.equal(trade().props.fields.quantity,'');assert.equal(h.sent.length,0);
  trade().props.edit('quantity','1');
  assert.deepEqual(trade().props.requiredErrors,['price']);
});
for(const entry of ['src/components/native-ledger-view.tsx','src/components/cairn-v2/reused/native-ledger-view.tsx']) it(entry+' offers only investment events and isolates a trade fee from standalone expenses',async t=>{
  const h=await harness(t,0,{entry,compact:false});
  const input=()=>h.render().find(e=>typeof e.props?.edit==='function');
  input().props.edit('quantity','0.896567');input().props.edit('price','701.263896');input().props.edit('fee','0.17');
  const selectKind=kind=>h.render().find(e=>e.props?.['aria-label']==='Record type').props.onChange({target:{value:kind}});
  const kinds=h.render().find(e=>e.props?.['aria-label']==='Record type');
  assert.deepEqual(elements(kinds).filter(e=>e.type==='option').map(e=>e.props.value),['buy','sell','dividend','fee','split','cost_basis']);
  assert.doesNotMatch(text(h.render()),/Account cash|Complete settlement/);
  selectKind('fee');
  const amount=name=>h.render().find(e=>e.props?.['aria-label']===name);
  assert.equal(amount('Amount USD').props.value,'');
  amount('Amount USD').props.onValueChange('12.34');
  selectKind('buy');assert.equal(input().props.fields.quantity,'0.896567');assert.equal(input().props.fields.fee,'0.17');
  selectKind('fee');assert.equal(amount('Amount USD').props.value,'12.34');
  assert.equal(h.sent.length,0);
});
for(const entry of ['src/components/native-ledger-view.tsx','src/components/cairn-v2/reused/native-ledger-view.tsx']) {
  it(`${entry} keeps the payment date independent of a date-only trade and the recording clock`,async t=>{
    const h=await harness(t,0,{entry,compact:false});
    const trade=h.render().find(e=>typeof e.props?.edit==='function');
    trade.props.edit('timePrecision','date_only');trade.props.edit('tradeDate','2026-09-20');
    const summary=()=>h.render().find(e=>e.type==='summary'&&text(e).startsWith('Date & corrections'));
    const selectKind=kind=>h.render().find(e=>e.props?.['aria-label']==='Record type').props.onChange({target:{value:kind}});
    for(const kind of ['buy','sell']) {selectKind(kind);assert.match(text(summary()),/2026-09-20.*Korea time/);}
    selectKind('dividend');
    assert.equal(summary(),undefined);
    const paid=h.render().find(e=>e.props?.name==='paidOn');
    assert.equal(paid.props.value,'2026-09-27');
    paid.props.onChange({target:{value:'2026-08-31'}});
    h.render().find(e=>typeof e.props?.onValueChange==='function').props.onValueChange('100');
    await h.submit();
    assert.equal(h.sent.length,1);
    assert.equal(h.sent[0].mutation.event.type,'dividend');
    assert.deepEqual(h.sent[0].mutation.event.income,{kind:'dividend',paidOn:'2026-08-31'});
    assert.equal(h.sent[0].mutation.event.at,SERVER);
    assert.equal(h.sent[0].mutation.event.dateEvidence,undefined);
  });
}

for (const entry of ['src/components/native-ledger-view.tsx','src/components/cairn-v2/reused/native-ledger-view.tsx']) it(entry+' separates correction target from new trade fields and restores original input',async t=>{
  const id='22222222-2222-4222-8222-222222222222';
  const event={type:'buy',assetId,quantity:'2',currency:'USD',executionUnitPrice:{amount:'1',currency:'USD'},settlementStatus:'unconfirmed',memo:'old trade',at:'2026-09-26T07:00:00Z'};
  const h=await harness(t,0,{entry,compact:false,trades:[{id,accountId,event}]});
  const input=()=>h.render().find(e=>typeof e.props?.edit==='function');
  input().props.edit('quantity','0.896567');input().props.edit('price','701.263896');input().props.edit('memo','new draft');
  const before={...input().props.fields};
  await h.render().find(e=>typeof e.props?.onEdit==='function').props.onEdit(id,accountId);
  assert.equal(input().props.fields.quantity,'2');assert.equal(input().props.fields.memo,'old trade');
  assert.equal(input().props.fields.notInOpening,'');
  h.render().find(e=>e.props?.children==='Cancel').props.onClick();
  assert.equal(input().props.fields.quantity,before.quantity);assert.equal(input().props.fields.price,before.price);assert.equal(input().props.fields.memo,before.memo);
  assert.equal(input().props.fields.replaces,undefined);assert.equal(input().props.fields.notInOpening,undefined);
  await h.submit();
  assert.equal(h.sent.length,1);assert.equal(h.sent[0].mutation.history,undefined);assert.equal(h.sent[0].mutation.event.quantity,'0.896567');assert.equal(h.sent[0].mutation.event.memo,'new draft');
});

for(const entry of ['src/components/native-ledger-view.tsx','src/components/cairn-v2/reused/native-ledger-view.tsx'])it(entry+' restores a new draft after an uncertain correction is confirmed without duplicate saving',async t=>{
 const id='22222222-2222-4222-8222-222222222222',event={type:'buy',assetId,quantity:'2',currency:'USD',executionUnitPrice:{amount:'1',currency:'USD'},settlementStatus:'unconfirmed',memo:'old trade',at:'2026-09-26T07:00:00Z'};
 const h=await harness(t,0,{entry,compact:false,trades:[{id,accountId,event}],loseResponse:true});
 const input=()=>h.render().find(e=>typeof e.props?.edit==='function');
 for(const [key,value] of Object.entries({quantity:'0.896567',price:'701.263896',memo:'new draft'}))input().props.edit(key,value);
 await h.render().find(e=>typeof e.props?.onEdit==='function').props.onEdit(id,accountId);
 input().props.edit('notInOpening','yes');input().props.edit('reason','correction');
 input().props.edit('memo','Corrected memo'); await h.submit();
 assert.equal(h.sent.length,0); assert.match(text(h.render()),/Before → After/);
 await h.submit();await h.submit();assert.equal(h.sent.length,2);assert.equal(h.sent[1].mutation,undefined);
 assert.equal(input().props.fields.quantity,'0.896567');assert.equal(input().props.fields.memo,'new draft');assert.equal(input().props.fields.replaces,undefined);
});

for(const entry of ['src/components/native-ledger-view.tsx','src/components/cairn-v2/reused/native-ledger-view.tsx'])it(entry+' restores the account together with its draft after recovering another account pending operation',async t=>{
 const h=await harness(t,0,{entry,compact:false,pendingOther:true});
 const fields=h.render().find(e=>typeof e.props?.edit==='function').props.fields;
 assert.equal(fields.quantity,'0.896567');assert.equal(fields.ticker,'NEWA');
 await h.submit();const mutation=h.sent.find(row=>row.mutation)?.mutation;
 assert.equal(mutation.accountId,accountId);assert.equal(mutation.newAsset.ticker,'NEWA');assert.equal(mutation.event.quantity,'0.896567');assert.equal(mutation.history,undefined);
});

for(const entry of ['src/components/native-ledger-view.tsx','src/components/cairn-v2/reused/native-ledger-view.tsx'])it(entry+' never restores another account kind draft after a cross-tab pending recovery',async t=>{
 const h=await harness(t,0,{entry,compact:false,otherAccount:true,loseResponse:true});
 const selectKind=value=>h.render().find(e=>e.props?.['aria-label']==='Record type').props.onChange({target:{value}});
 const amount=name=>h.render().find(e=>e.props?.['aria-label']===name);
 selectKind('cost_basis');h.render().find(e=>typeof e.props?.onValueChange==='function').props.onValueChange('420');
 selectKind('buy');
 selectKind('dividend');
 amount('Net received USD').props.onValueChange('12.34');
 selectKind('buy');
 const otherId='33333333-3333-4333-8333-333333333333',sessionKey='a'.repeat(64);
 localStorage.setItem('cairn:pending-trade:v1:'+sessionKey,JSON.stringify({sessionKey,mutation:{accountId:otherId,operationId:'77777777-7777-4777-8777-777777777777',expectedSequence:0,event:{type:'deposit',currency:'USD',amount:'1',at:'2026-09-26T07:00:00Z'}},savedAt:Date.now()}));
 await h.submit();selectKind('dividend');
 assert.equal(h.render().find(e=>e.type==='select').props.value,otherId);
 assert.equal(amount('Net received USD').props.value,'');
 selectKind('cost_basis');assert.equal(h.render().find(e=>typeof e.props?.onValueChange==='function').props.value,'');
 assert.ok(h.sent.every(row=>!row.mutation),'recovery may look up a pending request, never create a new transaction');
});

for(const [surface,view] of [['original',ui],['beta',betaUi]]) it(surface+' dispatches past trades to automatic replay without changing execution evidence',()=>{
 const snapshotAt='2026-09-27T07:16:40.000Z',previous='2026-09-27T07:16:39.999Z';
 const scopedAccount={...account,state:{...account.state,at:snapshotAt}};
 const fields={at:previous,assetId,quantity:'0.896567',price:'701.263896',inputMode:'execution',currency:'USD',memo:'Verified execution'};
 const make=(kind,patch={})=>view.buildNativeLedgerMutation({account:scopedAccount,kind,fields:{...fields,...patch},lots:[],operationId:accountId,newAssetId:assetId,confirmed:false,nowMs:serverMs});
 for(const kind of ['buy','sell']){
  assert.equal(make(kind).event.at,previous);
  assert.equal(make(kind,{timePrecision:'date_only',tradeDate:'2026-09-26'}).event.dateEvidence.reportedDate,'2026-09-26');
  assert.equal(make(kind,{at:snapshotAt}).event.at,snapshotAt,'the snapshot boundary itself remains allowed');
  assert.equal(make(kind,{at:SERVER}).event.at,SERVER);
  assert.throws(()=>make(kind,{historyMode:'yes',notInOpening:''}),/opening_confirmation_required/);
  const historical=make(kind,{historyMode:'yes',notInOpening:'yes',reason:'A missing execution'});
  assert.equal(historical.event.at,previous);assert.equal(historical.event.quantity,'0.896567');
  assert.equal(historical.event.price,'701.263896');
  assert.deepEqual(historical.history,{reason:'A missing execution',notInOpening:true});
 }
});

for(const entry of ['src/components/native-ledger-view.tsx','src/components/cairn-v2/reused/native-ledger-view.tsx'])it(entry+' preserves the full trade draft and asks the server to replay a past execution',async t=>{
 const h=await harness(t,0,{entry,snapshotAt:SERVER});
 const input=()=>h.render().find(e=>typeof e.props?.edit==='function');
 const manual=nativeLedgerLocalTime(Date.parse('2026-09-26T07:15:00.123Z'));
 for(const [key,value] of Object.entries({timePrecision:'exact',at:manual,quantity:'0.896567',price:'701.263896',memo:'Keep this draft'}))input().props.edit(key,value);
 const before={...input().props.fields};
 await h.submit();
 assert.deepEqual(input().props.fields,before,'a sequence conflict must retain the past execution draft');
 assert.equal(h.sent.length,1);assert.equal(h.sent[0].mutation.event.at,new Date(manual).toISOString());
 assert.equal(h.sent[0].mutation.event.quantity,'0.896567');assert.equal(h.sent[0].mutation.history,undefined);
});

for(const entry of ['src/components/native-ledger-view.tsx','src/components/cairn-v2/reused/native-ledger-view.tsx'])it(entry+' does not rewrite an unresolved dispatched operation into a historical trade',async t=>{
 const h=await harness(t,0,{entry,snapshotAt:SERVER,postFailure:{error:'event_precedes_recorded_snapshot',status:500}});
 const input=()=>h.render().find(e=>typeof e.props?.edit==='function');
 input().props.edit('memo','Uncertain original request');
 const before={...input().props.fields};await h.submit();
 assert.equal(h.sent.length,1);assert.equal(h.sent[0].mutation.event.dateEvidence.reportedDate,'2026-09-27');
 assert.deepEqual(input().props.fields,before,'pending evidence must stay exactly as dispatched');
 assert.equal(input().props.fields.historyMode,undefined);
 assert.match(text(h.render()),/The save result is uncertain/);
 assert.ok(h.render().some(e=>e.type==='button'&&text(e)==='Check save / retry'));
});

for(const entry of ['src/components/native-ledger-view.tsx','src/components/cairn-v2/reused/native-ledger-view.tsx'])it(entry+' applies the reviewed photo side and exact amounts, then focuses the form quantity after the photo entry remounts',async t=>{
 const frames=[],focus=[];
 globalValue(t,'requestAnimationFrame',callback=>{frames.push(callback);return frames.length;});
 const h=await harness(t,0,{entry});
 const photo=()=>h.render().find(e=>typeof e.props?.onApply==='function'&&e.props.accountId===accountId);
 const beforeKey=photo().key;
 h.render().find(e=>e.type==='form').props.ref.current={querySelector(selector){focus.push(selector);return {focus(){focus.push('quantity focused');}};}};
 photo().props.onOpenChange(true);
 const fields={quantity:'0.896567',price:'701.263896',executionTotal:'',currency:'USD',inputMode:'execution',executionInputMode:'execution',timePrecision:'exact',tradeDate:'2026-09-27',at:nativeLedgerLocalTime(serverMs)};
 photo().props.onApply({assetId,side:'sell',fields});
 const trade=h.render().find(e=>typeof e.props?.edit==='function');
 assert.equal(trade.props.kind,'sell');assert.equal(trade.props.fields.assetId,assetId);
 for(const [name,value] of Object.entries(fields))assert.equal(trade.props.fields[name],value,name+' must retain the reviewed photo value');
 assert.notEqual(photo().key,beforeKey,'changing buy to sell remounts the photo entry');
 assert.deepEqual(focus,[],'focus waits for the updated trade inputs to render');
 assert.equal(frames.length,1);frames.shift()();
 assert.deepEqual(focus,['input[name="quantity"]','quantity focused']);
 assert.equal(h.sent.length,0,'applying the photo fills the form without recording a trade');
});

it('date-only corrections require a new observed time in both ledgers and accept either input order',async()=>{
  const {correctionDraft}=await import('../src/lib/trade-correction-draft.ts');
  const {editLedgerDraft}=await import('../src/lib/ledger-form-draft.ts');
  for(const partial of ['T12:34','2026-09-25T']){
    const previous={at:'2026-09-25T12:34:56.789'};
    const cleared=editLedgerDraft(previous,'buy','atMinute',partial,'USD');
    assert.equal(cleared.at,partial);
    assert.equal(editLedgerDraft(cleared,'buy','atMinute','2026-09-24T10:15','USD').at,'2026-09-24T10:15:56.789');
  }
  const original={type:'buy',assetId,quantity:'0.1',currency:'USD',price:'60',fractionalOrder:{amountKrw:'10000'},
    at:'2026-09-26T10:00:00.000Z',settlementStatus:'unconfirmed',
    dateEvidence:{precision:'date_only',reportedDate:'2026-09-26',timeZone:'Asia/Seoul',policy:'service_day_midpoint'}};
  const draft={...correctionDraft('original',original).fields,notInOpening:'yes',reason:'time'};
  assert.equal(draft.at,'');
  const exact=editLedgerDraft({...draft,at:nativeLedgerLocalTime(Date.parse(original.at))},'buy','timePrecision','exact','USD');
  assert.equal(exact.at,'');
  for(const view of [ui,betaUi]){
    const save=fields=>view.buildNativeLedgerMutation({account,kind:'buy',fields,lots:[],operationId:accountId,newAssetId:assetId,confirmed:false,nowMs:serverMs}).event;
    assert.deepEqual(save(draft).dateEvidence,original.dateEvidence);
    assert.throws(()=>save(exact),/invalid_time/);
    for(const half of ['2026-09-25T','T12:34']){
      const partial=updateNativeLedgerLocalMinute('',half);
      assert.equal(partial,half);
      assert.throws(()=>save({...exact,at:partial}),/invalid_time/);
      const saved=save({...exact,at:updateNativeLedgerLocalMinute(partial,'2026-09-25T12:34')});
      assert.equal(saved.at,new Date('2026-09-25T12:34').toISOString());
      assert.equal(saved.dateEvidence,undefined);
    }
  }
});

it('beta journal edits a scoped original outside the latest trades, compares exact evidence, and retries the same correction', async t=>{
  const id='22222222-2222-4222-8222-222222222222',sessionKey='a'.repeat(64);
  const event={type:'buy',assetId,quantity:'0.896567',currency:'USD',executionUnitPrice:{amount:'701.263896',currency:'USD'},orderUnitPrice:{amount:'702.12345',currency:'USD'},fee:{amount:'0',currency:'KRW'},settlementStatus:'unconfirmed',memo:'original',at:'2026-09-26T07:00:00.321Z'};
  const h=await harness(t,0,{entry:'src/components/cairn-v2/reused/native-ledger-view.tsx',compact:false,embedded:true,loseResponse:true,recordLookup:url=>{
    assert.equal(url.recordId,id);assert.equal(url.accountId,accountId);
    return Response.json({id,accountId,sessionKey,event});
  }});
  const input=()=>h.render().find(el=>typeof el.props?.edit==='function');
  const journal=()=>h.render().find(el=>typeof el.props?.onEdit==='function');
  const draft={...input().props.fields};
  await journal().props.onEdit(id,'wrong-account'); assert.equal(input().props.fields.replaces,undefined);
  await journal().props.onEdit(id,accountId);
  assert.equal(input().props.fields.replaces,id);assert.equal(input().props.fields.price,event.executionUnitPrice.amount);
  assert.ok(h.render().find(el=>el.type==='button'&&el.props.type==='submit').props.disabled);
  input().props.edit('memo','corrected');input().props.edit('notInOpening','yes');input().props.edit('reason','correct memo');
  await h.submit();assert.equal(h.sent.length,0);assert.match(text(h.render()),/original.*corrected/s);
  const review=h.render();
  const changes=review.find(el=>el.type==='section' && text(el).startsWith('Before → After'));
  const details=review.find(el=>el.props?.summary==='Full trade after correction');
  assert.ok(changes && details && review.indexOf(changes)<review.indexOf(details));
  assert.match(text(changes),/original.*corrected.*2026-09-26/s);
  assert.doesNotMatch(text(changes),/701\.263896/);
  assert.match(text(details),/701\.263896/);
  await h.submit();const saved=h.sent[0].mutation;
  assert.equal(saved.history.replaces,id);assert.equal(saved.accountId,accountId);assert.equal(saved.event.quantity,event.quantity);
  assert.equal(saved.event.price,event.executionUnitPrice.amount);assert.deepEqual(saved.event.orderUnitPrice,event.orderUnitPrice);
  assert.deepEqual(saved.event.fee,event.fee);assert.equal(saved.event.tax,undefined);assert.equal(saved.event.at,event.at);
  await h.submit();assert.equal(h.sent[1].operationId,saved.operationId);assert.equal(input().props.fields.price,draft.price);
});

it('beta journal rejects a mismatched owner response without modifying the new draft', async t=>{
  const id='22222222-2222-4222-8222-222222222222';
  const h=await harness(t,0,{entry:'src/components/cairn-v2/reused/native-ledger-view.tsx',compact:false,embedded:true,recordLookup:()=>Response.json({id,sessionKey:'b'.repeat(64),accountId,event:{type:'buy'}})});
  const before={...h.render().find(el=>typeof el.props?.edit==='function').props.fields};
  await h.render().find(el=>typeof el.props?.onEdit==='function').props.onEdit(id,accountId);
  assert.deepEqual(h.render().find(el=>typeof el.props?.edit==='function').props.fields,before);assert.equal(h.sent.length,0);
  assert.match(text(h.render()),/original trade is unavailable/);
});

it('retains the historical broker gross and separately reported costs on a memo-only edit', async t=>{
 const id='22222222-2222-4222-8222-222222222222';
 const event={type:'buy',assetId,quantity:'2',currency:'USD',executionUnitPrice:{amount:'40.123456',currency:'USD'},
   orderUnitPrice:{amount:'40.5',currency:'USD'},settlement:{amount:'102000',currency:'KRW'},
   fee:{amount:'0.12',currency:'USD'},tax:{amount:'0',currency:'KRW'},at:'2026-09-26T07:00:00.000Z'};
 const h=await harness(t,0,{entry:'src/components/cairn-v2/reused/native-ledger-view.tsx',compact:false,trades:[{id,accountId,event}]});
 await h.render().find(e=>typeof e.props?.onEdit==='function').props.onEdit(id,accountId);
 for(const [key,value] of Object.entries({memo:'Updated',notInOpening:'yes',reason:'memo'})){
   h.render().find(e=>typeof e.props?.edit==='function').props.edit(key,value);
 }
 await h.submit();
 assert.equal(h.sent.length,0);
 assert.match(text(h.render()),/102,000 KRW/);
 assert.doesNotMatch(text(h.render()),/net debit|net credit|account cash/i);
 await h.submit();
 assert.deepEqual(h.sent[0].mutation.event,{...event,memo:'Updated'});
});

it('keeps separately denominated correction costs out of the settlement cash leg',()=>{
 const fields={assetId,quantity:'1',inputMode:'total',settlementCurrency:'KRW',total:'100000',feeCurrency:'USD',fee:'2',taxCurrency:'KRW',tax:'0',replaces:'old'};
 const event=tradeAdapter.tradeInputFromFields('buy',fields,'USD',assetId);
 assert.deepEqual(event.fee,{currency:'USD',amount:'2'});
 assert.deepEqual(event.tax,{currency:'KRW',amount:'0'});
 assert.deepEqual(event.settlement,{currency:'KRW',amount:'100000'});
 assert.equal(tradeAdapter.tradeConsideration(event),null);
 assert.throws(()=>tradeAdapter.tradeInputFromFields('buy',{...fields,inputMode:'net',netTotal:'100000'},'USD',assetId),/invalid_input/);
});

it('does not dispatch or replace a new draft while resolving the selected journal original',async t=>{
 const id='22222222-2222-4222-8222-222222222222',event={type:'buy',assetId,quantity:'1',currency:'USD',price:'20',at:'2026-09-26T07:00:00Z'};
 let finish;
 const h=await harness(t,0,{entry:'src/components/cairn-v2/reused/native-ledger-view.tsx',compact:false,embedded:true,recordLookup:()=>new Promise(resolve=>{finish=resolve;})});
 const input=()=>h.render().find(el=>typeof el.props?.edit==='function');
 input().props.edit('memo','unfinished new trade');const before={...input().props.fields};
 const lookup=h.render().find(el=>typeof el.props?.onEdit==='function').props.onEdit(id,accountId);
 input().props.edit('quantity','999');await h.submit();assert.equal(h.sent.length,0);assert.deepEqual(input().props.fields,before);
 finish(Response.json({id,accountId,sessionKey:'a'.repeat(64),event}));await lookup;
 assert.equal(input().props.fields.replaces,id);
 const titlebar=h.render().find(el=>el.props?.['data-trade-titlebar']);
 const cancel=elements(titlebar).find(el=>el.type==='button');
 assert.match(text(cancel),/Edit record · Cancel/);
 cancel.props.onClick();
 assert.deepEqual(input().props.fields,before);assert.equal(h.sent.length,0);
});

for (const voided of [false,true]) it('resolves a restored correction against the latest record after reload, voided='+voided,async t=>{
  const id='22222222-2222-4222-8222-222222222222',latest='33333333-3333-4333-8333-333333333333';
  const sessionKey='a'.repeat(64);
  const key='cairn:trade-entry:v1:'+sessionKey+':'+accountId+':'+assetId+':buy';
  const draft={at:serverMs,accountId,kind:'buy',fields:{currency:'USD',assetId,quantity:'2',price:'1',inputMode:'execution',historyMode:'yes',replaces:id,at:'2026-09-26T07:00:00Z',memo:'draft'}};
  globalValue(t,'sessionStorage',{getItem:k=>k===key?JSON.stringify(draft):null,setItem(){},removeItem(){}});
  const reads=[];
  const h=await harness(t,0,{entry:'src/components/cairn-v2/reused/native-ledger-view.tsx',compact:false,embedded:true,recordLookup:body=>{
    reads.push(body);
    return Response.json(voided ? {sessionKey,voided:true} : {sessionKey,accountId,id:latest,event:{assetId,type:'buy',currency:'USD',quantity:'3',price:'20',at:draft.fields.at}});
  }});
  const find=()=>h.render().find(e=>e.props?.children==='Check original trade');
  find().props.onClick();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(reads[0].latest,true);
  assert.equal(reads[0].recordId,id);
  const input=h.render().find(e=>typeof e.props?.edit==='function').props.fields;
  assert.equal(input.replaces,voided?id:latest);
  assert.equal(input.memo,'draft');
  assert.equal(find(),undefined);
  assert.equal(h.sent.length,0);
  if(voided){await h.submit();assert.equal(h.sent.length,0);}
});

it('preserves reported zero and unknown fees separately without producing a cash amount',()=>{
  for(const type of ['buy','sell']) for(const fee of ['0','']) for(const tax of ['0','']) {
    const event=tradeAdapter.tradeInputFromFields(type,{quantity:'2',price:'40',fee,tax},'USD',assetId);
    assert.equal(event.fee?.amount,fee || undefined);
    assert.equal(event.tax?.amount,tax || undefined);
    assert.equal(event.settlement,undefined);
    assert.equal(tradeAdapter.tradeConsideration(event).amount,'80');
  }
});

for (const selected of [0,1]) it('identifies the exact original trade when voiding equal quantities, selection '+selected, async t=>{
  const common={type:'buy',assetId,quantity:'2',currency:'USD'};
  const trades=[
    {id:'22222222-2222-4222-8222-222222222222',accountId,event:{...common,price:'30',at:'2026-09-24T10:00:00.000Z',fee:null,tax:null,settlement:{amount:'60',currency:'USD'},
      dateEvidence:{precision:'date_only',reportedDate:'2026-09-24',timeZone:'Asia/Seoul',policy:'service_day_midpoint'}}},
    {id:'33333333-3333-4333-8333-333333333333',accountId,event:{...common,executionUnitPrice:{amount:'40',currency:'USD'},at:'2026-09-25T07:16:48.123Z',
      fee:{amount:'0',currency:'USD'},tax:{amount:'0',currency:'USD'},settlement:{amount:'80',currency:'USD'}}},
  ];
  const h=await harness(t,0,{entry:'src/components/cairn-v2/reused/native-ledger-view.tsx',compact:false,trades});
  const chosen=trades[selected];
  await h.render().find(e=>typeof e.props?.onEdit==='function').props.onEdit(chosen.id,accountId,false,'void');
  await h.submit();
  assert.equal(h.sent.length,0);
  const summary=h.render().find(e=>e.type==='section' && e.props['aria-live']==='polite' && text(e).includes('Review the trade to delete'));
  assert.ok(summary);
  const value=text(summary);
  assert.ok(value.includes('The original is retained.'));
  assert.doesNotMatch(text(h.render()),/Before → After|Effective record/);
  assert.match(value,/Executed quantity2 shares/);
  assert.ok(value.includes(selected ? 'Execution price40 USD':'Execution price30 USD'));
  assert.ok(value.includes(selected ? '80.00 USD':'60.00 USD'));
  assert.ok(value.includes(selected ? 'Fee0 USD':'FeeUnconfirmed'));
  assert.doesNotMatch(value,/net debit|net credit|account cash/i);
  if(selected) assert.ok(value.includes(nativeLedgerLocalTime(Date.parse(chosen.event.at)).replace('T',' ')+' · Device time'));
  else {
    assert.match(value,/Execution date2026-09-24 · Date only/);
    assert.doesNotMatch(value,/\d\d:\d\d|Device time/);
  }
  await h.submit();
  assert.equal(h.sent.length,1);
  assert.equal(h.sent[0].mutation.history.void,true);
  assert.equal(h.sent[0].mutation.history.replaces,chosen.id);
  assert.equal(h.sent[0].mutation.event,undefined);
});

for (const costs of [false,true]) it('reviews execution, costs and memo before committing a fractional fill, costs='+costs, async t=>{
  const h=await harness(t,0,{entry:'src/components/cairn-v2/reused/native-ledger-view.tsx',entrySheet:{current:{acceptsSubmission:()=>true}}});
  const input=()=>h.render().find(e=>typeof e.props?.edit==='function').props;
  for(const [key,value] of Object.entries({tradeKind:'fractional',orderAmountKrw:'182000',quantity:'2.031004',price:'67.8453',memo:'Broker note',
    ...(costs ? {fee:'0.2',tax:'0'} : {})})) input().edit(key,value);
  await h.submit();
  assert.equal(h.sent.length,0);
  const summary=h.render().find(e=>e.type==='section' && e.props['aria-live']==='polite' && text(e).includes('Review trade'));
  assert.ok(summary);
  const rows=elements(summary).filter(e=>e.type==='div').map(text);
  const optional=elements(summary).find(e=>e.type==='details' && text(e).includes('Unreported details'));
  assert.ok(optional);
  assert.ok(!optional.props.open);
  assert.match(text(optional),/Exchange rateUnconfirmed/);
  assert.match(text(optional),/Execution timeDate only/);
  assert.match(text(optional),/Broker payment amountUnconfirmed/);
  assert.doesNotMatch(text(optional),/Broker note|KRW order amount|Executed quantity|Execution price/);
  if (costs) {
    assert.match(text(summary),/Fees and taxesFee0.2 USDTax0 USD/);
    assert.doesNotMatch(text(optional),/Fee|Tax/);
  } else {
    assert.doesNotMatch(text(summary),/Fees and taxes/);
    assert.match(text(optional),/FeeUnconfirmedTaxUnconfirmed/);
  }
  assert.ok(rows.includes('KRW order amount182,000 KRW'));
  assert.ok(rows.includes('Executed quantity2.031004 shares'));
  assert.ok(rows.includes('MemoBroker note'));
  assert.ok(rows.includes('Fee'+(costs?'0.2 USD':'Unconfirmed')));
  assert.ok(rows.includes('Tax'+(costs?'0 USD':'Unconfirmed')));
  assert.doesNotMatch(text(summary),/settlement|debit|credit/i);
  await h.submit();
  assert.equal(h.sent.length,1);
  assert.equal(h.sent[0].mutation.event.settlement,undefined);
  assert.equal(h.sent[0].mutation.event.price,'67.8453');
  assert.equal(h.sent[0].mutation.event.fee?.amount,costs?'0.2':undefined);
  assert.doesNotMatch(text(summary),/Reported exchange rate/);
});
