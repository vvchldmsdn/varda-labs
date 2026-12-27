import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { importWithPorts } from "./helpers/import-with-ports.mjs";

describe("Daily market cycle cutoff recovery", () => {
  it("records a factor outage without blocking the daily valuation", async () => {
    const f = await fixture({ factorError: true });
    const result = await f.run();
    assert.equal(result.factorSync.status, "failed");
    assert.equal(result.ok, true);
    assert.ok(f.events.includes("snapshot"));
    assert.equal(f.finished[0].status, "completed");
    assert.equal(f.finished[0].metadata.factorSync.status, "failed");
  });
  it("collects the shared closing reference before native work even with no snapshot targets", async () => {
    const f = await fixture({ noLegacyTargets: true });
    const result = await f.run();
    assert.equal(result.ok, true);
    assert.deepEqual(result.valuationFx, { serviceDate: "2026-09-10", referenceDate: "2026-09-09", missingDates: [] });
    assert.deepEqual(f.finished[0].metadata.valuationFx, result.valuationFx);
  });
  it("persists missing reference dates and marks a close retryable", async () => {
    const f = await fixture({ noLegacyTargets: true, missingValuationDates: ["2026-09-10"] });
    const result = await f.run();
    assert.equal(result.ok, false);
    assert.ok(result.blockers.includes("closing_valuation_fx_missing"));
    assert.equal(f.finished[0].status, "failed");
    assert.deepEqual(f.finished[0].metadata.valuationFx.missingDates, ["2026-09-10"]);
  });
  it("a request arriving after 07:00 is daily recovery, never reported as pre-cutoff preparation", async () => {
    const f = await fixture();
    const result = await f.run({ now: new Date("2026-09-09T22:01:00Z"), cronScheduleUtc: "55 21 * * *" });
    assert.equal(result.phase, undefined);assert.equal(result.snapshotDate,"2026-09-10");
    assert.notEqual(result.status,"prepared");assert.equal(f.claims[0].phase,undefined);
    assert.ok(f.events.indexOf("live")<f.events.indexOf("snapshot"));
  });
  it("preparation price success cannot hide missing FX and never completes daily work", async () => {
    const f=await fixture({fxError:true});const result=await f.run({now:new Date("2026-09-09T21:55:00Z")});
    assert.equal(result.status,"blocked");assert.equal(result.liveSync.status,"completed");
    assert.ok(result.blockers.includes("cutoff_fx_collection_incomplete"));
    assert.ok(!f.events.some(e=>e.includes("snapshot")));
  });
  it("partial symbol collection retains partial counts without claiming full preparation", async () => {
    const f=await fixture({liveResult:{requestedCount:2,successCount:1,failedCount:1}});
    const result=await f.run({now:new Date("2026-09-09T21:55:00Z")});
    assert.equal(result.status,"blocked");assert.equal(result.liveSync.successCount,1);assert.equal(result.liveSync.failedCount,1);
    assert.ok(!f.events.some(e=>e.includes("snapshot")));
  });
  it("prepares the upcoming cutoff even when the previous daily cycle is complete", async () => {
    const f = await fixture({ alreadyCompleted: true });
    const result = await f.run({ now: new Date("2026-09-09T21:55:00Z") });
    assert.equal(result.phase, "pre_cutoff");
    assert.equal(result.status, "prepared");
    assert.equal(result.snapshotDate, "2026-09-10");
    assert.deepEqual(f.events, ["claim", "collection-lease", "fx", "live", "finish:completed"]);
    assert.equal(f.claims[0].phase, "pre_cutoff");
    assert.equal(result.snapshot.targetCount, 0);
    assert.equal(result.nativeSnapshot, undefined);
    assert.equal(f.finished[0].metadata.phase, "pre_cutoff");
    assert.equal(f.finished[0].requestedCount, 2);
    assert.equal(f.finished[0].successCount, 2);
  });
  it("reports partial preparation without attempting snapshot writes", async () => {
    const f = await fixture({ liveError: true });
    const result = await f.run({ now: new Date("2026-09-09T21:55:00Z") });
    assert.equal(result.status, "blocked");
    assert.equal(result.fx.status, "written");
    assert.equal(result.liveSync.status, "failed");
    assert.ok(result.blockers.includes("cutoff_price_collection_incomplete"));
    assert.ok(!f.events.some(event => event.includes("snapshot")));
  });
  it("does not collect for an expired preparation window after waiting for the lease", async () => {
    const f = await fixture({ leaseDelayMs: 70_000 });
    const result = await f.run({ now: new Date("2026-09-09T21:59:00Z") });
    assert.equal(result.status, "blocked");
    assert.ok(result.blockers.includes("cutoff_preparation_window_elapsed"));
    assert.ok(!f.events.includes("fx"));
    assert.ok(!f.events.includes("live"));
    assert.ok(!f.events.includes("preflight"));
  });
  it("completes native-only work instead of reporting no action",async()=>{
    const f=await fixture({noLegacyTargets:true,nativeResult:{status:"completed",targetCount:1,created:1,failedCount:0,blockedCount:0}});
    const result=await f.run();assert.equal(result.ok,true);assert.equal(result.status,"completed");
    assert.equal(f.finished[0].requestedCount,1);assert.equal(f.finished[0].successCount,1);
  });
  it("uses the actual route HTTP policy for native failure and missing evidence",async()=>{
    const prior=process.env.MARKET_CYCLE_CRON_WRITE_ENABLED;process.env.MARKET_CYCLE_CRON_WRITE_ENABLED="true";
    try {
      for(const [failedCount,blockedCount,expected] of [[1,0,500],[0,1,409]]) {
        const f=await fixture({nativeResult:{status:"partial",targetCount:1,created:0,failedCount,blockedCount}});
        const result=await f.run();
        const [route]=await importWithPorts(["src/app/api/cron/market-cycle/run/route.ts"],{
          "@/lib/admin-auth":{isAuthorizedAdminJob:()=>true},
          "@/lib/cron-market-cycle-runner":{runCronMarketCycle:async()=>result},
          "next/server":{NextResponse:{json:(body,options)=>Response.json(body,options)}},
        });
        const response=await route.GET(new Request("http://127.0.0.1/api/cron/market-cycle/run"));
        assert.equal(response.status,expected);assert.equal((await response.json()).ok,false);
      }
    } finally {if(prior===undefined)delete process.env.MARKET_CYCLE_CRON_WRITE_ENABLED;else process.env.MARKET_CYCLE_CRON_WRITE_ENABLED=prior;}
  });
  it("keeps legacy failure above native missing-evidence status",async()=>{
    const f=await fixture({snapshotWriteFails:true,nativeResult:{status:"partial",targetCount:1,created:0,failedCount:0,blockedCount:1}});
    const result=await f.run();assert.equal(result.ok,false);assert.equal(result.status,"failed");
    assert.equal(f.finished[0].status,"failed");assert.equal(f.finished[0].failedCount,1);assert.equal(f.finished[0].skippedCount,1);
  });
  it("reports a retry failure even when the initial plan needed no action",async()=>{
    const f=await fixture({snapshotWriteFails:true,snapshotsExist:true});
    const result=await f.run();assert.equal(result.ok,false);assert.equal(result.status,"failed");
    assert.equal(f.finished[0].status,"failed");assert.equal(f.finished[0].failedCount,1);
  });
  it("includes a native failure in response and persisted final outcome",async()=>{
    const f=await fixture({nativeResult:{status:"partial",targetCount:1,created:0,failedCount:1,blockedCount:0}});
    const result=await f.run();assert.equal(result.ok,false);assert.equal(result.status,"failed");
    assert.equal(f.finished.length,1);assert.equal(f.finished[0].status,"failed");assert.equal(f.finished[0].failedCount,1);assert.equal(f.finished[0].metadata.nativeSnapshot.failedCount,1);assert.ok(f.events.indexOf("native-snapshot") < f.events.indexOf("fx"));
  });
  it("keeps native missing evidence blocked instead of hiding it as no targets",async()=>{
    const f=await fixture({nativeResult:{status:"partial",targetCount:1,created:0,failedCount:0,blockedCount:1}});
    const result=await f.run();assert.equal(result.ok,false);assert.equal(result.status,"blocked");assert.equal(f.finished[0].metadata.nativeSnapshot.targetCount,1);assert.ok(f.events.indexOf("native-snapshot") < f.events.indexOf("fx"));
  });
  it("uses the collection lease and completes close sync without a legacy cooldown veto", async () => {
    const f = await fixture({ missingClose: true });
    const result = await f.run();
    assert.equal(result.status, "completed");
    assert.deepEqual(f.events, ["claim", "factors", "native-snapshot", "collection-lease", "fx", "live", "preflight", "close", "preflight", "snapshot", "finish:completed"]);
    assert.equal(result.closeSync.successCount, 1);
    assert.equal(result.snapshot.writtenCount, 1);
  });

  it("preserves an admitted snapshot when an unrelated live target is missing", async () => {
    const f = await fixture({ liveResult: { successCount: 0, failedCount: 1, insertedCount: 0 } });
    const result = await f.run();
    assert.equal(result.status, "completed");
    assert.equal(result.snapshot.writtenCount, 1);
    assert.equal(result.liveSync.status, "partial");
    assert.ok(f.events.indexOf("live") < f.events.indexOf("snapshot"));
    assert.equal(f.finished.at(-1).metadata.liveSync.failedCount, 1);
  });

  it("records a live provider exception without losing a completed cutoff snapshot", async () => {
    const f = await fixture({ liveError: true });
    const result = await f.run();
    assert.equal(result.status, "completed");
    assert.equal(result.snapshot.writtenCount, 1);
    assert.equal(result.liveSync.status, "failed");
    assert.equal(f.finished.at(-1).status, "completed");
  });

  it("collects execution FX before current-cycle planning and valuation", async () => {
    const f = await fixture();
    const result = await f.run();
    assert.equal(result.status, "completed");
    assert.equal(f.snapshotFx(), 1382);
    assert.equal(f.currentFx(), 1382);
    assert.equal(result.fx.status, "written");
  });

  it("keeps the snapshot completed and refreshes live quotes after an FX exception", async () => {
    const f = await fixture({ fxError: true });
    const result = await f.run();
    assert.equal(result.status, "completed");
    assert.equal(result.snapshot.writtenCount, 1);
    assert.equal(result.fx.status, "failed");
    assert.equal(result.liveSync.status, "completed");
    assert.equal(f.finished.at(-1).metadata.fx.status, "failed");
  });

  it("does not turn a blocked auxiliary FX refresh into a failed snapshot", async () => {
    const f = await fixture({ fxStatus: "blocked", liveError: true });
    const result = await f.run();
    assert.equal(result.status, "completed");
    assert.equal(result.fx.status, "failed");
    assert.equal(result.liveSync.status, "failed");
    assert.equal(result.snapshot.writtenCount, 1);
  });

  it("can save already admitted evidence while KIS is unavailable", async () => {
    const f = await fixture({ configured: false });
    const result = await f.run();
    assert.equal(result.status, "completed");
    assert.equal(result.liveSync.status, "not_attempted");
    assert.equal(result.snapshot.writtenCount, 1);
    assert.ok(!f.events.includes("live"));
  });

  it("does not create a snapshot when required official close evidence stays missing", async () => {
    const f = await fixture({ missingClose: true, closeSucceeds: false });
    const result = await f.run();
    assert.equal(result.status, "blocked");
    assert.ok(result.blockers.includes("close_sync_incomplete"));
    assert.ok(!f.events.includes("snapshot"));
    assert.ok(f.events.indexOf("live") < f.events.indexOf("preflight"));
  });

  it("waits for a deferred close budget and writes the cutoff exactly once", async () => {
    const f = await fixture({ missingClose: true, closeErrors: [deferred("provider_budget_limited", 25)] });
    const result = await f.run();
    assert.equal(result.status, "completed");
    assert.deepEqual(f.events, ["claim", "factors", "native-snapshot", "collection-lease", "fx", "live", "preflight", "close", "wait:25", "close", "preflight", "snapshot", "finish:completed"]);
    assert.equal(result.closeSync.deferred, null);
    assert.equal(result.snapshot.writtenCount, 1);
    assert.equal(f.events.filter((event) => event === "snapshot").length, 1);
  });

  it("honors the token cooldown following a request-budget deferral", async () => {
    const f = await fixture({ missingClose: true, closeErrors: [
      deferred("provider_budget_limited", 20), deferred("provider_token_cooldown", 60),
    ] });
    const result = await f.run();
    assert.equal(result.status, "completed");
    assert.deepEqual(f.events.filter((event) => event.startsWith("wait:")), ["wait:20", "wait:60"]);
    assert.equal(f.snapshotFx(), 1382);
    assert.ok(f.events.indexOf("fx") < f.events.indexOf("preflight"));
  });

  it("does not replay a completed close group when a later group is deferred", async () => {
    const f = await fixture({ missingClose: true, multipleCloseGroups: true,
      closeErrors: [null, deferred("provider_budget_limited", 10)] });
    const result = await f.run();
    assert.equal(result.status, "completed");
    assert.deepEqual(f.closeMarkets, ["korea", "us", "us"]);
    assert.equal(result.closeSync.groupCount, 2);
    assert.equal(result.closeSync.successCount, 2);
    assert.equal(f.events.filter((event) => event === "snapshot").length, 1);
  });

  it("retains completed close evidence when a later group exceeds the retry window", async () => {
    const f = await fixture({ missingClose: true, multipleCloseGroups: true,
      closeErrors: [null, deferred("provider_token_cooldown", 3600)] });
    const result = await f.run();
    assert.equal(result.status, "blocked");
    assert.deepEqual(result.blockers, ["close_sync_retry_window_exhausted", "provider_token_cooldown", "legacy_snapshot_incomplete"]);
    assert.deepEqual(result.closeSync.deferred, { code: "provider_token_cooldown", retryAfterSeconds: 3600 });
    assert.equal(result.closeSync.successCount, 1);
    assert.equal(result.snapshot.targetCount, 1);
    assert.ok(!f.events.includes("snapshot"));
    assert.ok(f.events.indexOf("fx") < f.events.indexOf("preflight"));
    assert.ok(f.events.indexOf("live") < f.events.indexOf("preflight"));
    assert.ok(!f.events.some((event) => event.startsWith("wait:")));
    assert.equal(f.finished.at(-1).metadata.closeSync.deferred.retryAfterSeconds, 3600);
  });

  it("counts lease and planning time against the close retry deadline", async () => {
    const f = await fixture({ missingClose: true, leaseDelayMs: 60_000, planningDelayMs: 100_000,
      closeErrors: [deferred("provider_budget_limited", 25)] });
    const result = await f.run();
    assert.equal(result.status, "blocked");
    assert.deepEqual(f.closeMarkets, ["korea"]);
    assert.ok(!f.events.some((event) => event.startsWith("wait:")));
  });

  it("does not issue another close request if a delayed timer crosses the deadline", async () => {
    const f = await fixture({ missingClose: true, sleepOvershootMs: 180_000,
      closeErrors: [deferred("provider_budget_limited", 1)] });
    const result = await f.run();
    assert.equal(result.status, "blocked");
    assert.deepEqual(f.closeMarkets, ["korea"]);
    assert.ok(!f.events.includes("snapshot"));
  });

  it("bounds repeated short deferrals instead of retrying indefinitely", async () => {
    const f = await fixture({ missingClose: true,
      closeErrors: Array.from({ length: 6 }, () => deferred("provider_budget_limited", 1)) });
    const result = await f.run();
    assert.equal(result.status, "blocked");
    assert.equal(f.closeMarkets.length, 5);
    assert.equal(f.events.filter((event) => event.startsWith("wait:")).length, 4);
    assert.ok(!f.events.includes("snapshot"));
  });

  it("does not retry an ordinary close failure", async () => {
    const f = await fixture({ missingClose: true, closeErrors: [new Error("fixture close failure")] });
    const result = await f.run();
    assert.equal(result.status, "failed");
    assert.deepEqual(result.blockers, ["unexpected_market_cycle_error", "legacy_snapshot_incomplete"]);
    assert.deepEqual(f.closeMarkets, ["korea"]);
    assert.ok(!f.events.some((event) => event.startsWith("wait:")));
    assert.ok(!f.events.includes("snapshot"));
  });

  it("retains a genuine snapshot write failure and skips auxiliary live work", async () => {
    const f = await fixture({ snapshotWriteFails: true });
    const result = await f.run();
    assert.equal(result.status, "failed");
    assert.deepEqual(result.blockers, ["snapshot_write_incomplete", "legacy_snapshot_failed"]);
    assert.equal(result.snapshot.writtenCount, 0);
    assert.ok(f.events.indexOf("live") < f.events.indexOf("preflight"));
    assert.ok(f.events.indexOf("fx") < f.events.indexOf("preflight"));
  });

  it("does not repeat a completed service date", async () => {
    const f = await fixture({ alreadyCompleted: true });
    const result = await f.run();
    assert.equal(result.status, "already_attempted");
    assert.equal(result.ok, true);
    assert.deepEqual(f.events, ["claim"]);
    assert.equal(f.finished.length, 0);
  });

  it("writes an eligible owner's cutoff even when a new tenant cannot reconstruct its holdings", async () => {
    const f = await fixture({ blockedTenant: true });
    const result = await f.run();
    assert.ok(f.events.includes("snapshot"));
    assert.equal(result.status, "failed");
    assert.deepEqual(result.snapshot, { targetCount: 2, writtenCount: 1, blockedCount: 0, failedCount: 1 });
    assert.ok(result.blockers.includes("snapshot_preflight_error:holdings_changed_after_cutoff"));
    assert.equal(f.finished.at(-1).metadata.snapshot.writtenCount, 1);
  });

  it("does not report success when existing owners need no write but another tenant is blocked", async () => {
    const f = await fixture({ blockedTenant: true, snapshotsExist: true });
    const result = await f.run();
    assert.equal(result.status, "failed");
    assert.equal(result.snapshot.failedCount, 1);
    assert.ok(!f.events.includes("snapshot"));
    assert.ok(result.blockers.includes("snapshot_preflight_error:holdings_changed_after_cutoff"));
  });
});

