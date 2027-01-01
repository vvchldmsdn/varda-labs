import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { importUiWithPorts } from './helpers/import-ui-with-ports.mjs';
import { labTradePeriod, nativeLabDefaultWindow } from '../src/lib/investment-lab-native-period.ts';
import { loadInvestmentLabCounterfactualReadModel, loadInvestmentLabKodexComparison } from '../src/lib/investment-lab-counterfactual-read-loader.ts';

const scope = { kind: 'account', key: 'account:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', accountCode: 'brokerage' };
const params = { mode: 'domain', currency: 'KRW', scope: scope.key, run: '1', start: '2026-01-05', end: '2026-01-08' };
const dates = ['2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08'];
const period = { selectedStartServiceDate: dates[0], selectedEndServiceDate: dates[3], reason: null };
const segment = (role, days) => ({ role, rows: days.map(serviceDate => ({ serviceDate, totalMarketValueKrw: 5000 })) });
const issue = (date, reason = 'fx_missing') => ({ date, label: '테스트 ETF', reason });

test('period controls use one series, keep missing dates out of shortcuts and require distinct handles', async () => {
  const [{ labPeriodDates, labPeriodPresets, labPeriodScale }, { DateRange }] = await importUiWithPorts([
    'src/components/cairn-v2/lab-presentation.ts', 'src/components/cairn-ui/date-range.tsx',
  ], {});
  const days = ['2026-02-15', '2026-03-02', '2026-03-08', '2026-03-10'];
  assert.equal(labPeriodScale(days.slice(1,3), days), days, 'a narrower result can expand to the same observed scale');
  for (const changed of [[days[0], days[2]], [days[0], '2026-02-16'], [], [days[1]]]) {
    assert.equal(labPeriodScale(changed, days), changed, 'never stitch different observations');
  }
  const segments = [segment('legacy_display', ['2025-05-01', '2025-05-02']),
    segment('current_writer', dates), segment('current_writer', days)];
  assert.deepEqual(labPeriodDates({ observedHistory: { segments } }, false), days);
  assert.deepEqual(labPeriodDates({ observedHistory: { segments: segments.slice(0, 1) } }, false), []);
  const presets = labPeriodPresets(days);
  assert.deepEqual(presets, [
    { days: 7, start: days[2], end: days[3] },
    { days: null, start: days[0], end: days[3] },
  ]);
  const render = value => renderToStaticMarkup(createElement(DateRange, {
    dates: days, value, presets: presets.map((p, i) => ({ ...p, label: ['7일', '전체'][i] })),
    onChange: () => assert.fail('rendered controls must not update a draft'),
  }));
  const html = render({start: days[1], end: days[2]});
  const inputs = html.match(/<input[^>]+>/g);
  assert.equal(inputs.length, 2);
  for (const [i, input] of inputs.entries()) {
    assert.match(input, /type="range"/);
    assert.ok(input.includes('aria-valuetext="' + days[i + 1] + '"'));
    assert.ok(input.includes(i ? 'min="2"' : 'max="1"'));
  }
  assert.match(render(presets[0]), /aria-pressed="true"[^>]*>7일</);
  assert.doesNotMatch(render({start: days[2], end: days[2]}), /type="range"/);
});

test('comparison details round only the summary and distinguish pending, empty and unavailable schedules', async () => {
  const [{ LabComparisonDetails }] = await importUiWithPorts(['src/components/cairn-v2/lab-comparison-details.tsx'], {});
  const current = { serviceDate: dates[1], actualMarketValueKrw: 1200.25, scenarioMarketValueKrw: 1210.875,
    differenceKrw: 10.625, valuationPriceDate: dates[0], valuationCarryDays: 1, hasPendingExecution: true };
  const render = schedule => renderToStaticMarkup(createElement(LabComparisonDetails, {
    current, comparison: { rows: [current, {serviceDate: dates[2]}], schedule, coverage: { pendingAtEndRows: 0 } },
  }));
  const html = render([{direction: 'outflow'}, {direction: 'inflow'}, {direction: 'inflow'}]);
  assert.match(html, /선택일 평가.*2026-01-06.*-11원.*포트 − KODEX 200/);
  assert.match(html, /1,200원.*1,211원.*1,200\.25원.*1,210\.875원.*-10\.625원/);
  assert.match(html, /가격 관측일.*2026-01-05/);
  assert.match(html, /반영을 기다리는 매매/);
  const nearDate = render([dates[3], dates[0], dates[0], dates[0], dates[1], dates[2]].map(executionServiceDate =>
    ({direction:'inflow',eventDate:dates[0],executionServiceDate,executionPriceDate:dates[0],amountKrw:1200})));
  assert.match(nearDate,/선택일 반영.*1건.*다음 가상 반영일.*2026-01-07/);
  assert.match(html, /총 3건 · 매수 2건 · 매도 1건/);
  assert.match(render([]), /반영된 가상 매매가 없습니다/);
  assert.match(render(undefined), /일정은 확인할 수 없습니다/);
});

