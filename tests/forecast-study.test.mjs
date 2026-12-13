import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { importWithPorts } from "./helpers/import-with-ports.mjs";
import { importUiWithPorts } from "./helpers/import-ui-with-ports.mjs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { claimDay, runForecastJob } from "../src/lib/forecast/job.ts";
import { appendSeries, knownAt, refreshSeries, seriesWindow } from "../src/lib/forecast/series.ts";
import { MACRO_CATALOG } from "../src/lib/forecast/macro.ts";
import { researchAxis, historicalWindows, runStudy } from "../src/lib/forecast/study.ts";
import { loadReport } from "../src/lib/forecast/report.ts";
import { simulationExpectedServiceDates } from "../src/lib/shared-domain/simulation-market-calendar.ts";
import { shiftRiskDate } from "../src/lib/shared-domain/portfolio-risk-calendar.ts";

const day = "2026-12-13";
const migration = readFileSync("drizzle/0074_forecast_research.sql", "utf8");
const sample = (date, value) => ({ date, value, releasedAt: null, details: {} });
async function isolated(t) {
  const db = new PGlite();
  t.after(async () => db.close());
  await db.exec("create role varda_tenant_app;" + migration);
  // Keep the production SQL and exercise deterministic Saturday/Sunday issuance.
  const at =
    (date) =>
    async (q, p = []) =>
      (
        await db.query(
          q
            .replaceAll("clock_timestamp()", "timestamptz '" + date + " 07:00:00+00'")
            .replaceAll("now()", "timestamptz '" + date + " 07:00:00+00'"),
          p,
        )
      ).rows;
  return { db, at, query: at(day) };
}

test("private research migration, expired lease, immutable vintages and original publication guard", async (t) => {
  const { db, query } = await isolated(t);
  const lease = await claimDay(query);
  assert.equal(await claimDay(query), null);
  await db.exec("update cairn_forecast.jobs set started_at='2026-12-13 06:54:00Z'");
  const second = await claimDay(query);
  assert.notEqual(second.id, lease.id);
  const s = MACRO_CATALOG.find((x) => x.key === "us_effr"),
    o = sample("2026-01-02", 4);
  const insert = (value) => appendSeries(query, second, s, [{ ...o, value }]);
  assert.equal(await appendSeries(query, lease, s, [o]), 0);
  assert.equal(await insert(4), 1);
  assert.equal(await insert(4), 0);
  await db.exec("update cairn_forecast.observations set received_at='2026-01-05 00:00Z'");
  assert.equal(await insert(5), 1);
  await db.exec(
    "update cairn_forecast.observations set received_at='2026-01-06 00:00Z',released_at='2026-01-07 00:00Z' where value=5",
  );
  const observed = async (date) =>
    (await knownAt(query, s.key, new Date(date), "2026-01-01")).map((row) => row.value);
  assert.deepEqual(await observed("2026-01-04"), []);
  assert.deepEqual(await observed("2026-01-06"), [4]);
  assert.deepEqual(await observed("2026-01-07"), [5]);
  assert.equal(await insert(4), 1);
  const event = MACRO_CATALOG.find((x) => x.key === "us_fomc_decision");
  assert.equal(await appendSeries(query, second, event, [o]), 1);
  assert.equal(await appendSeries(query, second, event, [{ ...o, value: null }]), 0);
  await db.exec("set role varda_tenant_app");
  for (const table of ["jobs", "series_state", "observations", "runs"])
    await assert.rejects(db.query("select * from cairn_forecast." + table), /permission denied/);
});

