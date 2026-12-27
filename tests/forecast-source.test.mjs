import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { generateKeyPair, SignJWT } from "jose";
import { acceptSource, sourceAudience, verifySource, validatePages } from "../src/lib/forecast/us-source.ts";
import { importWithPorts } from "./helpers/import-with-ports.mjs";
import { collectMacroSeries } from "../src/lib/forecast/macro.ts";
import { shiftDay } from "../src/lib/forecast/macro-catalog.ts";
import { recoverFactors, whenDeployed } from "../scripts/forecast-source.mjs";

test("only the scheduled or dispatched signed runner may submit core pages", async () => {
  let event = "push";
  const [api] = await importWithPorts(["src/app/api/cron/forecast/source/route.ts"], {
    "@/db/client": { sqlClient: { query: () => assert.fail() } },
    "@/lib/forecast/enabled": { forecastEnabled: () => true },
    "@/lib/forecast/us-source": {byteLimit:300, verifySource: async()=>event, acceptSource:()=>assert.fail()},
  });
  const body = JSON.stringify({mode:"core_deliver",pages:[]});
  const act=()=>api.POST(new Request("https://example.test/api/cron/forecast/source",{
    method:"POST",body,headers:{"content-length":String(body.length),"content-type":"application/json",authorization:"Bearer "+"x".repeat(100)}
  }));
  const previous=process.env.MARKET_CYCLE_CRON_WRITE_ENABLED;
  try {
    process.env.MARKET_CYCLE_CRON_WRITE_ENABLED="true";
    assert.equal((await act()).status,403);
    event="schedule";
    process.env.MARKET_CYCLE_CRON_WRITE_ENABLED="false";
    assert.equal((await act()).status,409);
  } finally {
    if (previous===undefined) delete process.env.MARKET_CYCLE_CRON_WRITE_ENABLED;
    else process.env.MARKET_CYCLE_CRON_WRITE_ENABLED=previous;
  }
});

test("secondary collection uses only requested public pages and never retries a write",async()=>{
  const calls=[];
  const day=new Date(Date.now()+9*3600000).toISOString().slice(0,10);
  const send=async data=>{
    calls.push(data.mode);
    if(data.mode==="core_plan")return {status:"planned",day,from:shiftDay(day,-405),keys:["us_10y_yield"]};
    assert.equal(data.pages.length,1);
    return {status:"completed",series:[]};
  };
  await recoverFactors(send,async(url,options)=>{
    assert.equal(new URL(url).hostname,"fred.stlouisfed.org");
    assert.equal(new URL(url).searchParams.get("id"),"DGS10");
    assert.equal(options.redirect,"error");
    return new Response("synthetic");
  });
  assert.deepEqual(calls,process.env.GITHUB_EVENT_NAME==="push"?[]:["core_plan","core_deliver"]);
  let posts=0;
  await whenDeployed({mode:"core_deliver"},async()=>{posts++;return {status:"http_401"}});
  assert.equal(posts,1);
});

test("rollouts retry only reads and never send public data twice", async () => {
  for (const mode of ["plan", "probe"]) {
    const statuses = ["not_ready", "http_401", "ready"];
    const delays = [];
    const response = await whenDeployed(
      { mode },
      async () => ({ status: statuses.shift() }),
      async (ms) => delays.push(ms),
    );
    assert.equal(response.status, "ready");
    assert.deepEqual(delays, [24000, 24000]);
  }
  let attempts = 0;
  await assert.rejects(
    whenDeployed(
      { mode: "plan" },
      async () => {
        attempts++;
        return { status: "not_ready" };
      },
      async () => {},
    ),
    /deployment/,
  );
  assert.equal(attempts, 5);
  const delivered = await whenDeployed(
    { mode: "deliver" },
    async () => ({ status: "http_401" }),
    assert.fail,
  );
  assert.equal(delivered.status, "http_401");
});

const day = "2026-12-13";
const ref = "refs/heads/master",
  sha = "e".repeat(40),
  repository = "vvchldmsdn/varda-labs";