test('period candidate only uses one observed current-writer segment after the last in-range issue', () => {
  const result = labTradePeriod(period, [segment('legacy_display', [dates[0]]), segment('current_writer', dates.slice(1))], {
    blocked: [issue('2025-01-01'), { ...issue(dates[0]), privateEvent: 'never sent' }, issue('2027-01-01')],
    valued: [{ date: dates[1], basis: 'historical_fx' }, { date: dates[3], basis: 'reported_execution_krw' }],
  });
  assert.deepEqual(result.blocked, [issue(dates[0])]);
  assert.deepEqual(result.candidate, { start: dates[2], end: dates[3] }, 'skip an otherwise valued trade at the proposed starting observation');
  assert.deepEqual(result.valued, { recorded_krw: 0, historical_fx: 1, reported_execution_krw: 1 });
  assert.doesNotMatch(JSON.stringify(result), /privateEvent|2025-01-01|2027-01-01/);
});

test('verified service boundaries include anchor day trades once and defer trades after the last cutoff', () => {
  const evidence={usesServiceDates:true,blocked:[issue(dates[3])],valued:[
    {date:dates[0],basis:'historical_fx'},{date:dates[3],basis:'recorded_krw'}]};
  const result=labTradePeriod(period,[],evidence);
  assert.deepEqual(result.blocked,[]);
  assert.equal(result.valued.historical_fx,1);
  assert.equal(result.valued.recorded_krw,0);
});

test('one observation in each segment does not form a range, even with two dates on screen', () => {
  const segments = [segment('current_writer', [dates[1]]), segment('current_writer', [dates[2]]), segment('legacy_display', [dates[3]])];
  assert.equal(labTradePeriod(period, segments, { blocked: [issue(dates[0])] }).candidate, null);
  assert.equal(labTradePeriod({ ...period, reason: 'end_not_observed' }, segments, { blocked: [issue(dates[0])] }), null);
  assert.equal(labTradePeriod(period, segments, { blocked: [issue('2025-01-01')] }), null);
});

async function comparisonComponents(savedDate) {
  const query = new URLSearchParams(params);
  return importUiWithPorts([
    'src/components/cairn-v2/beta-lab.tsx', 'src/lib/cairn-v2/lab-contract.ts',
  ], {
    'next/dynamic': { default: () => () => { throw Error('loaded a closed research panel'); } },
    'next/navigation': { usePathname: () => '/beta/investment-lab', useSearchParams: () => query, useRouter: () => ({ push() { throw Error('render navigated'); } }) },
    'next/link': { default: () => null, useLinkStatus: () => ({pending:false}) },
    '@/components/cairn-v2/beta-provider': { useBetaReadFreshness: () => null, useBetaExistingCrudAvailable: () => false, useBetaPreferences: () => ({ reduceEffects: true, researchTabs: {} }) },
    '@/components/cairn-v2/beta-shell': { BetaShell: ({ children }) => children },
    '@/components/cairn-v2/visit-context': { useVisitSlot: () => savedDate && { read: () => savedDate } },
    '@/components/holding-analysis-recovery': { HoldingAnalysisRecovery: () => null },
    '@/components/recovery/recovery-notice': { RecoveryNotice: () => null },
    '@/components/investment-lab/investment-lab-comparison-chart': { InvestmentLabComparisonChart: () => { throw Error('rendered a blocked result'); } },
  });
}

