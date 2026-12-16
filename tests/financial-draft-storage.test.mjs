import assert from "node:assert/strict";
import { test } from "node:test";
import { importWithPorts } from "./helpers/import-with-ports.mjs";
import { financialDraftStorage, takeGuestDraft, setGuestHandoff } from "../src/lib/financial-draft-storage.ts";
import { removeMemberDrafts, clearMemberData, watchMemberClosure, signOutScope } from "../src/lib/cairn-v2/clear-private-data.ts";
import { createQuickDraft, QUICK_STORAGE_KEY } from "../src/lib/quick-portfolio.ts";
import { QUICK_WORKSPACE_KEY } from "../src/lib/quick-portfolio-workspace.ts";
import { PLAN_EDITOR_KEY } from "../src/lib/investment-plan-editor.ts";
import { PLAN_STORAGE_KEY } from "../src/lib/investment-plan.ts";
import { ACTIVATION_STORAGE_KEY, activationIntent } from "../src/lib/portfolio-activation.ts";

const a = "a".repeat(64), b = "b".repeat(64);
function memory() {
  const entries = new Map();
  return {
    get length() { return entries.size; },
    key: i => [...entries.keys()][i],
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: key => entries.delete(key),
  };
}
test("shared device isolates member copies, guest drafts and legacy keys on logout and deletion", () => {
  const store = memory();
  const keys = [QUICK_STORAGE_KEY, QUICK_WORKSPACE_KEY, PLAN_STORAGE_KEY, PLAN_EDITOR_KEY, ACTIVATION_STORAGE_KEY];
  for (const key of keys) {
    store.setItem(key, "legacy");
    financialDraftStorage(a, store).setItem(key, "private");
    for (const owner of [undefined, b]) assert.equal(financialDraftStorage(owner, store).getItem(key), null);
    financialDraftStorage(b, store).setItem(key, "other");
  }
  const pending = "cairn:pending-trade:v1:" + a;
  store.setItem(pending, JSON.stringify({sessionKey:a, savedAt:100, mutation:{operationId:"test", amount:"123"}}));
  const photo = "cairn:trade-photo:v1:" + a + ":pending";
  store.setItem(photo, JSON.stringify({commands:[{operationId:"photo",amount:"222"}]}));
  const allocation = 'cairn:user-allocation:["' + a + '","all","USD",[]]';
  store.setItem(allocation,"private");
  store.setItem("cairn-theme", "dark");
  removeMemberDrafts(store, { ledger: a, allocation:a }, false);
  assert.equal(store.getItem(allocation),null);
  for (const key of keys) {
    assert.equal(store.getItem(key), null);
    assert.equal(financialDraftStorage(a, store).getItem(key), null);
    assert.equal(financialDraftStorage(b, store).getItem(key), "other");
  }
  assert.deepEqual(JSON.parse(store.getItem(pending)), {sessionKey:a, savedAt:100, operationId:"test", expired:true});
  assert.deepEqual(JSON.parse(store.getItem(photo)), {operationIds:["photo"]});
  removeMemberDrafts(store, { ledger: a });
  assert.equal(store.getItem(pending), null);
  assert.equal(store.getItem(photo), null);
  assert.equal(store.getItem("cairn-theme"), "dark");
});
test("a matching guest activation crosses login once and is never reassigned after binding", () => {
  const store = memory(), guest = financialDraftStorage(undefined, store);
  const draft = createQuickDraft({ currency: "KRW", rows: [{ name: "VOO", value: 123456, instrumentId: "us-voo" }] });
  guest.setItem(QUICK_STORAGE_KEY, JSON.stringify(draft));
  guest.setItem(QUICK_WORKSPACE_KEY, JSON.stringify({
    version:1,expiresAt:Date.now()+60000,baseDraftId:draft.id,currency:"KRW",timeZone:"Asia/Seoul",fxRate:"",fxChanged:false,dirty:false,
    rows:[{key:"1",name:"VOO",value:"123456",instrumentId:"us-voo",inputCurrency:"KRW"}],
  }));
  setGuestHandoff("quick", draft.id, store);
  guest.setItem(ACTIVATION_STORAGE_KEY, JSON.stringify({ ...activationIntent(draft), sessionKey: b }));
  takeGuestDraft(a, "quick", store, store);
  assert.equal(financialDraftStorage(a, store).getItem(QUICK_STORAGE_KEY), null);
  guest.setItem(ACTIVATION_STORAGE_KEY, JSON.stringify(activationIntent(draft)));
  takeGuestDraft(a, "quick", store, store);
  takeGuestDraft(b, "quick", store, store);
  assert.equal(financialDraftStorage(a, store).getItem(QUICK_STORAGE_KEY), JSON.stringify(draft));
  assert.equal(guest.getItem(QUICK_STORAGE_KEY), null);
  assert.equal(guest.getItem(QUICK_WORKSPACE_KEY), null);
  assert.equal(JSON.parse(financialDraftStorage(a,store).getItem(QUICK_WORKSPACE_KEY)).baseDraftId,draft.id);
  assert.equal(financialDraftStorage(b, store).getItem(QUICK_STORAGE_KEY), null);
});

