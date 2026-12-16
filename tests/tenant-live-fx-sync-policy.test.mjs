import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  planTenantLiveFxSync,
  TENANT_LIVE_FX_SYNC_POLICY,
} from "../src/lib/market-data/tenant-live-fx-sync-policy.ts";

describe("tenant live FX sync policy", () => {
  const now = new Date("2026-08-24T11:32:00.000Z");

  it("uses the dated ER daily reference for USD/KRW", () => {
    assert.equal(TENANT_LIVE_FX_SYNC_POLICY.version, "tenant_live_fx_sync_v3");
    assert.equal(TENANT_LIVE_FX_SYNC_POLICY.provider, "er-api-open");
  });

  it("does not call an FX provider when the selected scope has no USD exposure", () => {
    assert.deepEqual(
      planTenantLiveFxSync({
        currencies: ["KRW"],
        evidence: null,
        now,
        reason: "page_view",
      }),
      { hasUsdExposure: false, shouldRefresh: false, state: "not_required" },
    );
  });

  it("refreshes missing or stale USD/KRW evidence on page view", () => {
    const staleFetchedAt = new Date(
      now.getTime() - TENANT_LIVE_FX_SYNC_POLICY.freshnessMilliseconds - 1,
    );

    assert.equal(planTenantLiveFxSync({
      currencies: ["USD"],
      evidence: null,
      now,
      reason: "page_view",
    }).shouldRefresh, true);
    assert.equal(planTenantLiveFxSync({
      currencies: ["USD"],
      evidence: { usdKrw: "1493.62", status: "ok", fetchedAt: staleFetchedAt },
      now,
      reason: "page_view",
    }).shouldRefresh, true);
  });

  it("does not displace a recent spot quote with a daily reference", () => {
    const evidence = {
      usdKrw: "1493.62",
      status: "ok",
      fetchedAt: new Date(now.getTime() - 30_000),
      observedAt: new Date(now.getTime() - 35_000), source: "fixture", rateKind: "spot",
    };

    assert.deepEqual(planTenantLiveFxSync({
      currencies: ["USD"],
      evidence,
      now,
      reason: "page_view",
    }), { hasUsdExposure: true, shouldRefresh: false, state: "fresh" });
    assert.deepEqual(planTenantLiveFxSync({
      currencies: ["USD"],
      evidence,
      now,
      reason: "manual",
    }), { hasUsdExposure: true, shouldRefresh: false, state: "fresh" });
  });

  it("shares a dated check for one hour and does not extend a click during polling", () => {
    const evidence = { usdKrw:"1400", status:"ok", source:"er-api_open_access", rateKind:"daily_reference",
      observedAt:"2026-08-24T00:00:01Z", fetchedAt:"2026-08-24T10:32:00Z" };
    const due = extra => planTenantLiveFxSync({currencies:["USD"],evidence,now,reason:"manual",...extra}).shouldRefresh;
    assert.equal(due({}),true);
    assert.equal(due({now:new Date(now.getTime()-1)}),false);
    assert.equal(due({requestedAt:new Date(now.getTime()-1)}),false);
    assert.equal(due({checkedAt:"2026-08-24T11:00:00Z"}),false);
    assert.equal(due({currencies:["KRW"]}),false);
    assert.equal(due({reason:"page_view"}),false);
  });
});
