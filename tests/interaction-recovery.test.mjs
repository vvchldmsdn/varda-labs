import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { importUiWithPorts } from './helpers/import-ui-with-ports.mjs';
import { buildCurrentHoldingMovement } from '../src/lib/current-holding-movement.ts';
import { handleDialogEscape } from '../src/components/cairn-v2/dialog-escape.ts';

test('repeated trade dialog Escape presses consume the native close and only step back once per press', () => {
  const dialog = {};
  let steps = 0;
  const press = (overrides = {}) => {
    const event = {
      key:'Escape', nativeEvent:{isComposing:false}, currentTarget:dialog,
      target:{closest:()=>dialog}, defaultPrevented:false, stopped:false,
      preventDefault(){this.defaultPrevented=true;}, stopPropagation(){this.stopped=true;},
      ...overrides,
    };
    handleDialogEscape(event, () => steps++);
    return [event.defaultPrevented, event.stopped];
  };
  for (let i=0;i<4;i++) {
    assert.deepEqual(press(), [true,true]);
    assert.deepEqual(press({repeat:true}), [true,true]);
  }
  assert.deepEqual(press({nativeEvent:{isComposing:true}}), [false,false]);
  assert.deepEqual(press({target:{closest:()=>({})}}), [false,false]);
  assert.deepEqual(press({defaultPrevented:true}), [true,false]);
  assert.deepEqual(press({key:'Tab'}), [false,false]);
  assert.equal(steps,4);
});

const walk=node=>node==null||typeof node!=='object'?[]:Array.isArray(node)?node.flatMap(walk):[node,...walk(node.props?.children)];
const text=node=>node==null?'':typeof node!=='object'?String(node):Array.isArray(node)?node.map(text).join(''):text(node.props?.children);
const i18n={'@/components/i18n/locale-provider':{useI18n:()=>({locale:'ko',t:(ko)=>ko})}};
function hooks(seed=[]) {
  const state=[...seed],refs=[];let i=0,r=0;
  return {begin(){i=0;r=0;},react:{useSyncExternalStore:(_subscribe,_read,server)=>server(),useId:()=> 'test-id',useEffect(){},useMemo:fn=>fn(),useCallback:fn=>fn,
    useState:initial=>{const at=i++;if(!(at in state))state[at]=typeof initial==='function'?initial():initial;return [state[at],next=>state[at]=typeof next==='function'?next(state[at]):next];},
    useRef:initial=>refs[r++]??(refs[r-1]={current:initial})}};
}

test('date form rejects missing, invalid, out-of-range and reversed dates in place, then permits a corrected period',async()=>{
  const h=hooks();
  const [ui]=await importUiWithPorts(['src/components/investment-lab/investment-lab-date-inputs.tsx'],{...i18n,react:h.react});
  const render=()=>{h.begin();return ui.InvestmentLabPeriodForm({children:'dates'});};
  for(const [start,end,reason] of [
    ['','2026-09-02','시작 관측일을 선택'],['2026-09-01','','종료 관측일을 선택'],
    ['2026-02-30','2026-09-02','날짜 형식'],['2026-08-31','2026-09-02','2026-09-01 이후'],
    ['2026-09-01','2026-10-01','2026-09-30 이전'],['2026-09-02','2026-09-01','종료 관측일은 시작 관측일보다'],
    ['2026-09-01','2026-09-01','종료 관측일은 시작 관측일보다'],['2026-09-01','2026-09-02',null],
  ]) {
    const invalid=reason!==null;
    let prevented=false,focused=false;
    render().props.onChange();
    assert.equal(render().props.noValidate,true);
    render().props.onSubmit({preventDefault(){prevented=true;},currentTarget:{elements:{namedItem:name=>({value:name==='start'?start:end,min:'2026-09-01',max:'2026-09-30',focus(){focused=true;}})}}});
    assert.equal(prevented,invalid);assert.equal(focused,invalid);
    if(reason)assert.ok(text(render()).includes(reason));else assert.equal(text(render()),'dates');
  }
});