test('the comparison plot restores an observed date, falls back when removed and keeps both date handles', async () => {
  const [{ BetaLab }, { labKey }] = await comparisonComponents(dates[1]);
  const rows = dates.map((serviceDate,i) => ({ serviceDate, actualMarketValueKrw: 5000 + i, scenarioMarketValueKrw: 5000 + i * 2,
    differenceKrw: i, valuationPriceDate: serviceDate, valuationCarryDays: 0 }));
  const read = {
    state: 'ready', message: '', scopes: [], queryKey: labKey(params),
    model: { period: { ...period, status: 'selected' }, scopeEvidence: { includedAccountCodes: ['brokerage'] },
      observedHistory: { status: 'ready', segments: [], coverage: { admittedDateCount: rows.length, skippedDateCount: 0 } },
      comparison: { status: 'ready', rows, coverage: { pendingAtEndRows: 0, delayedExecutionRows: 0 }, schedule: [], blockers: [] } },
  };
  const html = renderToStaticMarkup(createElement(BetaLab, {read}));
  const plot = html.indexOf('data-research-plot');
  const bar = html.indexOf('data-period-bar');
  assert.ok(plot > 0 && bar > plot);
  assert.equal(html.match(/type="range"/g)?.length, 2);
  assert.match(html.slice(bar), /시작일 조절.*종료일 조절.*최대/s);
  assert.doesNotMatch(html, /관측일 순서/);
  assert.match(html, /data-research-plot[^>]+aria-valuenow="1"/);
  const renderRows = next => renderToStaticMarkup(createElement(BetaLab, {read:{
    ...read, displayBinding:'admitted', readReceipt:'fresh',
    model:{...read.model,comparison:{...read.model.comparison,rows:next}},
  }}));
  assert.match(renderRows(rows.slice(1)), /data-research-plot[^>]+aria-valuenow="0"/);
  assert.match(renderRows(rows.filter(row=>row.serviceDate!==dates[1])), /data-research-plot[^>]+aria-valuenow="2"/);
});

test('the comparison notice shows the affected publicly named trade, an explicit dated run button, and no financial totals', async () => {
  const [{ BetaLab }, { labKey }] = await comparisonComponents();
  const segments = [segment('current_writer', dates)];
  const tradeEvidence = labTradePeriod(period, segments, { blocked: [issue(dates[1]), issue(dates[1])] });
  const read = {
    state: 'blocked', message: 'fixture', scopes: [], queryKey: labKey(params),
    model: { period: { ...period, status: 'unavailable', reason: 'range_evidence_incomplete' }, tradeEvidence,
      personalHistory: {points:[{date: dates[0], components:[{account:'brokerage', valueKrw:5000}]}]},
      observedHistory: { status: 'ready', segments, coverage: { admittedDateCount: dates.length, skippedDateCount: 0 } },
      scopeEvidence: { includedAccountCodes: ['brokerage'] }, fount: {}, funding: null,
      comparison: { status: 'blocked', rows: [], summary: null, returns: null, blockers: [], scenario: {}, coverage: {} } },
  };
  const html = renderToStaticMarkup(createElement(BetaLab, { read }));
  assert.match(html, /거래 당시 원화 금액/);
  assert.match(html, /테스트 ETF/);
  assert.equal(html.match(/<time dateTime="2026-01-06"/gi)?.length, 1);
  assert.match(html, /2026-01-07 ~ 2026-01-08 비교 실행/);
  assert.match(html, /저장 출처별 실제 평가액 관측 경로/);
  assert.match(html, /저장된 평가 기록 · 1일/);
  assert.match(html, /관측·가격·자금 근거/);
  assert.doesNotMatch(html, /저장된 계좌별 평가와 수익률|비교일별 근거 표|<pre>/);
  assert.doesNotMatch(html, /KODEX 200 가상 경로 · KRW|실제 기말 평가 · KRW/);
});