const workflow = repository + "/.github/workflows/forecast-source.yml@" + ref;
const valid = {
  repository,
  repository_id: "1289771871",
  repository_owner_id: "97656279",
  ref,
  ref_type: "branch",
  sha,
  workflow_ref: workflow,
  workflow_sha: sha,
  runner_environment: "github-hosted",
  event_name: "schedule",
};
test("only the trusted deployed source workflow can sign a date- and body-bound receipt", async () => {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const raw = Buffer.from('{"mode":"plan"}');
  const now = Math.floor(Date.now() / 1000);
  const make = (overrides = {}) =>
    new SignJWT({
      ...valid,
      iss: "https://token.actions.githubusercontent.com",
      iat: now,
      nbf: now - 5,
      exp: now + 120,
      aud: sourceAudience(day, raw),
      ...overrides,
    })
      .setProtectedHeader({ alg: "RS256" })
      .sign(privateKey);
  const token = await make();
  const verify = (s, bytes = raw, d = day, commit = sha) =>
    verifySource(s, bytes, d, commit, async () => publicKey);
  assert.equal(await verify(token), "schedule");
  for (const override of [
    { workflow_ref: workflow + "2" },
    { job_workflow_ref: "untrusted" },
    { ref: "refs/heads/fork" },
    { event_name: "pull_request" },
    { repository_id: "99" },
    { repository_owner_id: "3" },
    { runner_environment: "self-hosted" },
    { sha: "d".repeat(40) },
    { workflow_sha: "f".repeat(40) },
    { iss: "https://untrusted.test" },
    { exp: now - 20 },
    { iat: now - 900 },
  ]) {
    await assert.rejects(verify(await make(override)));
  }
  await assert.rejects(verify(token, Buffer.from('{"mode":"deliver"}')));
  await assert.rejects(verify(token, raw, "2026-12-14"));
  await assert.rejects(verify(token, raw, day, "b".repeat(40)));
  await assert.rejects(verify(token, Buffer.alloc(1_500_001)));
  await assert.rejects(acceptSource(() => assert.fail(), day, { mode: "plan", day }, "push"));
});

async function synthetic(target, series, content) {
  let url;
  await collectMacroSeries({
    ...target,
    asOfDate: day,
    fetchImpl: async (value) => {
      url = value;
      return new Response("");
    },
  });
  return [url, "observation_date," + series + "\n" + content];
}
test("the fixed rate probe is read-only, and public evidence is revalidated under the original URL and contract", async () => {
  const target = { key: "us_fed_target_midpoint", fromDate: shiftDay(day, -119), toDate: day };
  const plan = { day, ticket: "", targets: [target] };
  const page = await synthetic(
    target,
    "DFEDTARL,DFEDTARU",
    Array.from({ length: 120 }, (_, i) => shiftDay(day, i - 119) + ",3,3.5").join("\n"),
  );
  const result = await acceptSource(() => assert.fail(), day, { day, mode: "probe", pages: [page] }, "push");
  assert.deepEqual(result, { status: "verified", rows: 120 });
  assert.equal((await validatePages(plan, [["https://untrusted.test/", page[1]]])).size, 0);
  assert.equal((await validatePages(plan, [[page[0], page[1].replace("3,3.5", "4,3.5")]])).size, 0);
  await assert.rejects(validatePages(plan, [page, page]));
  await assert.rejects(validatePages({ ...plan, targets: [{ ...target, key: "kr_cpi" }] }, [page]));
});

test("the alternate runner reaches forecast factors before secondary US series", async () => {
  const { plan } = await acceptSource(
    async (sql) =>
      sql.includes("cairn_forecast.jobs")
        ? [{ day, lease: "l", keys: ["us_effr", "us_cpi", "kr_base_rate", "usdkrw"] }]
        : [],
    day,
    { day, mode: "plan" },
    "schedule",
  );
  assert.deepEqual(plan.targets.map((t) => t.key), ["usdkrw", "us_cpi", "us_effr"]);
});

