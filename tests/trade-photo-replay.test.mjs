import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { applyNativeEvent } from "../src/lib/native-portfolio-ledger.ts";
import { preparePhotoTrade, photoImportEntries } from "../src/lib/trade-photo-import.ts";
// Compile the existing replay module without changing its import conventions or starting a DB.
const bundle = await build({
  entryPoints: [fileURLToPath(new URL("../src/lib/native-ledger-replay.ts", import.meta.url))],
  bundle: true,
  write: false,
  platform: "node",
  format: "esm",
});
const { replayNativeTrade } = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
function fixture() {
  const accountId = "11111111-1111-4111-8111-111111111111",
    assetId = "22222222-2222-4222-8222-222222222222";
  const opening = {
    version: 1,
    accountId,
    startedAt: "2026-09-01T00:00:00Z",
    at: "2026-09-01T00:00:00Z",
    sequence: 0,
    cash: { KRW: "0", USD: "0" },
    positions: [{ assetId, currency: "USD", quantity: "1", costLots: null }],
  };
  const event = {
    id: "old-buy",
    sequence: 1,
    source: "user_native_ledger",
    type: "buy",
    assetId,
    quantity: "1",
    currency: "USD",
    price: "700",
    settlementStatus: "unconfirmed",
    at: "2026-10-27T10:00:00.000Z",
    dateEvidence: { precision: "date_only", reportedDate: "2026-10-27", timeZone: "Asia/Seoul", policy: "service_day_midpoint" },
  };
  const applied = applyNativeEvent(opening, event);
  assert.equal(applied.ok, true);
  const entries = [
    { id: "opening", operationId: "opening", accountId, data: { event: { type: "opening", at: opening.at }, state: opening, effect: null } },
    { id: event.id, operationId: event.id, accountId, data: { event, state: applied.next, effect: applied } },
  ];
  const account = {
    id: accountId,
    name: "A",
    active: true,
    state: applied.next,
    assets: [{ id: assetId, quantity: "2", name: "VOO", ticker: "VOO", currency: "USD", market: "us", assetType: "etf", archived: false }],
  };
  const context = {
    sessionKey: "a".repeat(64),
    serverNow: "2026-10-28T12:00:00Z",
    canWrite: true,
    complete: true,
    accounts: [account],
    entries: photoImportEntries(entries),
  };
  const row = {
    key: "new",
    operationId: "33333333-3333-4333-8333-333333333333",
    accountId,
    assetId,
    label: "VOO",
    side: "buy",
    date: "2026-10-26",
    quantity: "2",
    price: "701.263896",
    currency: "USD",
    gross: "",
    priceSource: "reported",
    verified: true,
    afterEventId: "",
    status: "review",
  };
  return { context, entries, account, row };
}
test("photo history import replays later trades while preserving original rows and cash", () => {
  const f = fixture(),
    before = JSON.stringify(f),
    m = preparePhotoTrade(f.row, f.context, [f.row]);
  const [replay] = replayNativeTrade([f.account], f.entries, m);
  assert.equal(replay.next.positions[0].quantity, "4");
  assert.deepEqual(replay.next.cash, { KRW: "0", USD: "0" });
  assert.equal(replay.effective.length, 3);
  assert.equal(replay.effective.at(-1).id, "old-buy");
  assert.equal(JSON.stringify(f), before);
});
test("overselling at the historical date rejects even if a later purchase exists", () => {
  const f = fixture();
  f.row.side = "sell";
  f.row.quantity = "2";
  const m = preparePhotoTrade(f.row, f.context, [f.row]);
  assert.throws(
    () => replayNativeTrade([f.account], f.entries, m),
    (err) => err.message === "insufficient_quantity" && err.issue.id === f.row.operationId,
  );
  assert.equal(f.account.state.positions[0].quantity, "2");
});
test("same-day date-only photo can follow the explicitly selected existing trade", () => {
  const f = fixture();
  f.row.date = "2026-10-27";
  f.row.afterEventId = "old-buy";
  const [replay] = replayNativeTrade([f.account], f.entries, preparePhotoTrade(f.row, f.context, [f.row]));
  assert.deepEqual(
    replay.effective.map((e) => e.id),
    ["opening", "old-buy", f.row.operationId],
  );
  assert.equal(replay.next.positions[0].quantity, "4");
});
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { importWithPorts } from "./helpers/import-with-ports.mjs";
import { photoCommands } from "../src/lib/trade-photo-import.ts";
import { photoRecovery, resolveExpiredPhotoBatch } from "../src/lib/trade-photo-draft.ts";