test('anchor-day trade holds back the otherwise ready KODEX result; an explicit new period runs once with its own results', async () => {
  const [{ readBetaLab }, { labHref }] = await importUiWithPorts(['src/lib/cairn-v2/lab-service.ts', 'src/lib/cairn-v2/lab-contract.ts'], {});
  const events = [{ eventDate: dates[0], eventType: 'buy', sequence: 1, account: 'brokerage', amountKrw: 100,
    quantityDelta: 1, price: 100, fxRate: null, assetCurrency: 'KRW', isCorrection: false }];
  const repo = {
    loadEvents: async () => events,
    loadSnapshots: async () => dates.map(snapshotDate => ({ snapshotDate, account: 'brokerage',
      source: 'varda_manual_daily_snapshot', ruleVersion: 'varda-manual-daily-snapshot-v1', totalMarketValue: 5000, cashValue: 0, usdKrw: 1200 })),
    loadScenarioCloses: async () => ['2026-01-02', ...dates].map(priceDate => ({ priceDate, closePrice: 100, adjustedClosePrice: 100, source: 'fixture' })),
    loadVooCloses: async () => [], loadFxRows: async () => [],
    loadAnchorPositionRows: async () => [], loadAnchorPriceRows: async () => [],
  };
  const evidence = { engineAccount: 'brokerage', includedAccountCodes: ['brokerage'], nativeTradeEvidence: { blocked: [], valued: [{ date: dates[0], basis: 'recorded_krw' }] }};
  let runs = 0;
  const ports = {
    session: async () => ({ ok: true, tenantContext: { ownerUserId: 'synthetic' }}),
    scopes: async () => ({ state: 'ready', resolution: { state: 'resolved', scope }, catalog: { scopes: [scope] }}),
    evidence: async () => evidence,
    research: async ({request}) => {
      runs++;
      const source = await loadInvestmentLabCounterfactualReadModel(repo, request, undefined, undefined, 'brokerage');
      assert.equal(source.model.status, 'ready', 'the original date-only engine omits anchor-day flows');
      return source;
    },
  };
  const first = await readBetaLab(params, ports);
  assert.equal(runs, 1, 'finding a candidate must not run another study');
  assert.equal(first.state, 'blocked');
  assert.equal(first.model.period.status, 'unavailable');
  assert.equal(first.model.comparison.status, 'blocked');
  assert.equal(first.model.comparison.summary, null);
  assert.deepEqual(first.model.comparison.rows, []);
  assert.equal(first.model.comparison.returns, null);
  assert.equal(first.model.funding, null);
  assert.deepEqual(first.model.tradeEvidence.candidate, { start: dates[1], end: dates[3] });
  const href = new URL(labHref(first.context, { ...first.model.tradeEvidence.candidate, run: '1' }, 'test-epoch'), 'https://cairn.invalid');
  assert.equal(href.searchParams.get('scope'), scope.key);
  assert.equal(href.searchParams.get('_betaRead'), 'test-epoch');
  assert.equal(href.hash, '#lab-comparison');
  const next = await readBetaLab(Object.fromEntries(href.searchParams), ports);
  assert.equal(runs, 2);
  assert.equal(next.state, 'ready');
  assert.equal(next.model.tradeEvidence, null);
  assert.equal(next.model.comparison.summary.startServiceDate, dates[1]);
  assert.equal(next.model.comparison.summary.endServiceDate, dates[3]);
  assert.equal(next.model.comparison.summary.actualEndValueKrw, 5000);
});