test("incremental collection preserves the next retry on an incomplete meeting archive and keeps daily windows current", async (t) => {
  const { query } = await isolated(t);
  const lease = await claimDay(query);
  const series = MACRO_CATALOG.find((x) => x.key === "us_fomc_decision");
  const cursor = seriesWindow(series, day, null, null, false).fromDate;
  await query(
    `insert into cairn_forecast.series_state(series,checked_at,cursor_before,issues,attempts,calls,added)
    values ($1,now(),$2,'{}',1,1,1)`,
    [series.key, cursor],
  );
  const attempts = [];
  const fake = async ({ key, fromDate }) => {
    if (key !== series.key) return { issues: ["empty"], observations: [], providerCallCount: 1 };
    attempts.push(fromDate);
    const past = fromDate < cursor;
    return {
      issues: past ? ["provider_timeout", "unconfirmed_decision:" + fromDate] : [],
      observations: [sample(fromDate, past ? null : 4)],
      providerCallCount: 1,
    };
  };
  const state = await refreshSeries(query, lease, Date.now() + 25000, undefined, fake);
  assert.equal(state.deferred, 0);
  assert.equal(attempts.length, 2);
  const [row] = await query(
    "select cursor_before::text,issues from cairn_forecast.series_state where series=$1",
    [series.key],
  );
  assert.equal(row.cursor_before, cursor);
  assert.ok(row.issues.includes("backfill_pending"));
  const report = await loadReport(query);
  assert.equal(report.series.length, 24);
  assert.ok(report.series.find((x) => x.key === "kr_cpi").issues.includes("missing_ecos_key"));
  assert.equal(report.groups.length, 6);
  const [{ ForecastReportView }] = await importUiWithPorts(["src/app/admin/forecast/report-view.tsx"], {});
  const html = renderToStaticMarkup(createElement(ForecastReportView, { report, enabled: false }));
  assert.match(html, /자동 실행 설정 꺼짐/);
  assert.match(html, /ECOS 인증키 미설정/);
  assert.doesNotMatch(html, /sortedLogGrowth|fingerprint|lease/);
});

test("admin report rejects a non-admin before opening the database", async () => {
  let approved = 0;
  const [page] = await importUiWithPorts(["src/app/admin/forecast/page.tsx"], {
    "next/navigation": {
      notFound: () => {
        throw Error("not_found");
      },
    },
    "next/link": { default: () => null },
    "@/components/secondary-page-header": { SecondaryPageHeader: () => null },
    "@/components/cairn-ui": { Button: () => null, Form: () => null },
    "@/lib/i18n/server": { localizedMetadata: () => null },
    "@/lib/forecast/report": { loadReport: () => assert.fail() },
    "@/lib/auth/member-activity-identity": {
      isActivityAdmin: async () => {
        approved++;
        return false;
      },
    },
  });
  await assert.rejects(page.default(), /not_found/);
  assert.equal(approved, 1);
});

async function references(db) {
  await db.exec(`create table asset_price_snapshots (market text,currency text,ticker text,date date,close_price numeric,source text,
    provider_symbol text,provider_exchange text,fetched_at timestamptz,is_sample boolean,adjusted_close_price numeric,
    adjusted_close_basis text,adjusted_close_provider text,adjusted_close_source text,adjusted_close_fetched_at timestamptz);
    create table global_market_factors (factor_key text,date date,period_end_date date,release_date date,observed_at timestamptz,
      source text,source_series_id text,value numeric,volatility_20d_pct numeric,is_preliminary boolean,is_sample boolean);
    create table fx_rates(date date,usdkrw numeric,status text,is_sample boolean);
    insert into fx_rates select d,1350+sin(i/10.0)*15,'ok',false
      from generate_series('2025-03-01'::date,'2027-03-01'::date,interval '1 day') with ordinality r(d,i);`);
  for (const [market, ticker, currency, exchange, source] of [
    ["korea", "069500", "KRW", "KRX", "kis_domestic_itemchartprice"],
    ["us", "VOO", "USD", "AMS", "kis_overseas_dailyprice:AMS"],
  ]) {
    const dates = simulationExpectedServiceDates([market], "2025-03-01", "2027-03-01").map((d) =>
      shiftRiskDate(d, -1),
    );
    await db.query(
      `insert into asset_price_snapshots
      select $1,$2,$3,d,100+(i%20),$4,$3,$5,d+2,false,100+(i%20),
      'provider_adjusted_close_v1','kis',$4||':adjusted_v1',d+2
      from unnest($6::date[]) with ordinality r(d,i)`,
      [market, currency, ticker, source, exchange, dates],
    );
  }
}

