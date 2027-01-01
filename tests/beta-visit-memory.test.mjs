import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToReadableStream, renderToStaticMarkup } from "react-dom/server";
import { createBetaReadFreshness } from "../src/lib/cairn-v2/read-freshness.ts";
import { visitKey } from "../src/lib/cairn-v2/visit-memory.ts";
import { importUiWithPorts } from "./helpers/import-ui-with-ports.mjs";

const params = { mode: "domain", scope: "all", currency: "KRW" };
const home = { page: "/beta", key: visitKey(params), binding: "A", serviceDate: "2026-01-01" };
const saved = { displayBinding: "A", serviceDate: home.serviceDate, readReceipt: "1", content: createElement("div", null, "old") };

test("a previous financial screen is bound to its layout, page, owner/catalog, inputs, day and language", t => {
  t.mock.timers.enable({apis:["Date", "setTimeout"], now: 1_000});
  const {visits} = createBetaReadFreshness();
  visits.remember(home, "ko", saved);
  assert.equal(visits.previous({...home, key:visitKey({mode:"domain"})}, "ko"), saved);
  assert.equal(createBetaReadFreshness().visits.previous(home, "ko"), null);
  assert.equal(visits.previous(home, "en"), null);
  for (const change of [{page:"/beta/history"}, {binding:"B"}, {serviceDate:"2026-01-02"}]) {
    assert.equal(visits.previous({...home, ...change}, "ko"), null);
  }
  for (const change of [{scope:"account:A"}, {currency:"USD"}, {currency:["KRW","KRW"]}, {_betaRead:"new"},
    {cashAmountKrw:"10000"}, {model:"economic"}, {run:"1"}, {recordPeriod:"90"}, {start:"2025-01-01"}]) {
    assert.equal(visits.previous({...home, key:visitKey({...params, ...change})}, "ko"), null);
  }
  t.mock.timers.tick(119_999);
  let pending = visits.previous(home, "ko");
  assert.equal(pending, saved);
  const unsubscribe = visits.subscribe(() => {pending = visits.previous(home, "ko");});
  t.mock.timers.tick(1);
  assert.equal(pending, null, "a stalled refresh retires its preview without another render");
  unsubscribe();
  assert.equal(visits.previous(home, "ko"), null);
});

test("write, session or fixture changes retire all previous screens and the read-only journal", () => {
  const store = createBetaReadFreshness();
  const key = JSON.stringify(["scope", "account", "session", "12:2"]);
  for (const invalidate of [() => store.begin("changed"), store.leaveDomain, store.visits.clear,
    () => store.visits.remember(null, "ko", null),
    () => store.visits.remember({...home,binding:"B"}, "ko", {...saved,displayBinding:"B"})]) {
    store.visits.remember(home, "ko", saved);
    store.visits.rememberJournal(key, {records:[{id:"one"}]});
    assert.equal(store.visits.previousJournal(key).records[0].id, "one");
    assert.equal(store.visits.previousJournal(key.replace("12:2", "12:3")), null);
    let notified = false;
    const unsubscribe = store.visits.subscribe(() => {notified = true;});
    invalidate();
    unsubscribe();
    assert.equal(notified, true);
    assert.equal(store.visits.previous(home, "ko"), null);
    assert.equal(store.visits.previousJournal(key), null);
  }
});