test("independent recovery is atomic, limited to missing US series and leaves other providers and earlier runs intact", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec("create role varda_tenant_app;" + readFileSync("drizzle/0074_forecast_research.sql", "utf8"));
  const query = async (q, p = []) =>
    (await db.query(q.replaceAll("clock_timestamp()", "timestamptz '2026-12-13 11:00Z'"), p)).rows;
  const study = { issued: 3, blocked: 0, issues: [], liveBlocked: 0, liveIssueCount: 0 };
  const series = {
    calls: 12,
    added: 30,
    checked: 20,
    failed: 2,
    deferred: 1,
    backfills: 0,
    retryKeys: ["usdkrw", "us_cpi", "kr_base_rate"],
    transient: { usdkrw: "provider_timeout", kr_base_rate: "provider_timeout" },
  };
  await query(
    "insert into cairn_forecast.jobs(day,lease,status,finished_at,summary) values($1,gen_random_uuid(),'partial','2026-12-13 09:45Z',$2)",
    [day, JSON.stringify({ study, series, macro: study, recovery: { series } })],
  );
  const act = (body) => acceptSource(query, day, { ...body, day }, "schedule");
  const { plan } = await act({ mode: "plan" });
  assert.deepEqual(
    plan.targets.map((t) => t.key),
    ["usdkrw", "us_cpi"],
  );
  const usd = await synthetic(plan.targets[0], "DEXKOUS", "2026-12-10,1300");
  const cpi = await synthetic(plan.targets[1], "OTHER", "2026-11-01,5");
  const ask = { mode: "deliver", pages: [usd, cpi], ticket: plan.ticket };
  assert.equal((await act({ ...ask, ticket: "mismatch" })).status, "changed");
  assert.equal((await act({ ...ask, pages: [cpi] })).status, "missing");
  const attempts = await Promise.all([act(ask), act(ask)]);
  assert.equal(attempts.filter((x) => x.status === "partial").length, 1);
  assert.equal((await act(ask)).status, "changed");
  assert.deepEqual(await query("select series,value from cairn_forecast.observations"), [
    { series: "usdkrw", value: 1300 },
  ]);
  const [{ summary }] = await query("select summary from cairn_forecast.jobs");
  assert.deepEqual(summary.series.retryKeys.sort(), ["kr_base_rate", "us_cpi"]);
  // The successful current FX observation still has a historical daily gap.
  assert.equal(summary.series.failed, 2);
  assert.deepEqual(summary.series.transient, { kr_base_rate: "provider_timeout" });
  assert.match(
    (await query("select issues[1] as issue from cairn_forecast.series_state where series='usdkrw'"))[0]
      .issue,
    /^daily_gap:/,
  );
  assert.equal(attempts.find((x) => x.status === "partial").restored, 1);
  assert.equal(summary.series.deferred, 1);
  assert.equal(summary.series.added, 31);
  assert.deepEqual(summary.recovery.series, series);
  assert.deepEqual(summary.macro, study);
  assert.deepEqual(summary.study, study);
  assert.deepEqual(await act({ mode: "plan" }), { status: "deferred", remaining: 1 });
});
test("source API fails closed before reading the database", async () => {
  const [api] = await importWithPorts(["src/app/api/cron/forecast/source/route.ts"], {
    "@/db/client": { sqlClient: { query: () => assert.fail() } },
    "@/lib/forecast/enabled": { forecastEnabled: () => true },
    "@/lib/forecast/us-source": {
      byteLimit: 300,
      verifySource: async () => {
        throw Error("private");
      },
      acceptSource: () => assert.fail(),
    },
  });
  const req = (auth = "", size = 2) =>
    api.POST(
      new Request("https://example.test/api/cron/forecast/source", {
        method: "POST",
        body: "{}",
        headers: { "content-length": String(size), "content-type": "application/json", authorization: auth },
      }),
    );
  assert.equal((await req()).status, 401);
  const invalid = "Bearer " + "x".repeat(100);
  assert.equal((await req(invalid, 301)).status, 400);
  const denied = await req(invalid);
  assert.equal(denied.status, 401);
  assert.equal(denied.headers.get("cache-control"), "no-store");
  assert.doesNotMatch(await denied.text(), /private/);
});