test('V16 calculator submits only a valid shared draft, including explicit zero, and opens settings independently', async () => {
  const h = hooks();
  let draft, opened;
  const [card, parser] = await importUiWithPorts([
    'src/components/cairn-v2/v16-investment-card.tsx', 'src/lib/cairn-v2/planning-contract.ts',
  ], {...i18n, react:h.react, '@/components/cairn-v2/v16-investment-draft':{useV16InvestmentDraft:() => draft}});
  const setText = text => { draft = {text, won:parser.wonFromManwon(text), setText}; };
  const render = () => {
    h.begin();
    return walk(card.V16InvestmentCard({view:{scopeLabel:'계좌'},context:{currency:'KRW'},onView:(...args)=>{opened=args;}}));
  };
  const submit = rows => rows.find(n => n.type === 'form').props.onSubmit({preventDefault(){}});
  const submitButton = {role:'submit'};
  setText('');
  const rows = render();
  assert.equal(rows.find(row => row.props.id === 'beta-contribution').type, 'article');
  assert.equal(rows.find(row => row.props['aria-label'] === '추가 투자 설정').props.id, undefined);
  rows.find(n => n.props.type === 'submit').props.ref.current = submitButton;
  rows.find(n => n.props['aria-label'] === '추가 투자 설정').props.onClick({currentTarget:submitButton});
  assert.deepEqual(opened, [submitButton,undefined,'settings']);
  opened = undefined;
  for (const invalid of ['', '-3', '1.00001', '10000000.0001']) {
    setText(invalid);
    submit(render());
    assert.equal(opened, undefined);
    assert.ok(render().some(n => n.props.role === 'alert'));
  }
  for (const [text,won] of [['0','0'],['100.0001','1000001']]) {
    setText(text);
    submit(render());
    assert.deepEqual(opened,[submitButton,won]);
  }
});

test('home contribution keeps detail entry to expand and allocation controls and validates their current input', async () => {
  const runtime = hooks();
  const [{ ContributionEntry }] = await importUiWithPorts(['src/components/cairn-v2/home-contribution-entry.tsx'], {
    ...i18n,
    react: runtime.react,
    '@/components/cairn-v2/home-contribution': { ContributionHome: () => null },
  });
  const opens = [];
  const render = cashAmountKrw => {
    runtime.begin();
    const card = ContributionEntry({
      view: {}, context: { currency: 'KRW', cashAmountKrw }, dirty: false, colors: [],
      onCalculate: () => assert.fail('render should not calculate'),
      onView: (trigger, amount) => opens.push([trigger, amount]),
    });
    return card.type(card.props);
  };
  const button = (tree, label) => walk(tree).find(node => node.type === 'button' &&
    (node.props['aria-label'] === label || text(node).trim() === label));
  const input = tree => walk(tree).find(node => node.type === 'input');
  const opening = { kind: 'open' }, submit = { kind: 'submit' };
  const empty = render(undefined);
  assert.equal(button(empty, '추가 투자'), undefined);
  assert.equal(empty.props.onClick, undefined);
  button(empty, '추가 투자 확대').props.onClick({ currentTarget: opening });
  assert.deepEqual(opens.pop(), [opening, undefined], 'the untouched expand control can open an empty form or recovery link');

  input(render('1000000')).props.onChange({ target: { value: '300.0001' } });
  const edited = render('1000000');
  button(edited, '추가 투자 확대').props.onClick({ currentTarget: opening });
  walk(edited).find(node => node.props.type === 'submit').props.ref.current = submit;
  walk(edited).find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  assert.deepEqual(opens, [opening, submit].map(trigger => [trigger, '3000001']));

  input(edited).props.onChange({ target: { value: '' } });
  const invalid = render('1000000');
  let focused = false;
  input(invalid).props.ref.current = { focus: () => { focused = true; } };
  button(invalid, '추가 투자 확대').props.onClick({ currentTarget: opening });
  assert.equal(focused, true);
  assert.equal(input(render('1000000')).props['aria-invalid'], true);
  assert.equal(opens.length, 2, 'clearing a submitted amount cannot open its old result');

  input(invalid).props.onChange({ target: { value: '0' } });
  const zero = render('1000000');
  assert.equal(input(zero).props['aria-invalid'], undefined);
  walk(zero).find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  assert.deepEqual(opens.at(-1), [submit, '0'], 'the detail modal receives explicit zero for rebalancing');
});

test('home contribution debounces recalculation while keeping its last read and waits for explicit dialog opening', async (t) => {
  const runtime = hooks();
  let effect;
  const [ui] = await importUiWithPorts(['src/components/cairn-v2/home-contribution-entry.tsx'], {
    react: { ...runtime.react, useEffect: callback => { effect = callback; } },
    '@/components/cairn-v2/home-contribution': { ContributionHome: () => null },
  });
  const calls = [];
  const view = { domain: { planning: { contribution: { state: 'ready', inputKrw: 1000000 } } } };
  const render = (amount = '1000000') => {
    runtime.begin();
    return ui.ContributionEntry({ view, context: { currency:'KRW', cashAmountKrw:amount }, dirty:false, colors:[],
      onCalculate: value => calls.push(value), onView: () => assert.fail('automatic calculation opened the dialog') });
  };
  const input = tree => walk(tree).find(node => node.props.inputMode === 'decimal');
  const summary = tree => walk(tree).find(node => node.props.view === view && 'pendingAmount' in node.props);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  input(render()).props.onChange({ target:{ value:'200' } });
  const first = render();
  assert.equal(summary(first).props.pendingAmount, 2000000);
  assert.equal(summary(first).props.dirty, false);
  const cancel = effect();
  t.mock.timers.tick(250);
  input(first).props.onChange({ target:{ value:'300' } });
  render();
  cancel();
  effect();
  t.mock.timers.tick(449);
  assert.deepEqual(calls, []);
  t.mock.timers.tick(1);
  assert.deepEqual(calls, ['3000000']);
  assert.equal(input(render('3000000')).props.value, '300');
  assert.equal(summary(render('3000000')).props.pendingAmount, 3000000);

  input(render('3000000')).props.onChange({ target: { value: '0' } });
  assert.equal(summary(render('3000000')).props.pendingAmount, 0);
  effect();
  t.mock.timers.tick(450);
  assert.deepEqual(calls, ['3000000', '0']);
  assert.equal(input(render('0')).props.value, '0');
});