test("React shows a previous visit after admission and before the slow new valuation settles, then replaces it", async t => {
  const store = createBetaReadFreshness();
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {configurable:true, value:{location:{hash:""}}});
  t.after(() => {if (original) Object.defineProperty(globalThis, "window", original); else delete globalThis.window;});
  const [{streamDomainScreen}] = await importUiWithPorts(["src/app/beta/domain-screen.tsx"], {
    react: {useSyncExternalStore: (_subscribe, snapshot) => snapshot(), useLayoutEffect: effect => effect()},
    "@/components/cairn-v2/beta-provider": {
      useBetaReadFreshness: () => ({store}), BetaVisitPreview: ({children}) => createElement("aside", null, children),
    },
    "@/components/i18n/locale-provider": {useI18n: () => ({locale:"ko", t: ko => ko})},
    "@/components/cairn-v2/beta-loading-screen": {BetaLoadingScreen: () => "waiting"},
  });
  const Screen = ({read}) => createElement("p", null, read.view.totalKrw + (read.displayBinding ? " active" : " preview"));
  const result = (receipt, amount) => ({context: params, readReceipt:receipt, displayBinding:"A", serviceDate:home.serviceDate,
    view:{domain:{state:"ready", valueState:"ready"}, totalKrw:amount}});
  const render = async page => {
    const stream = await renderToReadableStream(page);
    await stream.allReady;
    return new Response(stream).text();
  };
  const first = await streamDomainScreen(home.page, params, createElement(Screen), async admit => {
    admit(home.binding, home.serviceDate);
    return result("first", 100);
  });
  assert.match(await render(first), /100 active/);
  const check = Promise.withResolvers(), valuation = Promise.withResolvers();
  let admitted = false, complete = false, calls = 0;
  const next = streamDomainScreen(home.page, params, createElement(Screen), async admit => {
    calls++;
    await check.promise;
    admit(home.binding, home.serviceDate);
    await valuation.promise;
    complete = true;
    return result("next", 200);
  }).then(page => {admitted = true; return page;});
  await Promise.resolve();
  assert.equal(admitted, false);
  check.resolve();
  const page = await next;
  const fallback = page.type(page.props).props.fallback;
  const before = performance.now();
  const pending = renderToStaticMarkup(fallback);
  t.diagnostic("React fixture preview after scope admission: " + (performance.now() - before).toFixed(2) + " ms. Valuation still pending.");
  assert.match(pending, /이전 조회 결과/);
  assert.match(pending, /100 preview/);
  assert.equal(complete, false);
  valuation.resolve();
  const latest = await render(page);
  assert.match(latest, /200 active/);
  assert.doesNotMatch(latest, /100 preview/);
  assert.equal(calls, 1);
  const denied = await streamDomainScreen(home.page, params, createElement(Screen), async () => ({
    context:params, view:{domain:{state:"unauthorized"}},
  }));
  assert.equal(denied.props.visit, null);
  assert.equal(renderToStaticMarkup(denied.type(denied.props).props.fallback), "waiting");
});

test("a simulation visit shares the packed chart but never retains path access or deferred comparison work", async () => {
  const read = {context: params, displayBinding:"A", readReceipt:"1", serviceDate:home.serviceDate, state:"ready",
    model:{pathDetail:{id:"live"}, execution:{status:"ready", displayPaths:{values:[1,1.125], horizon:1}, samplePaths:[]}},
    assetComparison:Promise.resolve(undefined)};
  const [page] = await importUiWithPorts(["src/app/beta/simulation/page.tsx"], {
    "@/lib/cairn-v2/server-access":{prepareBetaPageParams: async query => query},
    "@/lib/cairn-v2/server-simulation":{getBetaSimulationPage:async (_params, authorized) => {
      authorized("A",home.serviceDate);
      return {read,selection:{model:"bootstrap"}};
    }},
    "@/lib/cairn-v2/server-path-selection":{readPagePath: () => {throw new Error("unexpected inspection");}},
    "@/components/cairn-v2/domain-screen":{DomainScreen:()=>null},
    "@/components/cairn-v2/beta-simulation":{BetaSimulation:()=>null},
    "@/components/explanations/calculation-guide-dialog":{CalculationGuideDialog:()=>null},
    "@/components/simulation/economic-calculation-guide":{economicCalculationGuide:{steps:[],notes:[]}},
    "@/components/simulation/economic-execution-section":{EconomicDataEvidence:()=>null},
    "@/components/simulation/simulation-price-evidence":{SimulationPriceEvidence:()=>null},
  });
  const tree = await page.default({searchParams:Promise.resolve(params)});
  const {screen, previous} = await tree.props.result;
  assert.ok(screen.props.chart instanceof Uint32Array);
  assert.equal(previous.content.props.chart, screen.props.chart);
  assert.equal(typeof screen.props.inspectPathAction, "function");
  assert.equal(previous.content.props.inspectPathAction, undefined);
  assert.equal(previous.content.props.read.model.pathDetail, undefined);
  assert.equal(previous.content.props.read.assetComparison, undefined);
  assert.equal(previous.content.props.read.displayBinding, undefined);
});
