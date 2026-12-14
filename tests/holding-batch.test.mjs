import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { importWithPorts } from "./helpers/import-with-ports.mjs";
import { importUiWithPorts } from "./helpers/import-ui-with-ports.mjs";

const accountId = "11111111-1111-4111-8111-111111111111";
const idle = { status: "idle", results: [] };
const success = { status: "success", message: "Saved", assetId: "33333333-3333-4333-8333-333333333333" };
const draft = (key, extra = {}) => ({ key, instrumentId: "", ticker: key, name: key, market: "us", assetType: "stock", quantity: "2", averageCost: "", currentPrice: "100", ...extra });
function request(rows, extra = {}) {
  const data = new FormData();
  data.set("accountId", accountId);
  data.set("holdings", typeof rows === "string" ? rows : JSON.stringify(rows));
  for (const [key, value] of Object.entries(extra)) data.set(key, value);
  return data;
}
async function fixture(outcomes = []) {
  const writes = [];
  const revalidated = [];
  const [actions] = await importWithPorts(["src/app/portfolio/holdings/new/actions.ts"], {
    "next/cache": { revalidatePath: (path) => revalidated.push(path) },
    "@/lib/holding-onboarding-write": {
      writeSessionOpeningBatch: async (items,date) => {
        writes.push({keys:items.map(row=>row.key),date});
        return {status:"complete",results:items.map(({key})=>({key,result:success}))};
      },
      writeSessionHoldingOnboarding: async (data) => {
      writes.push(Object.fromEntries(data));
      const outcome = outcomes[writes.length - 1] ?? success;
      if (outcome instanceof Error) throw outcome;
      return outcome;
    } },
  });
  return { ...actions, writes, revalidated };
}