test('selecting an instrument returns keyboard focus before the result button is removed',async()=>{
  const choice={id:'synthetic',name:'Synthetic',ticker:'SYN',market:'us',currency:'USD',assetType:'stock'};
  const h=hooks(['SYN',[choice],'ready']),calls=[];
  const [ui]=await importUiWithPorts(['src/components/onboarding/instrument-search.tsx'],{...i18n,react:h.react});
  const render=()=>{h.begin();return ui.InstrumentSearch({onSelect:value=>calls.push(value.ticker)});};
  const tree=render(),input=walk(tree).find(node=>node.type==='input');
  input.props.ref.current={focus:()=>calls.push('focus')};
  walk(tree).find(node=>node.type==='button').props.onClick();
  assert.deepEqual(calls,['focus','SYN']);
  assert.equal(walk(render()).filter(node=>node.type==='button').length,0);
});

test('trade field names stay stable while required errors are connected as descriptions',async()=>{
  const [ui]=await importUiWithPorts(['src/components/native-trade-fields.tsx'],i18n);
  for(const [name,label,message,fields] of [
    ['quantity','체결 수량','체결 수량을 입력해 주세요.',{}],
    ['price','체결 단가 · USD','체결 단가를 입력해 주세요.',{}],
    ['executionTotal','총 체결금액 · USD','총 체결금액을 입력해 주세요.',{inputMode:'execution_total'}],
  ]) {
    for(const invalid of [false,true]) {
      const html=renderToStaticMarkup(createElement(ui.TradeExecutionFields,{kind:'buy',fields,unit:'USD',quantity:'0',edit(){},locale:'ko',t:ko=>ko,requiredErrors:invalid?[name]:[]}));
      const input=html.match(new RegExp(`<input[^>]+name="${name}"[^>]*>`))?.[0];
      assert.equal(input?.match(/aria-label="([^"]+)"/)?.[1],label);
      if(invalid) {
        assert.match(input,/aria-invalid="true"/);
        const description=input.match(/aria-describedby="([^"]+)"/)?.[1];
        assert.ok(description?.endsWith(`-${name}`));
        assert.ok(html.includes(`<span id="${description}" role="alert">${message}</span>`));
      } else {
        assert.doesNotMatch(input,/aria-invalid|aria-describedby/);
      }
    }
  }
  const optional=renderToStaticMarkup(createElement(ui.TradeExecutionFields,{kind:'buy',fields:{inputMode:'total',replaces:'old',settlementCurrency:'KRW'},unit:'USD',quantity:'0',edit(){},locale:'ko',t:ko=>ko}));
  assert.match(optional,/aria-label="체결 단가 · USD · 선택"/);
});

test('beta trade sheet separates orders, consideration and fees without managing cash on either side', async()=>{
  const [ui] = await importUiWithPorts(['src/components/cairn-v2/reused/native-trade-fields.tsx'], i18n);
  const render = (kind,fields) => renderToStaticMarkup(createElement(ui.NativeTradeFields,{
    entrySheet:true,kind,unit:'USD',quantity:'2',edit(){},fields,
  }));
  const execution = {tradeKind:'fractional',orderAmountKrw:'15000',quantity:'0.125',price:'80'};
  const buy = render('buy',execution);
  const [main,options] = buy.split('<details');
  assert.match(main,/주문금액.*체결금액/);
  assert.match(main,/계산한 체결금액.*10(?:\.00)? <small>USD/);
  assert.match(main,/수수료·세금 제외/);
  assert.match(options,/<summary>[^<]*환율[^<]*수수료/);
  assert.match(options,/name="reportedFxRate"/);
  for (const side of ['buy','sell']) {
    for(const fields of [execution,{quantity:'1',price:'100'}]){
      const html=render(side,fields);
      assert.doesNotMatch(html,/현금|정산|출금|입금|결제 통화|netTotal/);
      assert.match(html,/수수료 · USD.*세금 · USD/);
      assert.match(html,/name="price"/);
    }
    const original=render(side,{inputMode:'total',replaces:'old',quantity:'1',settlementCurrency:'KRW',total:'10000',feeCurrency:'USD',fee:'0.01',tax:'0'});
    assert.match(original,/원거래 정산 기준금액.*KRW/);
    assert.match(original,/수수료 · USD.*세금 · KRW/);
    assert.doesNotMatch(original,/현금|출금|입금|결제 통화|netTotal/);
  }
});

