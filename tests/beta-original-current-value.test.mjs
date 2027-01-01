import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {importWithPorts} from './helpers/import-with-ports.mjs';
import {importUiWithPorts} from './helpers/import-ui-with-ports.mjs';
import {originalCurrentComposition,originalCurrentValueSummary,originalLegacyValueView} from '../src/lib/cairn-v2/current-value-presentation.ts';
import {getFixtureView} from '../src/lib/cairn-v2/fixtures.ts';
import {investmentHoldingReturn} from '../src/lib/cairn-v2/investment-return.ts';
import {valuationFxLabel} from '../src/lib/valuation-fx-basis.ts';
import {historyCurve,historyPlotRuns,initialHistorySeries,toggleHistorySeries} from '../src/lib/cairn-v2/history-plot-geometry.ts';
const [{readBetaDomain},{blankDomainView,visibleDomainRead},{readBetaHome}]=await importWithPorts(['src/lib/cairn-v2/read-service.ts','src/lib/cairn-v2/read-contract.ts','src/lib/cairn-v2/home-read.ts'],{});

test('V28 history preserves one selected series and permits both overlays independently',()=>{
  const both=toggleHistorySeries(initialHistorySeries,'return');
  assert.deepEqual(both,{value:true,return:true});
  const returns=toggleHistorySeries(both,'value');
  assert.deepEqual(returns,{value:false,return:true});
  assert.equal(toggleHistorySeries(returns,'return'),returns);
  assert.equal(toggleHistorySeries(initialHistorySeries,'value'),initialHistorySeries);
});

test('V28 curves pass through source knots and keep missing, rebased and provisional records separate',()=>{
  const values=[1,2,null,4,0,6,7];
  const runs=historyPlotRuns(values.map((value,i)=>({date:'2026-09-0'+(i+1),value,segment:i<4?'first':'second',live:i===6})));
  assert.deepEqual(runs.map(run=>run.map(row=>row.value)),[[1,2],[4],[0,6]]);
  const curve=historyCurve([{x:1,y:2},{x:2,y:4},{x:4,y:3},{x:6,y:4}]);
  assert.match(curve,/^M1,2 C/);
  assert.deepEqual(curve.match(/(?:2,4|4,3|6,4)(?= C|$)/g),['2,4','4,3','6,4']);
});

const at='2026-09-02T00:00:00Z',owner='owned-user',scope={kind:'all',key:'all',label:'All'};
const dashboard=()=>({generatedAt:at,totalValueKrw:999999,usdKrwRate:1400,holdings:[{id:'private-internal-id',name:'VOO',ticker:'VOO',account:'A',market:'us',currency:'USD',quantity:1,currentPrice:101,currentWeight:100,assetType:'etf',groupName:null,valueKrw:141400,priceAsOf:at,priceFetchedAt:at,priceSource:'stored'}],
  selectedScope:scope,analysisScopes:[scope],todayMovement:{contributionRows:[],exclusions:[],ready:false,returnPct:null,source:null,reason:null},todayChangeKrw:null,nonInvestmentAssets:[],nonInvestmentTotalKrw:0,dataHealth:{latestFxRateDate:'2026-09-01',latestFxRateKind:'daily_reference',latestFxSource:'er-api_open_access'}});
const evidence=(reporting='KRW')=>({ownerId:owner,reporting,asOf:at,current:{at,source:'owned_investments_current_only',scopeComplete:true,positions:[
  ...Array.from({length:15},(_,i)=>({id:`p${i}`,ownerId:owner,name:i===0?'VOO':`Holding ${i}`,ticker:i===0?'VOO':`T${i}`,kind:'holding',observation:{quantity:'1',price:'100',currency:'USD',at,priceObservedAt:'2026-09-01T20:00:00Z',priceFetchedAt:at,basis:'raw',source:'verified_quote'}})),
  {id:'gold',ownerId:owner,name:'Manual gold',observation:null,unsupportedReason:'manual_gold'},
  {id:'fraction',ownerId:owner,name:'Undated fraction',observation:null,unsupportedReason:'fractional_value_not_dated'},
]},history:[],trades:null,fx:[{base:'USD',quote:'KRW',rate:'1300',observedAt:at,fetchedAt:at,source:'verified_fx',kind:'spot'}],maxFxAgeMs:3*86400000,maxPriceAgeMs:10*86400000});
async function reader({native=true,input=evidence()}={}){
  const calls=[];
  const [module]=await importWithPorts(['src/lib/cairn-v2/server-current-value.ts'],{
    '@/db/queries/native-portfolio-ledger':{requiresNativePortfolioSurface:async(...args)=>{calls.push(['choice',...args]);return native;}},
    '@/db/queries/currency-tracked-portfolio':{getTrackedCurrencyEvidence:async(...args)=>{calls.push(['evidence',...args]);return input;}},
  });
  return {calls,read:(currency,source=dashboard())=>module.readOriginalCurrentValue({tenantContext:{ownerUserId:owner},scope,currency,dashboard:source})};
}

test('beta current value uses the unchanged original native reader and report for both currencies',async()=>{
  for(const currency of ['KRW','USD']){
    const input=evidence(currency),r=await reader({input});const read=await r.read(currency);
    assert.equal(read.kind,'tracked');assert.equal(read.evidence,input);
    const call=r.calls[1];assert.equal(call[1].ownerUserId,owner);assert.equal(call[2],scope);assert.equal(call[3],currency);
    assert.deepEqual(call[4],{asOf:new Date(at),collect:false,investmentsOnly:true});
    const original=read.reports[currency].current,summary=originalCurrentValueSummary(read,currency);
    assert.equal(summary.amount,original.verifiedSubtotal);assert.equal(summary.asOf,original.at);
    assert.deepEqual(summary.coverage,{positions:17,valued:15,excludedPositions:2,scopeComplete:true,excludedWeightPct:null});
    assert.equal(original.total,null);assert.equal(original.positions[0].weightPct,null);
    assert.equal(original.positions[0].value,currency==='KRW'?'130000':'100');
    assert.equal(original.positions[0].priceObservedAt,input.current.positions[0].observation.priceObservedAt);
    assert.equal(original.positions[15].reason,'manual_gold');assert.equal(original.positions[16].reason,'fractional_value_not_dated');
  }
});