describe("holding batch saves", () => {
  it("routes a dated review as one batch and revalidates only on commit",async()=>{
    const f=await fixture();
    const data=request([draft("A"),draft("B")]);
    data.set("balanceDate","2026-10-10");
    const result=await f.createHoldingBatch(idle,data);
    assert.equal(result.status,"complete");
    assert.equal(f.writes.length,1);
    assert.equal(f.writes[0].keys.length,2);
    assert.equal(f.writes[0].date,"2026-10-10");
    assert.ok(f.revalidated.includes("/beta"));
  });
  it("rejects malformed or oversized payloads and more than twelve rows before any write", async () => {
    const f = await fixture();
    for (const rows of ["{broken", " ".repeat(32_001), {}, [], Array.from({ length: 13 }, (_, i) => draft(`A${i}`))]) {
      const result = await f.createHoldingBatch(idle, request(rows));
      assert.equal(result.status, "invalid");
      assert.deepEqual(result.attemptedKeys, []);
    }
    assert.equal(f.writes.length, 0);
    assert.deepEqual(f.revalidated, []);
  });

  it("validates all rows before writing even when only a later row is invalid", async () => {
    const f = await fixture();
    for (const bad of [draft("B", { quantity: "-1" }), draft("B", { averageCost: "0" }), draft("B", { quantity: 2 }), draft(""), draft("A")]) {
      const result = await f.createHoldingBatch(idle, request([draft("A"), bad]));
      assert.equal(result.status, "invalid");
      assert.deepEqual(result.attemptedKeys, []);
    }
    assert.equal(f.writes.length, 0);
  });

  it("marks neither row attempted when a negative KODEX quantity rejects a batch containing valid fractional VOO", async () => {
    const f = await fixture();
    const result = await f.createHoldingBatch(idle, request([
      draft("kodex", { ticker: "069500", name: "KODEX 200", market: "korea", assetType: "etf", quantity: "-1" }),
      draft("voo", { ticker: "VOO", assetType: "etf", quantity: "0.896567" }),
    ]));
    assert.equal(result.status, "invalid");
    assert.deepEqual(result.attemptedKeys, []);
    assert.equal(result.results.find(row => row.key === "kodex")?.result.status, "invalid");
    assert.equal(f.writes.length, 0);
    assert.deepEqual(f.revalidated, []);
  });

  it("rejects duplicate canonical instruments regardless of row key or ticker case", async () => {
    const f = await fixture();
    const result = await f.createHoldingBatch(idle, request([draft("one", { ticker: " aapl " }), draft("two", { ticker: "AAPL" })]));
    assert.equal(result.status, "invalid");
    assert.deepEqual(result.attemptedKeys, []);
    assert.equal(f.writes.length, 0);
  });

  it("accepts twelve distinct holdings and revalidates each affected route only once", async () => {
    const f = await fixture();
    const result = await f.createHoldingBatch(idle, request(Array.from({ length: 12 }, (_, i) => draft(`A${i}`))));
    assert.equal(result.status, "complete");
    assert.equal(f.writes.length, 12);
    assert.equal(result.results.length, 12);
    assert.deepEqual(result.attemptedKeys, Array.from({ length: 12 }, (_, i) => `A${i}`));
    assert.equal(new Set(f.revalidated).size, f.revalidated.length);
    for (const path of ["/", "/history", "/portfolio/first-look", "/portfolio/onboarding", "/portfolio/holdings/new"]) assert.ok(f.revalidated.includes(path));
  });

  it("continues independent rows after quote readiness but stops on authentication failure", async () => {
    for (const failure of [{ status: "price_unavailable", message: "Wait", retryAfterSeconds: 42 }, { status: "unauthorized", message: "Sign in" }]) {
      const f = await fixture([success, failure]);
      const result = await f.createHoldingBatch(idle, request([draft("A"), draft("B"), draft("C")]));
      assert.equal(result.status, "partial");
      assert.deepEqual(result.results, [{ key: "A", result: success }, { key: "B", result: failure }, ...(failure.status === "price_unavailable" ? [{key:"C",result:success}] : [])]);
      assert.deepEqual(f.writes.map((row) => row.ticker), failure.status === "price_unavailable" ? ["A", "B", "C"] : ["A", "B"]);
      assert.deepEqual(result.attemptedKeys, failure.status === "price_unavailable" ? ["A", "B", "C"] : ["A", "B"]);
      assert.ok(f.revalidated.includes("/portfolio/first-look"));
    }
  });

  it("writes only submitted retry rows and does not trust success claims in previous client state", async () => {
    const f = await fixture();
    const previous = { status: "partial", results: [{ key: "A", result: success }, { key: "B", result: success }] };
    const result = await f.createHoldingBatch(previous, request([draft("B")]));
    assert.equal(result.status, "complete");
    assert.deepEqual(result.attemptedKeys, ["B"]);
    assert.deepEqual(f.writes.map((row) => row.ticker), ["B"]);
  });

  it("does not convert a duplicate holding conflict into a successful save", async () => {
    const conflict = { status: "conflict", message: "Already registered" };
    const f = await fixture([conflict]);
    const result = await f.createHoldingBatch(idle, request([draft("A")]));
    assert.equal(result.status, "partial");
    assert.deepEqual(result.results, [{ key: "A", result: conflict }]);
    assert.deepEqual(result.attemptedKeys, ["A"]);
    assert.deepEqual(f.revalidated, []);
  });

  it("keeps earlier results after an unexpected writer failure and stops further attempts", async () => {
    const f = await fixture([success, new Error("transport disconnected")]);
    const result = await f.createHoldingBatch(idle, request([draft("A"), draft("B"), draft("C")]));
    assert.equal(result.status, "partial");
    assert.equal(result.results[0].result.status, "success");
    assert.equal(result.results[1].result.status, "error");
    assert.deepEqual(result.attemptedKeys, ["A", "B"]);
    assert.equal(result.results.some(row => row.key === "C"), false, "the unattempted row has no writer result");
    assert.equal(f.writes.length, 2);
    assert.ok(f.revalidated.includes("/portfolio/holdings"));
  });

  it("distinguishes a writer-returned error from the later row that never reached the writer", async () => {
    const error = { status: "error", message: "Save result unknown" };
    const f = await fixture([error]);
    const result = await f.createHoldingBatch(idle, request([draft("A"), draft("B")]));
    assert.equal(result.status, "partial");
    assert.deepEqual(result.attemptedKeys, ["A"]);
    assert.deepEqual(result.results, [{ key: "A", result: error }]);
    assert.deepEqual(f.writes.map(row => row.ticker), ["A"]);
    assert.deepEqual(f.revalidated, []);
  });
});