test('mobile trade entry leads with execution evidence and keeps missing FX distinct from an order budget', async () => {
  const [ui] = await importUiWithPorts(['src/components/cairn-v2/reused/native-trade-fields.tsx'], i18n);
  const render = fields => renderToStaticMarkup(createElement(ui.NativeTradeFields, {
    entrySheet:true, mobileLayout:{quantityUnit:'주',holding:'종목 선택', date:'체결일'}, kind:'sell', unit:'USD', quantity:'2', edit(){}, fields,
  }));
  const execution = {tradeKind:'fractional',orderAmountKrw:'30000',quantity:'0.125',price:'80'};
  const main = render(execution).split('<details')[0];
  assert.match(main, /매도 금액.*\$10\.00.*환율 미확인.*종목 선택.*name="orderAmountKrw".*name="quantity".*name="price".*체결일/);
  assert.doesNotMatch(main, /30,000원/);
  assert.match(render({...execution, reportedFxRate:'1300'}), /\$10\.00.*13,000원/);
  assert.match(render({...execution, price:''}), /매도 금액.*미확인/);
  assert.match(render({quantity:'2', inputMode:'execution_total', executionTotal:'20'}), /\$20\.00.*단가 미확인/);
});

test('mobile gold sales display grams in holdings, quantity entry and oversold guidance', async () => {
  const [ui] = await importUiWithPorts(['src/components/cairn-v2/reused/native-trade-fields.tsx'], i18n);
  const html = renderToStaticMarkup(createElement(ui.NativeTradeFields, {
    entrySheet:true, mobileLayout:{quantityUnit:'g',holding:'금현물', date:'체결일'}, kind:'sell', unit:'KRW',
    quantity:'2', edit(){}, fields:{quantity:'3',price:'100000'},
  }));
  assert.match(html, /현재 보유.*2 g.*aria-label="체결 수량 · g".*<small aria-hidden="true">g<\/small>.*현재 수량은 2g/);
  assert.doesNotMatch(html, /2 ?주/);
});

test('sell all uses the exact current quantity, while past-sale availability remains unconfirmed',async()=>{
  const h=hooks(),changes=[];
  const [ui]=await importUiWithPorts(['src/components/native-trade-fields.tsx'],{...i18n,react:h.react});
  const render=historical=>{h.begin();return ui.TradeExecutionFields({
    fields:{tradeKind:'fractional',orderAmountKrw:'120000',quantity:'8.123456',price:'12345.6789'},
    t:ko=>ko,v40:true,entrySheet:true,unit:'USD',kind:'sell',quantity:'8.123456',historical,
    edit:(field,value)=>changes.push([field,value]),
  });};
  const current=render(false);
  assert.match(text(current),/현재 보유.*8\.123456 주/);
  assert.match(text(current),/100,289\.5793342784 USD/);
  walk(current).find(row=>row.type==='button' && text(row)==='전량').props.onClick();
  assert.deepEqual(changes,[['quantity','8.123456']]);
  const past=render(true);
  assert.match(text(past),/현재 전량.*체결 당시 수량/);
  const hint=walk(past).find(row=>row.props?.name==='quantity').props['aria-describedby'];
  assert.ok(hint && walk(past).some(row=>row.props?.id===hint && text(row).includes('매도 가능 수량')));
});

test('balance photos distinguish the recognition limit from the remaining registration capacity',async()=>{
  const [balance,photo]=await importUiWithPorts(['src/components/onboarding/balance-photo-panel.tsx','src/components/trade-import/photo-intake.tsx'],{
    ...i18n,'next/image':{default:()=>null},'@/components/onboarding/instrument-search':{InstrumentSearch:()=>null},
  });
  const render=(stage,remaining,initialRows=[])=>renderToStaticMarkup(createElement(balance.BalancePhotoPanel,{stage,remaining,initialRows,disabled:false}));
  const start=render('provide',10);
  assert.match(start,/사진 최대 10장 · 한 번에 등록 12종목.*10종목을 더.*잔고 사진 선택/);
  assert.doesNotMatch(start,/50건/);
  const pending=renderToStaticMarkup(createElement(photo.PhotoIntake,{balance:true,source:{photos:[{id:'one',url:'data:image/png;base64,abc'}]},disabled:false}));
  assert.match(pending,/50건.*사진 1장 읽기/);
  const rows=Array.from({length:3},(_,index)=>({key:String(index),manual:true,label:'Holding '+index,quantity:'1'}));
  const over=render('review',2,rows);
  assert.match(over,/1개를 제외.*Holding 0/);
  assert.match(over,/<button[^>]*disabled=""[^>]*>3종목 확인 목록에 담기/);
  assert.doesNotMatch(render('review',3,rows),/개를 제외/);
});

