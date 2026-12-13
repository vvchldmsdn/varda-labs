import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MACRO_CATALOG, collectMacroSeries } from "../src/lib/forecast/macro.ts";

function collect(key, body, overrides = {}) {
  return collectMacroSeries({
    key,
    fromDate: "2025-01-01",
    toDate: "2025-01-03",
    asOfDate: "2025-12-31",
    fetchImpl: async (url) => new Response(typeof body === "function" ? body(url) : body),
    ...overrides,
  });
}

function ecos(row, count = 1) {
  return JSON.stringify({ StatisticSearch: { list_total_count: count, row: [row] } });
}

const pair = "observation_date,DFEDTARL,DFEDTARU\n";
const bokRates = `<table><caption>한국은행 기준금리 추이</caption><tbody>
<tr><td class="fb">2020</td><td>03월 17일</td><td>0.75</td></tr>
<tr><td class="fb">2019</td><td>10월 16일</td><td>1.25</td></tr>
</tbody></table>`;

describe("forecast macro provider windows", () => {
  it("keeps the EFFR distinct from both targets and derives a same-day midpoint only", async () => {
    const targets = MACRO_CATALOG.filter((s) => s.key.startsWith("us_fed_target"));
    assert.deepEqual(targets.map((s) => s.sourceSeriesId), ["DFEDTARL", "DFEDTARU", "DFEDTARL,DFEDTARU"]);
    const mid = await collect("us_fed_target_midpoint", (url) => {
      if (new URL(url).searchParams.get("cosd") !== "2025-01-01,2025-01-01") throw new Error();
      return pair + "2025-01-01,0,0.25\n2025-01-02,.,0.25\n2025-01-03,0,0.25";
    });
    assert.deepEqual(mid.observations.map((m) => m.value), [0.125, 0.125]);
    assert.deepEqual(mid.observations[0].details, { lower: 0, upper: 0.25 });
    assert.ok(mid.issues.includes("target_pair_missing:2025-01-02"));
    assert.ok(mid.issues.includes("daily_gap:2025-01-02"));
    const effr = await collect("us_effr", "observation_date,EFFR\n2025-01-01,\n2025-01-02,0.2");
    assert.deepEqual(effr.observations.map((m) => m.value), [0.2]);
    assert.equal(effr.observations[0].releasedAt, null);
  });

  it("rejects inverted targets, duplicate, nonnumeric, nonphysical and invalid-dated data", async () => {
    const samples = [
      ["us_fed_target_midpoint", pair + "2025-01-01,4,3", "target_range_inverted"],
      ["us_2y_yield", "observation_date,DGS2\n2025-01-01,1\n2025-01-01,2", "duplicate_date"],
      ["us_10y_yield", "observation_date,DGS2\n2025-01-01,2", "provider_schema"],
      ["us_2y_yield", "observation_date,DGS2\n2025-02-29,2", "provider_schema"],
      ["us_effr", "observation_date,EFFR\n2025-01-01,NaN", "invalid_observation"],
      ["usdkrw", "observation_date,DEXKOUS\n2025-01-01,0", "invalid_observation"],
      ["us_unemployment", "observation_date,UNRATE\n2025-01-01,-1", "invalid_observation"],
      ["us_cpi", "observation_date,CPIAUCSL\n2025-01-02,1", "invalid_observation"],
    ];
    for (const [key, body, issue] of samples) {
      const result = await collect(key, body);
      assert.deepEqual(result.observations, []);
      assert.deepEqual(result.issues, [issue]);
    }
  });

  it("flags missing and stale months, preserving period dates without inventing releases", async () => {
    const result = await collect("us_cpi", "observation_date,CPIAUCSL\n2025-01-01,100\n2025-03-01,103",
      { toDate: "2025-07-01" });
    assert.deepEqual(result.issues, ["stale", "missing_month:2025-02-01"]);
    assert.deepEqual(result.observations.map((m) => [m.date, m.releasedAt]),
      [["2025-01-01", null], ["2025-03-01", null]]);
  });

  it("reports the BLS October 2025 gap separately from repairable omissions", async () => {
    const result = await collect("us_unemployment", "observation_date,UNRATE\n2025-09-01,4\n2025-11-01,4.2",
      { fromDate: "2025-09-01", toDate: "2025-12-01" });
    assert.deepEqual(result.issues, ["source_unpublished:2025-10-01"]);
    assert.deepEqual(result.observations.map((row) => row.date), ["2025-09-01", "2025-11-01"]);
  });

  it("bounds collection before I/O and sanitizes provider errors including ECOS URLs", async () => {
    for (const overrides of [{ toDate: "2040-01-01" }, { fromDate: "2025-02-29" }]) {
      const result = await collect("vix", "", overrides);
      assert.deepEqual([result.providerCallCount, ...result.issues], [0, "invalid_window"]);
    }
    const missing = await collect("kr_3y_yield", "");
    assert.deepEqual([missing.providerCallCount, ...missing.issues], [0, "missing_ecos_key"]);
    const failed = await collect("kr_3y_yield", (url) => { throw new Error(url); }, { ecosApiKey: "testOnly" });
    assert.deepEqual(failed, { observations: [], issues: ["provider_unavailable"], providerCallCount: 1 });
    const rateLimited = await collect("vix", null, { fetchImpl: async () => new Response("", { status: 429 }) });
    assert.deepEqual(rateLimited.issues, ["provider_http_429"]);
    const aborted = await collect("us_effr", "", { signal: AbortSignal.abort() });
    assert.deepEqual([aborted.providerCallCount, ...aborted.issues], [0, "provider_aborted"]);
    const cutoff = new AbortController();
    const expired = await collect("us_effr", "", {
      signal: cutoff.signal,
      fetchImpl: async () => {
        cutoff.abort(new DOMException("late", "TimeoutError"));
        throw cutoff.signal.reason;
      },
    });
    assert.deepEqual([expired.providerCallCount, ...expired.issues], [1, "provider_timeout"]);
    const deferred = await collect("us_effr", "", { reserveCall: () => false });
    assert.deepEqual([deferred.providerCallCount, ...deferred.issues], [0, "provider_deferred"]);
  });

  it("matches all ECOS dimensions and units, refuses partial pages, and keeps month keys", async () => {
    const row = { STAT_CODE: "901Y033", ITEM_CODE1: "AB00", ITEM_CODE2: "2", UNIT_NAME: "2020=100",
      TIME: "202501", DATA_VALUE: "113.1" };
    const options = { ecosApiKey: "testOnly" };
    const result = await collect("kr_industrial_production", (url) => {
      if (!url.endsWith("/901Y033/M/202501/202501/AB00/2")) throw new Error();
      return ecos(row);
    }, options);
    assert.deepEqual(result.observations.map((m) => [m.date, m.value]), [["2025-01-01", 113.1]]);
    for (const invalid of [{ ITEM_CODE2: "1" }, { UNIT_NAME: "2015=100" }, { DATA_VALUE: null }]) {
      const match = await collect("kr_industrial_production", ecos({ ...row, ...invalid }), options);
      assert.equal(match.observations.length, 0);
      assert.ok(match.issues.length);
    }
    const incomplete = await collect("kr_industrial_production", ecos(row, 2), options);
    assert.deepEqual(incomplete.issues, ["provider_truncated"]);
  });
});

