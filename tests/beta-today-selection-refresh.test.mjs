import assert from 'node:assert/strict';
import { it } from 'node:test';
import { importUiWithPorts } from './helpers/import-ui-with-ports.mjs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { reconcileManualCarryWithClose } from '../src/lib/portfolio-dashboard-manual-carry.ts';

const [{ HomeToday }, { investmentDay }] = await importUiWithPorts(['src/components/cairn-v2/home-today.tsx', 'src/lib/cairn-v2/investment-day.ts'], {
  '@/components/cairn-v2/home-impact': { impactTypes: ['price', 'fx'], impactNames: { price: '가격', fx: '환율' } },
});
const movementView = (movement, fxRate = 1300, state = 'ready') => ({
  rows: [], domain: { state, currentHoldingMovement: movement, moneyBasis: { dashboard: { usdKrwRate: fxRate } } },
});
const domainContext = { mode: 'domain', scope: 'account:qa', currency: 'KRW', cashAmountKrw: '750000' };
const homeMarkup = (view, currency = 'KRW') => renderToStaticMarkup(createElement(HomeToday, { view, currency, context: {...domainContext, currency} }));

it('shows broker equivalents once and keeps unpriced sales separate from a verified zero', async () => {
  const [{RealizedProfitResult}] = await importUiWithPorts(['src/components/cairn-v2/realized-profit-section.tsx'], {});
  const summary = {total:null,verifiedSubtotal:null,through:'2025-05-15',sales:2,valued:0,missingCostSales:2,scopeComplete:false,fees:'separate'};
  const broker = [{accountLabel:'Account',startDate:'2025-04-01',endDate:'2025-05-15',subtotalKrw:'18000',domesticKrw:'10000',overseasUsd:'6.50',overseasBrokerKrw:'8000',
    months:[{month:'2025-04',domesticKrw:'10000',overseasUsd:'6.50',overseasBrokerKrw:'8000'}, {month:'2025-05',domesticKrw:null,overseasUsd:'0',overseasBrokerKrw:null}]}];
  const markup = (ledger, currency) => renderToStaticMarkup(createElement(RealizedProfitResult, {data:{scope:'all',broker,ledger:{KRW:ledger,USD:ledger}},currency}));
  const account = markup(summary, 'KRW');
  assert.match(account,/\+18,000원/); assert.match(account,/\+6\.50 USD/); assert.match(account,/\+8,000원/);
  assert.match(account,/취득원가 미확인 2건/); assert.match(account,/2025-05<\/th><td>—<\/td><td><span[^>]*>0\.00 USD/);
  assert.match(account,/거래 원장 계산분<\/h4><strong>—<\/strong>/);
  const mixed = markup({...summary,sales:6,valued:1,missingCostSales:3,missingProceedsSales:1,missingFxSales:1,verifiedSubtotal:"0"},"KRW");
  assert.match(mixed,/취득원가 미확인 3건.*체결대금 미확인 1건.*환율 미확인 1건/);
  assert.match(markup({...summary,total:'0',valued:2,missingCostSales:0,scopeComplete:true}, 'USD'),/거래 원장 계산분<\/h4><strong><span[^>]*>0\.00 USD/);
  const partial = markup({...summary,verifiedSubtotal:'20',valued:1,missingCostSales:1}, 'KRW');
  assert.match(partial,/\+20원/); assert.match(partial,/확인분 소계/);
  assert.match(markup({...summary,sales:0,missingCostSales:0}, 'KRW'),/원장 매도 내역 확인 필요/);
});