test('ready lab price evidence is explicit without claiming all research requirements passed',async()=>{
  const [ui]=await importUiWithPorts(['src/components/holding-analysis-data-panel.tsx'],{
    '@/components/i18n/localized-text':{T:({ko})=>ko},'@/components/holding-analysis-data-form':{HoldingAnalysisDataForm:()=>null},
  });
  const result={state:'ready',entries:[{readiness:{state:'ready'}}]};
  assert.equal(ui.HoldingAnalysisDataPanelView({result}),null);
  const html=renderToStaticMarkup(createElement(ui.HoldingAnalysisDataPanelView,{result,showReadyState:true}));
  assert.match(html,/과거 가격이 준비/);assert.match(html,/각 비교의 계산 가능 여부/);
});

test('all excluded current holdings have a reason while matched return values remain unchanged',()=>{
  const base={legacyBase44Id:null,assetType:'etf',account:'brokerage',market:'korea',currency:'KRW',quantity:10,currentPrice:95,valueKrw:950,priceFetchedAt:'2026-07-08T01:00:00.000Z',priceAsOf:null,priceQuoteType:'live',priceStatus:'ok'};
  const holdings=[{...base,id:'matched',name:'Matched',ticker:'069500'},{...base,id:'unmatched',name:'Missing baseline',ticker:'123456'},{...base,id:'manual-1',name:'No ticker one',ticker:null,assetType:'pension'},{...base,id:'manual-2',name:'No ticker two',ticker:'-',assetType:'pension'}];
  const input={holdings,positionRows:[{id:'snapshot',account:'brokerage',assetId:'matched',legacyAssetId:null,ticker:'069500',assetName:'Matched',assetType:'etf',marketValueKrw:1000,unitPrice:100,closePrice:null,currentPrice:null,fxRate:null,previousFxRate:null}],priceRows:[],baselineDate:'2026-07-07',usdKrwRate:1400,movementCycle:{snapshotDate:'2026-07-08',liveWindowStartAt:new Date('2026-07-07T22:00:00.000Z'),liveWindowEndAt:new Date('2026-07-08T22:00:00.000Z')}};
  const before=structuredClone(input),result=buildCurrentHoldingMovement(input);
  assert.equal(result.includedCount,1);assert.equal(result.excludedCount,3);assert.equal(result.exclusions.length,3);
  assert.deepEqual(result.exclusions.map(row=>row.reason),['missing_baseline_snapshot','missing_quoted_instrument','missing_quoted_instrument']);
  assert.equal(result.changeKrw,-50);assert.equal(result.returnPct,-5);assert.deepEqual(input,before);
});

test('current basket separates offsetting local price and FX moves using the same comparable quantities', async () => {
  const base = {
    assetType: 'etf', account: 'brokerage', quantity: 2, priceStatus: 'ok',
    priceQuoteType: 'live', priceFetchedAt: '2026-07-08T01:00:00Z',
  };
  const usd = { ...base, id: 'us', ticker: 'VOO', name: 'VOO', market: 'us', currency: 'USD', currentPrice: 90, valueKrw: 252000 };
  const krw = { ...base, id: 'kr', ticker: '069500', name: 'KODEX 200', market: 'korea', currency: 'KRW', currentPrice: 105, valueKrw: 210 };
  const input = {
    holdings: [usd, krw], priceRows: [], usdKrwRate: 1400, baselineDate: '2026-07-07',
    movementCycle: {snapshotDate:'2026-07-08',liveWindowStartAt:new Date('2026-07-07T22:00:00Z'),liveWindowEndAt:new Date('2026-07-08T22:00:00Z')},
    positionRows: [usd, krw].map(h => ({ id: h.id + '-prev', assetId: h.id, account: h.account, unitPrice: 100, quantity: 1, fxRate: h.currency === 'USD' ? 1300 : null })),
  };
  const result = buildCurrentHoldingMovement(input);
  assert.deepEqual(result.rows.map(r => [r.priceChangeKrw, r.fxChangeKrw]), [[-26000, 18000], [10, 0]]);
  assert.deepEqual([result.priceChangeKrw, result.fxChangeKrw, result.changeKrw], [-25990, 18000, -7990]);
  const [contract] = await importUiWithPorts(['src/lib/cairn-v2/read-contract.ts'], {});
  const evidence = contract.movementEvidenceRows({holdings: input.holdings, todayMovement: {contributionRows: result.rows, exclusions: result.exclusions}});
  assert.deepEqual(evidence.rows.map(r => [r.ticker,r.priceChangeKrw,r.fxChangeKrw]), [['VOO',-26000,18000], ['069500',10,0]]);
  const partial = buildCurrentHoldingMovement({...input, positionRows: input.positionRows.map(row => ({...row, fxRate:null}))});
  assert.deepEqual([partial.priceChangeKrw, partial.fxChangeKrw, partial.excludedCount], [10, 0, 1]);
  const missing = buildCurrentHoldingMovement({...input, positionRows: []});
  assert.deepEqual([missing.changeKrw, missing.priceChangeKrw, missing.fxChangeKrw], [null, null, null]);
});

