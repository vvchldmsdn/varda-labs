import assert from "node:assert/strict";
import { test } from "node:test";
import { importUiWithPorts } from "./helpers/import-ui-with-ports.mjs";
import { parseWorkspaceReturn, WORKSPACE_RETURN_MARKER } from "../src/lib/auth/workspace-return.ts";
import { rememberWorkspaceReturn, takeWorkspaceReturn } from "../src/lib/auth/workspace-return-tab.ts";
import { tradePhotoImportHref, tradeRecordHref } from "../src/lib/trade-record-intent.ts";

const accountId = "11111111-1111-4111-8111-111111111111";
test("logout validates the submitting request's account and strips the local namespace upstream", async () => {
  const owner = "a".repeat(64);
  let current = "b".repeat(64);
  let calls = 0;
  const [route] = await importUiWithPorts(["src/app/api/auth/[...path]/route.ts"], {
    "@/lib/server/draft-owner": { currentDraftOwner: async () => current },
    "@/lib/auth/auth-transport-runtime": { getAuthTransportRuntime: () => ({
      state: "ready", auth: {handler: () => ({ POST: async request => {
        calls++;
        assert.equal(request.headers.get("X-Cairn-Draft-Owner"), null);
        assert.equal(await request.text(), "{}");
        return Response.json({ success: true });
      }})},
    }) },
    "@/lib/auth/naver-auth-request": {expireNaverSessionCookies: (_, response) => response},
  });
  const submit = () => route.POST(new Request("https://example.org/api/auth/sign-out", {
    method:"POST", headers:{origin:"https://example.org","Content-Type":"application/json","X-Cairn-Draft-Owner":owner},
    body:"{}",
  }), {params:Promise.resolve({path:["sign-out"]})});
  assert.equal((await submit()).status,409);
  assert.equal(calls,0);
  current = owner;
  assert.equal((await submit()).status,200);
  assert.equal(calls,1);
});
const assetId = "22222222-2222-4222-8222-222222222222";
const hint = { accountId, assetId, action: "sell" };
const scope = "account:" + accountId;

test("sign-in return keeps real ledger, photo, beta and contribution display parameters", () => {
  const select = "scope=account%3A" + accountId + "&currency=USD&amount=123.45&from=beta";
  for (const href of [
    "/portfolio/ledger", tradeRecordHref(hint, "USD"), tradePhotoImportHref(hint, "USD", true),
    tradeRecordHref(hint, "KRW", true) + "&_betaRead=" + accountId + "#trade-ledger",
    "/additional-contribution/compare?" + select + "&pricePct=-3&fxPct=1&horizon=30&scenarioRows=" +
      encodeURIComponent(JSON.stringify([["us:VOO", "12.5"]])),
    "/additional-contribution/tracking?" + select + "&effectId=" + assetId,
    "/additional-contribution/plan?" + select + "&fundingCurrency=USD&useCash=1&excludeSell=A&excludeSell=B",
  ]) assert.equal(parseWorkspaceReturn(href)?.href, href);
});

test("sign-in return refuses external and unrelated paths, unexpected fields and ambiguous intent", () => {
  for (const input of [null, ["/portfolio/ledger"], "https://elsewhere.invalid/portfolio/ledger",
    "//elsewhere.invalid", "/\\elsewhere.invalid", "/portfolio/../portfolio/ledger", "/auth/session",
    "/api/profile", "/portfolio/ledger?accountId=bad", "/portfolio/ledger?assetId=" + assetId,
    "/portfolio/ledger?currency=USD&currency=KRW", "/portfolio/ledger?preview=design",
    "/portfolio/ledger?owner=someone", "/portfolio/ledger?returnTo=https://elsewhere.invalid",
    "/portfolio/ledger?__proto__=ok", "/portfolio/ledger#anything", "/beta/portfolio/ledger?mode=fixture",
    "/additional-contribution/plan?amount=unknown", "/additional-contribution/plan?excludeSell=A&excludeSell=A",
    "/additional-contribution/compare?scenarioRows=%5B%22unknown%22%5D",
    "/additional-contribution/tracking?scenarioScope=all&scope=account%3A" + accountId,
  ]) assert.equal(parseWorkspaceReturn(input), null);
});

test("only this tab takes the workspace token once, never in a provider cookie", () => {
  const previous = [globalThis.sessionStorage, globalThis.document, globalThis.location];
  try {
    const storage = new Map();
    const cookies = [];
    globalThis.sessionStorage = {
      setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key), getItem: key => storage.get(key) ?? null,
    };
    globalThis.document = { set cookie(value) { cookies.push(value); } };
    globalThis.location = { protocol: "https:" };
    rememberWorkspaceReturn("opaque");
    rememberWorkspaceReturn(undefined);
    assert.deepEqual(cookies, [WORKSPACE_RETURN_MARKER + "=1; Path=/auth/session; SameSite=Lax; Max-Age=900; Secure"]);
    assert.equal(takeWorkspaceReturn(), "opaque");
    assert.equal(takeWorkspaceReturn(), null);
    rememberWorkspaceReturn("second");
    rememberWorkspaceReturn(null);
    assert.equal(takeWorkspaceReturn(), null);
    globalThis.sessionStorage = { removeItem() { throw new Error("blocked"); } };
    rememberWorkspaceReturn("locked");
    assert.equal(takeWorkspaceReturn(), null);
  } finally {
    [globalThis.sessionStorage, globalThis.document, globalThis.location] = previous;
  }
});

