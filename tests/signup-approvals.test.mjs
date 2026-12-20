import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { importWithPorts } from "./helpers/import-with-ports.mjs";

const managerId = randomUUID();
const memberId = randomUUID();
const manager = { subject: "operator", email: "manager@example.org", id: managerId, admin: true };
const member = { subject: "member", email: "member@example.org", id: memberId };
const invitee = { subject: "new-account", email: "new@example.org" };
const as = new AsyncLocalStorage();
function form(entries) {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.set(key, value);
  return data;
}

test("direct credential enrollment hides approval and forwards only eligible requests, existing sign-in and recovery bypass preflight", async t => {
  const previous = process.env.VARDA_AUTH_EMAIL_PASSWORD_ENABLED;
  process.env.VARDA_AUTH_EMAIL_PASSWORD_ENABLED = "true";
  t.after(() => {
    if (previous === undefined) delete process.env.VARDA_AUTH_EMAIL_PASSWORD_ENABLED;
    else process.env.VARDA_AUTH_EMAIL_PASSWORD_ENABLED = previous;
  });
  const upstream = [];
  const [route,signup] = await importWithPorts(["src/app/api/auth/[...path]/route.ts","src/app/api/auth/sign-up/email/route.ts"], {
    "@/lib/auth/signup-approvals": { hasPendingSignupEmail: async email => {
      if (email === member.email) throw Error("unavailable");
      return email === invitee.email;
    } },
    "@/lib/server/draft-owner": { currentDraftOwner: async () => null },
    "@/lib/auth/naver-auth-request": { expireNaverSessionCookies: (_, response) => response },
    "@/lib/auth/auth-transport-runtime": { getAuthTransportRuntime: () => ({
      state: "ready", auth: { handler: () => ({ POST: async request => {
        upstream.push((await request.json()).email);
        return Response.json({fromProvider:true}, {headers:{"Set-Cookie":"not-for-signup"}});
      } }) },
    }) },
  });
  const post = (path, body, handler=path==="sign-up/email" ? signup : route) => handler.POST(new Request("https://example.org/api/auth/" + path, {
    method:"POST", headers:{origin:"https://example.org","Content-Type":"application/json"},
    body:JSON.stringify(body),
  }), {params:Promise.resolve({path:path.split("/")})});
  const password = "test-only-input";
  for (const email of ["other@example.org", member.email, invitee.email]) {
    const response = await post("sign-up/email", {name:"New",email,password,callbackURL:"/auth/sign-in?verified=1"});
    assert.equal(response.status,200);
    assert.match(response.headers.get("Cache-Control"), /no-store/);
    assert.equal(response.headers.get("Set-Cookie"), null);
    assert.deepEqual(await response.json(), {accepted:true});
  }
  assert.deepEqual(upstream, [invitee.email]);
  assert.equal((await post("sign-up/email",{name:"New",email:invitee.email,password,callbackURL:"/auth/sign-in?verified=1"},route)).status,404);
  assert.equal((await post("sign-in/magic-link", {email:invitee.email})).status,404);
  const login = await post("sign-in/email", {email:member.email,password,callbackURL:"/auth/session"});
  assert.deepEqual(await login.json(), {fromProvider:true});
  assert.ok(login.headers.get("Set-Cookie"));
  await post("request-password-reset", {email:manager.email,redirectTo:"/auth/reset-password"});
  assert.deepEqual(upstream,[invitee.email,member.email,manager.email]);
});