describe("forecast monetary policy calendars", () => {
  it("captures shaded and cross-month Fed meetings, skips votes and leaves future rates unknown", async () => {
    const html = `<a id="1">2025 FOMC Meetings</a>
      <div class="fomc-meeting--shaded fomc-meeting__month"><strong>Jan/Feb</strong></div>
      <div class="fomc-meeting__date">31-1*</div>
      <a href="/newsevents/pressreleases/monetary20250201a.htm">HTML</a>
      <div class="fomc-meeting__month"><strong>March</strong></div>
      <div class="fomc-meeting__date">22 (notation vote)</div>
      <div class="fomc-meeting__month"><strong>April</strong></div>
      <div class="fomc-meeting__date">2-3</div>`;
    const result = await collect("us_fomc_decision", (url) => url.includes("fomccalendars") ? html
      : pair + "2025-01-31,4.25,4.50\n2025-02-01,4.25,4.50\n2025-02-02,4.25,4.50",
      { toDate: "2025-05-01", asOfDate: "2025-03-23" });
    assert.deepEqual(result.issues, []);
    assert.deepEqual(result.observations.map((m) => [m.date, m.value, m.details.outcome]),
      [["2025-02-01", 4.375, "hold"], ["2025-04-03", null, "scheduled"]]);
  });

  it("uses historical statement dates, excluding cancelled meetings and unrelated votes", async () => {
    const html = `<h5>March 2 (unscheduled) Meeting - 2020</h5>
      <a href="/newsevents/pressreleases/monetary20200303a.htm">Statement</a>
      <h5>March 17-18 (cancelled) Meeting - 2020</h5>
      <h5>March 23 (notation vote) - 2020</h5>
      <a href="/newsevents/pressreleases/monetary20200323a.htm">Statement</a>`;
    const result = await collect("us_fomc_decision", (url) => url.includes("fomccalendars") ? ""
      : url.includes("historical") ? html : pair + "2020-03-02,1.50,1.75\n2020-03-03,1,1.25\n2020-03-04,1,1.25",
      { fromDate: "2020-03-01", toDate: "2020-03-31" });
    assert.deepEqual(result.observations.map((m) => [m.date, m.value, m.details.changeBp]),
      [["2020-03-03", 1.125, -50]]);
  });

  it("distinguishes a next-day Korean cut from a hold and never counts a missing statement as a hold", async () => {
    const html = `<option value="2020" selected="selected">2020년</option>
      <table><caption>통화정책방향 회의</caption><tbody>
      <tr><th scope="row">03월 16일(월)</th><td><a href="/portal/cmmn/file/fileDown.do?x">PDF</a></td></tr>
      <tr><th scope="row">04월 09일(목)</th><td></td></tr>
      </tbody></table>`;
    const result = await collect("kr_bok_decision", (url) => url.includes("dataSeCd=01") ? bokRates : html,
      { fromDate: "2020-03-01", toDate: "2020-04-30" });
    assert.deepEqual(result.issues, ["unconfirmed_decision:2020-04-09"]);
    assert.deepEqual(result.observations.map((m) => [m.date, m.value, m.details.outcome]),
      [["2020-03-16", 0.75, "cut"], ["2020-04-09", null, "unconfirmed"]]);
    assert.equal(result.observations[0].details.changeBp, -50);
    assert.equal(result.observations[0].details.effectiveDate, "2020-03-17");
    const rate = await collect("kr_base_rate", bokRates, {
      fromDate: "2020-03-16", toDate: "2020-03-19", asOfDate: "2020-03-17",
    });
    assert.deepEqual(rate.observations.map((m) => [m.date, m.value, m.details.lastChangeDate]), [
      ["2020-03-16", 1.25, "2019-10-16"], ["2020-03-17", 0.75, "2020-03-17"],
    ]);
  });
});
