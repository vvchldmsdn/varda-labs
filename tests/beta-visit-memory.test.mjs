import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToReadableStream, renderToStaticMarkup } from "react-dom/server";
import { createBetaReadFreshness } from "../src/lib/cairn-v2/read-freshness.ts";
import { visitKey, invalidateBetaVisits, subscribeVisitInvalidation } from "../src/lib/cairn-v2/visit-memory.ts";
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

test("only presentation coordinates survive a back navigation, never a stale request, scope change or trade", () => {
  const store = createBetaReadFreshness();
  const {visits} = store;
  const request = Promise.resolve();
  const page = {...home, ticket:visits.ticket(request)};
  visits.remember(page,"ko",saved);
  const cursor = visits.slot(page,"ko","period",false,true);
  cursor.save(117);
  const risk = visits.slot(page,"ko","risk",false);
  risk.save({sample:117});
  for (const patch of [{binding:"other"},{key:visitKey({...params,scope:"group:x"})},{serviceDate:"2026-01-02"}]) {
    assert.equal(visits.slot({...page,...patch},"ko","risk",true).read(),null);
  }
  assert.equal(visits.slot(page,"en","risk",true).read(),null);
  const preview = visits.slot(page,"ko","risk",true);
  preview.save({sample:90});
  assert.deepEqual(risk.read(),{sample:117});
  const position = {month:"2026-01",day:"2026-01-01",side:"sell"};
  visits.saveJournalPosition("scope/account/session/seq",position,visits.generation());
  assert.equal(visits.journalPosition("other/account/session/seq"),null);
  store.begin("back",true);
  assert.deepEqual(visits.journalPosition("scope/account/session/seq"),position);
  assert.equal(visits.previous(home,"ko"), null);
  assert.equal(visits.slot(home,"ko","period",false,true).read(),117);
  assert.equal(visits.slot(home,"ko","risk",true).read(),null);
  store.begin("trade");
  assert.equal(visits.journalPosition("scope/account/session/seq"),null);
  visits.remember({...home,ticket:visits.ticket(request)},"ko",saved);
  cursor.save(90);
  risk.save({sample:90});
  assert.equal(visits.previous(home,"ko"),null);
  assert.equal(visits.slot(home,"ko","risk",true).read(),null);
  assert.equal(visits.slot(home,"ko","period",false,true).read(),null);
});

test("newly admitted slots survive rollover while old responses cannot repopulate them", () => {
  const {visits} = createBetaReadFreshness();
  const old = {...home, ticket:visits.ticket({})};
  visits.remember(old,"ko",saved);
  const next = {...home, serviceDate:"2026-01-02", ticket:visits.ticket({})};
  const mounted = visits.slot(next,"ko","risk",false);
  visits.remember(next,"ko",{...saved,serviceDate:next.serviceDate});
  mounted.save(117);
  visits.remember(old,"ko",saved);
  assert.equal(visits.slot(next,"ko","risk",true).read(),117);
  assert.equal(visits.previous(home,"ko"),null);
  visits.remember(next,"ko",null);
  assert.equal(mounted.read(),null);
  visits.remember(next,"ko",saved);
  assert.equal(visits.previous(next,"ko"),null);
});

test("expiry is absolute at two minutes or the next 07:00 KST and each page keeps at most two responses", t => {
  t.mock.timers.enable({apis:["Date","setTimeout"],now:Date.parse("2026-01-01T06:59:59+09:00")});
  const {visits} = createBetaReadFreshness();
  const pages=[1,2,3].map(n=>({...home,key:visitKey({...params,n:String(n)})}));
  for(const page of pages) visits.remember(page,"ko",saved);
  assert.equal(visits.previous(pages[0],"ko"),null);
  assert.equal(visits.previous(pages[1],"ko"),saved);
  const slot = visits.slot(home,"ko","risk",false);
  slot.save(1);
  t.mock.timers.tick(1000);
  assert.equal(visits.previous(pages[2],"ko"),null);
  assert.equal(slot.read(),null);
  slot.save(2);
  t.mock.timers.tick(119999);
  visits.slot(home,"ko","risk",true).save(3);
  assert.equal(slot.read(),2);
  t.mock.timers.tick(1);
  assert.equal(slot.read(),null);
});

test("another tab receives only an eviction signal with no reply loop", t => {
  const original=Object.getOwnPropertyDescriptor(globalThis,"window");
  const events=[];
  let count=0;
  const channels=[];
  const target=new EventTarget();
  target.BroadcastChannel=class {
    constructor(){channels.push(this);}
    postMessage(payload){events.push(payload);}
    close(){events.push("closed");}
  };
  Object.defineProperty(globalThis,"window",{configurable:true,value:target});
  t.after(()=>{if(original)Object.defineProperty(globalThis,"window",original);else delete globalThis.window;});
  const release=subscribeVisitInvalidation(()=>count++);
  invalidateBetaVisits();
  channels[0].onmessage({data:"unexpected"});
  channels[0].onmessage({data:"clear"});
  release();
  invalidateBetaVisits();
  assert.equal(count,2);
  assert.deepEqual(events,["clear","closed"]);
});

test("reference screens reuse the authorized read once and reject denied, failed or mismatched service dates",async () => {
  const [{readOnlyScreen}] = await importUiWithPorts(["src/app/beta/read-only-screen.tsx"],{
    "@/components/cairn-v2/domain-screen":{DomainScreen:()=>null},
  });
  const render = read => createElement("div", null, read.state);
  for (const path of ["/beta/portfolio/accounts", "/beta/portfolio/holdings", "/beta/history/snapshots",
    "/beta/history/position-snapshots", "/beta/history/events", "/beta/analysis", "/beta/etfs"]) {
    let calls=0;
    const admitted = Promise.withResolvers();
    const page = await readOnlyScreen(path, params, admit => {
      calls++;
      admit("A",home.serviceDate);
      return admitted.promise;
    },render);
    const {visits} = createBetaReadFreshness();
    assert.equal(page.props.visit.page,path);
    admitted.resolve({...saved,state:"ready"});
    const {previous} = await page.props.result;
    visits.remember(page.props.visit,"ko",previous);
    assert.equal(visits.previous(page.props.visit,"ko").content.props.children,"ready");
    assert.equal(calls,1);
    const changed = await readOnlyScreen(path,params,async admit=>{
      admit("A",home.serviceDate);
      return {...saved,state:"ready",serviceDate:"2026-01-02"};
    },render);
    visits.remember(changed.props.visit,"ko",(await changed.props.result).previous);
    assert.equal(visits.previous(page.props.visit,"ko"),null);
    const failed = await readOnlyScreen(path,params,async admit=>{
      admit("A",home.serviceDate);
      return {...saved,state:"unavailable"};
    },render);
    assert.equal((await failed.props.result).previous,null);
    const denied = await readOnlyScreen(path,params,async()=>({...saved,state:"unauthorized"}),render);
    assert.equal(denied.props.visit,null);
    assert.equal((await denied.props.result).previous,null);
  }
});