it('includes an unchanged dated manual mark in the verified account value while preserving the quoted subset', async () => {
  const cutoffDate = '2026-11-25', source = 'varda_manual_daily_snapshot', account = 'brokerage', currency = 'KRW';
  const holdings = [
    {id:'etf',name:'ETF',quantity:1,valueKrw:900,account,currency},
    {id:'gold',name:'금현물',quantity:2,currentPrice:500,valueKrw:1000,priceSource:'manual_entry',priceQuoteType:'manual_valuation',
      priceStatus:'stored_manual',priceAsOf:'2026-11-23T15:00:00Z',account,currency,ticker:null,market:'korea',assetType:'commodity'},
  ];
  const positions = holdings.map(h => ({assetId:h.id,account,currency,source,snapshotDate:cutoffDate,quantity:h.quantity,
    marketValueKrw:1000,unitPrice:h.id==='gold'?500:1000,fxRate:1,priceSource:h.priceSource,priceBasis:h.id==='gold'?'manual_current':'close'}));
  const exclusion = {holdingId:'gold',subject:'holding',reason:'missing_quoted_instrument',assetName:'금현물'};
  const movement = {excludedCount:1,includedCount:1,exclusions:[exclusion],partial:true,changeKrw:-100,returnPct:null,
    basis:"execution_adjusted_price_fx",quantityChangeKrw:0,
    rows:[{holdingId:"etf",previousValueKrw:1000,changeKrw:-100,tradeFlowKrw:0}],
    previousValueKrw:1000,priceChangeKrw:-100,fxChangeKrw:0};
  const input = {holdings,positions,movement,closingRows:[{account,snapshotDate:cutoffDate,source,totalMarketValue:2000}],
    accounts:[account],assets:holdings,now:new Date("2026-11-25T01:00:00Z"),tradedAssetIds:[],
    cutoffDate,cycleStart:new Date('2026-11-24T22:00:00Z'),hasCycleEvents:false};
  const view = movementView(movement);
  Object.assign(view.domain, {manualCarryClose:reconcileManualCarryWithClose(input),valueState:'ready',refreshedAt:'2026-11-25T01:00:00Z'});
  view.totalKrw=1900;
  const estimate = investmentDay(view);
  assert.equal(estimate.scope, "estimated");
  assert.equal(estimate.previousValueKrw, 2000);
  assert.equal(estimate.subtotalReturnPct, -10);
  assert.equal(estimate.returnPct, -5);
  assert.deepEqual(estimate.manualMarks, [{holdingId:"gold",name:"금현물",priceAsOf:holdings[1].priceAsOf,
    previousValueKrw:1000,valueKrw:1000,canEditGoldPrice:true}]);
  const reviewed = valueKrw => investmentDay({...view,domain:{...view.domain,accountHistoryReview:{points:[{date:cutoffDate,valueKrw}]}}});
  assert.equal(reviewed(2000).scope, "estimated");
  assert.equal(reviewed(2100).scope, "partial");
  assert.match(homeMarkup(view),/-5\.00%/);
  const [{TodayDetail}, {MovementJourney}] = await importUiWithPorts([
    'src/components/cairn-v2/today-detail.tsx', 'src/components/cairn-v2/v38-movement-journey.tsx',
  ], {
    'next/link': { default: () => null },
    '@/components/cairn-v2/beta-provider': { useBetaReadFreshness: () => null, useBetaPreferences: () => ({reduceEffects:true}) },
    '@/components/cairn-v2/home-impact': { impactTypes: ['price', 'fx'], impactNames: { price: '가격', fx: '환율' } },
    '@/components/cairn-v2/use-mobile-card-flight': {useMobileCardFlight:()=>()=>{}},
    '@/components/cairn-v2/v16-home-flow': {HomeFlow:()=>null},
    '@/components/cairn-v2/v16-home-summary': {rankedDailyMovements:()=>[],dailyMovements:()=>[]},
    '@/components/recovery/recovery-return': {RecoveryJourneyLink:()=>null},
  });
  const context = {...domainContext,currency:'USD'};
  const manualView = {...view,domain:{...view.domain,currentHoldingMovement:{...movement,rows:[]}}};
  for (const [element, fragment] of [
    [createElement(HomeToday,{view,context,currency:'USD'}),''],
    [createElement(HomeToday,{view,context,currency:'USD',onMobileDetail:()=>{}}),''],
    [createElement(TodayDetail,{view:manualView,context}),'#beta-today'],
    [createElement(TodayDetail,{view:manualView,context,contributorsOnly:true}),'#beta-contributors'],
    [createElement(MovementJourney,{view:manualView,context}),'#beta-movement'],
  ]) {
    const markup = renderToStaticMarkup(element);
    const href = markup.match(/href="([^"]+)"[^>]*>금현물 11\.24 확인가 적용 · 추정<\/a>/)?.[1];
    assert.ok(href, fragment);
    const destination = new URL(href.replaceAll('&amp;','&'), 'https://test.invalid');
    assert.equal(destination.pathname,'/portfolio/holdings');
    assert.equal(destination.searchParams.get('action'),'manual-gold');
    assert.equal(destination.searchParams.get('scope'),context.scope);
    const back = new URL(decodeURIComponent(destination.hash.split('=')[1]),destination.origin);
    assert.equal(back.pathname,'/beta');
    assert.equal(back.hash,fragment);
    for(const key of ['scope','currency','cashAmountKrw']) assert.equal(back.searchParams.get(key),context[key]);
  }
  for (const patch of [{ticker:'GOLD'}, {account:'other'}, {market:'us'}, {assetType:'etf'}]) {
    const close = reconcileManualCarryWithClose({...input,assets:[holdings[0],{...holdings[1],...patch}]});
    const markup = homeMarkup({...view,domain:{...view.domain,manualCarryClose:close}});
    assert.match(markup,/금현물 11\.24 확인가 적용 · 추정/);
    assert.doesNotMatch(markup,/manual-gold/);
  }
  assert.match(homeMarkup(view),/-100원/);
  const added = reconcileManualCarryWithClose({...input,hasCycleEvents:true,tradedAssetIds:['etf'],
    holdings:[{...holdings[0],quantity:2,valueKrw:1800},holdings[1]],
    movement:{...movement,basis:"execution_adjusted_price_fx",quantityChangeKrw:900,
      rows:[{...movement.rows[0],tradeFlowKrw:900,execution:{openingQuantity:1,boughtQuantity:1,soldQuantity:0}}]}});
  assert.deepEqual(added,{cutoffDate,previousValueKrw:2000,valueKrw:2800,manualNames:["금현물"],manualMarks:estimate.manualMarks});
  view.totalKrw=1800;
  const partial = investmentDay(view);
  assert.equal(partial.scope, "partial");
  assert.equal(partial.previousValueKrw, 1000);
  assert.equal(partial.returnPct, -10);
  const mobile = renderToStaticMarkup(createElement(HomeToday, {view:movementView(movement, null),currency:"USD",onMobileDetail:()=>{}}));
  for (const label of ["오늘 투자손익 소계", "비교 1종목 · 제외 1종목", "변동률은 원화 기준", "환산 환율 확인 필요", "-10.00%"]) assert.ok(mobile.includes(label), label);
  assert.match(homeMarkup(view),/-10\.00%/);
  assert.match(homeMarkup(view),/소계/);
  assert.doesNotMatch(homeMarkup(view),/확인가 적용|manual-gold/);
  const second = {...holdings[1], id:'other-manual',name:'기타 실물자산',priceAsOf:'2026-11-23T14:59:59Z'};
  const both = {...input, assets:[...holdings,second], holdings:[...holdings,second], positions:[...positions,{...positions[1],assetId:second.id}],
    closingRows:[{...input.closingRows[0],totalMarketValue:3000}],
    movement:{...movement,excludedCount:2,exclusions:[exclusion,{...exclusion,holdingId:second.id}]}};
  view.totalKrw=2900;
  view.domain.manualCarryClose=reconcileManualCarryWithClose(both);
  assert.match(homeMarkup(view),/-3\.33%/);
  assert.match(homeMarkup(view),/금현물 11\.24 확인가 적용 · 추정<\/a>/);
  assert.match(homeMarkup(view),/기타 실물자산 11\.23 확인가 적용 · 추정<\/span>/);
  assert.equal(homeMarkup(view).match(/manual-gold/g)?.length,1);
  assert.equal(reconcileManualCarryWithClose({...both,positions:[...positions,{...both.positions[2],priceSource:null}]}),null);
  for (const patch of [{hasCycleEvents:true},{positions:positions.slice(1)},
    {hasCycleEvents:true,tradedAssetIds:["gold","gold"]},
    {hasCycleEvents:true,tradedAssetIds:[null]},
    {holdings:[holdings[0],{...holdings[1],priceAsOf:input.cycleStart.toISOString()}]},
    {holdings:[holdings[0],{...holdings[1],priceAsOf:'2026-11-25T00:00:00Z'}]},
    {positions:[positions[0],{...positions[1],priceBasis:'close'}]},
    {positions:[positions[0],{...positions[1],quantity:1}]},
    {closingRows:[{...input.closingRows[0],totalMarketValue:1900}]}]) {
    assert.equal(reconcileManualCarryWithClose({...input,...patch}),null);
  }
});