test("final ordering rejects multiple fills claiming the same slot and resolves the date boundary after prior-day imports", async () => {
  const [writer] = await importWithPorts(["src/db/queries/trade-photo-writer.ts"], {
    "@/db/tenant-client": {
      getTenantSqlClient: () => {
        throw new Error("no_database");
      },
    },
  });
  const f = fixture(),
    scope = { accounts: [f.account], entries: f.entries };
  const [a] = photoCommands([f.row], () => f.context);
  const b = { ...a, operationId: "44444444-4444-4444-8444-444444444444", side: "sell", quantity: "0.25", afterEventId: a.operationId };
  const c = { ...b, operationId: "55555555-5555-4555-8555-555555555555", quantity: "0.1" };
  assert.deepEqual(writer.planPhotoTrades(scope, [a, b, c]), { status: "invalid", reason: "historical_order_invalid", index: 2 });
  assert.equal(writer.planPhotoTrades(scope, [a, b, { ...c, afterEventId: b.operationId }]).status, "planned");
  const firstNext = { ...b, date: "2026-10-27", afterEventId: "first" };
  for (const order of [
    [a, firstNext],
    [firstNext, a],
  ]) {
    const plan = writer.planPhotoTrades(scope, order);
    assert.equal(plan.status, "planned");
    assert.equal(JSON.parse(plan.writes[1].request).history.afterEventId, a.operationId);
    assert.deepEqual(
      JSON.parse(plan.writes[1].replay)[0].effective.map((e) => e.id),
      ["opening", a.operationId, b.operationId, "old-buy"],
    );
  }
  assert.equal(
    writer.planPhotoTrades(scope, [a, firstNext, { ...c, date: "2026-10-27", afterEventId: "first" }]).reason,
    "historical_order_invalid",
  );
});

test("expired photo batch keeps only operation IDs, checks every outcome and fences cancellation against races", async (t) => {
  const f = fixture(),
    values = new Map(),
    storage = { getItem: (key) => values.get(key), setItem: (key, val) => values.set(key, val), removeItem: (key) => values.delete(key) };
  let now = 1000;
  t.mock.method(Date, "now", () => now);
  const recovery = photoRecovery(storage, f.context.sessionKey);
  const commands = photoCommands(
    [f.row, { ...f.row, key: "second", operationId: "44444444-4444-4444-8444-444444444444", quantity: "0.123456" }],
    () => f.context,
  );
  for (const result of ["existing", "cancelled", "committed"]) {
    recovery.remember(commands);
    assert.deepEqual(recovery.read(), commands);
    assert.equal(photoRecovery(storage, "b".repeat(64)).read(), null);
    now += 86400000;
    const expired = recovery.read();
    assert.deepEqual(expired, { operationIds: commands.map((c) => c.operationId) });
    assert.deepEqual(JSON.parse([...values.values()][0]), expired);
    assert.throws(() => recovery.pending(), /recovery_expired/);
    assert.equal(await resolveExpiredPhotoBatch(recovery, expired, async () => "unconfirmed"), "unconfirmed");
    assert.deepEqual(recovery.read(), expired);
    let checked = 0,
      cancelled = 0;
    const resolved = await resolveExpiredPhotoBatch(
      recovery,
      expired,
      async (ids) => {
        assert.deepEqual(ids, expired.operationIds);
        checked++;
        return result === "existing" || checked > 1 ? "existing" : "unconfirmed";
      },
      async (id) => {
        assert.equal(id, expired.operationIds[0]);
        cancelled++;
        return result;
      },
    );
    assert.equal(resolved, result === "cancelled" ? "cancelled" : "existing");
    assert.equal(cancelled, result === "existing" ? 0 : 1);
    assert.equal(checked, result === "committed" ? 2 : 1);
    assert.equal(recovery.read(), null);
  }
});