test("weekly forecasts freeze before maturity, retrospective seed pairs stay separate, and actuals score once", async (t) => {
  const { db, query, at } = await isolated(t);
  await references(db);
  const lease = await claimDay(query);
  const initial = await runStudy(query, lease, Date.now() + 60000);
  assert.equal(initial.issued, 3, JSON.stringify(initial));
  assert.ok(initial.retrospective >= 6);
  assert.ok(initial.skippedEconomic >= 3);
  const report = await loadReport(query);
  assert.ok(
    report.groups.every((g) =>
      g.kind === "live" ? g.pending === 1 && g.prediction && g.scored === 0 : g.comparisons.length === 4,
    ),
  );
  const axis = researchAxis("2027-02-01");
  const anchor = axis.indexOf("2026-12-12");
  assert.equal(historicalWindows(axis, 21)[0].end, axis[anchor]);
  const [frozen] = await query(
    "select md5(snapshot::text) id from cairn_forecast.runs where kind='live' and horizon=21",
  );
  const inspect = async (date) => {
    const q = at(date);
    const l = await claimDay(q);
    return runStudy(q, l, Date.now() + 60000);
  };
  assert.equal((await inspect(axis[anchor + 20])).scored, 0);
  const due = axis[anchor + 21],
    source = shiftRiskDate(due, -1);
  await db.query("update fx_rates set status='pending' where date=$1", [source]);
  const delayed = await inspect(due);
  assert.equal(delayed.scored, 0);
  assert.ok(delayed.issues.includes("outcome_missing_" + due));
  await db.query("update fx_rates set status='ok' where date=$1", [source]);
  assert.equal((await inspect(shiftRiskDate(due, 1))).scored, 1);
  const [scored] = await query(
    "select md5(snapshot::text) id,outcome_end::text,score from cairn_forecast.runs where kind='live' and score is not null",
  );
  assert.equal(scored.id, frozen.id);
  assert.equal(scored.outcome_end, due);
  assert.equal(scored.score.models.length, 4);
  assert.equal((await inspect(shiftRiskDate(due, 2))).scored, 0);
  const final = await loadReport(at(shiftRiskDate(due, 2)));
  assert.equal(final.groups.find((g) => g.kind === "live" && g.horizon === 21).comparisons[0].count, 1);
});