it('opens the existing manual price field only for a unique active KRX gold holding', async () => {
  const [{HoldingsManagementList}] = await importUiWithPorts(['src/components/holdings-management-list.tsx'], {
    '@/components/native-ledger-notice': {NativeLedgerNotice:()=>null},
    '@/components/holding-state-correction-form': {HoldingStateCorrectionForm:()=>null},
    '@/components/holding-lifecycle-forms': {HoldingArchiveForm:()=>null,HoldingRestoreForm:()=>null},
    '@/components/holding-analysis-data-form': {HoldingAnalysisDataForm:()=>null},
    '@/app/portfolio/holdings/actions': {updateManualKrxGoldPrice:()=>assert.fail('render must not save')},
  });
  const gold = {holdingId:'gold',name:'금현물',accountCode:'brokerage',accountName:'Brokerage',assetType:'commodity',
    ticker:null,currency:'KRW',market:'korea',quantity:'2',averageCost:null,currentPrice:'500',archivedAt:null,
    priceStatus:'stored_manual',priceSource:'manual_entry',priceAsOf:'2026-11-23T15:00:00Z'};
  const other = {...gold,holdingId:'other',accountCode:'other'};
  const render = (holdings,editGoldPrice=true) => renderToStaticMarkup(createElement(HoldingsManagementList,
    {holdings,editGoldPrice,analysisDataByHolding:new Map()}));
  const opened = render([other,gold]).match(/<details open=""[^>]*>(.*?)<\/details>/g);
  assert.equal(opened?.length,1);
  assert.match(opened[0],/1g 평가액 .*name="currentPrice".*value="500"/);
  assert.doesNotMatch(render([gold],false),/<details open/);
  for(const rows of [[other],[{...gold,archivedAt:gold.priceAsOf}],[gold,{...gold,holdingId:'another-gold'}]]) {
    const markup = render(rows);
    assert.doesNotMatch(markup,/<details open/);
    assert.match(markup,/수정 가능한 금현물 보유 종목을 하나로 확인할 수 없습니다/);
  }
});