test('plan display limits percent precision and uses currency minor units without changing calculation values',async()=>{
  const [values,plan]=await importUiWithPorts(['src/components/cairn-v2/reused/saved-plan-values.ts','src/lib/investment-plan.ts'],{});
  const input={currency:'KRW',amount:100,rows:[{name:'A',value:100,targetBps:5000},{name:'B',value:200,targetBps:5000}]};
  const result=plan.calculatePlan(input),before=structuredClone(result);
  assert.equal(values.planValue(result.rows[0].beforePct),'33.33');
  assert.equal(values.planValue(123456.78,'KRW'),'123,457');assert.equal(values.planValue(1234.5,'USD'),'1,234.50');
  assert.deepEqual(result,before);
});

test('simulation Escape clears inspection once and preserves keyboard focus before allowing an outer close',async()=>{
  const h=hooks();
  const [ui]=await importUiWithPorts(['src/components/simulation/simulation-fan-explorer.tsx'],{...i18n,react:h.react,
    '@/components/simulation/simulation-text':{SimulationText:({ko})=>ko,useSimulationText:()=>ko=>ko}});
  const execution={id:'test',name:'Test',assumptions:{horizon:1},bands:[{stepIndex:0,p10:100,p50:100,p90:100},{stepIndex:1,p10:90,p50:100,p90:110}],samplePaths:[],displayPaths:{horizon:1,pathCount:1,values:[100,105]}};
  const render=()=>{h.begin();return ui.SimulationFanExplorer({execution});};
  const slider=()=>walk(render()).find(node=>node.type==='input'&&node.props.type==='range');
  slider().props.onFocus({currentTarget:{value:'1'}});
  const event=()=>({key:'Escape',prevented:false,stopped:false,preventDefault(){this.prevented=true;},stopPropagation(){this.stopped=true;},currentTarget:{blur(){throw Error('must preserve focus');}}});
  const first=event();slider().props.onKeyDown(first);assert.equal(first.prevented,true);assert.equal(first.stopped,true);
  const second=event();slider().props.onKeyDown(second);assert.equal(second.prevented,false);assert.equal(second.stopped,false);
});

test('a selected simulation path previews a drag and only commits its step on release', async t => {
  const h = hooks();
  const [ui] = await importUiWithPorts(['src/components/cairn-v2/reused/simulation-fan-explorer.tsx'], {
    ...i18n, react:{ ...h.react, useContext:()=>null },
  });
  const execution = { id:'drag', name:'Example', assumptions:{horizon:2},
    bands:[0,1,2].map(stepIndex=>({stepIndex,p10:95,p50:100,p90:105})),
    samplePaths:[], displayPaths:{horizon:2,pathCount:1,values:[100,102,105]} };
  const chart = () => {
    h.begin();
    return walk(ui.SimulationFanExplorer({execution,large:true,mobileReading:true,initialMode:'paths'}))
      .find(row=>row.type==='svg' && row.props.role==='slider').props;
  };
  const globals = ['DOMPoint','requestAnimationFrame','cancelAnimationFrame'];
  const saved = globals.map(key=>Object.getOwnPropertyDescriptor(globalThis,key));
  t.after(()=>globals.forEach((key,i)=>{
    if (saved[i]) Object.defineProperty(globalThis,key,saved[i]);
    else delete globalThis[key];
  }));
  globalThis.DOMPoint = class {
    constructor(x,y) {this.x=x; this.y=y;}
    matrixTransform() {return this;}
  };
  let frame;
  globalThis.requestAnimationFrame = fn=>{frame=fn;return 1;};
  globalThis.cancelAnimationFrame = ()=>{frame=undefined;};
  const touch = clientX=>({isPrimary:true,pointerId:1,pointerType:'touch',button:0,clientY:70,clientX,
    currentTarget:{getScreenCTM:()=>({inverse:()=>({})}),setPointerCapture(){}}});
  chart().onKeyDown({key:'ArrowDown',preventDefault(){},stopPropagation(){}});
  for (const cancel of [true,false]) {
    assert.equal(chart()['aria-valuenow'],2);
    chart().onPointerDown(touch(930));
    chart().onPointerMove(touch(20));
    frame();
    assert.equal(chart()['aria-valuenow'],0);
    if (cancel) chart().onPointerCancel(touch(20));
    else chart().onPointerUp(touch(20));
    assert.equal(chart()['aria-valuenow'],cancel ? 2 : 0);
  }
});