test("a previous guest calculation cannot replace a signed-in member plan without this tab's save", () => {
  const store = memory(), tab = memory();
  const member = financialDraftStorage(a, store), guest = financialDraftStorage(undefined, store);
  const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const plan = JSON.stringify({version:1, id, expiresAt:Date.now()+60000,
    input:{currency:"KRW",amount:1000,rows:[{name:"A",value:5000,targetBps:10000}]}});
  guest.setItem(PLAN_STORAGE_KEY,plan);
  const editor = JSON.stringify({version:1,expiresAt:Date.now()+60000,calculationId:id,quickId:null,currency:"KRW",amount:"1000",
    rows:[{name:"A",value:"5000",target:"100"}],versioned:true,calculated:true});
  guest.setItem(PLAN_EDITOR_KEY,editor);
  member.setItem(PLAN_STORAGE_KEY,"existing");
  setGuestHandoff("allocation","unrelated",tab);
  takeGuestDraft(a,"allocation",store,tab);
  assert.equal(member.getItem(PLAN_STORAGE_KEY),"existing");
  setGuestHandoff("allocation",id,tab);
  takeGuestDraft(a,"allocation",store,tab);
  assert.equal(member.getItem(PLAN_STORAGE_KEY),plan);
  assert.equal(guest.getItem(PLAN_STORAGE_KEY),null);
  assert.equal(guest.getItem(PLAN_EDITOR_KEY),null);
  assert.equal(member.getItem(PLAN_EDITOR_KEY),editor);
  const newer = editor.replace(id,"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");
  guest.setItem(PLAN_STORAGE_KEY,plan);
  guest.setItem(PLAN_EDITOR_KEY,newer);
  setGuestHandoff("allocation",id,tab);
  takeGuestDraft(a,"allocation",store,tab);
  assert.equal(guest.getItem(PLAN_EDITOR_KEY),newer);
  assert.equal(member.getItem(PLAN_EDITOR_KEY),editor);
});

test("unreadable operation receipts cannot block independent cleanup", () => {
  const store = memory();
  financialDraftStorage(a, store).setItem(QUICK_STORAGE_KEY, "private");
  store.setItem("cairn:pending-trade:v1:" + a,"invalid");
  assert.equal(removeMemberDrafts(store,{ledger:a},false),false);
  assert.equal(financialDraftStorage(a, store).getItem(QUICK_STORAGE_KEY),null);
});

test("closure notifies another tab without reloading the initiating document", async () => {
  const name = "cairn:clear-private-data";
  const peer = new BroadcastChannel(name);
  const received = new Promise(resolve => { peer.onmessage = event => resolve(event.data); });
  let stop;
  let reloads = 0;
  const previous = {window:globalThis.window,location:globalThis.location,document:globalThis.document};
  try {
    globalThis.window = Object.assign(new EventTarget(),{sessionStorage:memory(),localStorage:memory(),location:{replace(){reloads++}}});
    globalThis.document = new EventTarget();
    globalThis.location = { protocol:"https:" };
    stop = watchMemberClosure();
    assert.ok(await clearMemberData({ledger:a,holding:b}));
    const data = await received;
    assert.equal(data.ledger,a);
    assert.equal(data.deleting,true);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(reloads,0);
  } finally {
    peer.close();
    stop?.();
    for (const [name,value] of Object.entries(previous)) {
      if (value === undefined) delete globalThis[name];
      else globalThis[name] = value;
    }
  }
});