test("real auth entry and callback prioritize explicit plan intent and verify the new tenant before resuming", async () => {
  let member = false;
  let owned = true;
  let scopeReads = 0;
  const jar = new Map();
  const noop = () => null;
  function SocialSignInButtons() { return null; }
  function EmailAuthForm() { return null; }
  const [entry, endpoint, server, session] = await importUiWithPorts([
    "src/components/auth/auth-entry.tsx", "src/app/api/portfolio/workspace/route.ts",
    "src/lib/auth/workspace-return-server.ts", "src/app/auth/session/page.tsx",
  ], {
    "next/link": { default: noop },
    "next/headers": { cookies: async () => ({ get: key => ({ value: jar.get(key) }) }) },
    "next/navigation": { redirect: url => { throw new Error(url); }, notFound: () => assert.fail("not found") },
    "@/lib/auth/current-session-subject": { readCurrentSessionSubject: async () => ({ state: member ? "authenticated" : "unauthenticated" }) },
    "@/lib/auth/current-tenant-context": { resolveCurrentTenantContext: async () => member
      ? { ok: true, tenantContext: { ownerUserId: "member" } } : { ok: false } },
    "@/db/queries/portfolio-analysis-scopes": { getReadOnlyTenantPortfolioAnalysisScopeContext: async ({ tenantContext }) => {
      assert.equal(tenantContext.ownerUserId, "member");
      scopeReads++;
      return { state: "ready", resolution: { state: "resolved" }, catalog: { scopes: owned ? [{ key: scope }] : [] } };
    } },
    "@/lib/auth/auth-transport-runtime": { getAuthTransportRuntime: () => ({ state: "ready" }) },
    "@/lib/auth/auth-method-availability": { getAuthMethodAvailability: () => ({ emailPassword: true }) },
    "@/components/auth/auth-transport-controls": { SocialSignInButtons, SignOutButton: noop },
    "@/components/auth/email-auth-form": { EmailAuthForm },
    "@/components/auth/auth-shell": { AuthHeading: noop, AuthShell: noop },
    "@/components/auth/auth-localized": { AuthElement: noop, AuthText: noop },
    "@/components/auth/plan-return-notice": { PlanReturnNotice: noop },
    "@/components/auth/identity-bootstrap-claim-form": { IdentityBootstrapClaimForm: noop },
    "@/components/auth/workspace-return": { WorkspaceReturn: function WorkspaceReturn() { return null; } },
    "@/lib/i18n/server": { localizedMetadata: noop },
    "@/components/i18n/management-text": { ManagementText: noop },
  });
  const prior = process.env.NEON_AUTH_COOKIE_SECRET;
  try {
    process.env.NEON_AUTH_COOKIE_SECRET = "synthetic-cookie-secret".repeat(3);
    const returnTo = tradePhotoImportHref(hint, "USD", true);
    const auth = () => entry.AuthEntry({ mode: "sign-in", returnTo });
    const request = (body, origin="https://example.com") => endpoint.POST(new Request("https://example.com/api/portfolio/workspace", {
      method:"POST", headers:{origin,"Content-Type":"application/json"}, body:JSON.stringify(body),
    }));
    const resume = async token => (await request({token})).json();
    const callback = () => session.default({ searchParams: Promise.resolve({}) });
    const find = (node, type) => node?.type === type ? node : [node?.props?.children].flat(Infinity)
      .filter(child => child && typeof child === "object").map(child => find(child, type)).find(Boolean);
    const view = await auth();
    const token = find(view, SocialSignInButtons).props.returnToken;
    assert.ok(token && !token.includes(accountId));
    assert.equal(find(view, EmailAuthForm).props.returnToken, token);
    assert.equal(server.openWorkspaceReturn(token, Date.now() + 900_001), null);
    assert.equal(server.openWorkspaceReturn("broken" + token), null);
    assert.equal((await request({token},"https://other.example.com")).status,400);
    assert.equal((await request({cleanup:true,ownerId:"member"})).status,400);
    assert.equal((await request({token:"x".repeat(24500)})).status,400);
    assert.equal(await resume(token), null);
    jar.set(WORKSPACE_RETURN_MARKER, "1");
    assert.equal(await resume(token), null);
    assert.equal(scopeReads, 0);
    await assert.rejects(callback(), { message: "/auth/sign-in" });
    member = true;
    assert.equal((await callback()).type.name, "WorkspaceReturn");
    assert.equal(await resume(token), returnTo);
    assert.equal(await resume((await auth()).props.returnToken),returnTo);
    const cleanup=await request({cleanup:true});
    assert.match(cleanup.headers.get("cache-control"),/no-store/);
    assert.deepEqual(Object.keys(await cleanup.json()).sort(),["allocation","holding","ledger"]);
    owned = false;
    assert.equal(await resume(token), null);
    assert.equal(await resume((await auth()).props.returnToken),null);
    owned = true;
    jar.set("varda_plan_return", "1");
    jar.set("varda_plan_source", "quick");
    await assert.rejects(callback(), { message: "/portfolio/activate" });
    await assert.rejects(auth(), { message: "/portfolio/activate" });
    assert.equal(await resume(token), null);
    jar.clear();
    await assert.rejects(callback(), { message: "/portfolio/onboarding" });
  } finally {
    if (prior === undefined) delete process.env.NEON_AUTH_COOKIE_SECRET;
    else process.env.NEON_AUTH_COOKIE_SECRET = prior;
  }
});