it('keeps the restored account value bridge separate from unverified daily P&L', async () => {
  const [{ TodayDetail }, { projectReviewedCurrentMovement }] = await importUiWithPorts([
    'src/components/cairn-v2/today-detail.tsx', 'src/lib/cairn-v2/reviewed-current-movement.ts',
  ], {
    'next/link': { default: () => null },
    '@/components/cairn-v2/beta-provider': { useBetaReadFreshness: () => null },
    '@/components/cairn-v2/home-impact': { impactTypes: ['price', 'fx'], impactNames: { price: '가격', fx: '환율' } },
  });
  const view = movementView({
    changeKrw: 999, returnPct: 1, includedCount: 1, excludedCount: 0, priceChangeKrw: 999, fxChangeKrw: 0,
    rows: [{ key: 'wrong', name: 'Legacy-only', changeKrw: 999 }],
  }, 1400);
  const voo = { name: 'VOO', ticker: 'VOO', account: 'qa', market: 'us', currency: 'USD' };
  const local = { name: '국내 ETF', ticker: '123456', account: 'qa', market: 'korea', currency: 'KRW' };
  view.domain.currentValuePresentation = { kind: 'legacy', data: {
    generatedAt: '2026-11-24T01:44:00.000Z', usdKrwRate: 1400, totalValueKrw: 869500,
    holdings: [{ ...voo, quantity: 5, currentPrice: 110, valueKrw: 770000 },
      { ...local, quantity: 10, currentPrice: 9950, valueKrw: 99500 }],
  } };
  view.domain.accountHistoryReview = { points: [{ date: '2026-11-24', valueKrw: 620000, positions: [
    { ...voo, key: 'USD:VOO', quantity: 4, price: 100, fxRate: 1300, valueKrw: 520000 },
    { ...local, key: 'KRW:123456', quantity: 10, price: 10000, fxRate: 1, valueKrw: 100000 },
  ] }] };
  const movement = projectReviewedCurrentMovement(view);
  assert.ok(movement);
  assert.equal(movement.priceChangeKrw, 51500);
  assert.equal(movement.fxChangeKrw, 44000);
  assert.equal(movement.quantityChangeKrw, 154000);
  assert.equal(movement.rows.reduce((sum, row) => sum + row.changeKrw, 0), 249500);
  assert.equal(movement.priceChangeKrw + movement.fxChangeKrw + movement.quantityChangeKrw, 249500);
  view.domain.reviewedCurrentMovement = movement;
  view.domain.accountHistoryReview.points[0].positions = undefined; // Client receives only the projected rows.
  // Even fully reviewed marks do not prove what was paid for that extra share.
  const home = homeMarkup(view);
  assert.doesNotMatch(home, /\+249,500|\+40\.24%|\+999원|수량·기타/);
  assert.match(home, /비교 근거 확인 전/);
  const context = { mode: 'domain', scope: 'account:qa', currency: 'KRW' };
  const detailMarkup = () => renderToStaticMarkup(createElement(TodayDetail, { view, context }));
  const attribution = () => renderToStaticMarkup(createElement(TodayDetail, { view, context, contributorsOnly: true }));
  assert.doesNotMatch(detailMarkup(), /Legacy-only|\+249,500/);
  assert.doesNotMatch(attribution(), /Legacy-only|\+249,500/);
  view.domain.currentValuePresentation.data.totalValueKrw++;
  assert.doesNotMatch(homeMarkup(view), /\+51,500원/);
  assert.match(detailMarkup(), /종목별 기록이 아직 없어요/);
  assert.match(attribution(), /종목별 기록이 아직 없어요/);
});