test("actual revision SQL rolls back earlier photos on a later cancelled operation, then commits and resolves an idempotent retry", async () => {
  const { PGlite } = createRequire(import.meta.url)("@electric-sql/pglite");
  const db = new PGlite();
  try {
    const tenant = { ownerUserId: "aaaa1111-1111-4111-8111-111111111111" };
    const f = fixture(),
      before = JSON.stringify(f);
    const second = {
      ...f.row,
      operationId: "44444444-4444-4444-8444-444444444444",
      key: "second",
      side: "sell",
      quantity: "1.12345678",
      afterEventId: "queue:new",
    };
    const commands = photoCommands([f.row, second], () => f.context);
    const client = {
      transaction: async (build) =>
        db.transaction(async (tx) => {
          const result = [];
          for (const [sql, params] of build({ query: (sql, params) => [sql, params] })) result.push((await tx.query(sql, params)).rows);
          return result;
        }),
    };
    const [writer] = await importWithPorts(["src/db/queries/trade-photo-writer.ts"], {
      "@/db/tenant-client": { getTenantSqlClient: () => client },
    });
    const plan = writer.planPhotoTrades({ accounts: [f.account], entries: f.entries }, commands);
    assert.equal(plan.status, "planned");
    const replay = JSON.parse(plan.writes[1].replay)[0];
    assert.equal(replay.expectedAssets[0].quantity, "4.00000000");
    assert.equal(replay.next.positions[0].quantity, "2.87654322");
    assert.deepEqual(replay.next.cash, f.account.state.cash);
    assert.equal(JSON.stringify(f), before);
    assert.equal(
      writer.planPhotoTrades({ accounts: [f.account], entries: f.entries }, [commands[0], { ...commands[1], quantity: "4" }]).reason,
      "insufficient_quantity",
    );
    assert.equal(
      writer.planPhotoTrades({ accounts: [f.account], entries: f.entries }, [commands[0], { ...commands[1], expectedSequence: 2 }]).reason,
      "conflict",
    );
    assert.equal(
      writer.planPhotoTrades({ accounts: [f.account], entries: f.entries }, [{ ...commands[0], assetId: commands[1].operationId }]).reason,
      "instrument_required",
    );
    // Reduced schema: real writer function, synthetic identity and lifecycle,
    // no production credentials, application roles, network, or migrations.
    await db.exec(`
     create role varda_tenant_app;
     create function investment_plan_tenant_active() returns boolean language sql as $$ select true $$;
     create table accounts(id uuid primary key,canonical_owner_user_id uuid,name text,code text,is_active boolean,updated_at timestamptz,native_state jsonb);
     create table assets(id uuid primary key,canonical_owner_user_id uuid,account_id uuid,name text,ticker text,market text,asset_type text,currency text,quantity numeric(22,8),archived_at timestamptz,updated_at timestamptz);
     create table event_ledger_entries(canonical_owner_user_id uuid,event_date date,event_type text,source text,recorded_at timestamptz,rule_version text,account text,account_id uuid,asset_name text,before_value text,after_value text,native_sequence int,native_operation_id uuid,native_data jsonb);
     create table native_ledger_revisions(canonical_owner_user_id uuid,account_id uuid,operation_id uuid,marker_sequence int,affected_at timestamptz,reason text,effective_entries jsonb,constraint native_ledger_revisions_effective_entries_check check(effective_entries is not null));
     create table native_operation_cancellations(canonical_owner_user_id uuid,operation_id uuid);
     create table effective_native_ledger_entries(id text,canonical_owner_user_id uuid,account_id uuid,native_data jsonb,native_operation_id text,native_sequence int,recorded_at timestamptz);
     create table daily_portfolio_snapshots(canonical_owner_user_id uuid,account_id uuid,native_evidence jsonb,snapshot_date date);
     create table daily_snapshot_work(canonical_owner_user_id uuid,account_id uuid,snapshot_date date,stage text,revision int);
     create function test_guard() returns trigger language plpgsql as $$ begin return NEW; end $$;
     create constraint trigger native_asset_lifecycle_guard after update on assets deferrable initially deferred for each row execute function test_guard();
     create constraint trigger native_account_lifecycle_guard after update on accounts deferrable initially deferred for each row execute function test_guard();
   `);
    await db.exec(await readFile(new URL("../drizzle/0072_native_trade_commands.sql", import.meta.url), "utf8"));
    const owner = tenant.ownerUserId;
    await db.query("insert into accounts values($1,$2,'A','A',true,now(),$3)", [f.account.id, owner, JSON.stringify(f.account.state)]);
    await db.query("insert into assets values($1,$2,$3,'VOO','VOO','us','etf','USD',2,null,now())", [f.row.assetId, owner, f.row.accountId]);
    for (const e of f.entries)
      await db.query("insert into effective_native_ledger_entries values($1,$2,$3,$4,$5,$6,now())", [
        e.id,
        owner,
        f.account.id,
        JSON.stringify(e.data),
        e.operationId,
        e.data.state.sequence,
      ]);
    await db.query("insert into native_operation_cancellations values($1,$2)", [owner, second.operationId]);
    const totals = async () =>
      (
        await db.query(
          "select quantity::text as qty,(select count(*)::int from native_ledger_revisions) as revisions,(select count(*)::int from event_ledger_entries) as operations from assets",
        )
      ).rows[0];
    assert.equal((await writer.writePhotoTrades(tenant, commands)).reason, "conflict");
    assert.deepEqual(await totals(), { qty: "2.00000000", revisions: 0, operations: 0 });
    await db.exec("delete from native_operation_cancellations");
    assert.equal((await writer.writePhotoTrades(tenant, commands)).status, "created");
    assert.equal(
      (
        await writer.lookupPhotoOperations(
          tenant,
          commands.map((c) => c.operationId),
        )
      ).status,
      "existing",
    );
    assert.equal(
      (await writer.lookupPhotoOperations(tenant, [commands[0].operationId, "66666666-6666-4666-8666-666666666666"])).reason,
      "conflict",
    );
    assert.equal(
      (
        await writer.lookupPhotoOperations(
          { ownerUserId: "66666666-6666-4666-8666-666666666666" },
          commands.map((c) => c.operationId),
        )
      ).status,
      "unconfirmed",
    );
    assert.equal((await writer.writePhotoTrades(tenant, commands, true)).status, "existing");
    assert.equal((await writer.writePhotoTrades(tenant, commands)).status, "existing");
    assert.equal((await writer.writePhotoTrades(tenant, [commands[0]])).reason, "conflict");
    assert.equal((await writer.writePhotoTrades(tenant, [commands[0], { ...commands[1], price: "12" }])).reason, "conflict");
    assert.deepEqual(await totals(), { qty: "2.87654322", revisions: 2, operations: 2 });
  } finally {
    await db.close();
  }
});