function deferred(code, retryAfterSeconds) {
  return Object.assign(new Error("fixture provider deferred"), { code, retryAfterSeconds });
}

async function fixture({ factorError = false, missingValuationDates = [], noLegacyTargets=false, nativeResult={ status: "completed", targetCount: 0, created: 0, failedCount:0, blockedCount:0 }, missingClose = false, closeSucceeds = true, liveResult = {}, liveError = false, fxError = false, fxStatus = "written", configured = true, snapshotWriteFails = false, alreadyCompleted = false, blockedTenant = false, snapshotsExist = false, closeErrors = [], multipleCloseGroups = false, leaseDelayMs = 0, planningDelayMs = 0, sleepOvershootMs = 0 } = {}) {
  const events = [], finished = [], claims = [];
  const closeMarkets = [], failures = [...closeErrors];
  let elapsedMs = 0, completedCloseGroups = 0;
  const closeGroups = [{ market: "korea", expectedCloseDate: "2026-09-09", tickers: ["069500"] },
    ...(multipleCloseGroups ? [{ market: "us", expectedCloseDate: "2026-09-09", tickers: ["AAPL"] }] : [])];
  let missing = missingClose;
  let currentFx = 1375, snapshotFx = null;
  const now = new Date("2026-09-09T22:58:55.000Z");
  const completeSync = { requestedCount: 1, successCount: 1, failedCount: 0, skippedCount: 0, insertedCount: 1, updatedCount: 0, conflictCount: 0, targetFilterSummary: { filteredPriceTargetCount: 1 } };
  const [runner] = await importWithPorts(["src/lib/cron-market-cycle-runner.ts"], {
    "@/db/queries/daily-valuation-fx": { async collectClosingValuationFx(serviceDate) {
      assert.deepEqual(events, ["claim", "factors"]);
      return { serviceDate, referenceDate: missingValuationDates.includes(serviceDate) ? null : "2026-09-09", missingDates: missingValuationDates };
    } },
    "@/lib/market-data/close-gap-collection": { scheduleRecentCloseCollection: () => {} },
    "@/lib/snapshots/native-daily-job": { async runNativeDailySnapshotJob() { events.push("native-snapshot"); assert.ok(!events.includes("fx"),"native cutoff must precede FX replacement"); assert.ok(!events.includes("live"),"native cutoff must precede live quote replacement"); return nativeResult; } },
    "node:perf_hooks": { performance: { now: () => elapsedMs } },
    "node:timers/promises": { async setTimeout(ms) { events.push(`wait:${ms / 1000}`); elapsedMs += ms + sleepOvershootMs; } },
    "@/lib/market-data/collection-worker": { scheduleMarketCollection() {} },
    "@/lib/market-data/kis-refresh-lease": {
      KisRefreshLeaseBusyError: class extends Error {},
      async withKisCollectionLeaseWait(task) { events.push("collection-lease"); elapsedMs += leaseDelayMs; return task(); },
    },
    "@/lib/cron-market-cycle-run-repository": {
      async claimCronMarketCycleRun(input) {
        assert.equal(input.snapshotDate, "2026-09-10");
        events.push("claim");
        claims.push(input);
        return alreadyCompleted && input.phase !== "pre_cutoff" ? { outcome: "already_attempted", runId: "run", status: "completed" } : { outcome: "claimed", runId: "run" };
      },
      async finishCronMarketCycleRun(input) { events.push(`finish:${input.status}`); finished.push(input); },
    },
    "@/lib/market-data/fx-refresh-job": { async runUsdKrwFxRefreshJob() {
      events.push("fx");
      if (fxError) throw new Error("fixture FX provider failure");
      if (fxStatus === "written") currentFx = 1382;
      return { status: fxStatus, candidate: { rateDate: "2026-09-09", source: "kis" } };
    } },
    "@/lib/market-data/core-market-factor-refresh-job": { async runCoreMarketFactorRefreshJob() {
      events.push("factors");
      elapsedMs += planningDelayMs;
      if (factorError) throw new Error("fixture factor outage");
      return { insertedCount: 0, candidateCount: 0, skippedCount: 0, latestCandidateDate: null };
    } },
    "@/lib/market-data/providers/kis": { getKisProviderPolicy: () => ({ configured }), createKisMarketDataProvider: () => ({ name: "kis" }) },
    "@/lib/market-data/price-sync": {
      async getKisPriceSyncCooldownStatus() { assert.fail("collection lease must not be vetoed by a completed job cooldown"); },
      async runMarketPriceSync({ mode, targetFilter }) {
        events.push(mode);
        if (mode === "close") {
          closeMarkets.push(targetFilter.market);
          const error = failures.shift();
          if (error) throw error;
          completedCloseGroups += 1;
          if (closeSucceeds && completedCloseGroups === closeGroups.length) missing = false;
          return completeSync;
        }
        if (liveError) throw new Error("fixture provider failure");
        return { ...completeSync, ...liveResult };
      },
    },
    "@/lib/snapshots/daily-job": { async runDailySnapshotJob({ dryRun }) {
      events.push(dryRun ? "preflight" : missing || snapshotsExist ? "snapshot-check" : "snapshot");
      if (!dryRun) snapshotFx = currentFx;
      if(noLegacyTargets) return {ok:true,writeReady:true,snapshotDate:"2026-09-10",targetCount:0,writtenCount:0,blockedCount:0,failedCount:0,targets:[]};
      const failed = !dryRun && snapshotWriteFails;
      const counts = { insert: snapshotsExist ? 0 : 1, update: 0, skip: 0, blocked: 0 };
      return {
        ok: !missing && !failed && !blockedTenant, writeReady: !missing && !blockedTenant, snapshotDate: "2026-09-10", targetCount: blockedTenant ? 2 : 1,
        writtenCount: dryRun || failed ? 0 : 1, blockedCount: missing ? 1 : 0, failedCount: (failed ? 1 : 0) + (blockedTenant ? 1 : 0),
        targets: [{ status: missing ? "blocked" : "ready", result: {
          writeReady: !missing,
          closeSyncPlan: { missingCount: missing ? closeGroups.length : 0, staleCount: 0, suggestedKisBatches: missing ? closeGroups : [] },
          plannedWrites: { dailyPortfolioSnapshots: counts, dailyPositionSnapshots: counts }, results: {},
        } }, ...(blockedTenant ? [{ status: "failed", error: { code: "holdings_changed_after_cutoff" } }] : [])],
      };
    } },
  });
  return { events, finished, claims, closeMarkets, snapshotFx: () => snapshotFx, currentFx: () => currentFx, run: options => runner.runCronMarketCycle({ now, ...options }) };
}