test("252-day paired scores, receipt frontier and immutable issuance stay separate from the 90-step study", async (t) => {
  const { readStateHistory, STATE_POLICY } = await import("../src/lib/forecast/state-input.ts");
  const { db, query, at } = await isolated(t);
  await references(db);
  const lease = await claimDay(query);
  for (const [i, key] of STATE_POLICY.factors.entries()) {
    const obs = [];
    for (let d = "2023-01-01"; d <= day; d = shiftRiskDate(d, 1)) {
      if (i < 3 || d.endsWith("-01"))
        obs.push(sample(d, [5, 3, 1350, 100, 120][i] + Number(d.slice(5, 7)) / 10));
    }
    await appendSeries(
      query,
      lease,
      MACRO_CATALOG.find((s) => s.key === key),
      obs,
    );
  }
  await db.exec("update cairn_forecast.observations set received_at='2026-12-13 06:58Z'");
  const read = (when) => readStateHistory(query, when, "2023-01-01", day);
  assert.equal((await read("2026-12-13T06:57Z")).length, 0);
  const asOf = "2026-12-13T06:59Z",
    rows = await read(asOf);
  const initial = await runStudy(query, lease, Date.now() + 90000, rows, asOf);
  assert.equal(initial.issued, 3, JSON.stringify(initial));
  assert.ok(initial.retrospective >= 6);
  await query("update cairn_forecast.jobs set summary=$1::jsonb", [
    JSON.stringify({ study: { blocked: 0 }, macro: { ...initial, blocked: 2, waiting: 3 } }),
  ]);
  const report = await loadReport(query);
  assert.equal(report.portfolioTrials.filter(t=>t.pending==="2026-12-12").length,6);
  assert.equal(report.jobs[0].macroBlocked, 2);
  assert.equal(report.jobs[0].macroWaiting, 3);
  assert.equal(report.jobs[0].blocked, 0);
  assert.equal(report.jobs[0].waiting, null);
  assert.ok(report.groups.every((g) => g.pending + g.scored === 0));
  for (const g of report.macroGroups) {
    if (g.kind === "live") {
      assert.equal(g.pending, 1);
      assert.equal(g.prediction.observed, 252);
      assert.equal(g.prediction.factors.length, 5);
      assert.ok(g.prediction.effective >= 63);
    } else {
      assert.equal(g.commonCount, g.scored);
      assert.ok(g.matched && g.matched.seed.count === g.scored);
      assert.deepEqual(g.comparisons.map((c) => c.model).sort(), ["bootstrap", "eligible", "policy_state"]);
    }
  }
  const [{ ForecastReportView }] = await importUiWithPorts(["src/app/admin/forecast/report-view.tsx"], {});
  const html = renderToStaticMarkup(createElement(ForecastReportView, { report, enabled: true }));
  assert.match(html, /전년 동월 대비/);
  assert.match(html, /같은 관측일에서 가중 효과/);
  assert.match(html, /href="#forecast-live"[^>]*>[^구]*90구간 사전 예측 채점 대기[^]*?0건/);
  assert.match(html, /href="#forecast-policy"[^>]*>[^구]*252구간 사전 예측 채점 대기[^]*?3건/);
  assert.match(html, /90구간 평가 시점 대기 —/);
  assert.match(html, /보류 2 · 평가 시점 대기 3/);
  assert.doesNotMatch(html, /fingerprint|sortedLogGrowth|received_at/);
  const [orig] = await query(
    "select manifest->'features'->>'asOf' stamp, md5(snapshot::text) id from cairn_forecast.runs where kind='live' and horizon=21",
  );
  assert.equal(orig.stamp, asOf);
  const next = researchAxis("2027-02-01"),
    due = next[next.indexOf("2026-12-12") + 21];
  const dueQuery = at(due),
    dueLease = await claimDay(dueQuery);
  const res = await runStudy(dueQuery, dueLease, Date.now() + 90000, []);
  assert.equal(res.scored, 1);
  const [scored] = await query(
    "select version,md5(snapshot::text) id, score from cairn_forecast.runs where kind='live' and score is not null",
  );
  assert.equal(scored.id, orig.id);
  assert.equal(scored.version, STATE_POLICY.version);
  assert.equal(scored.score.models.length, 3);
  const afterReport=await loadReport(dueQuery);
  assert.equal(afterReport.portfolioTrials.filter(t=>t.pending).length,4);
  // A later issue without a matching candidate must not hide an older pending trial.
  await query(`insert into cairn_forecast.runs(version,benchmark,kind,cutoff,horizon,alternate,manifest,snapshot)
    select version,benchmark,kind,cutoff+7,horizon,alternate,manifest-'portfolioTrials',snapshot
    from cairn_forecast.runs where kind='live' and horizon=63`);
  const overlapping=await loadReport(dueQuery);
  assert.deepEqual(overlapping.portfolioTrials.filter(t=>t.horizon===63).map(t=>t.pending),["2026-12-12","2026-12-12"]);
  assert.deepEqual(scored.score.portfolioTrials.map(t=>t.version),["cairn_adjusted_blocks_v1","cairn_joint_policy_blocks_v1"]);
  for(const trial of scored.score.portfolioTrials) {
    assert.equal(trial.baselineCrps,scored.score.models.find(m=>m.model==="bootstrap").metrics.logCRPS);
    assert.ok(Number.isFinite(trial.crps)&&Number.isFinite(trial.brier));
  }
});