it('daily change and contributor controls open distinct panels through the same scoped read', async () => {
  const [{DailySummary, ContributorCard}, {ReadSummary}, {cardTitles}] = await importUiWithPorts([
    'src/components/cairn-v2/v16-home-summary.tsx', 'src/components/cairn-v2/read-summary.tsx',
    'src/components/cairn-v2/card-definition.ts',
  ], {
    '@/components/i18n/locale-provider': { useI18n: () => ({ t: ko => ko }) },
    '@/components/cairn-v2/original-value-detail': {OriginalValueDetail: () => null},
    '@/components/cairn-v2/value-detail': {ValueDetail: () => null},
    '@/components/cairn-v2/beta-provider': {
      useBetaPreferences: () => ({}), useBetaReadFreshness: () => null, useBetaExistingCrudAvailable: () => false,
    },
    '@/components/recovery/recovery-return': { RecoveryJourneyLink: () => null },
    'next/link': { default: () => null },
  });
  const calls = [];
  const view = { rows: [] };
  const props = {view, currency:'KRW', open:(kind, trigger)=>calls.push([kind,trigger])};
  const trigger = {};
  for (const section of [DailySummary(props), ContributorCard(props).props.children]) {
    const [actions, heading] = section.props.children;
    actions.props.children[1].props.onClick({currentTarget:trigger});
    heading.props.children.props.onClick({currentTarget:trigger});
  }
  assert.deepEqual(calls, ['today','today','contributors','contributors'].map(kind=>[kind,trigger]));
  assert.equal(cardTitles.contributors, '기여 상세');
  const context = {mode:'fixture',scope:'all',currency:'KRW'};
  const daily = ReadSummary({kind:'today',view,context});
  const contributors = ReadSummary({kind:'contributors',view,context});
  assert.equal(daily.type,contributors.type);
  assert.equal(daily.props.contributorsOnly,false);
  assert.equal(contributors.props.contributorsOnly,true);
  assert.equal(contributors.props.view,view);
  assert.match(renderToStaticMarkup(contributors), /종목별 가격·환율의 비교 근거가 없어요/);
});