function elements(tree) {
  if (!tree || typeof tree !== "object") return [];
  if (Array.isArray(tree)) return tree.flatMap(elements);
  return [tree, ...elements(tree.props?.children)];
}

async function batchFormFixture(locale, outcomes, { collectionState = null, initialAccountId, persistAccountContext, accounts = [{ id: accountId, name: "QA", accountType: "securities", code: "qa" }] } = {}) {
  const state = [];
  const submissions = [];
  const submittedAccountIds = [];
  let stateIndex = 0, actionState = idle, action;
  const InstrumentSearch = () => null;
  const [component] = await importUiWithPorts(["src/components/holding-onboarding-form.tsx"], {
      "@/components/native-ledger-notice": { NativeLedgerNotice: () => null },
      "@/db/queries/native-account-management": { readNativeManagementAccounts: async () => [] },
    react: {
      useEffect() {},
      useRef(value) { return {current:value}; },
      useState(initial) {
        const index = stateIndex++;
        if (!(index in state)) state[index] = typeof initial === "function" ? initial() : initial;
        return [state[index], next => { state[index] = typeof next === "function" ? next(state[index]) : next; }];
      },
      useActionState(callback) {
        action = async data => { actionState = await callback(actionState, data); };
        return [actionState, action, false];
      },
    },
    "next/link": { default: () => null },
    "next/navigation": { usePathname: () => "/portfolio/holdings/new", useSearchParams: () => new URLSearchParams(), useRouter: () => ({}) },
    "@/components/use-market-collection-polling": { useMarketCollectionPolling: () => collectionState },
    "@/components/i18n/locale-provider": { useI18n: () => ({ t: (ko, en) => locale === "ko" ? ko : en }) },
    "@/components/i18n/management-text": { ManagementText: () => null },
    "@/components/onboarding/instrument-search": { InstrumentSearch },
    "@/components/onboarding/holding-import-panel": { HoldingImportPanel: () => null },
    // This suite exercises ordinary batch onboarding, not the separate local-draft
    // reference panel or the browser analytics transport.
    "@/components/onboarding/plan-holding-reference": { PlanHoldingReference: () => null },
      "@/components/first-visit/quick-holding-reference": { QuickHoldingReference: () => null },
    "@/lib/first-visit-events": { trackFirstVisit: () => {} },
    "@/app/portfolio/holdings/new/actions": { createHoldingBatch: async (_previous, data) => {
      const rows = JSON.parse(data.get("holdings"));
      submissions.push(rows);
      submittedAccountIds.push(data.get("accountId"));
      return outcomes[submissions.length - 1](rows);
    } },
  });
  function render() {
    stateIndex = 0;
    return elements(component.HoldingOnboardingWorkspace({ initialAccountId, persistAccountContext, options: {
      state: "ready", accounts, portfolioGroups: [],
    } }));
  }
  return {
    render, submissions, submittedAccountIds,
    resetActionState() { actionState = idle; },
    add(ticker) {
      render().find(node => node.type === InstrumentSearch).props.onSelect({ id: "", ticker, name: ticker, market: "us", currency: "USD", assetType: "stock" });
      const quantity = render().find(node => node.props?.className?.split(" ").includes("varda-onboarding-quantity"));
      elements(quantity).find(node => node.type === "input").props.onChange({ target: { value: "1" } });
      render().find(node => node.type === "button" && node.props.className?.split(" ").includes("varda-onboarding-secondary")).props.onClick();
      render().find(node => node.type === "button" && node.props.children?.[0]?.includes?.(locale === "ko" ? "종목 확인하기" : "Review ")).props.onClick();
    },
    async submit(retryKey) {
      const data = new FormData();
      for (const node of render()) if (node.type === "input" && node.props.type === "hidden") data.set(node.props.name, node.props.value);
      if (retryKey) data.set("retryKey", retryKey);
      await action(data);
    },
  };
}