test('asset journal actions use the paired source account and asset IDs only',async()=>{
  const source=dashboard(), assetId='22222222-2222-4222-8222-222222222222',accountId='11111111-1111-4111-8111-111111111111';
  const holding={...source.holdings[0],id:assetId,accountId};
  const r=await reader({native:false});
  for(const item of [holding,{...holding,id:'unlinked'},{...holding,accountId:null}]){
    const result=await r.read('KRW',{...source,holdings:[item]});
    assert.equal(result.kind,'legacy');
    assert.deepEqual([result.data.holdings[0].accountId,result.data.holdings[0].id],item===holding ? [accountId,assetId] : [undefined,undefined]);
  }
});

test('legacy KRW displays the existing dashboard values and USD follows the original native branch',async()=>{
  const r=await reader({native:false});const read=await r.read('KRW');
  assert.equal(read.kind,'legacy');assert.equal(r.calls.length,1);
  assert.equal(originalCurrentValueSummary(read,'KRW').amount,dashboard().totalValueKrw);
  assert.equal(originalCurrentValueSummary(read,'KRW').complete,true);
  assert.equal(read.data.holdings[0].valueKrw,dashboard().holdings[0].valueKrw);
  assert.equal(read.data.holdings[0].priceSource,'stored');assert.equal(JSON.stringify(read).includes('private-internal-id'),false);
  assert.equal(originalCurrentValueSummary(read,'USD').amount,null);
  const usd=await reader({native:false,input:evidence('USD')});assert.equal((await usd.read('USD')).kind,'tracked');assert.equal(usd.calls.length,2);
});

test('an ownership failure never includes rejected evidence in the beta presentation',async()=>{
  const input=evidence();input.current.positions[0].ownerId='another-owner';input.current.positions[0].name='private-other-name';
  const r=await reader({input}),read=await r.read('KRW');assert.deepEqual(read,{kind:'unavailable'});
  assert.equal(JSON.stringify(read).includes('private-other'),false);
});

const ports=currentValue=>({session:async()=>({ok:true,tenantContext:{ownerUserId:owner}}),scopes:async()=>({state:'ready',catalog:{scopes:[scope]},resolution:{state:'resolved',scope}}),
  dashboard:async()=>dashboard(),structure:async()=>({exclusions:[],dataHealth:{selectedAssetCount:1},usdKrwRate:1400,holdingRows:[],totalValueKrw:999999}),history:async()=>({selectedScope:scope,readStatus:'ready',portfolioRows:[]}),currentValue,now:()=>new Date(at)});
test('current presentation remains behind session, owned scope and stale-context masking',async()=>{
  let calls=0;const readPort=async()=>{calls++;return {kind:'legacy',data:dashboard()};};
  const p=ports(readPort),read=await readBetaDomain({mode:'domain'},p);assert.equal(calls,1);assert.equal(read.view.domain.currentValuePresentation.kind,'legacy');
  const changed=visibleDomainRead(read,{...read.context,scope:'account:other'});assert.equal(changed.domain.currentValuePresentation,undefined);
  assert.equal(blankDomainView('loading','pending').domain.currentValuePresentation,undefined);
  await readBetaDomain({mode:'domain'},{...p,session:async()=>({ok:false,failure:{httpStatus:401}})});assert.equal(calls,1);
  await readBetaDomain({mode:'domain'},{...p,scopes:async()=>({state:'ready',catalog:{scopes:[scope]},resolution:{state:'unresolved'}})});assert.equal(calls,1);
  const failed=await readBetaDomain({mode:'domain'},ports(async()=>{throw new Error('current_read_failed');}));
  assert.equal(failed.view.domain.currentValuePresentation.kind,'unavailable');assert.equal(originalCurrentValueSummary(failed.view.domain.currentValuePresentation,'KRW').amount,null);
});

test('home opts into the additional current presentation read',async()=>{
  let options;await readBetaHome({mode:'domain'},{domain:async(_params,value)=>{options=value;return {context:{mode:'domain'},view:blankDomainView('unavailable','pending')};},simulation:async()=>{throw new Error('unexpected_simulation');}});
  assert.deepEqual(options,{includeHeatmap:true,includeCurrentValue:true,historyWindow:'recent'});
});

function twoPurchaseHolding() {
  const usdKrw = 1300;
  const quantity = 15;
  const holding = {
    ...dashboard().holdings[0], quantity, currentPrice: 200, valueKrw: quantity * 200 * usdKrw,
    costBasisKrw: quantity * 400 * usdKrw,
  };
  const position = {
    assetId: holding.id, currency: holding.currency, quantity: String(quantity),
    costKrw: String((10 * 400 + 5 * 250) * usdKrw),
  };
  return { holding, position };
}