it('shows the opening shares and today’s fills in their own currency even when KRW attribution is unavailable', async () => {
  const [{ TodayDetail }, { movementEvidenceRows }] = await importUiWithPorts([
    'src/components/cairn-v2/today-detail.tsx', 'src/lib/cairn-v2/read-contract.ts',
  ], {
    'next/link': { default: () => null },
    '@/components/cairn-v2/beta-provider': { useBetaReadFreshness: () => null },
    '@/components/cairn-v2/home-impact': { impactTypes: ['price', 'fx'], impactNames: { price: '가격', fx: '환율' } },
  });
  const purchase = { openingQuantity: 1, boughtQuantity: 1, averageBuyPrice: 338.50, currentPrice: 337.40,
    buyPriceChangeLocal: -1.10, buyPriceReturnPctLocal: -1.10 / 338.50 * 100, openingPriceChangeLocal: 18.69, totalPriceChangeLocal: 17.59, currency: 'USD' };
  const excluded = { subject: 'holding', holdingId: 'r', ticker: 'TSM', reason: 'missing_trade_fx', localPurchases: purchase };
  const base = { basis: 'execution_adjusted_price_fx', changeKrw: null, returnPct: null, includedCount: 0, excludedCount: 1,
    partial: true, rows: [], exclusions: [excluded] };
  const context = { mode: 'domain', scope: 'account:qa', currency: 'KRW' };
  const details = movement => renderToStaticMarkup(createElement(TodayDetail, { view: movementView(movement), context }));
  const excludedDetail = details(base);
  assert.match(excludedDetail, /체결 환율 확인 필요/);
  assert.match(excludedDetail, /기존 보유 1주<\/dt><dd>\+18.69 USD/);
  assert.match(excludedDetail, /오늘 매수 1주<\/dt><dd>-1.10 USD/);
  assert.match(excludedDetail, /\(-0.32%\)/);
  assert.match(excludedDetail, /가격손익 합계<\/dt><dd>\+17.59 USD/);
  assert.match(homeMarkup(movementView(base)), /1종목 제외/);
  assert.match(homeMarkup(movementView(base)), /원화 변동액 확인 전/);
  assert.doesNotMatch(homeMarkup(movementView(base)), /오늘 투자손익/);

  const execution = { ...purchase, soldQuantity: 0, buyAmountKrw: 338500, sellAmountKrw: 0,
    buyMarkChangeKrw: -1100, openingMarkChangeKrw: 18690, sellAdjustmentKrw: 0 };
  const { rows } = movementEvidenceRows({ holdings: [{ id: 'r', ticker: 'TSM', name: 'TSMC', market: 'us', account: 'qa', currency: 'USD' }],
    accountSummaries: [], todayMovement: { exclusions: [], contributionRows: [{
      holdingId: 'r', source: 'daily_position_snapshot', changeKrw: 17590, previousValueKrw: 318710, tradeFlowKrw: 338500,
      currentPrice: 337.40, priceChangeKrw: 17590, fxChangeKrw: 0, returnPct: null, execution,
    }] } });
  const included = { ...base, rows, exclusions: [], excludedCount: 0, includedCount: 1, partial: false, changeKrw: 17590 };
  assert.match(details(included), /오늘 매수 1주<\/dt><dd>-1.10 USD/);
  assert.match(homeMarkup(movementView(included)), /오늘 투자손익 · KRW[^>]*>\+17,590/);
});