const waitingPrice = { status: "price_unavailable", message: "Price lookup queued", retryAfterSeconds: 10 };
const partialNotice = nodes => nodes.find(node => node.props?.role === "status" && node.props.className?.split(" ").includes("varda-onboarding-hint"))?.props.children;

describe("holding batch completion notices", () => {
  it("keeps embedded account choices local while standalone forms persist their route context", async () => {
    const secondId = "33333333-3333-4333-8333-333333333333";
    const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    const fixtures = [];
    for (const persistAccountContext of [false, true]) fixtures.push(await batchFormFixture("en", [], { persistAccountContext, accounts: [{ id: accountId, name: "First" }, { id: secondId, name: "Second" }] }));
    try {
      for (const persistAccountContext of [false, true]) {
        const urls = [];
        Object.defineProperty(globalThis, "window", { configurable: true, value: {
          location: { href: `https://example.test/holdings/new?scope=account:${accountId}` },
          history: { replaceState: (_state, _unused, url) => urls.push(String(url)) },
        } });
        const h = fixtures[Number(persistAccountContext)];
        h.add("VOO");
        h.render().find(node => node.props?.["aria-label"] === "Holding account").props.onChange({ target: { value: secondId } });
        const nodes = h.render();
        assert.equal(nodes.find(node => node.props?.name === "accountId").props.value, secondId);
        assert.equal(JSON.parse(nodes.find(node => node.props?.name === "holdings").props.value)[0].ticker, "VOO");
        assert.equal(urls.length, persistAccountContext ? 1 : 0);
        if (persistAccountContext) assert.equal(new URL(urls[0]).searchParams.get("scope"), `account:${secondId}`);
      }
    } finally {
      if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
      else delete globalThis.window;
    }
  });

  it("keeps the submitted second account through action resets, partial retries and completion", async () => {
    const secondId = "33333333-3333-4333-8333-333333333333";
    const h = await batchFormFixture("en", [
      rows => ({ status: "partial", results: [{ key: rows[0].key, result: success }, { key: rows[1].key, result: waitingPrice }] }),
      rows => ({ status: "complete", results: rows.map(row => ({ key: row.key, result: success })) }),
    ], { accounts: [{ id: accountId, name: "First" }, { id: secondId, name: "Second" }] });
    h.render().find(node => node.props?.["aria-label"] === "Holding account").props.onChange({ target: { value: secondId } });
    h.add("MSFT"); h.add("VOO");
    for (let attempt = 0; attempt < 2; attempt++) {
      await h.submit();
      const nodes = h.render();
      const resetEvent = new Event("reset", { cancelable: true });
      nodes.find(node => node.type === "form").props.onReset?.(resetEvent);
      assert.equal(resetEvent.defaultPrevented, true, "the browser must not reset the selected account to its first option");
      const select = nodes.find(node => node.props?.["aria-label"] === "Holding account");
      assert.equal(select.props.value, secondId);
      assert.equal(select.props.disabled, true);
    }
    assert.deepEqual(h.submittedAccountIds, [secondId, secondId]);
    assert.deepEqual(h.submissions.map(rows => rows.map(row => row.ticker)), [["MSFT", "VOO"], ["VOO"]]);
  });

  it("uses the resolved account for selection and submission and requires a choice for an invalid hint", async () => {
    const secondId = "33333333-3333-4333-8333-333333333333";
    const accounts = [{ id: accountId, name: "First" }, { id: secondId, name: "Second" }];
    for (const [initialAccountId, expected] of [[undefined, accountId], [secondId, secondId], ["", ""]]) {
      const h = await batchFormFixture("en", [], { accounts, initialAccountId });
      h.add("MSFT");
      const nodes = h.render();
      assert.equal(nodes.find(node => node.props?.["aria-label"] === "Holding account").props.value, expected);
      assert.equal(nodes.find(node => node.props?.name === "accountId").props.value, expected);
      assert.equal(nodes.find(node => node.props?.type === "submit").props.disabled, expected === "");
      if (!expected) assert.ok(nodes.some(node => node.type === "option" && node.props.value === ""));
    }
  });

  for (const locale of ["ko", "en"]) {
    it(`${locale}: keeps a quote-only request unsaved and does not claim that holdings were saved`, async () => {
      const h = await batchFormFixture(locale, [rows => ({ status: "partial", results: [{ key: rows[0].key, result: waitingPrice }] })]);
      h.add("AAPL"); h.add("MSFT");
      await h.submit();
      const nodes = h.render();
      assert.equal(nodes.some(node => node.props?.className?.split(" ").includes("varda-onboarding-success")), false);
      assert.match(partialNotice(nodes), locale === "ko" ? /아직 저장된 종목이 없습니다.*가격 확인/ : /No holdings have been saved yet.*prices/);
      const retryRows = JSON.parse(nodes.find(node => node.type === "input" && node.props.name === "holdings").props.value);
      assert.deepEqual(retryRows.map(row => row.ticker), ["AAPL", "MSFT"]);
    });

    it(`${locale}: preserves a real earlier success when a later retry still waits for a quote`, async () => {
      const h = await batchFormFixture(locale, [
        rows => ({ status: "partial", results: [{ key: rows[0].key, result: success }, { key: rows[1].key, result: waitingPrice }] }),
        rows => ({ status: "partial", results: [{ key: rows[0].key, result: waitingPrice }] }),
      ]);
      h.add("AAPL"); h.add("MSFT");
      await h.submit();
      assert.equal(h.render().some(node => node.props?.className?.split(" ").includes("varda-onboarding-success")), true);
      await h.submit();
      assert.deepEqual(h.submissions[1].map(row => row.ticker), ["MSFT"]);
      const nodes = h.render();
      assert.equal(nodes.some(node => node.props?.className?.split(" ").includes("varda-onboarding-success")), true);
      assert.match(partialNotice(nodes), locale === "ko" ? /^저장된 종목은 유지/ : /^Saved holdings are kept/);
    });
  }

  it("does not call a validation or ownership conflict a pending price lookup", async () => {
    const h = await batchFormFixture("en", [rows => ({ status: "partial", results: [{ key: rows[0].key, result: { status: "conflict", message: "Account changed" } }] })]);
    h.add("AAPL");
    await h.submit();
    assert.match(partialNotice(h.render()), /No holdings have been saved yet.*Check each holding/);
    assert.doesNotMatch(partialNotice(h.render()), /prices/);
  });

  it("removes stale polling wait guidance after a retry successfully saves the remaining holdings", async () => {
    const h = await batchFormFixture("en", [
      rows => ({ status: "partial", results: [{ key: rows[0].key, result: success }, { key: rows[1].key, result: waitingPrice }] }),
      rows => ({ status: "complete", results: rows.map(row => ({ key: row.key, result: success })) }),
    ], { collectionState: "waiting" });
    h.add("AAPL"); h.add("MSFT");
    await h.submit();
    const waitingGuidance = nodes => nodes.some(node => typeof node.props?.children === "string" && /Price lookup pending/.test(node.props.children));
    assert.equal(waitingGuidance(h.render()), true);
    await h.submit();
    const nodes = h.render();
    assert.equal(nodes.some(node => node.props?.className?.split(" ").includes("varda-onboarding-success")), true);
    assert.equal(waitingGuidance(nodes), false, "completed saves supersede a previous polling timeout");
    const remaining = JSON.parse(nodes.find(node => node.type === "input" && node.props.name === "holdings").props.value);
    assert.deepEqual(remaining, []);
  });
});