test('beta requests the investment return once from the dashboard for the admitted account', async () => {
  const accountScope = { kind: 'account', key: 'account:test-account', label: 'Account A', accountId: 'test-account', accountCode: 'A' };
  const tenantContext = { ownerUserId: owner, role: 'member' };
  const catalog = { scopes: [scope, accountScope] };
  const { holding, position } = twoPurchaseHolding();
  const investmentReturn = investmentHoldingReturn([holding], { positions: [position] });
  const calls = [];
  let separateBasisReads = 0, recoveredReads = 0;
  const unused = () => assert.fail('unexpected read');
  const [{ getBetaDomainRead }] = await importWithPorts(['src/lib/cairn-v2/server-read.ts'], {
    '@/lib/auth/current-tenant-context': { resolveCurrentTenantContext: async () => ({ ok: true, tenantContext }) },
    '@/db/queries/portfolio-analysis-scopes': { getReadOnlyTenantPortfolioAnalysisScopeContext: async ({ scope: key, tenantContext: tenant }) => {
      assert.equal(key, accountScope.key);
      assert.equal(tenant, tenantContext);
      return { state: 'ready', catalog, resolution: { state: 'resolved', scope: accountScope } };
    } },
    '@/lib/portfolio-dashboard': { getPortfolioDashboard: async args => {
      calls.push(args);
      return { ...dashboard(), selectedScope: accountScope, analysisScopes: catalog.scopes, holdings: [holding], investmentReturn };
    } },
    '@/db/queries/native-investment-basis': { loadNativeInvestmentBasis: async () => { separateBasisReads++; return []; } },
    '@/lib/cairn-v2/target-plan-read': { createBetaInitialTargetReadPorts: () => ({
      structure: async () => ({ exclusions: [], dataHealth: { selectedAssetCount: 1 }, usdKrwRate: 1300,
        totalValueKrw: holding.valueKrw, holdingRows: [{ ...holding, currentValueKrw: holding.valueKrw, currentWeightPct: 100 }] }),
    }) },
    '@/lib/cairn-v2/history-read': { getBetaHistoryRead: async () => ({ selectedScope: accountScope, readStatus: 'ready', portfolioRows: [] }) },
    '@/db/queries/period-return-recovery': { readRecoveredReturnCurve: async () => { recoveredReads++; return null; } },
    '@/lib/cairn-v2/server-current-value': { readOriginalCurrentValue: unused },
    '@/lib/cairn-v2/heatmap-read': { getBetaHeatmapRead: unused },
    '@/lib/cairn-v2/target-plan-contribution': { getBetaAdditionalContributionPreview: unused },
    '@/db/queries/target-policy': { getReadOnlyTenantApprovedTargetPolicy: unused },
  });

  const read = await getBetaDomainRead({ mode: 'domain', scope: accountScope.key, currency: 'KRW' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].includeInvestmentReturn, true);
  assert.equal(calls[0].demand.surface, 'structure');
  assert.equal(calls[0].scope, accountScope);
  assert.equal(calls[0].analysisScopes, catalog.scopes);
  assert.equal(calls[0].tenantContext, tenantContext);
  assert.match(calls[0].serviceDate, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(separateBasisReads, 0);
  assert.equal(read.context.scope, accountScope.key);
  assert.equal(read.view.domain.investmentReturn, investmentReturn);
  assert.equal(investmentReturn.costKrw, 6_825_000);
  assert.equal(recoveredReads, 1);
  await getBetaDomainRead({mode:'domain',scope:accountScope.key,currency:'KRW',cashAmountKrw:'1000000'}, {allocationOnly:true,historyWindow:'recent'});
  assert.equal(calls[1].includeInvestmentReturn,false);
  assert.equal(calls[1].demand.surface,'structure');
  assert.equal(recoveredReads, 1);
  assert.equal(investmentReturn.pnlKrw, -2_925_000);
  assert.ok(Math.abs(investmentReturn.returnPct - (-42.8571428571)) < 0.000001);
});

test('unavailable, unpriced or mismatched native cost cannot turn a legacy cost into a confirmed return', () => {
  const { holding, position } = twoPurchaseHolding();
  for (const [basis, reason] of [
    [null, 'investment_read_unavailable'],
    [{ positions: [{ ...position, costKrw: null }] }, 'cost_coverage_incomplete'],
    [{ positions: [{ ...position, quantity: '10' }] }, 'cost_coverage_incomplete'],
    [{ positions: [{ ...position, currency: 'KRW' }] }, 'cost_coverage_incomplete'],
  ]) {
    const result = investmentHoldingReturn([holding], basis);
    assert.equal(result.reason, reason);
    assert.equal(result.costKrw, null);
    assert.equal(result.pnlKrw, null);
    assert.equal(result.returnPct, null);
    if (basis) {
      assert.equal(result.coverage.confirmed, 0);
      assert.equal(result.rows[0].pnlKrw, null);
    }
  }
});

test('the beta current detail renders the original component output without adding trade or contribution controls',async()=>{
  const r=await reader(),read=await r.read('KRW');
  const [original,beta]=await importUiWithPorts(['src/components/currency-tracked-view.tsx','src/components/cairn-v2/original-value-detail.tsx'],{
    '@/components/i18n/locale-provider':{useI18n:()=>({locale:'en',t:(_ko,en)=>en??_ko})},
    '@/components/recovery/recovery-notice':{RecoveryNotice:()=>null},
    '@/components/quick-trade-actions':{QuickTradeActions:()=>{throw new Error('unexpected_trade_control');}},
    '@/components/native-contribution-planner':{NativeContributionPlanner:()=>{throw new Error('unexpected_contribution_control');}},
    '@/components/portfolio/portfolio-allocation-ring':{PortfolioAllocationRing:()=>null},
    '@/components/cairn-v2/value-detail':{ValueDetail:()=>null},
  });
  const props={evidence:read.evidence,reports:read.reports,surface:'structure',hideCurrencyControl:true,embedded:true};
  const originalMarkup=renderToStaticMarkup(createElement(original.CurrencyTrackedView,props));
  const betaMarkup=renderToStaticMarkup(createElement(beta.OriginalValueDetail,{read,view:blankDomainView('ready',''),context:{mode:'domain',scope:'all',currency:'KRW',fixture:'standard'}}));
  assert.equal(betaMarkup,originalMarkup);assert.match(betaMarkup,/15 of 17 holdings/);assert.match(betaMarkup,/2 excluded/);assert.match(betaMarkup,/1,950,000/);
  assert.doesNotMatch(betaMarkup,/<main|varda-main-content|Calculate allocation/);
});

test('legacy detail preserves the existing composition and cost presentation with original numeric fields',async()=>{
  const r=await reader({native:false}),read=await r.read('KRW'),context={mode:'domain',scope:'all',currency:'KRW',fixture:'standard'};
  read.data.investmentReturn={basis:'investment_assets_excluding_cash',currency:'KRW',costKrw:100000,pnlKrw:41400,returnPct:41.4,reason:null};
  const view={...getFixtureView(context),domain:{...blankDomainView('ready','').domain,valueState:'ready',currentValuePresentation:read}};
  const mapped=originalLegacyValueView(view,read);
  assert.equal(mapped.totalKrw,read.data.totalValueKrw);assert.equal(mapped.rows[0].valueKrw,read.data.holdings[0].valueKrw);assert.equal(mapped.rows[0].weightPct,read.data.holdings[0].currentWeight);
  assert.equal(mapped.domain.investmentReturn,read.data.investmentReturn);
  const [module]=await importUiWithPorts(['src/components/cairn-v2/original-value-detail.tsx'],{
    'next/link':{default:({children,href})=>createElement('a',{href},children)},
    '@/components/i18n/locale-provider':{useI18n:()=>({locale:'ko',t:ko=>ko})},
    '@/components/cairn-v2/beta-provider':{useBetaReadFreshness:()=>null},
    '@/components/currency-tracked-view':{CurrencyTrackedView:()=>null},
  });
  const html=renderToStaticMarkup(createElement(module.OriginalValueDetail,{read,view,context}));
  assert.match(html,/일별 기준환율 · 2026-09-01 · ExchangeRate-API/);
  assert.equal(valuationFxLabel(mapped.domain.moneyBasis.structure).en,'Daily reference rate · 2026-09-01 · ExchangeRate-API');
  assert.equal(valuationFxLabel({usdKrwRate:1400,rateDate:null,rateKind:null}).ko,'평가환율 · 관측일 미제공');
  assert.match(html,/data-value-ribbon/);assert.match(html,/원가와 손익/);assert.match(html,/999,999/);assert.match(html,/141,400/);
  read.data.holdings.push({...read.data.holdings[0],name:'Unknown price',ticker:'MISSING',currentPrice:0,valueKrw:0,currentWeight:0});
  const partial=originalLegacyValueView(view,read);assert.equal(partial.domain.valueState,'partial');assert.equal(partial.totalKrw,null);assert.equal(partial.domain.knownSubtotalKrw,141400);
  assert.equal(partial.domain.excluded[0].reason,'missing_price');
  const summary=originalCurrentValueSummary(read,'KRW');assert.equal(summary.amount,141400);assert.equal(summary.complete,false);
  assert.deepEqual(summary.coverage,{positions:2,valued:1,excludedPositions:1});
  read.data.holdings=read.data.holdings.map(row=>({...row,currentPrice:0}));
  const missing=originalLegacyValueView(view,read);
  assert.equal(originalCurrentValueSummary(read,'KRW').amount,null);
  assert.equal(missing.domain.knownSubtotalKrw,null);assert.equal(missing.totalKrw,null);
  const missingHtml=renderToStaticMarkup(createElement(module.OriginalValueDetail,{read,view,context}));
  const hero=missingHtml.match(/data-value-hero="true">([\s\S]*?)<\/p>/)?.[1];
  assert.ok(hero);assert.match(hero,/—/);assert.doesNotMatch(hero,/>0</);
});

test('legacy unnamed instrument occurrences keep distinct selection keys and their own partial weights',()=>{
  const common={name:'수동 자산',ticker:null,account:'A',market:'korea',currency:'KRW',quantity:1,currentPrice:100,currentWeight:0,assetType:'other',groupName:null,priceAsOf:at,priceFetchedAt:at,priceSource:'manual'};
  const read={kind:'legacy',data:{generatedAt:at,totalValueKrw:1399,usdKrwRate:1300,holdings:[{...common,valueKrw:300},{...common,valueKrw:100},{...common,name:'가격 미확인',valueKrw:999,currentPrice:0}]}};
  const view=blankDomainView('ready',''),composition=originalCurrentComposition(read,'KRW'),mapped=originalLegacyValueView(view,read);
  assert.deepEqual(mapped.rows.map(row=>row.key),composition.positions.filter(row=>row.value!==null).map(row=>row.key));
  assert.equal(new Set(mapped.rows.map(row=>row.key)).size,2);
  assert.deepEqual(mapped.rows.map(row=>row.weightPct),[75,25]);assert.equal(mapped.domain.knownSubtotalKrw,400);
});

test('the actual beta value card shows original partial coverage and never substitutes the structure total',async()=>{
  const r=await reader(),read=await r.read('KRW'),context={mode:'domain',scope:'all',currency:'KRW',fixture:'standard'};
  const view={...getFixtureView(context),domain:{...blankDomainView('ready','').domain,currentValuePresentation:read}};
  const empty=()=>null;
  let ringEntries;
  const [home]=await importUiWithPorts(['src/components/cairn-v2/beta-home.tsx'],{
    'next/link':{useLinkStatus:()=>({pending:false}),default:({children,href})=>createElement('a',{href},children)},
    'next/dynamic':{default:()=>empty},
    '@/components/cairn-v2/v38-investment-sheet':{MobileInvestmentSheet:empty},
    '@/components/cairn-v2/use-beta-view':{useBetaView:()=>view},
    '@/components/cairn-v2/use-beta-context':{useBetaContext:initial=>[initial,()=>{}]},
    '@/components/cairn-v2/beta-provider':{useBetaPreferences:()=>({selected:'',setSelected:()=>{},period:'3M',metric:'value'}),useBetaExistingCrudAvailable:()=>false,useBetaReadFreshness:()=>null},
    '@/components/cairn-v2/beta-shell':{BetaShell:({children})=>createElement('div',null,children),useBetaScopePicker:()=>null},
    '@/components/recovery/recovery-return':{RecoveryJourneyLink:empty},
    '@/components/cairn-v2/home-card':{HomeCard:({kind,children})=>createElement('section',{'data-beta-card':kind},children)},
    '@/components/cairn-v2/home-today':{HomeToday:empty},
    '@/components/cairn-v2/v16-investment-card':{V16InvestmentCard:empty},
    '@/components/cairn-v2/v16-refresh':{V16RefreshStones:empty,V16WealthRefresh:empty,formatQuoteTime:value=>value},
    '@/components/cairn-v2/target-drift-home':{TargetDriftHome:empty},
    '@/components/cairn-v2/holding-heatmap':{HoldingHeatmap:empty},
    '@/components/cairn-v2/home-simulation':{HomeSimulation:empty,HomeSimulationPending:empty},
    '@/components/cairn-v2/history-detail-controls':{HistoryDate:empty,MetricControls:empty,PeriodControls:empty},
    '@/components/cairn-v2/beta-charts':{HistoryChart:empty},
    '@/components/cairn-v2/portfolio-allocation-ring':{PortfolioAllocationRing:({entries})=>{ringEntries=entries;return null;}},
  });
  const markup=renderToStaticMarkup(createElement(home.BetaHome,{initialContext:context}));
  const card=markup.match(/<section data-beta-card="value">([\s\S]*?)<\/section>/)?.[1];
  assert.ok(card);assert.match(card,/1,950,000/);assert.match(card,/평가 소계 · 15\/17건/);assert.match(card,/제외 2건/);
  const composition=originalCurrentComposition(read,'KRW');
  assert.deepEqual(ringEntries.map(row=>row.key),composition.positions.filter(row=>row.value!==null).map(row=>row.key));
  assert.equal(ringEntries.length,15);assert.equal(ringEntries.some(row=>row.key==='gold'),false);
  assert.ok(Math.abs(ringEntries.reduce((sum,row)=>sum+row.weightPct,0)-100)<1e-9);
  assert.doesNotMatch(card,new RegExp(view.totalKrw.toLocaleString('ko-KR')));
  view.domain.currentValuePresentation={kind:'unavailable'};
  ringEntries=null;
  const unavailable=renderToStaticMarkup(createElement(home.BetaHome,{initialContext:context})).match(/<section data-beta-card="value">([\s\S]*?)<\/section>/)?.[1];
  assert.match(unavailable,/—/);assert.doesNotMatch(unavailable,/1,950,000/);
  assert.equal(ringEntries,null); // no legacy replacement ring is rendered while unavailable
  const legacy={kind:'legacy',data:dashboard()};legacy.data.holdings.push({...legacy.data.holdings[0],name:'Missing manual quote',currentPrice:0,valueKrw:0});
  view.domain.currentValuePresentation=legacy;
  const legacyCard=renderToStaticMarkup(createElement(home.BetaHome,{initialContext:context})).match(/<section data-beta-card="value">([\s\S]*?)<\/section>/)?.[1];
  assert.match(legacyCard,/141,400/);assert.match(legacyCard,/평가 소계/);assert.match(legacyCard,/1\/2건/);assert.match(legacyCard,/제외 1건/);
});

test('V16 holding performance uses the selected currency frame and withholds an incomplete cost basis',async()=>{
  const [{PerformanceStrip}]=await importUiWithPorts(['src/components/cairn-v2/v16-home-summary.tsx'],{
    '@/components/i18n/locale-provider':{useI18n:()=>({locale:'en',t:(ko,en)=>en??ko})},
    '@/components/cairn-v2/beta-dialog':{BetaDialog:()=>null},
    '@/components/cairn-v2/beta-provider':{useBetaPreferences:()=>({reduceEffects:false}),useBetaExistingCrudAvailable:()=>false,useBetaReadFreshness:()=>null},
    '@/components/recovery/recovery-return':{RecoveryJourneyLink:()=>null},
    '@/components/cairn-v2/home-today':{HomeToday:()=>null},
  });
  const frame={complete:true,total:'105',coverage:{scopeComplete:true},positions:[
    {id:'first',name:'First',value:'70',cost:'65'},{id:'second',name:'Second',value:'35',cost:'35'},
  ]};
  const view=blankDomainView('ready','');
  view.domain.currentValuePresentation={kind:'tracked',reports:{USD:{current:frame}},evidence:{current:{positions:[]}}};
  const render=()=>renderToStaticMarkup(createElement(PerformanceStrip,{view,currency:'USD'}));
  assert.match(render(),/View Holding return details/);
  assert.match(render(),/Holding performance/);
  assert.match(render(),/\+5<small>%/);
  assert.match(render(),/100<small>USD/);
  frame.positions[1].cost=null;
  assert.equal((render().match(/—/g)??[]).length,3);
  assert.match(render(),/Cost basis needs review/);
  view.domain.currentValuePresentation={kind:'unavailable'};
  view.domain.investmentReturn={costKrw:500,pnlKrw:125,returnPct:25};
  const missing=renderToStaticMarkup(createElement(PerformanceStrip,{view,currency:'KRW'}));
  assert.equal((missing.match(/—/g)??[]).length,3);
});

test('V19 mobile preview ranks three holdings by value without changing portfolio weights; its list contains all positions',async()=>{
  const [{MobileHomeHoldings,MobileHoldingsDialog}]=await importUiWithPorts(['src/components/cairn-v2/v19-holdings.tsx'],{
    '@/components/cairn-v2/beta-dialog':{BetaDialog:({children})=>children},
  });
  const view=getFixtureView({mode:'fixture',fixture:'standard',scope:'all',currency:'KRW'});
  const props={view:{...view,rows:[...view.rows].reverse()},currency:'KRW',composition:null};
  const home=renderToStaticMarkup(createElement(MobileHomeHoldings,{...props,onOpen(){},onAllHoldings(){}}));
  assert.equal((home.match(/data-mobile-holding=/g)??[]).length,3);
  assert.doesNotMatch(home,/data-heatmap-cell=/); // V28 keeps the single heatmap outside the holdings card.
  assert.ok(home.indexOf('Vanguard S&amp;P')<home.indexOf('Invesco QQQ'));
  assert.match(home,/비중 24.2%/);
  assert.match(home,/전체 8종목/);
  const list=renderToStaticMarkup(createElement(MobileHoldingsDialog,{...props,origin:{},onClosed(){}}));
  assert.equal((list.match(/data-mobile-holding=/g)??[]).length,8);
  const unknown=renderToStaticMarkup(createElement(MobileHomeHoldings,{...props,
    view:blankDomainView('unavailable',''),onOpen(){},onAllHoldings(){}}));
  assert.match(unknown,/현재 보유 내역을 확인할 수 없어요/);
  assert.doesNotMatch(unknown,/전체 0종목|data-mobile-holding=|data-heatmap-cell=/);
});

test('V19 top holding history matches its stable key or a unique account and instrument, preserving value rank',async()=>{
  const [{rankedHeatmapRows}]=await importUiWithPorts(['src/components/cairn-v2/v16-home-flow.tsx'],{});
  const first={key:'legacy',account:'A',ticker:'T',fullName:'Fund',market:'us'};
  const second={...first,account:null,key:'native'};
  const row={holdingId:'a-position',account:'A',ticker:'T',name:'Fund',market:'us'};
  const twin={...row,account:'B',holdingId:'native'};
  assert.deepEqual(rankedHeatmapRows([first,second],[twin,row]),[row,twin]);
  assert.deepEqual(rankedHeatmapRows([first],[twin]),[]);
  assert.deepEqual(rankedHeatmapRows([first],[row,{...row,holdingId:'duplicate'}]),[]);
  assert.deepEqual(rankedHeatmapRows([first],[row],[first,{...first,key:'unranked-twin'}]),[]);
});

test('holdings show a zero count only after an empty read and withhold rows while their scope is unconfirmed',async()=>{
  const [{HomeHoldings, MobileHomeHoldings}]=await importUiWithPorts(['src/components/cairn-v2/v16-home-holdings.tsx'],{
    '@/components/cairn-v2/beta-dialog':{BetaDialog:({children})=>children},
  });
  const displayed = (component, view) => renderToStaticMarkup(createElement(component, {
    view, currency:'KRW', composition:null, onOpen(){}, onAllHoldings(){},
  }));
  for (const [state, message] of [
    ['loading',/보유 내역을 불러오는 중/],
    ['unauthorized',/계좌 조회 권한을 확인/],
    ['unavailable',/현재 보유 내역을 확인할 수 없어요/],
  ]) {
    const scoped = blankDomainView(state,'');
    scoped.rows = [{key:'previous',name:'Old holding',ticker:'OLD',account:'QA'}];
    const desktop = displayed(HomeHoldings,scoped);
    assert.match(desktop, /보유 종목 <small>—<\/small>/);
    for (const output of [desktop,displayed(MobileHomeHoldings,scoped)]) {
      assert.match(output, message);
      assert.doesNotMatch(output, /Old holding|\bOLD\b|전체 0종목|이 범위에 보유 종목이 없어요/);
    }
  }
  const empty = blankDomainView('empty','');
  const desktop = displayed(HomeHoldings,empty);
  assert.match(desktop, /보유 종목 <small>0<\/small>/);
  assert.match(desktop, /이 범위에 보유 종목이 없어요/);
  assert.match(displayed(MobileHomeHoldings,empty), /전체 0종목/);
  const partial = blankDomainView('partial','');
  assert.match(displayed(HomeHoldings,partial), /보유 종목 <small>—<\/small>/);
  assert.match(displayed(MobileHomeHoldings,partial), /현재 평가할 수 있는 종목이 없어요/);
  const valuationFailure = blankDomainView('ready','');
  valuationFailure.domain.currentValuePresentation = {kind:'unavailable'};
  assert.match(displayed(HomeHoldings,valuationFailure), /현재 보유 내역을 확인할 수 없어요/);
});

test('beta structure keeps ring and treemap on current valuation and exposes every excluded holding',async()=>{
  const r=await reader(),read=await r.read('KRW'),context={mode:'domain',scope:'all',currency:'KRW',fixture:'standard'};
  const view={...getFixtureView(context),domain:{...blankDomainView('ready','').domain,currentValuePresentation:read}};
  let structureView='ring',entries;
  const empty=()=>null;
  const [ui]=await importUiWithPorts(['src/components/cairn-v2/beta-details.tsx'],{
    'next/link':{default:({children,href})=>createElement('a',{href},children)},
    '@/components/cairn-v2/beta-provider':{useBetaReadFreshness:()=>null,useBetaPreferences:()=>({selected:'',setSelected:()=>{},structureView,setStructureView:()=>{}})},
    '@/components/cairn-v2/planning-details':{ContributionDetail:empty,TargetDetail:empty,driftNumber:()=> '—',targetMessage:()=> '목표 설정 필요'},
    '@/components/cairn-v2/holding-heatmap':{HoldingHeatmap:empty},
    '@/components/cairn-v2/read-summary':{ReadSummary:empty},
    '@/components/cairn-v2/history-detail':{HistoryDetail:empty},
    '@/components/cairn-v2/history-detail-controls':{HistoryDate:empty,MetricControls:empty,PeriodControls:empty},
    '@/components/cairn-v2/reused/cairn-select':{CairnSelect:empty},
    '@/components/cairn-v2/portfolio-allocation-ring':{PortfolioAllocationRing:props=>{entries=props.entries;return null;}},
  });
  const render=()=>renderToStaticMarkup(createElement(ui.BetaDetail,{kind:'structure',view,context,workspace:true}));
  let html=render();assert.match(html,/1,950,000/);assert.match(html,/소계 내 비중/);assert.match(html,/제외된 보유 2건/);
  assert.match(html,/Manual gold/);assert.match(html,/Undated fraction/);assert.match(html,/소수점 보유분의 원본 가격과 평가 날짜/);
  assert.equal(entries.length,15);assert.equal(entries.some(row=>row.key==='gold'),false);
  assert.doesNotMatch(html,new RegExp(view.totalKrw.toLocaleString('ko-KR')));
  structureView='map';html=render();assert.match(html,/비중 지도 · 면적이 비중에 비례/);assert.match(html,/VOO 6\.67%/);
  structureView='ring';
  const observation=read.evidence.current.positions[0].observation;
  Object.assign(observation,{priceKind:'live',timestampBasis:'collection',priceFetchedAt:at});
  view.domain.currentValuePresentation=await r.read('KRW');
  html=render().replaceAll('<!-- -->','');assert.match(html,/시세 수집 시각<\/dt><dd[^>]*>2026-09-02T00:00:00Z/);assert.doesNotMatch(html,/가격 관측 미제공/);
  Object.assign(observation,{priceKind:'close',timestampBasis:'daily_close',priceReferenceDate:'2026-09-01'});delete observation.priceObservedAt;
  view.domain.currentValuePresentation=await r.read('KRW');
  html=render().replaceAll('<!-- -->','');assert.match(html,/종가 기준일<\/dt><dd[^>]*>2026-09-01/);assert.doesNotMatch(html,/가격 관측 미제공/);
  view.domain.currentValuePresentation={kind:'unavailable'};
  html=render();assert.match(html,/현재 평가를 불러오지 못했어요/);assert.doesNotMatch(html,/1,950,000|비중 지도/);
});

test('the independent beta structure page opts into the same current presentation read',async()=>{
  let options;
  const [page]=await importUiWithPorts(['src/app/beta/portfolio/structure/page.tsx'],{
    '@/components/cairn-v2/domain-screen':{DomainScreen:()=>null},
    '@/lib/cairn-v2/server-access':{requireBetaFixtureAccess:async()=>{},prepareBetaPageParams:async params=>params},
    '@/lib/cairn-v2/server-read':{getBetaDomainRead:async(context,value)=>{options=value;return {context,view:blankDomainView('ready','')};}},
    '@/components/cairn-v2/beta-workspace':{BetaWorkspace:()=>null},
  });
  await page.default({searchParams:Promise.resolve({mode:'domain',scope:'all',currency:'KRW'})});
  assert.deepEqual(options,{includeCurrentValue:true,structureOnly:true});
});

test('structure skips chart and preview reads while retaining the legacy exclusions of the sole authorized account',async()=>{
  let reviewUnavailable = false;
  const account={kind:'account',key:'account:owned',accountId:'owned',accountCode:'A',label:'Brokerage'};
  const tenant={ownerUserId:owner,role:'user'}, calls=[];
  const catalog={scopes:[scope,account]};
  const [{getBetaDomainRead},{retryReadNeeded}]=await importWithPorts(['src/lib/cairn-v2/server-read.ts','src/lib/cairn-v2/read-display.ts'],{
    '@/lib/auth/current-tenant-context':{resolveCurrentTenantContext:async()=>({ok:true,tenantContext:tenant})},
    '@/db/queries/portfolio-analysis-scopes':{getReadOnlyTenantPortfolioAnalysisScopeContext:async()=>({
      state:'ready',catalog,resolution:{state:'resolved',scope},
    })},
    '@/lib/portfolio-dashboard':{getPortfolioDashboard:async args=>{
      calls.push(['dashboard',args.demand?.surface,args.includeInvestmentReturn]);
      return {...dashboard(),analysisScopes:catalog.scopes,generatedAt:args.asOf.toISOString()};
    }},
    '@/lib/cairn-v2/target-plan-read':{createBetaInitialTargetReadPorts:()=>({
      structure:ports().structure,
      targets:async args=>{
        calls.push(['targets']);
        return {scope,serviceDate:args.serviceDate,rows:[],status:'ready',approvedPolicy:{policy:null},policyValidation:{status:'missing'}};
      },
    })},
    '@/lib/cairn-v2/history-read':{getBetaHistoryRead:async()=>{calls.push(['history']);return ports().history();}},
    '@/db/queries/period-return-recovery':{readRecoveredReturnCurve:async()=>{calls.push(['curve']);return null;}},
    '@/db/queries/account-history-review':{readAccountHistoryReview:async(context,id)=>{
      if(reviewUnavailable) throw Error('review unavailable');
      calls.push(['review',context.ownerUserId,id]);return {excludedTickers:['VOO'],excludedLabels:[],points:[{date:'private'}]};
    }},
    '@/lib/cairn-v2/server-current-value':{readOriginalCurrentValue:async args=>{
      calls.push(['current',args.currentOnly]);return {kind:'legacy',data:args.dashboard};
    }},
    '@/lib/cairn-v2/heatmap-read':{getBetaHeatmapRead:async()=>{calls.push(['heatmap']);}},
    '@/lib/cairn-v2/target-plan-contribution':{getBetaAdditionalContributionPreview:async()=>{calls.push(['preview']);}},
    '@/db/queries/target-policy':{getReadOnlyTenantApprovedTargetPolicy:async()=>{calls.push(['policy']);}},
  });
  const params={mode:'domain',scope:'all',currency:'KRW',cashAmountKrw:'1000000'};
  const {view}=await getBetaDomainRead(params,{includeCurrentValue:true,structureOnly:true});
  assert.deepEqual(calls,[['dashboard','structure',false],['targets'],['current',undefined],['review',owner,account.accountId]]);
  assert.deepEqual(view.domain.currentValuePresentation.data.holdings,[]);
  assert.equal(view.domain.currentValuePresentation.data.totalValueKrw,0);
  assert.equal(view.domain.historyOmitted,true);
  assert.equal(view.domain.accountHistoryReview,undefined);
  assert.equal(retryReadNeeded(view),false);
  assert.equal(view.domain.planning.contribution.state,'idle');
  reviewUnavailable=true;
  const failed=await getBetaDomainRead(params,{includeCurrentValue:true,structureOnly:true});
  assert.equal(failed.view.domain.currentValuePresentation.kind,'unavailable');
  assert.equal(failed.view.domain.currentValuePresentation.data,undefined);
  assert.equal(retryReadNeeded(failed.view),true);
  reviewUnavailable=false;
  const refreshed=await getBetaDomainRead(params,{includeCurrentValue:true,structureOnly:true});
  assert.equal(retryReadNeeded(refreshed.view),false);
  assert.deepEqual(refreshed.view.domain.currentValuePresentation.data.holdings,[]);
  for(const [input,expected] of [[{},'idle'],[{cashAmountKrw:'-1'},'invalid'],[{currency:'USD'},'unsupported'],[{minBuyPct:'101'},'invalid']]){
    calls.length=0;
    const result=await getBetaDomainRead({...params,...input},{skipContribution:true});
    assert.equal(result.view.domain.planning.contribution.state,expected);
    assert.deepEqual(calls.map(c=>c[0]).sort(),['curve','dashboard','history','targets']);
  }
});

test('home policy and preview can finish while history is pending, with both basis checks',async()=>{
  const order=[];
  const times=[];
  let release;
  const baseline=ports(undefined);
  const history=new Promise(resolve=>{release=resolve});
  const request=readBetaDomain({mode:'domain',cashAmountKrw:'1000000'},{
    ...baseline,history:()=>history,
    dashboard:async args=>{times.push(args.asOf);return baseline.dashboard(args);},
    structure:async args=>{times.push(args.asOf);return baseline.structure(args);},
    targets:async args=>{times.push(args.asOf);order.push('policy');return {scope:args.scope,serviceDate:args.serviceDate,rows:[],status:'ready',approvedPolicy:{policy:null},policyValidation:{status:'missing'}};},
    contribution:async()=>{order.push('preview');return {};},
  });
  await new Promise(resolve=>setImmediate(resolve));
  const beforeHistory=[...order];
  release(await baseline.history());
  await request;
  assert.deepEqual(beforeHistory,['policy','preview','policy']);
  assert.equal(times.length,4);
  assert.equal(times[0].getTime(),Date.parse(at));
  assert.equal(times[1],times[0]);
  assert.equal(times[2],times[0]);
  assert.equal(times[3],undefined,'preview recheck must read fresh valuation evidence');
});

test("pending onboarding prices keep cost evidence and never imply a total loss",()=>{
  const row={id:"unpriced",quantity:2,priceStatus:"pending",priceSource:"pending_onboarding",currency:"KRW",costBasisKrw:20000,valueKrw:0};
  const result=investmentHoldingReturn([row],{positions:[]});
  assert.equal(result.returnPct,null);
  assert.equal(result.pnlKrw,null);
  assert.equal(result.coverage.confirmed,0);
  assert.equal(result.rows[0].valueKrw,null);
  assert.equal(result.rows[0].costKrw,20000);
});

test("holding trace uses admitted ID and confirmed current value, never a missing quote's dashboard zero", async () => {
  const {holdingMarks, valuationTrace, portfolioMarks} = await import("../src/lib/cairn-v2/valuation-trace.ts");
  const row = {holdingId:"a", ticker:"069500", cells:[
    {date:"2026-01-01", marketValueKrw:13000},
    {date:"2026-01-02", marketValueKrw:14100},
    {date:"2026-01-04", marketValueKrw:15600},
    {date:"2026-01-05", marketValueKrw:0},
  ]};
  const heatmap = {currentDate:"2026-01-05",history:{rows:[row,{...row,holdingId:"b",cells:[]}]}};
  assert.deepEqual(holdingMarks(heatmap,"missing",123),[]);
  assert.deepEqual(holdingMarks({...heatmap, history:{rows:[row,row]}},"a",123),[]);
  const values = holdingMarks(heatmap,"a",null);
  assert.equal(values.at(-1).value,null);
  assert.deepEqual(valuationTrace(values).map(p=>p.move),[true,false,true]);
  assert.equal(valuationTrace(holdingMarks(heatmap,"a",16400)).at(-1).value,16400);
  assert.deepEqual(valuationTrace([values[0], values[0], values[1]]),[]);
  const view = {domain:{historyState:"partial",historyDisplayCurrency:"KRW"},history:[
    {date:"2026-01-01",rowKind:"partial",valuationCoverage:"complete",valueKrw:80000},
    {date:"2026-01-02",rowKind:"partial",valuationCoverage:"partial",valueKrw:25000},
  ]};
  assert.deepEqual(portfolioMarks(view).map(row=>row.value),[80000,null]);
});