test("mismatched login cannot sign out a different account and incomplete namespaces never report success", () => {
  assert.equal(signOutScope({ledger:a},{ledger:b}).changed,true);
  assert.equal(signOutScope({ledger:a},null).complete,false);
  assert.equal(signOutScope({ledger:a},null).changed,true);
  assert.equal(signOutScope({ledger:a,holding:b},{ledger:a}).complete,false);
  assert.equal(signOutScope({ledger:a},{ledger:a,holding:a,allocation:a}).complete,true);
  const store=memory();
  for (const owner of [a,b]) for (const catalog of [a,b]) store.setItem("cairn:order-capabilities:v2:"+owner+":"+catalog,"rule");
  removeMemberDrafts(store,{ledger:a,holding:a});
  for (const catalog of [a,b]) {
    assert.equal(store.getItem("cairn:order-capabilities:v2:"+a+":"+catalog), null);
    assert.equal(store.getItem("cairn:order-capabilities:v2:"+b+":"+catalog),"rule");
  }
});

test("storage fallback and frozen tab resume strip the private URL even without BroadcastChannel", async () => {
  const previous = {window:globalThis.window,location:globalThis.location,document:globalThis.document,BroadcastChannel:globalThis.BroadcastChannel};
  try {
    globalThis.BroadcastChannel = undefined;
    for (const missed of [false,true,"multiple"]) {
      const visits=[];
      globalThis.window=Object.assign(new EventTarget(),{sessionStorage:memory(),localStorage:memory(),location:{replace:href=>visits.push(href)}});
      globalThis.document=Object.assign(new EventTarget(),{body:{inert:false}});
      globalThis.location={protocol:"https:",href:"https://example.com/additional-contribution/plan?scope=all&amount=1000000"};
      const key="cairn:clear-private-data:epoch";
      assert.equal(await clearMemberData({ledger:a,holding:a},true,missed === "multiple"),true);
      if (missed === "multiple") assert.equal(await clearMemberData({ledger:b,holding:b},true,false),true);
      const marker=window.localStorage.getItem(key);
      assert.equal(marker.includes(a),false);
      window.localStorage.removeItem(key);
      const stop=watchMemberClosure();
      window.sessionStorage.setItem("cairn:holding-draft:v2:"+a,"private");
      window.sessionStorage.setItem("cairn:holding-draft:v2:"+b,"other");
      const unrelated = "cairn:holding-draft:v2:"+"c".repeat(64);
      window.sessionStorage.setItem(unrelated,"untouched");
      if (missed === "multiple") window.sessionStorage.setItem("cairn:pending-trade:v1:"+a,"deleted-account");
      window.localStorage.setItem(key,marker);
      if (!missed) window.dispatchEvent(Object.assign(new Event("storage"),{key,newValue:marker}));
      window.dispatchEvent(new Event("pageshow"));
      document.dispatchEvent(new Event("visibilitychange"));
      await new Promise(resolve=>setTimeout(resolve,50));
      assert.deepEqual(visits,["/auth/sign-in"]);
      assert.equal(document.body.inert,true);
      assert.equal(window.sessionStorage.getItem("cairn:holding-draft:v2:"+a),null);
      assert.equal(window.sessionStorage.getItem("cairn:holding-draft:v2:"+b),missed === "multiple" ? null : "other");
      assert.equal(window.sessionStorage.getItem("cairn:pending-trade:v1:"+a),null);
      assert.equal(window.sessionStorage.getItem(unrelated),"untouched");
      stop();
    }
  } finally {
    for (const [key,value] of Object.entries(previous)) {
      if(value===undefined) delete globalThis[key]; else globalThis[key]=value;
    }
  }
});

test("a guest or member tab cannot reuse another login's plans, even after focus refresh", async () => {
  let user = "member-a";
  const [session,owner] = await importWithPorts(["src/lib/shared-backend/saved-plan-session.ts","src/lib/server/draft-owner.ts"], {
    "@/lib/auth/current-session-subject":{readCurrentSessionSubject:async () => ({
      state:"authenticated", provider:"neon_auth", providerSubject:user,
    })},
    "@/lib/auth/current-tenant-context":{resolveCurrentTenantContext:async () => ({
      ok:true, tenantContext:{ownerUserId:user},
    })},
  });
  const id = await owner.currentDraftOwner();
  assert.equal((await session.savedPlanSession(id)).ok,true);
  assert.equal((await session.savedPlanSession("guest")).error,"account_changed");
  user="member-b";
  assert.equal((await session.savedPlanSession(id)).error,"account_changed");
  assert.equal((await session.savedPlanSession(await owner.currentDraftOwner())).ok,true);
});