it('can start a new account list after hiding saved rows and cancelling the last pending row',async()=>{
  const h=await batchFormFixture('en',[rows=>({status:'partial',results:[{key:rows[0].key,result:success},{key:rows[1].key,result:waitingPrice}]})]);
  h.add('AAPL');h.add('MSFT');await h.submit();
  const clear=()=>h.render().find(node=>node.type==='button'&&node.props.children?.includes?.('Clear saved rows and add more'));
  clear().props.onClick();
  h.render().find(node=>node.props?.['aria-label']==='Remove MSFT from list').props.onClick();
  assert.ok(clear(),'the completed receipt must keep a visible reset action');clear().props.onClick();
  assert.equal(h.render().find(node=>node.props?.['aria-label']==='Holding account').props.disabled,false);
  assert.deepEqual(JSON.parse(h.render().find(node=>node.props?.name==='holdings').props.value),[]);
});


it('client prevalidation leaves unattempted valid rows editable and saves only after correction',async()=>{
  const h=await batchFormFixture('en',[rows=>({status:'complete',attemptedKeys:rows.map(row=>row.key),results:rows.map(row=>({key:row.key,result:success}))})]);
  h.add('KODEX');h.add('VOO');
  h.render().find(node=>node.props?.['aria-label']==='KODEX quantity').props.onChange({target:{value:'-1'}});
  h.render().find(node=>node.props?.['aria-label']==='VOO quantity').props.onChange({target:{value:'0.896567'}});
  await h.submit();assert.equal(h.submissions.length,0);
  assert.equal(h.render().find(node=>node.props?.['aria-label']==='VOO quantity').props.disabled,false);
  h.render().find(node=>node.props?.['aria-label']==='KODEX quantity').props.onChange({target:{value:'22'}});
  await h.submit();assert.deepEqual(h.submissions[0].map(row=>row.quantity),['22','0.896567']);
});
it('writer error locks only attempted rows and allows an independent row retry',async()=>{
  const h=await batchFormFixture('en',[
    rows=>({status:'partial',attemptedKeys:[rows[0].key],results:[{key:rows[0].key,result:{status:'error',message:'Unknown'}}]}),
    rows=>({status:'complete',attemptedKeys:rows.map(row=>row.key),results:rows.map(row=>({key:row.key,result:success}))})
  ]);
  h.add('AAPL');h.add('VOO');await h.submit();
  assert.equal(h.render().find(node=>node.props?.['aria-label']==='AAPL quantity').props.disabled,true);
  assert.equal(h.render().find(node=>node.props?.['aria-label']==='VOO quantity').props.disabled,false);
  const voo=h.submissions[0][1];await h.submit(voo.key);
  assert.deepEqual(h.submissions[1].map(row=>row.ticker),['VOO']);
  assert.equal(h.render().find(node=>node.props?.['aria-label']==='AAPL quantity').props.disabled,true);
  assert.deepEqual(JSON.parse(h.render().find(node=>node.props?.name==='holdings').props.value).map(row=>row.ticker),['AAPL']);
});

it('keeps row retry available when a refresh resets the action and the missing price is corrected',async()=>{
  const h=await batchFormFixture('en',[
    rows=>({status:'partial',results:rows.map(row=>({key:row.key,result:waitingPrice}))}),
    rows=>({status:'complete',results:rows.map(row=>({key:row.key,result:success}))})
  ]);
  h.add('VOO');await h.submit();h.resetActionState();
  const row=h.render().find(node=>node.type==='li' && node.props['data-saved']===false);
  const price=elements(row).filter(node=>node.type==='input').at(-1);
  price.props.onChange({target:{value:'100'}});
  const retry=h.render().find(node=>node.type==='button' && node.props.name==='retryKey');
  assert.ok(retry,'editing a restored draft must not remove the row retry action');
  await h.submit(retry.props.value);
  assert.deepEqual(h.submissions.map(rows=>rows.map(row=>row.ticker)),[['VOO'],['VOO']]);
  assert.equal(h.render().filter(node=>node.type==='li' && node.props['data-saved']===true).length,1);
});