test('default scoped read runs the original model once on verified observations; explicit dates and legacy defaults retain their own ranges', async () => {
  const price = priceDate => ({priceDate, closePrice: 100, adjustedClosePrice: 100, source: 'fixture'});
  const snapshotRows = dates.map(snapshotDate => ({ snapshotDate, account: 'brokerage',
    source: 'varda_manual_daily_snapshot', ruleVersion: 'varda-manual-daily-snapshot-v1', totalMarketValue: 5000, cashValue: 0, usdKrw: 1200 }));
  const evidence = {snapshotRows, nativeTradeEvidence: {
    blocked: [issue(dates[0], 'opening_boundary')],
    valued: [{date: dates[0], basis: 'recorded_krw'}],
  }, eventRows: [], engineAccount: 'brokerage', anchorPositionRows: [], supportsLegacyTargetPolicy: false,
    fountAdjustment: {status: 'not_applicable'}, includedAccountCodes: ['brokerage']};
  let runs = 0, admittedPrices = true;
  const [query, service] = await importUiWithPorts(['src/db/queries/investment-lab.ts', 'src/lib/cairn-v2/lab-service.ts'], {
    '@/db/client': {db: {}},
    '@/lib/investment-lab-counterfactual-read-loader': {
      loadInvestmentLabCounterfactualReadModel,
      loadInvestmentLabKodexComparison: (repository, ...args) => {
        runs++;
        // Scoped events, snapshots and financial calculations are the real code.
        return loadInvestmentLabKodexComparison({
          ...repository,
          loadScenarioCloses: async () => admittedPrices ? ['2026-01-02', ...dates].map(price) : [],
        }, ...args);
      },
    },
    '@/db/queries/target-policy': { getReadOnlyTenantApprovedTargetPolicy: () => { throw Error('unexpected target read'); } },
    '@/db/queries/target-policy-holding-universe': { getReadOnlyTenantTargetPolicyHoldingUniverse: () => { throw Error('unexpected universe read'); } },
  });
  const ports = {
    session: async () => ({ok:true,tenantContext:{ownerUserId:'synthetic'}}),
    scopes: async () => ({state:'ready',resolution:{state:'resolved',scope},catalog:{scopes:[scope]}}),
    evidence: async () => evidence,
    research: query.getReadOnlyTenantInvestmentLabKodexForScope,
  };
  const simple = {mode:'domain',scope:scope.key,currency:'KRW'};
  assert.equal((await service.readBetaLab(simple, ports)).state, 'idle');
  assert.equal(runs, 0);
  const adjusted = await service.readBetaLab({...simple,run:'1'}, ports);
  assert.equal(runs, 1);
  assert.equal(adjusted.state, 'ready');
  assert.deepEqual(adjusted.model.defaultContext, {
    originalStart:dates[0],originalEnd:dates[3],lastBlockedDate:dates[0],reasons:['opening_boundary'],
  });
  assert.equal(adjusted.model.period.status, 'current_writer');
  assert.equal(adjusted.model.period.requestedStartServiceDate, null);
  assert.equal(adjusted.model.period.requestedEndServiceDate, null);
  assert.equal(adjusted.model.period.selectedStartServiceDate, dates[1]);
  assert.equal(adjusted.model.comparison.summary.startServiceDate, dates[1]);
  assert.equal(adjusted.model.comparison.summary.endServiceDate, dates[3]);
  const explicit = await service.readBetaLab(params, ports);
  assert.equal(runs, 2);
  assert.equal(explicit.state, 'blocked');
  assert.equal(explicit.model.defaultContext, null);
  assert.equal(explicit.model.period.requestedStartServiceDate, dates[0]);
  assert.equal(explicit.model.comparison.summary, null);
  admittedPrices = false;
  const insufficient = await service.readBetaLab({...simple,run:'1'}, ports);
  assert.equal(runs, 3);
  assert.equal(insufficient.state, 'blocked', 'default selection does not upgrade a price blocker');
  assert.equal(insufficient.model.comparison.summary, null);
  admittedPrices = true;
  const legacy = await service.readBetaLab({...simple,run:'1'}, {...ports,evidence:async()=>({...evidence,nativeTradeEvidence:undefined})});
  assert.equal(runs, 4);
  assert.equal(legacy.state, 'ready');
  assert.equal(legacy.model.defaultContext, null);
  assert.equal(legacy.model.comparison.summary.startServiceDate, dates[0]);
  const preview = await service.readBetaLab(simple, ports, true);
  assert.equal(runs,5);
  assert.equal(preview.state,'ready');
  assert.deepEqual(preview.model.comparison.rows,adjusted.model.comparison.rows);
  assert.equal(preview.queryKey,(await service.readBetaLab(simple,ports)).queryKey);
  const denied=await service.readBetaLab(simple,{...ports,session:async()=>({ok:false,failure:{httpStatus:401}})},true);
  assert.equal(denied.state,'unauthorized');
  assert.equal(runs,5);
  assert.equal(nativeLabDefaultWindow(evidence, {startServiceDate:dates[0]}), null, 'even an invalid explicit request is not rewritten');
});

