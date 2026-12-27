import assert from 'node:assert/strict';
import {it} from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {importUiWithPorts} from './helpers/import-ui-with-ports.mjs';
import {betaVisualFixture,returnVisualFixture} from './support/beta-visual-fixture.mjs';

it('preserves nearest-day ties and keeps sparse mobile history labels apart', async () => {
  const [history]=await importUiWithPorts(['src/lib/cairn-v2/read-presentation.ts'],{});
  const axis=dates=>history.historyAxis(dates.map(date=>({date})));
  const sparse=axis(['2026-12-27','2026-08-05','2026-08-04','2026-08-05']);
  assert.deepEqual(sparse.mobileLabels(252,true),['2026-08-04','2026-12-27']);
  assert.equal(sparse.nearest(sparse.start+.5),'2026-08-04');
  assert.equal(sparse.nearest(sparse.start+.51),'2026-08-05');
  assert.equal(sparse.nearest(sparse.end+1),'2026-12-27');
  const even=axis(['2026-01-01','2026-01-03','2026-01-05']);
  assert.deepEqual(even.mobileLabels(240,true),even.dates);
  assert.deepEqual(even.mobileLabels(90,true),['2026-01-01','2026-01-05']);
  assert.deepEqual(axis([]).mobileLabels(240,true),[]);
});

it('compares exactly the saved records in the live calendar window, even with a saved value on the live date', async () => {
  const context = {mode:'domain',scope:'all',currency:'KRW',fixture:'standard'};
  const prefs = {metric:'value',period:'1M',historyDate:null,setPeriod(){},setMetric(){},setHistoryDate(){}};
  const [ui,history] = await importUiWithPorts([
    'src/components/cairn-v2/history-detail.tsx','src/lib/cairn-v2/read-presentation.ts',
  ],{
    '@/components/cairn-v2/v28-history': { V28History: () => assert.fail('Mobile example chart must not replace saved account history') },
    'next/link':{default:({href,children})=>React.createElement('a',{href},children)},
    '@/components/recovery/recovery-notice':{RecoveryNotice:({kind})=>React.createElement("div",{"data-recovery":kind})},
    '@/components/cairn-v2/beta-provider':{useBetaPreferences:()=>prefs,useBetaReadFreshness:()=>null,useBetaExistingCrudAvailable:()=>false},
    '@/components/cairn-v2/home-performance':{requestPerformance:assert.fail,usePeriodPerformance:()=>null,PerformanceStatus:()=>null,PerformanceSeries:React.createContext(null).Provider},
    '@/components/cairn-v2/beta-charts':{HistoryChart:()=>null,historyRows:(view,period)=>history.historyRows(view,period)},
  });
  const saved=(date,valueKrw)=>({date,valueKrw,source:'varda_daily_snapshot_v1',rowKind:'complete',account:'retirement'});
  const view={history:[saved('2026-10-02',1),saved('2026-10-03',100),saved('2026-11-03',150)],
    totalKrw:999,scopeLabel:'Retirement',
    domain:{state:'ready',valueState:'ready',historyState:'ready',historyDisplayCurrency:'KRW',refreshedAt:'2026-11-03T01:00:00Z'}};
  const render=()=>renderToStaticMarkup(React.createElement(ui.HistoryDetail,{view,context}));
  let html=render();
  assert.match(html,/data-history-selected-value="true">999/);
  assert.match(html,/현재 평가 · 아직 저장되지 않음/);
  assert.match(html,/data-history-period-change="true">\+50/);
  assert.match(html,/2026\.10\.03<\/time> – <time[^>]*>2026\.11\.03<\/time><span>저장 기록 2건/);
  assert.doesNotMatch(html,/기존 이력|해당 날짜의 저장 행 없음|저장된 원래 금액|저장된 평가 확인/);
  view.history.pop();
  html=render();
  assert.match(html,/기간 비교 보류/);
  assert.match(html,/저장 기록 1건/);
  assert.doesNotMatch(html,/—<small>원|2026\.10\.02/);
  view.history=[];
  view.domain.historyState='empty';
  assert.match(render(),/저장 기록 0건/);
  view.domain.historyState='unavailable';
  view.domain.historyReadStatus='unavailable';
  html=render();
  assert.match(html,/data-history-selected-value="true">999/);
  assert.match(html,/저장 기록 조회 불가/);
  assert.match(html,/기간 비교 보류/);
  assert.match(html,/data-recovery="retry"/);
  assert.doesNotMatch(html,/저장 기록 0건/);
});