test('beta expanded chart shares path, step and unit with the original graph and inspects the saved path ID',async()=>{
  const h=hooks();
  const [ui]=await importUiWithPorts(['src/components/cairn-v2/reused/simulation-fan-explorer.tsx'],{...i18n,react:{...h.react,useContext:()=>null}});
  const execution={id:'run-A',name:'Test',assumptions:{horizon:2},bands:[
    {stepIndex:0,p10:100,p50:100,p90:100},{stepIndex:1,p10:98,p50:101,p90:104},{stepIndex:2,p10:97,p50:102,p90:106}],
    samplePaths:[{pathIndex:49,points:[100,101,102].map((indexValue,stepIndex)=>({stepIndex,indexValue}))}]};
  const handle={executionId:'persisted-A',model:'bootstrap'};
  const rows=()=>{h.begin();return walk(ui.SimulationFanExplorer({execution,pathDetail:handle,large:true,initialMode:'paths'}));};
  const chart=()=>rows().find(row=>row.type==='svg'&&row.props.role==='slider');
  const key=value=>({key:value,preventDefault(){},stopPropagation(){}});
  chart().props.onKeyDown(key('Home'));
  chart().props.onKeyDown(key('ArrowDown'));
  chart().props.onKeyDown(key('ArrowRight'));
  const unit=()=>rows().find(row=>row.type==='button'&&text(row)==='수익률');
  unit().props.onClick();
  rows().find(row=>row.props['aria-label']==='시뮬레이션 그래프 가로로 확대').props.onClick({currentTarget:{}});
  const expanded=()=>rows().find(row=>row.type?.name==='SimulationLandscape');
  const point=()=>walk(expanded().props.inspector).find(row=>row.type?.name==='SimulationPointDetail');
  assert.deepEqual(point().props,{handle,notice:undefined,pathIndex:49,step:1,indexValue:101});
  assert.equal(unit().props['aria-pressed'],true);
  chart().props.onKeyDown(key('End'));
  assert.equal(point().props.step,2);
  expanded().props.onToggle();
  assert.equal(expanded().props.inspector,false);
  expanded().props.onClose();
  assert.equal(expanded(),undefined);
  assert.equal(chart().props['aria-valuenow'],2);
  assert.equal(unit().props['aria-pressed'],true);
  assert.equal(rows().find(row=>row.props['data-selected-simulation-path']!==undefined).props['data-selected-simulation-path'],49);
});