it('compact home movement preserves signed totals, independent factors and every exclusion reason', () => {
  const view = movementView({ changeKrw: -1000, returnPct: -1.25, includedCount: 2, excludedCount: 2,
    priceChangeKrw: -1500, fxChangeKrw: 500,
    exclusions: [{ subject: 'holding', assetName: '금현물', reason: 'missing_quoted_instrument' },
      { subject: 'holding', assetName: 'VOO', reason: 'missing_baseline_fx' }] });
  const before = structuredClone(view), markup = homeMarkup(view);
  assert.match(markup, /오늘 투자손익 소계 · KRW[^>]*>-1,000/);
  assert.doesNotMatch(markup, /-1.25%/);
  assert.match(markup, /-1,500원/); assert.match(markup, /\+500원/);
  assert.match(markup, /<details[^>]*><summary>2종목 제외<\/summary>/);
  assert.match(markup, /금현물 · 비교할 종목 티커 없음/);
  assert.match(markup, /VOO · 기준 환율 없음/);
  assert.deepEqual(view, before);
});

it('names missing evidence on both layouts without claiming a job is pending', () => {
  for (const [reason, label] of [
    ['missing_baseline_snapshot', '비교 기준 기록 부족'],
    ['stale_baseline_snapshot', '최신 마감 기록 확인 필요'],
    ['missing_trade_fx', '체결 환율 확인 필요'],
  ]) {
    const view = movementView({ changeKrw: null, returnPct: null, rows: [], includedCount: 0, excludedCount: 0 });
    view.domain.movementRead = { ready: false, reasons: ['coverage_below_threshold', reason] };
    for (const onMobileDetail of [undefined, () => {}]) {
      const html = renderToStaticMarkup(createElement(HomeToday, {view, currency: 'KRW', context: domainContext, onMobileDetail}));
      assert.ok(html.includes(label));
      assert.doesNotMatch(html, /반영 대기|재계산 중|0원|0\.00%/);
    }
  }
});

it('unavailable home movement has a concise status while preserving reasons without inventing zero', () => {
  const markup = homeMarkup(movementView({ changeKrw: null, returnPct: null, includedCount: 0, excludedCount: 1,
    exclusions: [{ subject: 'holding', assetName: 'VOO', reason: 'missing_previous_close_fallback' }] }));
  assert.match(markup, /role="status">비교 근거 확인 전/);
  assert.match(markup, /<summary>1종목 제외<\/summary>/);
  assert.match(markup, /VOO · 비교 기준 확인 필요/);
  assert.doesNotMatch(markup, /오늘 투자손익|—|0원|0\.00%/);
  const zero = homeMarkup(movementView({ changeKrw: 0, returnPct: 0, includedCount: 1, excludedCount: 0,
    priceChangeKrw: 0, fxChangeKrw: 0, exclusions: [] }));
  assert.match(zero, /오늘 투자손익 · KRW[^>]*>0</);
  assert.doesNotMatch(zero, /비교 근거 확인 전/);
});

it('unavailable USD translation retains the valid KRW rate and access guards discard stale movement', () => {
  const movement = { changeKrw: 1300, returnPct: 1, includedCount: 1, excludedCount: 0,
    priceChangeKrw: 1000, fxChangeKrw: 300, exclusions: [] };
  const usd = homeMarkup(movementView(movement, null), 'USD');
  assert.match(usd, /환산할 환율 확인 전/);
  assert.match(usd, /변동률은 KRW 기준/);
  assert.doesNotMatch(usd, /오늘 투자손익 · USD/);
  for (const state of ['loading', 'unauthorized']) {
    const view = movementView(movement, 1300, state);
    view.domain.movementRead = {ready: false, reasons: ["missing_trade_fx"]};
    const guarded = homeMarkup(view);
    assert.match(guarded, /비교 근거 확인 전/);
    assert.doesNotMatch(guarded, /1,300|1\.00%|1,000원|300원/);
  }
});