it('reports a global event cap separately from selected-day missing evidence and keeps the admitted account link', async () => {
  const account='11111111-1111-4111-8111-111111111111';
  const context={mode:'domain',scope:'account:'+account,currency:'USD',fixture:'standard'};
  const date='2026-11-10';
  const [ui,events]=await importUiWithPorts(['src/components/cairn-v2/beta-events.tsx','src/lib/cairn-v2/event-contract.ts'],{
    'next/link':{default:({href,children})=>React.createElement('a',{href},children)},
    'next/navigation':{useRouter:()=>({}),useSearchParams:()=>new URLSearchParams({...context,date})},
    '@/components/cairn-v2/beta-provider':{useBetaReadFreshness:()=>null},
    '@/components/cairn-v2/beta-shell':{BetaShell:({children})=>children},
  });
  const base={...events.blankEvents(context,date,'idle',''),queryKey:events.eventKey(context,date),scopes:[{key:context.scope}]};
  const record={eventDate:'2026-11-11',eventKind:'trade',eventType:'buy',accountName:'Retirement',accountCode:'ira',
    recordedAt:null,ticker:'XX',assetName:'Example',assetReferenceStatus:'linked',correctionStatus:'none',
    evidenceStatus:'partial',missingFields:[],amountKrw:100,quantityDelta:2};
  const render=(rows,limited=false,admitted=true)=>{
    const read=events.adaptEvents({...base,scopes:admitted?base.scopes:[]},{state:'partial',rowLimitExceeded:limited,events:rows});
    return renderToStaticMarkup(React.createElement(ui.BetaEvents,{read}));
  };
  const capped=render([record],true);
  assert.match(capped,/최근 100건에서 이날 기록을 찾지 못했어요/);
  assert.match(capped,new RegExp('/beta/portfolio/ledger\\?[^"]*accountId='+account));
  assert.doesNotMatch(capped,/아래 누락|근거를 확인해 주세요|Example|↗/);
  assert.doesNotMatch(render([record]),/최근 100건에서 이날|아래 누락|근거를 확인해 주세요/);
  assert.doesNotMatch(render([record],true,false),/portfolio\/ledger/);
  const selected={...record,eventDate:date};
  assert.match(render([selected],true),/이날 기록 1건의 근거를 확인해 주세요/);
  assert.doesNotMatch(render([record,{...selected,evidenceStatus:'complete'}]),/근거를 확인해 주세요/);
});

it('anchors all-time returns at the first reviewed mark, keeping genuine gaps and independent sources', async () => {
  const [ui, {reviewedValues}] = await importUiWithPorts([
    'src/components/cairn-v2/home-performance.tsx', 'src/lib/cairn-v2/reviewed-history-series.ts',
  ], {'@/components/cairn-v2/beta-provider': {useBetaPreferences: () => null}});
  const points = [null, 0, null, 125].map((valueKrw, i) => ({date:'2024-05-1'+i, valueKrw}));
  for (const materialized of [true, false]) {
    const review = {materialized, startDate:points[0].date, endDate:points.at(-1).date, points};
    const domain = {accountHistoryReview:review, historyRecords:[]};
    const history = reviewedValues([], review);
    const first = () => ui.earliestPerformanceDate({history, domain}, '2024-05-15');
    assert.equal(first(), '2024-05-10');
    assert.equal(ui.earliestPerformanceDate({history, domain}, '2024-05-09'), undefined);
    domain.recoveredReturn = {baseDate:'2024-05-08'};
    assert.equal(first(), '2024-05-08');
    domain.historyRecords.push({source:'saved_source:native',snapshotDate:'2024-05-06'});
    assert.equal(first(), '2024-05-05');
    history.unshift({source:'daily',date:'2024-05-04',valueKrw:80});
    assert.equal(first(), '2024-05-04');
  }
});

it('refreshes a visible return chart after the Korean close with a bounded late-job retry', async () => {
  const [ui] = await importUiWithPorts(['src/components/cairn-v2/home-performance.tsx'], {
    '@/components/cairn-v2/beta-provider': {useBetaPreferences: () => null},
  });
  const next = (at, missing) => new Date(ui.nextPerformanceReadAt(new Date(at), missing)).toISOString();
  assert.equal(next('2026-11-24T06:59:00+09:00', true), '2026-11-23T22:05:00.000Z');
  assert.equal(next('2026-11-24T07:05:00+09:00', true), '2026-11-23T23:05:00.000Z');
  assert.equal(next('2026-11-24T08:05:00+09:00', true), '2026-11-24T15:00:00.000Z');
  assert.equal(next('2026-11-24T06:59:00+09:00', false), '2026-11-23T22:05:00.000Z');
  assert.equal(next('2026-11-24T07:05:00+09:00', false), '2026-11-24T15:00:00.000Z');
});