test('beta Back preserves only local research drafts and never skips a pending owner check', async t=>{
  const location=new URL('https://cairn.invalid/beta/investment-lab?mode=domain&scope=all');
  const window=new EventTarget();
  const stack=[{href:location.href,state:{route:true}}];
  const history={
    get state(){return stack.at(-1).state;},
    replaceState(state,_,href){location.href=href;stack[stack.length-1]={href,state};},
    pushState(state,_,href){location.href=href;stack.push({href,state});},
    back(){stack.pop();location.href=stack.at(-1).href;},
  };
  for(const [name,value] of Object.entries({location,history,window,document:{visibilityState:'visible'}})){
    const old=Object.getOwnPropertyDescriptor(globalThis,name);
    Object.defineProperty(globalThis,name,{value,configurable:true});
    t.after(()=>{if(old)Object.defineProperty(globalThis,name,old);else delete globalThis[name];});
  }
  const h=hooks(), effects=[];
  const [ui]=await importUiWithPorts(['src/components/cairn-v2/use-transient-back.ts'],{
    react:{...h.react,useLayoutEffect:fn=>effects.push(fn)}
  });
  let locked=true,closed=0,dialogFragment,dismiss;
  const render=()=>{h.begin();effects.length=0;dismiss=ui.useTransientBack(true,()=>{if(locked)return false;closed++;},dialogFragment);effects[0]();};
  const open=async()=>{render();const cleanup=effects[1]();await Promise.resolve();return cleanup;};
  const back=pending=>{
    history.back();
    render(); // Next can commit a render before our popstate listener.
    return ui.closeTransientEntry({isTrusted:true,state:history.state,stopImmediatePropagation(){}},pending);
  };
  let cleanup=await open();
  assert.equal(back(false),true);
  assert.equal(closed,0);
  assert.equal(stack.length,2);
  locked=false;
  location.searchParams.set('_labDraft','saved');
  window.dispatchEvent(new Event('cairn:ui-draft'));
  assert.equal(back(false),true);
  assert.equal(location.searchParams.get('_labDraft'),'saved');
  assert.equal(closed,1);
  cleanup();
  cleanup=await open();
  assert.equal(back(true),false);
  cleanup();
  cleanup=await open();
  history.replaceState({route:true},'',location.href+'&_betaRead=different');
  render();
  assert.equal(back(false),false);
  cleanup();

  const home='https://cairn.invalid/beta?mode=domain&scope=all&cashAmountKrw=246800&excludeSell=a&excludeSell=b';
  dialogFragment='#beta-contribution';
  history.replaceState({route:true},'',home+dialogFragment);
  cleanup=await open();
  assert.equal(location.href,home+dialogFragment);
  assert.equal(ui.ownsTransientEntry(),true);
  assert.equal(back(false),true);
  assert.equal(location.href,home);
  cleanup();
  history.replaceState({route:true},'',home+dialogFragment);
  cleanup=await open();
  const beforeClose=closed;
  assert.equal(dismiss(),true);
  assert.equal(location.href,home);
  assert.equal(closed,beforeClose,'keep the modal until the queued traversal completes');
  assert.equal(ui.closeTransientEntry({isTrusted:true,state:history.state,stopImmediatePropagation(){}},false),true);
  assert.equal(closed,beforeClose+1);
  cleanup();
  assert.equal(stack.length,1,'unmount must not schedule another Back');
  assert.equal(location.href,home);
  history.replaceState({route:true},'',home+'#unrelated');
  cleanup=await open();
  assert.equal(back(false),true);
  assert.equal(location.href,home+'#unrelated');
  cleanup();

  // A menu must finish its local Back before handing off to router.push.
  // A delayed session check, rejected close or another route cancels the handoff.
  const destinations=[];
  for (const mode of ['local','pending','unmount','token','address','stale','locked']) {
    const start='https://cairn.invalid/beta/portfolio/holdings/new?scope=account%3Aa';
    history.replaceState({route:true},'',start);
    cleanup=await open();
    const previous=destinations.length;
    locked=mode==='locked';
    if(mode==='stale') {
      history.replaceState({route:true},'',start+'&_betaRead=changed');
      render();
      assert.equal(dismiss(()=>destinations.push('stale')),true);
      cleanup();
      stack.pop();
    } else {
      assert.equal(dismiss(()=>destinations.push('B')),true);
      assert.equal(dismiss(()=>destinations.push('double')),true);
      assert.equal(stack.length,1);
      assert.equal(destinations.length,previous);
      if(mode==='unmount') cleanup();
      if(mode==='address') location.searchParams.set('_betaRead','changed');
      const state=mode==='token'?{cairnReturn:'other'}:history.state;
      const closedBeforePop=closed;
      const local=ui.closeTransientEntry({isTrusted:true,state,stopImmediatePropagation(){}},mode==='pending');
      assert.equal(local,!['pending','token','address'].includes(mode));
      if(mode==='token'||mode==='address') assert.equal(closed,closedBeforePop+1,'drop the stale menu before rechecking');
      if(locked) {locked=false;assert.equal(back(false),true);}
      cleanup();
    }
    assert.equal(stack.length,1);
    assert.deepEqual(destinations,['B'],mode);
  }
});

test('navigation restores list scroll once and only within the matching read context',async()=>{
  const [{ResearchPosition}]=await importUiWithPorts(['src/components/cairn-v2/research-position.ts'],{});
  const positions=new ResearchPosition();
  positions.leave('lab/portfolio:account:A',1688);
  assert.equal(positions.take('lab/portfolio:account:B'),undefined);
  assert.equal(positions.take('lab/portfolio:account:A'),1688);
  assert.equal(positions.take('lab/portfolio:account:A'),undefined);
  positions.navigate('records','assets','A',421);
  positions.navigate('assets','records','A',82);
  assert.equal(positions.restore('records','A'),421);
  assert.equal(positions.restore('records','A'),undefined);
  positions.navigate('records','assets','B',130);
  assert.equal(positions.restore('assets','B'),undefined);
});
test("journal hides only idle completion while pending, missing evidence and failed progress stay visible",async()=>{
  const render=async(initial,failed=false,saved=false)=>{
    const h=hooks([initial,failed]);
    const [ui]=await importUiWithPorts(['src/components/trade-snapshot-status.tsx'],{
      react:h.react,'next/navigation':{useRouter:()=>({})},
      '@/components/i18n/localized-text':{T:({ko})=>ko}
    });
    const node=ui.TradeSnapshotStatus({hideComplete:true,initial,saved});
    h.begin();
    return renderToStaticMarkup(node.type(node.props));
  };
  const result=state=>({state,today:state,ranges:[{status:state,first:'2026-09-01',last:'2026-09-01',count:1}]});
  assert.equal(await render(result('completed')),'');
  assert.equal(await render({state:'unknown',today:'unknown',ranges:[]}),'');
  assert.match(await render(null,true),/반영 상태 조회 실패/);
  assert.match(await render(result('completed'),false,true),/거래 저장 완료/);
  assert.match(await render(result('pending')),/반영 대기/);
  assert.match(await render(result('blocked')),/반영 보류/);
  assert.match(await render({...result('completed'),today:'failed'}),/반영 실패/);
});
