import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { importWithPorts } from "./helpers/import-with-ports.mjs";

import { buildCoreMarketFactorRows } from "../src/lib/market-data/core-market-factor-metrics.ts";
import {
  CORE_MARKET_FACTOR_DEFINITIONS,
  CORE_MARKET_FACTOR_REFRESH_POLICY,
} from "../src/lib/market-data/core-market-factor-policy.ts";
import {
  buildFredSeriesCsvUrl,
  coreSourceUrls,
  fetchCoreMarketFactorSources,
  readFactorBody,
  parseFredSeriesCsv,
} from "../src/lib/market-data/core-market-factor-source.ts";

describe("core market factor refresh", () => {
  it("isolates timeouts, HTTP errors, malformed FX and out-of-range dates", async () => {
    const opts = { fromDate: "2026-01-01", toDate: "2026-02-01" };
    for (const rate of [true, [1300], "0x10", 0]) {
      const result = await fetchCoreMarketFactorSources({ ...opts, fetchImpl: async url => {
        if (url.includes("DGS10")) throw new DOMException("sensitive", "TimeoutError");
        if (url.includes("T10Y2Y")) return new Response("observation_date,T10Y2Y\n2026-01-09,-0.13");
        return Response.json([{ base: "USD", quote: "KRW", date: "2026-01-09", rate }]);
      }});
      assert.equal(result.failures.get("us_10y_yield"), "timeout");
      assert.equal(result.failures.get("usdkrw"), "invalid_payload");
      assert.equal(result.series.get("us_10y2y_curve")[0].value, -0.13);
    }
    const bad = await fetchCoreMarketFactorSources({ ...opts, fetchImpl: async url =>
      url.includes("DGS10") ? new Response("observation_date,DGS10\n2026-02-02,2.5")
        : new Response("private", { status: 503 }) });
    assert.equal(bad.failures.get("us_10y_yield"), "out_of_range");
    assert.equal(bad.failures.get("usdkrw"), "http_503");
    assert.throws(() => parseFredSeriesCsv("observation_date,DGS10\n2026-01-03,   ", "DGS10"));
    await assert.rejects(readFactorBody(new Response("a".repeat(150001))), /too_large/);
  });

  it("stores healthy sources independently and only accepts exact missing recovery pages", async () => {
    const day = "2026-05-05";
    const latest = new Map(CORE_MARKET_FACTOR_DEFINITIONS.map(d => [d.factorKey, "2026-05-04"]));
    const fake = {
      select: () => fake, from: () => fake, where: () => fake, groupBy: () => fake,
      orderBy: () => [...latest].map(([factorKey, latestDate]) => ({ factorKey, latestDate })),
      insert: () => ({ values: rows => ({ onConflictDoNothing: () => ({ returning: () => {
        latest.set(rows[0].factorKey, rows.at(-1).factorDate);
        return rows;
      } }) }) }),
    };
    const [job, recovery] = await importWithPorts(["src/lib/market-data/core-market-factor-refresh-job.ts",
      "src/lib/market-data/core-factor-recovery.ts"], {
      "@/db/client": { db: fake, sqlClient: { query: async () => [{ factors: { status: "partial", series: [
        {factorKey:"us_10y_yield",reason:"timeout"}] } }] } },
    });
    const dates = Array.from({length: 101}, (_, i) => shiftDate(day, i - 100));
    const csv = key => "observation_date," + key + "\n" + dates.map(d => d + ",3.4").join("\n");
    const result = await job.runCoreMarketFactorRefreshJob({ now: new Date(day), dryRun: false,
      fetchImpl: async url => url.includes("DGS10") ? new Response("", {status: 503}) :
        url.includes("T10Y2Y") ? new Response(csv("T10Y2Y")) :
          Response.json(dates.map(date => ({ date, base: "USD", quote: "KRW", rate: 1350 }))) });
    assert.equal(result.ok,false);
    assert.equal(result.insertedCount,2);
    const act = opts => recovery.recoverCoreFactors(day, { day, ...opts });
    const plan = await act({ mode:"core_plan" });
    assert.deepEqual(plan.keys, ["us_10y_yield"]);
    const url=coreSourceUrls(plan.from, day)[1].url;
    const deliver = pages => act({mode:"core_deliver",pages});
    await assert.rejects(deliver([[url+"x",csv("DGS10")]]));
    assert.equal((await deliver([[url,csv("T10Y2Y")]])).status,"partial");
    assert.equal((await deliver([[url,csv("DGS10")]])).series[0].insertedCount,1);
    await assert.rejects(deliver([[url,csv("DGS10")]]));
    assert.deepEqual((await act({mode:"core_plan"})).keys,[]);
  });

  it("parses the official FRED graph CSV and skips missing observations", () => {
    const rows = parseFredSeriesCsv(
      [
        "observation_date,DGS10",
        "2026-08-27,4.67",
        "2026-08-28,.",
        "2026-08-31,4.75",
      ].join("\n"),
      "DGS10",
    );

    assert.deepEqual(rows, [
      { date: "2026-08-27", value: 4.67 },
      { date: "2026-08-31", value: 4.75 },
    ]);
    const url = new URL(
      buildFredSeriesCsvUrl("DGS10", "2026-08-01", "2026-08-31"),
    );
    assert.equal(url.hostname, "fred.stlouisfed.org");
    assert.equal(url.searchParams.get("id"), "DGS10");
    assert.equal(url.searchParams.get("cosd"), "2026-08-01");
    assert.equal(url.searchParams.get("coed"), "2026-08-31");
  });

  it("derives bounded metrics from real observations without filling dates", () => {
    const observations = Array.from({ length: 220 }, (_, index) => ({
      date: shiftDate("2025-01-01", index),
      value: 1_300 + index * 0.4 + Math.sin(index / 7),
    }));
    const rows = buildCoreMarketFactorRows({
      definition: CORE_MARKET_FACTOR_DEFINITIONS[0],
      observations,
      observedAt: new Date("2026-09-01T22:00:00.000Z"),
      writeFromDate: observations[180].date,
    });

    assert.equal(rows.length, 40);
    assert.equal(rows[0].factorDate, observations[180].date);
    assert.equal(rows[0].sourceSeriesId, "FRANKFURTER_USD_KRW");
    assert.ok(Number(rows[0].volatility20dPct) >= 0);
    assert.ok(Number(rows[0].volatility60dPct) >= 0);
    assert.ok(Number(rows[0].percentile1y) >= 0);
    assert.ok(Number(rows[0].percentile1y) <= 100);
    assert.equal(rows[0].releaseDate, rows[0].factorDate);
    assert.equal(
      rows[0].derivedMetricsJson.calculationVersion,
      CORE_MARKET_FACTOR_REFRESH_POLICY.version,
    );
  });

  it("keeps the writer idempotent and the cron integration non-blocking", () => {
    const job = read("src/lib/market-data/core-market-factor-refresh-job.ts");
    const runner = read("src/lib/cron-market-cycle-runner.ts");
    const schema = read("src/db/schema.ts");

    assert.match(job, /^import "server-only";/);
    assert.match(job, /onConflictDoNothing/);
    assert.match(job, /factorKey[\s\S]*factorDate/);
    assert.doesNotMatch(job, /canonicalOwnerUserId|ownerUserId|tenantContext/);
    assert.match(runner, /try \{[\s\S]*runCoreMarketFactorRefreshJob/);
    assert.match(runner, /catch \{[\s\S]*status: "failed"/);
    assert.match(
      schema,
      /global_market_factors_factor_key_date_unique/,
    );
  });
});

function shiftDate(value, days) {
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function read(relativePath) {
  return readFileSync(new URL(`../${relativePath}`, import.meta.url), "utf8");
}