it('selects a calendar year ending on the last recorded day, including through a leap year', async () => {
  const [history, returns] = await importUiWithPorts(['src/lib/cairn-v2/read-presentation.ts', 'src/lib/cairn-v2/history-return.ts'], {});
  const dates = ['2022-10-01','2023-02-27','2023-02-28','2023-08-20','2024-02-29'];
  const view = {history:dates.map(date => ({date}))};
  assert.deepEqual(history.historyRows(view, '1Y').map(row => row.date), dates.slice(2));
  assert.deepEqual(history.historyRows(view, 'ALL').map(row => row.date), dates);
  assert.equal(history.historyWindowStart('2026-02-28','1Y'), '2025-02-28');
  const context = {mode:'domain',scope:'account:owned',currency:'KRW',fixture:'standard'};
  const hint = {period:'1Y',metric:'return'};
  const url = new URL(returns.historyDisplayReturnHref(context, hint), 'https://example.invalid');
  assert.equal(returns.parseHistoryDisplayReturn(url.searchParams, context).period, '1Y');
});

it('zooms the cumulative return without rebasing or joining an unverified interval', async () => {
  const [ui] = await importUiWithPorts(['src/components/cairn-v2/home-performance.tsx'], {
    '@/components/cairn-v2/beta-provider': {useBetaPreferences: () => null},
  });
  const start='2026-07-26', end='2026-11-23';
  const data={range:{start,end},basis:'invested_assets_excluding_cash',currency:'KRW',points:[
    {date:start,segment:start,dailyReturnPct:null,returnPct:0},
    {date:'2026-09-14',segment:null,dailyReturnPct:null,returnPct:null},
    {date:'2026-11-22',segment:start,dailyReturnPct:null,returnPct:10},
    {date:end,segment:start,dailyReturnPct:1,returnPct:11.1,liveAsOf:'2026-11-23T05:00:00Z'},
  ],gaps:[{start:'2026-09-14',end:'2026-09-14',reason:'trade'},
    {start:'2026-10-19',end:'2026-10-24',reason:'valuation'}]};
  for(const period of ['1M','3M','6M','1Y','ALL']) {
    const moneyWeighted={standard:{status:'ready',annualizedReturnPct:12}};
    const scoped=ui.visiblePerformance({...data,moneyWeighted},period);
    assert.equal(scoped.moneyWeighted,scoped.range.start===start?moneyWeighted:undefined);
    const visible=ui.visiblePerformance(data,period);
    assert.equal(visible.points.at(-1), data.points.at(-1));
    assert.equal(visible.points.at(-1).segment,start);
    assert.equal(visible.points.at(-1).returnPct,11.1);
    assert.equal(visible.points.at(-2).returnPct,10);
    if(period==='1M') {
      assert.deepEqual(visible.gaps,[{start:'2026-10-23',end:'2026-10-24',reason:'valuation'}]);
      assert.equal(visible.points[0].date,'2026-11-22');
    } else assert.equal(visible.points.find(point=>point.date==='2026-09-14').returnPct,null);
  }
  assert.equal(data.gaps[1].start,'2026-10-19');
});