test("FRED timeouts do not exhaust Korean requests and a delayed recovery collects only the remaining series", async (t) => {
  const { db, query, at } = await isolated(t);
  await references(db);
  const { readStateHistory, STATE_POLICY } = await import("../src/lib/forecast/state-input.ts");
  await db.exec(
    "alter table cairn_forecast.runs alter column created_at set default '2026-12-13 07:00Z';alter table cairn_forecast.observations alter column received_at set default '2026-12-13 06:59Z'",
  );
  const reads = [[], []];
  let active = 0,
    high = 0;
  const read = async ({ key, recovery, fromDate, toDate }) => {
    const spec = MACRO_CATALOG.find((s) => s.key === key);
    reads[+recovery].push(key);
    if (spec.source.includes("FRED")) {
      high = Math.max(high, ++active);
      await new Promise((resolve) => setImmediate(resolve));
      active--;
      if (!recovery) return { observations: [], issues: ["provider_timeout"], providerCallCount: 1 };
    }
    const i = STATE_POLICY.factors.indexOf(key);
    const observations = [];
    if (i >= 0)
      for (let d = fromDate; d <= toDate; d = shiftRiskDate(d, 1)) {
        if (i < 3 || d.endsWith("-01")) observations.push(sample(d, [4, 3, 1300, 100, 110][i]));
      }
    else observations.push(sample(fromDate, 1));
    return { observations, issues: [], providerCallCount: 1 };
  };
  const issueModes = [];
  const stateStudy = async (q, lease, deadline, only) => {
    issueModes.push(only);
    const stamp = "2026-12-13T07:00:00Z";
    const history = await readStateHistory(q, stamp, "2015-01-01", lease.day);
    return runStudy(q, lease, deadline, history, stamp, only);
  };
  const invoke = (q, recovery) => runForecastJob(q, undefined, { recovery, read, stateStudy });
  assert.equal((await invoke(query, false)).status, "partial");
  const inspect = async () => (await query("select summary from cairn_forecast.jobs"))[0].summary;
  const before = await inspect();
  assert.equal(before.study.issued, 3);
  assert.equal(before.macro.issued, 0);
  assert.ok(reads[0].includes("kr_base_rate") && reads[0].includes("kr_bok_decision"));
  assert.ok(high <= 2 && high > 0);
  assert.ok(before.series.retryKeys.length > 4);
  assert.ok(Object.keys(before.series.transient).length <= 5);
  assert.ok(!before.series.retryKeys.includes("kr_cpi"));
  assert.equal((await invoke(query, true)).status, "already_claimed");
  await db.exec("update cairn_forecast.jobs set finished_at='2026-12-13 06:45Z'");
  const saved = async () =>
    query(
      "select md5(snapshot::text) id,md5(score::text) score from cairn_forecast.runs where version='forecast_v1' order by kind,cutoff,horizon,alternate",
    );
  const snapshot = await saved();
  assert.equal((await invoke(query, false)).status, "already_claimed");
  const outcomes = await Promise.all([invoke(query, true), invoke(query, true)]);
  assert.deepEqual(outcomes.map((x) => x.status).sort(), ["already_claimed", "partial"]);
  const after = await inspect();
  assert.deepEqual(issueModes, [false, true]);
  assert.deepEqual(reads[1].sort(), [...before.series.retryKeys].sort());
  assert.equal(after.macro.issued, 3);
  assert.equal(after.macro.retrospective, 0);
  assert.deepEqual(after.study, before.study);
  assert.deepEqual(after.initial.series, before.series);
  assert.equal(after.series.backfills, before.series.backfills);
  assert.equal(after.series.calls, before.series.calls + after.recovery.series.calls);
  assert.equal(after.series.added, before.series.added + after.recovery.series.added);
  assert.equal(after.series.retryKeys.length, 0);
  assert.equal(after.recovery.series.transport, "fred_ipv4");
  assert.deepEqual(await saved(), snapshot);
  assert.equal((await query("select count(*)::int n from cairn_forecast.runs where kind='live'"))[0].n, 6);
  await db.exec("update cairn_forecast.jobs set finished_at='2026-12-13 06:30Z'");
  assert.equal((await invoke(query, true)).status, "already_claimed");
  const resumed = await claimDay(at("2026-12-14"), true);
  assert.equal(resumed.day, "2026-12-14");
  assert.equal(resumed.previous, undefined);
});