test("private enrollment uses actual SQL and tenant resolution with simulated provider sessions", async t => {
  const previous = process.env.CAIRN_SIGNUP_OPERATOR_ID;
  const pg = new PGlite();
  t.after(async () => {
    if (previous === undefined) delete process.env.CAIRN_SIGNUP_OPERATOR_ID;
    else process.env.CAIRN_SIGNUP_OPERATOR_ID = previous;
    await pg.close();
  });
  process.env.CAIRN_SIGNUP_OPERATOR_ID = managerId;
  await pg.exec("create role varda_tenant_app");
  for (const {tag} of JSON.parse(readFileSync("drizzle/meta/_journal.json","utf8")).entries) {
    await pg.exec(readFileSync("drizzle/" + tag + ".sql","utf8"));
  }
  await pg.exec(`
    create schema neon_auth;
    create table neon_auth."user"(id text primary key, email text, "emailVerified" boolean);
    create table neon_auth.account("userId" text references neon_auth."user" on delete cascade);
    create table neon_auth.session(id text primary key, "userId" text references neon_auth."user" on delete cascade,
      "expiresAt" timestamptz default now()+interval '1 hour', "createdAt" timestamptz default now());
    insert into app_users (id,role,status) values ('${managerId}','admin','active'), ('${memberId}','user','active');
    insert into auth_identities (id,app_user_id,provider,provider_subject,status) values
      (gen_random_uuid(),'${managerId}','neon_auth','operator','active'),
      (gen_random_uuid(),'${memberId}','neon_auth','member','active');
    insert into auth_identities (app_user_id,provider,provider_subject,status,disabled_at)
      values ('${memberId}','neon_auth','disabled','disabled',now());
  `);
  await pg.exec(readFileSync(new URL("../scripts/sql/signup-approvals.sql", import.meta.url), "utf8"));
  const sqlClient = {
    query: async (q, p) => (await pg.query(q, p)).rows,
    transaction: build => pg.transaction(async tx => {
      const result = [];
      for (const [q, p] of build({ query: (q, p = []) => [q, p] })) result.push((await tx.query(q, p)).rows);
      return result;
    }),
  };
  const [access, admission, management, writer, profile] = await importWithPorts([
    "src/lib/auth/current-tenant-context.ts", "src/lib/auth/signup-approvals.ts",
    "src/lib/auth/signup-management.ts", "src/lib/auth/self-service-tenant-onboarding-write.ts",
    "src/lib/auth/member-profile.ts",
  ], {
    "@/db/client": { db: drizzle(pg), sqlClient },
    "@/db/tenant-transaction-context": { runTenantReadTransaction: () => assert.fail() },
    "@/lib/shared-backend/runtime": { readSharedBackendRuntime: () => assert.fail() },
    "@/lib/auth/current-session-subject": { readCurrentSessionSubject: async () => ({
      state: "authenticated", provider: as.getStore().provider ?? "neon_auth", providerSubject: as.getStore().subject,
    }) },
    "@/lib/auth/current-neon-session": { readCurrentNeonSession: async fresh => {
      assert.equal(fresh, true);
      const {subject, email, verified = true} = as.getStore();
      return { state: "read", data: {
        user: {id: subject, email, emailVerified: verified}, session: {id:"active", userId:subject},
      } };
    } },
    "@/lib/auth/member-activity-identity": { readActivityIdentity: async () => ({
      isAdmin: !!as.getStore().admin, ownerUserId: as.getStore().id, email: as.getStore().email,
    }) },
  });
  const resolve = user => as.run(user, access.resolveCurrentTenantContext);
  const eligible = user => as.run(user, admission.canStartSignup);
  const join = user => as.run(user, () => writer.createCurrentSessionTenant(form({
    confirmation: "create_empty_portfolio", email: invitee.email, ownerUserId: managerId, role: "admin",
  })));
  const manage = (data, user = manager) => as.run(user, () => management.manageSignup(form(data)));
  const add = (target, kind = "email", id = randomUUID()) => manage({id, action:"add", kind, target});
  const list = () => as.run(manager, management.signupApprovals);
  const users = async () => Number((await pg.query("select count(*) n from app_users")).rows[0].n);
  await t.test("existing users, disabled identities, new users and ordinary management requests", async () => {
    assert.equal((await resolve(manager)).tenantContext.ownerUserId, managerId);
    assert.equal((await resolve(member)).tenantContext.ownerUserId, memberId);
    assert.equal((await resolve({subject:"disabled"})).ok, false);
    assert.equal((await join(member)).status, "already_ready");
    assert.equal((await join(invitee)).status, "conflict");
    assert.equal((await join({...invitee, provider:"naver"})).status, "conflict");
    assert.equal((await resolve(invitee)).ok, false);
    assert.equal(await manage({ action:"add", id:randomUUID(), kind:"email", target:invitee.email }, member), "denied");
    assert.equal(await as.run({...member, admin:true}, management.signupApprovals), null);
    assert.equal(await as.run({...manager, verified:false}, management.signupApprovals), null);
    assert.deepEqual(await list(), []);
    await assert.rejects(pg.query("insert into app_users (role,status) values('user','active')"), /signup_unavailable/);
    await pg.query("update app_users set status='provisioning' where id=$1", [memberId]);
    await assert.rejects(pg.query("update app_users set status='active' where id=$1", [memberId]), /signup_unavailable/);
    await pg.query("update app_users set status='disabled' where id=$1", [memberId]);
    await pg.query("update app_users set status='active' where id=$1", [memberId]);
    await pg.query("set role varda_tenant_app");
    await assert.rejects(pg.query("select * from cairn_signup.approvals"), {code:"42501"});
    await assert.rejects(pg.query("update cairn_signup.approvals set cancelled_at=now()"), {code:"42501"});
    await pg.query("reset role");
    for (const table of ["accounts","assets","portfolio_drafts","member_activity_profiles"]) {
      assert.equal((await pg.query("select * from " + table)).rows.length,0);
    }
    assert.equal(await users(), 2);
  });
  await t.test("single approval, verified address normalization, cancellation and expiry", async () => {
    const id = randomUUID();
    assert.equal(await add(" @example.org"), "invalid");
    assert.equal(await add(" NEW@example.org ", "email", id), "added");
    const ignored = randomUUID();
    assert.equal(await add(invitee.email,"email",ignored), "unchanged");
    assert.equal(await admission.hasPendingSignupEmail(invitee.email), true);
    assert.equal(await eligible(invitee), true);
    await pg.query("update auth_identities set status='disabled',disabled_at=now() where app_user_id=$1", [managerId]);
    assert.equal(await eligible(invitee), false);
    assert.equal((await join(invitee)).status, "conflict");
    await pg.query("update auth_identities set status='active',disabled_at=null where app_user_id=$1", [managerId]);
    assert.equal(await eligible({...invitee, provider:"naver"}), false);
    assert.equal(await eligible({...invitee, verified:false}), false);
    assert.equal((await join({...invitee, verified:false})).status, "unauthorized");
    assert.equal((await join({...invitee, email:"other@example.org"})).status, "conflict");
    assert.equal((await list())[0].hint.includes(invitee.email), false);
    assert.equal(await manage({action:"cancel", id}, member), "denied");
    assert.equal(await manage({action:"cancel", id}), "cancelled");
    assert.equal(await add(invitee.email,"email",ignored), "unchanged");
    assert.equal(await add(invitee.email,"email",id), "unchanged");
    assert.equal((await join(invitee)).status, "conflict");
    assert.equal(await add(invitee.email), "added");
    await pg.query("update cairn_signup.approvals set approved_at=now()-interval '9 days', expires_at=now()-interval '1 day'");
    assert.equal(await eligible(invitee), false);
    assert.equal((await join(invitee)).status, "conflict");
    assert.equal(await users(), 2);
  });
  await t.test("failed identity insert rolls back, two callers consuming one email and same-subject retries", async () => {
    assert.equal(await add(invitee.email), "added");
    await pg.exec(`create function omit_identity() returns trigger language plpgsql as $$ begin return null; end $$;
      create trigger test_failure before insert on auth_identities for each row execute function omit_identity();`);
    assert.notEqual((await join(invitee)).status, "success");
    assert.equal(await users(), 2);
    assert.equal(await eligible(invitee), true);
    await pg.exec("drop trigger test_failure on auth_identities;");
    const candidates = [invitee, {...invitee, subject:"other"}];
    const results = await Promise.all(candidates.map(join));
    assert.deepEqual(results.map(r => r.status).sort(), ["conflict","success"]);
    const winner = candidates[results.findIndex(r => r.status === "success")];
    const freshId = (await resolve(winner)).tenantContext.ownerUserId;
    assert.notEqual(freshId, managerId);
    assert.notEqual(freshId, memberId);
    assert.equal((await join(winner)).status, "already_ready");
    assert.equal(await users(), 3);
    assert.equal(await eligible(winner), false);
    assert.deepEqual(await list(), []);
    assert.equal(await add(winner.email), "added");
    await pg.query('insert into neon_auth."user" values ($1,$2,true)', [winner.subject,winner.email]);
    await pg.query('insert into neon_auth.session (id,"userId") values ($1,$2)', ["active",winner.subject]);
    assert.equal(await profile.closeMember({ owner:freshId, provider:"neon_auth", subject:winner.subject,
      sessionId:"active", signedInAt:new Date().toISOString() }, "a".repeat(64)), "deleted");
    const again = {...invitee, subject:"rejoined"};
    assert.equal((await join(again)).status, "conflict");
    assert.equal(await add(invitee.email), "added");
    assert.equal((await join(winner)).status, "error");
    assert.equal((await join(again)).status, "success");
    assert.notEqual((await resolve(again)).tenantContext.ownerUserId, freshId);
  });
  await t.test("provider and subject bind together, absent configuration or unavailable list fails closed", async () => {
    const user = {provider:"naver",subject:"exact-case"};
    assert.equal(await add(user.subject, user.provider), "added");
    assert.equal(await eligible({...user, subject:"EXACT-CASE"}), false);
    assert.equal(await eligible({...user, provider:"neon_auth"}), false);
    delete process.env.CAIRN_SIGNUP_OPERATOR_ID;
    assert.equal(await list(), null);
    assert.equal(await eligible(user), false);
    assert.equal((await join(user)).status, "conflict");
    assert.equal((await resolve(member)).tenantContext.ownerUserId, memberId);
    process.env.CAIRN_SIGNUP_OPERATOR_ID = managerId;
    const results = await Promise.all([join(user), join(user)]);
    assert.deepEqual(results.map(r=>r.status).sort(), ["already_ready","success"]);
    assert.equal(await users(), 4);
    assert.equal(await add("another", "naver"), "added");
    await pg.query("alter table cairn_signup.approvals rename to offline");
    assert.equal(await eligible({...user,subject:"another"}), false);
    assert.equal((await join({...user,subject:"another"})).status,"error");
    assert.equal((await resolve(member)).tenantContext.ownerUserId, memberId);
    assert.equal(await users(), 4);
  });
});