it('keeps linked performance, daily evidence, and separately saved returns distinct in the history detail', async () => {
  const account = '11111111-1111-4111-8111-111111111111';
  const context = {mode:'domain',scope:'account:'+account,currency:'USD',fixture:'standard'};
  const dates = ['2026-11-15','2026-11-16','2026-11-17'];
  const data = {
    basis:'invested_assets_excluding_cash', currency:'KRW', includesCarriedMarks:true,
    range:{start:dates[0],end:dates[2]},
    points:[
      {date:dates[0],segment:dates[0],dailyReturnPct:null,returnPct:0},
      {date:dates[1],segment:dates[0],dailyReturnPct:2.5,returnPct:2.5},
      {date:dates[2],segment:null,dailyReturnPct:null,returnPct:null},
    ],
    gaps:[{start:dates[2],end:dates[2],reason:'trade'}],
  };
  const prefs = {metric:'return',period:'ALL',historyDate:null,setPeriod(){},setMetric(){},setHistoryDate(){}};
  let performance = {status:'ready',data,retry(){}};
  const [ui, history, fixtures, contract] = await importUiWithPorts([
    'src/components/cairn-v2/history-detail.tsx','src/lib/cairn-v2/read-presentation.ts',
    'src/lib/cairn-v2/fixtures.ts','src/lib/cairn-v2/read-contract.ts',
  ],{
    '@/components/cairn-v2/v28-history': { V28History: () => assert.fail('Mobile example chart must not replace saved account history') },
    'next/link':{default:({href,children})=>React.createElement('a',{href},children)},
    '@/components/recovery/recovery-notice':{RecoveryNotice:()=>null},
    '@/components/cairn-v2/beta-provider':{useBetaPreferences:()=>prefs,useBetaReadFreshness:()=>null,useBetaExistingCrudAvailable:()=>false},
    '@/components/cairn-v2/home-performance':{
      requestPerformance:assert.fail,
      PerformanceSeries:React.createContext(null).Provider,
      usePeriodPerformance:()=>performance,PerformanceStatus:()=>React.createElement('p',{role:'status'},'다시 조회'),
    },
    '@/components/cairn-v2/beta-charts':{HistoryChart:()=>null,historyRows:(view,period)=>history.historyRows(view,period)},
  });
  const view = betaVisualFixture(fixtures.getFixtureView({...context,scope:'all'}),contract.blankDomainView('ready',''));
  view.history = [{date:dates[1],valueKrw:41000,exampleReturnPct:99,source:'saved'}];
  view.domain.historyState = 'ready';
  const render = () => renderToStaticMarkup(React.createElement(ui.HistoryDetail,{context,view}));
  let html = render();
  assert.match(html,/원화 기준/); assert.match(html,/2026-11-15 기준 누적 수익률/);
  assert.match(html,/금액가중수익률 · XIRR/);
  const standard={status:'ready',annualizedStatus:'short_period',cumulativeReturnPct:1.234,annualizedReturnPct:null};
  performance={...performance,data:{...data,moneyWeighted:{standard}}};
  assert.match(render(),/누적 MWR<\/dt><dd>\+1\.23%/);
  assert.match(render(),/연환산 XIRR<\/dt><dd>365일부터/);
  performance={...performance,data};
  assert.match(html,/일간 수익률<\/span><strong>\+2\.50%<\/strong>/); assert.match(html,/이전에 확인한 평가액/);
  assert.match(html,/\/beta\/history\/events\?[^"]*date=2026-11-16/); assert.match(html,/currency=USD/);
  assert.match(html,/기존 저장·복구 수익률 보기/); assert.doesNotMatch(html,/99\.00/);
  prefs.historyDate = dates[2];
  html = render();
  assert.match(html,/일간 수익률<\/span><strong>—<\/strong>/); assert.match(html,/보유 수량 변화와 매매 기록을 맞출 수 없어요/);
  assert.match(html,new RegExp('/beta/portfolio/ledger\\?[^"]*accountId='+account));
  assert.doesNotMatch(html,/history\/events|2026-11-15 기준 누적 수익률/);
  prefs.historyDate = null;
  data.range.end = '2026-11-18';
  data.includesClosingFx = true;
  data.points.push({date:data.range.end,segment:dates[0],dailyReturnPct:null,returnPct:4.5,estimatedFx:true,
    liveAsOf:'2026-11-18T16:12:00Z'});
  html = render();
  assert.match(html,/2026\.11\.18/); assert.match(html,/\+4\.50%/); assert.match(html,/일간 수익률<\/span><strong>—<\/strong>/);
  assert.match(html,/누적 변화만 확인/); assert.match(html,/평가 환율을 적용한 추정치/);
  assert.match(html,/잠정 수익률 · 평가 시각/); assert.match(html,/11\.19 01:12 KST/);
  delete data.points.at(-1).liveAsOf;
  data.points.at(-1).returnPct=4.75;
  html=render();
  assert.match(html,/2026\.11\.18/); assert.match(html,/\+4\.75%/); assert.doesNotMatch(html,/잠정 수익률/);
  performance = {status:'error',data:null,retry(){}};
  html = render();
  assert.match(html,/다시 조회/); assert.match(html,/히스토리 기간/); assert.match(html,/히스토리 보기/);
  assert.doesNotMatch(html,/data-history-selected-value|일간 수익률/);
});

it('keeps required heatmap weights when the full-app visual fixture is serialized',async()=>{
  const [fixtures,contract]=await importUiWithPorts(['src/lib/cairn-v2/fixtures.ts','src/lib/cairn-v2/read-contract.ts'],{});
  const base=fixtures.getFixtureView({mode:'domain',scope:'all',currency:'KRW',fixture:'standard'});
  const view=JSON.parse(JSON.stringify(betaVisualFixture(base,contract.blankDomainView('ready',''))));
  assert.ok(view.domain.heatmap.history.rows.length>0);
  for(const row of view.domain.heatmap.history.rows){
    assert.ok(Number.isFinite(row.currentWeight),'required numeric field must survive JSON serialization');
    assert.equal(row.currentWeight,base.rows.find(item=>item.key===row.holdingId).weightPct);
  }
});

const elements = tree => !tree || typeof tree !== 'object' ? [] : Array.isArray(tree) ? tree.flatMap(elements) : [tree,...elements(tree.props?.children)];
it('leaves missing return dates blank even when the next measured close shares the same capital base',async()=>{
  const point = (day, returnPct, dailyReturnPct, base) => ({
    date:'2026-11-'+day, returnPct, dailyReturnPct, segment:base && '2026-11-'+base,
  });
  const data = {basis:'invested_assets_excluding_cash',currency:'KRW',gaps:[],points:[
    point('10',0,null,'10'),point('11',1,1,'10'),point('12',null,null,null),
    point('13',2,null,'10'),point('14',null,null,null),point('15',0,null,'15'),
    point('16',-3,-3,'15'),point('17',null,null,null),point('18',1,null,'15'),
    point('19',null,null,null),
  ]};
  let selected=null;
  const [ui]=await importUiWithPorts(['src/components/cairn-v2/beta-charts.tsx'],{
    react:{useContext:()=>null,useId:()=>'period',useRef:current=>({current}),useState:initial=>[initial,()=>{}]},
    '@/components/i18n/locale-provider':{useI18n:()=>({locale:'ko',t:ko=>ko})},
    'next/dynamic':{default:()=>()=>null},
    '@/components/use-measured-plot':{useMeasuredPlot:()=>[{width:330,height:180},()=>{}]},
    '@/components/cairn-v2/beta-provider':{useBetaPreferences:()=>({metric:'return',period:'1M',historyDate:selected,setHistoryDate:date=>{selected=date;}})},
    '@/components/cairn-v2/home-performance':{usePeriodPerformance:()=>({status:'ready',data}),PerformanceCaption:()=>null,PerformanceStatus:()=>null},
  });
  const view={history:[],domain:{state:'ready',historyState:'unavailable',recoveredReturn:{}}};
  const render=()=>elements(ui.HistoryChart({view,compact:true,interactive:true,currency:'USD'}));
  const initial=render();
  assert.equal(initial.filter(node=>node.type==='line' && node.props.y1!==node.props.y2 &&
    node.props.x1!==node.props.x2).length,0,'no diagonal line may span an unobserved date');
  assert.equal(initial.find(node=>node.type==='svg').props['aria-label'].includes('2026-11-18'),true);
  assert.equal(initial.filter(node=>node.props?.['data-history-line'] && node.props.d.includes(' L')).length,2);
  assert.equal(initial.filter(node=>node.props?.['data-history-line']).length,4,'show both valid stretches and the two independent observation points');
  initial.find(node=>node.type==='svg').props.onKeyDown({key:'End',preventDefault(){}});
  assert.equal(selected,'2026-11-19');
  assert.equal(render().some(node=>node.props?.['data-observed-date']==='2026-11-19'),false);
  const live = { ...point('19',3,1.98,'15'), liveAsOf:'2026-11-19T15:11:00Z' };
  data.points[data.points.length-1] = live;
  const preview=render();
  assert.equal(preview.filter(node=>node.props?.['data-observed-date']===live.date).length,1);
  assert.equal(preview.filter(node=>node.type==='path' && node.props.strokeDasharray==='3 4').length,1);
  assert.match(preview.find(node=>node.type==='svg').props['aria-label'],/잠정 수익률 3\.00% · 11\.20 00:11 KST/);
  data.points[data.points.length-2] = point('18',null,null,null);
  assert.equal(render().filter(node=>node.type==='path' && node.props.strokeDasharray==='3 4').length,0);
  data.points[data.points.length-2] = point('18',2,null,'15');
  data.points[data.points.length-1] = point('19',3.5,1.47,'15');
  const finalized=render();
  assert.equal(finalized.filter(node=>node.type==='path' && node.props.strokeDasharray==='3 4').length,0);
  assert.equal(finalized.filter(node=>node.props?.['data-observed-date']===live.date).length,1);
  assert.equal(finalized.some(node=>node.props?.['data-live-as-of']),false);
});
it('reprojects history into measured dimensions while retaining null breaks and date navigation',async()=>{
  let size={width:320,height:220}, selected=null;
  const [ui] = await importUiWithPorts(['src/components/cairn-v2/beta-charts.tsx'],{
    react:{useContext:()=>null,useId:()=> 'chart',useRef:current=>({current}),useState:initial=>[initial,()=>{}]},'next/dynamic':{default:()=>()=>null},
    '@/components/use-measured-plot':{useMeasuredPlot:()=>[size,()=>{}]},
    '@/components/cairn-v2/beta-provider':{useBetaPreferences:()=>({metric:'value',period:'ALL',historyDate:selected,setHistoryDate:date=>{selected=date;}})},
  });
  const view={history:[{date:'2026-10-01',valueKrw:100},{date:'2026-10-02',valueKrw:110},{date:'2026-10-03',valueKrw:null},{date:'2026-10-04',valueKrw:105}],domain:{state:'ready',historyState:'ready'}};
  const render=()=>elements(ui.HistoryChart({view}));
  for(const dimensions of [{width:320,height:220},{width:900,height:300}]){
    size=dimensions; const tree=render(), svg=tree.find(e=>e.type==='svg');
    assert.equal(svg.props.viewBox,`0 0 ${size.width} ${size.height}`);
    const paths=tree.filter(e=>e.type==='path'&&e.props.fill==='none');assert.equal(paths.length,2,'null day must split the financial series');
    const areas=tree.filter(e=>e.type==='path'&&e.props.fill!=='none');assert.equal(areas.length,1,'only the two adjacent observations have a filled area');
    const last=tree.find(e=>e.type==='circle');assert.equal(last.props.cx,size.width-8);assert.equal(Number(last.props.r),3);
    svg.props.onPointerDown({clientX:16,currentTarget:{getBoundingClientRect:()=>({left:8,width:size.width}),setPointerCapture:()=>{}},pointerId:1});
    assert.equal(selected,'2026-10-01');
    render().find(e=>e.type==='svg').props.onKeyDown({key:'ArrowRight',preventDefault:()=>{}});
    assert.equal(selected,'2026-10-02');selected=null;
    const detail=elements(ui.HistoryChart({view,detailDate:'2026-10-04'})).find(e=>e.type==='svg').props;
    const touch={pointerType:'touch',pointerId:2,clientX:16,clientY:60,
      currentTarget:{getBoundingClientRect:()=>({left:8,width:size.width}),setPointerCapture(){}}};
    detail.onPointerDown(touch);
    detail.onPointerMove({...touch,clientY:20});
    detail.onPointerUp({...touch,clientY:20});
    assert.equal(selected,null,'vertical scrolling must not select a different date');
    detail.onPointerDown(touch);
    detail.onPointerUp(touch);
    assert.equal(selected,'2026-10-01','a tap still selects a date');selected=null;
  }
});

it('reprojects recovered returns without joining missing days or changing their values',async()=>{
  let size={width:300,height:185}, chosen=null;
  const [ui]=await importUiWithPorts(['src/components/return-timeline-chart.tsx'],{
    react:{useState:initial=>[initial,()=>{}]},
    '@/components/use-measured-plot':{useMeasuredPlot:()=>[size,()=>{}]},
  });
  for(const dimensions of [{width:300,height:185},{width:960,height:300}]){
    size=dimensions;
    const tree=elements(ui.ReturnTimelineChart({...returnVisualFixture,onSelect:date=>{chosen=date;}}));
    const svg=tree.find(e=>e.type==='svg');assert.equal(svg.props.viewBox,`0 0 ${size.width} ${size.height}`);
    assert.equal(tree.filter(e=>e.props?.['data-return-series']==='recoveredPct').length,2);
    const gap=tree.find(e=>e.type==='rect');assert.ok(gap.props.x>=14&&gap.props.x+gap.props.width<=size.width-14);
    svg.props.onPointerDown({type:'pointerdown',clientX:size.width-14,currentTarget:{getBoundingClientRect:()=>({left:0,width:size.width})}});
    assert.equal(chosen,'2026-10-04');
    const missing=elements(ui.ReturnTimelineChart({...returnVisualFixture,selectedDate:'2026-10-02'}));
    assert.ok(missing.some(e=>e.type==='strong'&&e.props.children==='종가 미확인'));
  }
});
