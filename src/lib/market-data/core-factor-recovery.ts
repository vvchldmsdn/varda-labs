import "server-only";
import { sqlClient } from "@/db/client";
import { coreFactorPlan, runCoreMarketFactorRefreshJob } from "./core-market-factor-refresh-job";
import { coreSourceUrls } from "./core-market-factor-source";

// Recompute the allowlist on delivery. No runner-provided URLs are fetched
// here and no runner-provided decoded values are used as database rows.
export async function recoverCoreFactors(day: string, body: Record<string, unknown>) {
  if (body.day !== day || !["core_plan", "core_deliver"].includes(String(body.mode))) throw Error("scope");
  const plan = await coreFactorPlan(day);
  const [cycle] = await sqlClient.query(`select metadata_json->'factorSync' as factors
    from market_data_sync_runs where job_type='market_cycle' and mode='daily'
      and source='varda_cron_market_cycle' and metadata_json->>'snapshotDate'=$1
    order by started_at desc limit 1`, [day]);
  const factors = cycle?.factors;
  const sources = coreSourceUrls(plan.fetchFromDate, day).filter(({ factorKey }) => {
    const latest = plan.latestByKey.get(factorKey);
    if (latest === day) return false;
    const row = factors?.series?.find((r: { factorKey: string }) => r.factorKey === factorKey);
    return !latest || Date.parse(day) - Date.parse(latest) >= 4 * 86400000 ||
      (row ? !!row.reason : !["written", "skipped"].includes(factors?.status));
  });
  if (body.mode === "core_plan") {
    return { status: "planned", from: plan.fetchFromDate, day, keys: sources.map(s => s.factorKey) };
  }
  if (!Array.isArray(body.pages) || body.pages.length > sources.length) throw Error("pages");
  const pages = new Map<string, string>();
  for (const pair of body.pages) {
    if (!Array.isArray(pair) || pair.length !== 2 || !sources.some(s => s.url === pair[0]) ||
        pages.has(pair[0]) || typeof pair[1] !== "string" || !pair[1] || pair[1].length > 150000) throw Error("page");
    pages.set(pair[0], pair[1]);
  }
  const keys = sources.filter(s => pages.has(s.url)).map(s => s.factorKey);
  if (!keys.length) throw Error("empty");
  const result = await runCoreMarketFactorRefreshJob({
    dryRun: false, keys, plan,
    fetchImpl: async url => new Response(pages.get(String(url)) ?? null),
  });
  return { status: result.ok && keys.length === sources.length ? "completed" : "partial", series: result.series };
}