test("photo route rejects foreign sessions, disabled writes, unreviewed rows, extra data and oversized request streams", async () => {
  const { createHash } = await import("node:crypto");
  const f = fixture(),
    calls = [],
    repairs = [];
  let allow = true;
  const subject = { state: "authenticated", provider: "synthetic", providerSubject: "fixture" };
  const sessionKey = createHash("sha256").update("native-ledger\0synthetic\0fixture").digest("hex");
  const tenant = { ownerUserId: "aaaa1111-1111-4111-8111-111111111111" };
  const [route] = await importWithPorts(["src/app/api/portfolio/ledger/photo/route.ts"], {
    "@/lib/shared-backend/runtime": { readSharedBackendRuntime: async () => ({ mutations: true }) },
    "@/lib/auth/current-session-subject": { readCurrentSessionSubject: async () => subject },
    "@/lib/auth/current-tenant-context": { resolveCurrentTenantContext: async () => ({ ok: true, tenantContext: tenant }) },
    "@/lib/release-admission": { releaseOwnerAllowed: () => allow },
    "@/lib/snapshots/trade-repair": { notifyTradeSnapshotRepair: (...args) => repairs.push(args) },
    "@/db/queries/trade-photo-writer": {
      lookupPhotoOperations: async (subject, ids) => {
        assert.equal(subject, tenant);
        assert.deepEqual(ids, [f.row.operationId]);
        return { status: "existing" };
      },
      writePhotoTrades: async (...args) => {
        calls.push(args);
        return { status: args[2] ? "unconfirmed" : "created" };
      },
    },
  });
  const commands = photoCommands([f.row], () => f.context);
  const send = (patch = {}, origin = "https://fixture.test") =>
    route.POST(
      new Request("https://fixture.test/api/portfolio/ledger/photo", {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({ commands, sessionKey, checkOnly: false, ...patch }),
      }),
    );
  assert.equal((await send({ sessionKey: "wrong" })).status, 409);
  assert.equal((await send({ ownerUserId: tenant.ownerUserId })).status, 400);
  assert.equal((await send({ commands: [{ ...commands[0], verified: false }] })).status, 400);
  assert.equal((await send({ commands: [{ ...commands[0], rawText: "private" }] })).status, 400);
  assert.equal((await send({ sessionKey: "x".repeat(32769) })).status, 400);
  assert.equal((await send({}, "https://other.test")).status, 400);
  subject.state = "signed_out";
  assert.equal((await send()).status, 401);
  subject.state = "authenticated";
  allow = false;
  assert.equal((await send()).status, 403);
  assert.equal(calls.length, 0);
  assert.equal((await send({ checkOnly: true })).status, 200);
  assert.equal((await send({ checkOnly: true, commands: undefined, operationIds: [f.row.operationId] })).status, 200);
  assert.equal((await send({ checkOnly: false, commands: undefined, operationIds: [f.row.operationId] })).status, 400);
  assert.equal((await send({ checkOnly: true, commands: undefined, operationIds: [f.row.operationId, f.row.operationId] })).status, 400);
  assert.equal((await send({ checkOnly: true, operationIds: [f.row.operationId] })).status, 400);
  assert.equal(repairs.length, 0);
  allow = true;
  assert.equal((await send()).status, 201);
  assert.deepEqual(calls[1], [tenant, commands, false]);
  assert.deepEqual(repairs, [[tenant, f.row.accountId]]);
});