test('beta uses only the requested study and matches the full study for both ready and blocked accounts', async () => {
  const [{adaptLab}] = await importUiWithPorts(['src/lib/cairn-v2/lab-contract.ts'], {});
  const days = Array.from({length: 12}, (_, i) => new Date(Date.UTC(2026, 0, 5 + i)).toISOString().slice(0, 10));
  const request = {startServiceDate:days[0], endServiceDate:days.at(-1)};
  const accounts = ['brokerage', 'isa', 'irp'];
  const snapshots = days.flatMap(snapshotDate => accounts.map(account => ({
    snapshotDate, account, totalMarketValue: account === 'brokerage' ? 5000 : 1000, cashValue: 0, usdKrw: 1300,
    source: 'varda_manual_daily_snapshot', ruleVersion: 'varda-manual-daily-snapshot-v1',
  })));
  const prices = ['2026-01-04', ...days].map(priceDate => ({priceDate, closePrice: 100, adjustedClosePrice: 100, source: 'fixture'}));
  const sell = {account:'isa', eventDate:days[2], eventType:'sell', sequence:1, amountKrw:2000,
    quantityDelta:-20, price:100, assetCurrency:'KRW', fxRate:null, isCorrection:false};
  const forbidden = () => assert.fail('unrequested auxiliary read');
  for (const [account, events, marks, status, saleFunding] of [
    ['all', [], snapshots, 'ready'],
    ['all', [sell], snapshots, 'blocked'],
    ['brokerage', [], snapshots, 'ready'],
    ['brokerage', [], [...snapshots, snapshots[3]], 'blocked'],
    ['brokerage', [{...sell,account:'brokerage'}], snapshots, 'blocked', {
      eventAccounts: ['small'], values: new Map([['small', new Map(days.map(day=>[day,1000]))]]),
    }],
  ]) {
    const repository = {
      saleFunding,
      loadEvents: async () => events,
      loadSnapshots: async () => marks,
      loadScenarioCloses: async () => prices,
      loadFountRuntimeEvidence: async () => ({status:'not_applicable'}),
      loadVooCloses: async () => prices, loadFxRows: async () => [],
      loadAnchorPositionRows: async () => [], loadAnchorPriceRows: async () => [],
    };
    const full = await loadInvestmentLabCounterfactualReadModel(repository, request, undefined, undefined, account);
    const compact = await loadInvestmentLabKodexComparison({
      ...repository, loadVooCloses: forbidden, loadFxRows: forbidden,
      loadAnchorPositionRows: forbidden, loadAnchorPriceRows: forbidden, loadApprovedTargetPolicyContext: forbidden,
    }, request, account);
    const evidence = {engineAccount:account, includedAccountCodes:accounts};
    assert.equal(compact.model.status, status);
    const projected=adaptLab(compact,evidence);
    const reference=adaptLab(full,evidence);
    assert.deepEqual({...projected,comparison:{...projected.comparison,schedule:undefined}},reference);
    assert.equal("schedule" in full.model,false);
    if(status==="ready"){
      assert.equal(projected.comparison.schedule?.length, compact.model.coverage.appliedFlowRows);
      assert.equal(adaptLab({...compact,period:{...compact.period,status:"invalid",reason:"end_not_observed"}},evidence).comparison.schedule,undefined);
    }
    assert.equal(compact.rollingComparison, undefined);
    if (status === 'ready') {
      assert.equal(full.rollingComparison.candidateWindowCount, 3);
      assert.equal(compact.model.rows.at(-1).scenarioMarketValueKrw, account === 'all' ? 7000 : 5000);
    } else {
      assert.equal(compact.model.summary, null);
      assert.deepEqual(compact.model.rows, []);
      if (events.length) assert.ok(compact.model.blockers.includes('account_composition_incomplete'));
    }
  }
});

test('daily comparison evidence keeps all dates reachable and renders one selected week at a time', async () => {
  const [{ LabObservations }] = await importUiWithPorts(['src/components/cairn-v2/lab-observations.tsx'], {});
  const rows = Array.from({ length: 386 }, (_, i) => ({
    serviceDate: new Date(Date.UTC(2025, 10, 25 + i)).toISOString().slice(0, 10),
    valuationPriceDate: '2025-11-25', valuationCarryDays: i, hasPendingExecution: i === 200,
    actualMarketValueKrw: 20000.25 + i, scenarioMarketValueKrw: 21000.875 + i, differenceKrw: 1000.625,
  }));
  for (const selected of [0, 200, 385]) {
    const html = renderToStaticMarkup(createElement(LabObservations, { rows, selected }));
    const body = html.split('<tbody>')[1].split('</tbody>')[0];
    assert.equal((body.match(/<tr /g) ?? []).length, 7);
    assert.equal((html.match(/<option /g) ?? []).length, 386);
    assert.ok(body.includes(rows[selected].serviceDate));
    assert.doesNotMatch(body, /\.875|\.25<\/td>/);
    assert.match(html, /-1,001원/);
    assert.match(html, /-1000\.625/);
    assert.ok(html.includes(selected === 200 ? '있음' : '없음'));
  }
});