it('retains Today selection across quote reads while using fresh rows and guarding scope/access', async () => {
  let selection = null;
  const [ui] = await importUiWithPorts(['src/components/cairn-v2/today-detail.tsx'], {
    react: { useId: () => 'selection-test', useState: () => [selection, value => { selection = value; }] },
    'next/link': { default: () => null },
    '@/components/cairn-v2/beta-provider': { useBetaReadFreshness: () => null },
    '@/lib/cairn-v2/read-contract': { displayReadMoney: (_view, value) => String(value) },
    '@/lib/cairn-v2/read-display': { movementDisplay: () => ({ message: null }) },
  });
  const row = (key, changeKrw) => ({ key, name: key, ticker: key, accountLabel: 'QA', market: 'us', changeKrw, returnPct: 10, previousValueKrw: 100 });
  const context = { mode: 'domain', scope: 'account:qa', currency: 'KRW' };
  const view = { asOf: '2026-10-29T07:00:00Z', domain: { state: 'ready', moneyBasis: { dashboard: {} }, currentHoldingMovement: { rows: [row('AAA', 30), row('BBB', 10)], exclusions: [] } } };
  const elements = tree => !tree || typeof tree !== 'object' ? [] : Array.isArray(tree) ? tree.flatMap(elements) : [tree, ...elements(tree.props?.children)];
  const render = (v = view, c = context) => elements(ui.TodayDetail({ view: v, context: c }));
  const active = tree => tree.find(element => element.type === 'button' && element.props['aria-pressed'])?.props['aria-label'];
  render().find(element => element.type === 'button' && element.props['aria-label']?.startsWith('BBB ')).props.onClick();
  assert.match(active(render()), /^BBB /);
  const updated = { ...view, asOf: '2026-10-29T07:05:00Z', domain: { ...view.domain, currentHoldingMovement: { rows: [row('AAA', 80), row('BBB', 25)], exclusions: [] } } };
  assert.match(active(render(updated)), /^BBB .*25 KRW/, 'New observation must retain identity and display its new value');
  assert.match(active(render(updated, { ...context, scope: 'account:other' })), /^AAA /, 'Scope change must reset selection');
  assert.match(active(render(updated, { ...context, currency: 'USD' })), /^AAA /, 'Currency change must reset selection');
  const removed = { ...updated, domain: { ...updated.domain, currentHoldingMovement: { rows: [row('AAA', 80)], exclusions: [] } } };
  assert.match(active(render(removed)), /^AAA /, 'Removed holding must not reuse stale selected evidence');
  assert.equal(active(render({ ...updated, domain: { ...updated.domain, state: 'unauthorized' } })), undefined);
});


it('movement values follow the matched holding ID and require a valid price and currency basis', async () => {
  const [{ movementEvidenceRows }] = await importUiWithPorts(['src/lib/cairn-v2/read-contract.ts'], {});
  const holding = { name: 'Synthetic', ticker: 'ONE', market: 'us', currency: 'USD', currentPrice: 10 };
  const holdings = [
    { ...holding, id: 'first', account: 'a', valueKrw: 15000 },
    { ...holding, id: 'second', account: 'b', valueKrw: 30000 },
    { ...holding, id: 'unpriced', account: 'c', currentPrice: 0, valueKrw: 45000 },
  ];
  const contributionRows = ['second', 'first', 'unpriced', 'unmatched'].map(holdingId => ({ holdingId }));
  const read = usdKrwRate => movementEvidenceRows({ holdings, usdKrwRate, todayMovement: { contributionRows, exclusions: [] } })
    .rows.map(row => row.currentValueKrw);
  assert.deepEqual(read(1500), [30000, 15000, null, null]);
  assert.deepEqual(read(0), [null, null, null, null]);
});