test("current receipt filtering, non-retryable publication issues and a hard limit of one recovery", async (t) => {
  const { query, db } = await isolated(t);
  const { missingCurrentSeries } = await import("../src/lib/forecast/series.ts");
  const lease = await claimDay(query);
  const fake = async ({ key, fromDate }) => ({
    observations: [sample(fromDate, 10)],
    issues: key === "us_cpi" ? ["source_unpublished:2025-10-01"] : [],
    providerCallCount: 1,
  });
  const summary = await refreshSeries(query, lease, Date.now() + 30000, undefined, fake);
  assert.deepEqual(summary.retryKeys, []);
  await query("update cairn_forecast.jobs set status='partial',finished_at='2026-12-13T05:00Z',summary=$1", [
    JSON.stringify({ series: summary, macro: { issues: ["macro_window_2022-01-01:21"] } }),
  ]);
  assert.equal(await claimDay(query, true), null);
  await db.exec(
    "update cairn_forecast.series_state set last_success=null,issues=array['provider_timeout'] where series='usdkrw'",
  );
  assert.deepEqual(await missingCurrentSeries(query, day), ["usdkrw"]);
  await query("update cairn_forecast.jobs set summary=$1", [
    JSON.stringify({ series: { ...summary, retryKeys: ["usdkrw"] }, recovery: { series: summary } }),
  ]);
  assert.equal(await claimDay(query, true), null);
});

test("one failed study does not disable macro refresh or allow duplicate jobs", async (t) => {
  const { query } = await isolated(t);
  const fake = async () => ({ observations: [], issues: ["provider_timeout"], providerCallCount: 1 });
  const fail = async () => {
    throw Error("private diagnostic");
  };
  assert.equal((await runForecastJob(query, undefined, { read: fake, study: fail })).status, "partial");
  assert.equal(
    (await runForecastJob(query, undefined, { read: fake, study: fail })).status,
    "already_claimed",
  );
  assert.doesNotMatch(
    JSON.stringify(await query("select summary from cairn_forecast.jobs")),
    /private diagnostic/,
  );
});

test("forecast cron denies unknown callers, runtime overrides and disabled mode before writes", async () => {
  let calls = 0;
  const modes = [];
  const [route, retry] = await importWithPorts(
    ["src/app/api/cron/forecast/route.ts", "src/app/api/cron/forecast/retry/route.ts"],
    {
      "@/lib/forecast/macro": {
        collectMacroSeries: async (options) => {
          assert.equal(options.key, "us_fed_target_midpoint");
          assert.ok(options.recovery);
          return { issues: [], observations: [sample("2026-12-09", 4)] };
        },
      },
      "next/server": { NextResponse: Response },
      "@/db/client": { sqlClient: { query: () => assert.fail() } },
      "@/lib/forecast/job": {
        runForecastJob: async (_db, _key, options) => {
          modes.push(options.recovery);
          calls++;
          return { status: "completed" };
        },
      },
    },
  );
  const before = process.env.FORECAST_RESEARCH_ENABLED,
    secret = process.env.CRON_SECRET;
  const request = (q = "", key = "synthetic") =>
    route.GET(
      new Request("https://example.test/api/cron/forecast" + q, {
        headers: { authorization: "Bearer " + key },
      }),
    );
  try {
    process.env.CRON_SECRET = "synthetic";
    delete process.env.FORECAST_RESEARCH_ENABLED;
    assert.equal((await request("", "wrong")).status, 401);
    assert.equal((await request()).status, 409);
    process.env.FORECAST_RESEARCH_ENABLED = "true";
    assert.equal((await request("?day=2025-01-01")).status, 400);
    assert.equal(calls, 0);
    assert.equal((await request()).headers.get("cache-control"), "no-store");
    assert.equal(calls, 1);
    const r = (method, query = "", secret = "synthetic") =>
      retry[method === "POST" ? "POST" : "GET"](
        new Request("https://example.test/api/cron/forecast/retry" + query, {
          method,
          headers: { authorization: "Bearer " + secret },
        }),
      );
    assert.equal((await r("GET", "", "bad")).status, 401);
    assert.equal((await r("POST", "", "bad")).status, 401);
    assert.equal((await r("POST", "?key=xxx")).status, 400);
    assert.equal((await r("HEAD")).status, 405);
    assert.equal((await (await r("POST")).json()).rows, 1);
    assert.equal(calls, 1);
    assert.equal((await r("GET")).status, 200);
    assert.deepEqual(modes, [false, true]);
  } finally {
    if (before === undefined) delete process.env.FORECAST_RESEARCH_ENABLED;
    else process.env.FORECAST_RESEARCH_ENABLED = before;
    if (secret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = secret;
  }
});
