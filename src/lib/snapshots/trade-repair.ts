import "server-only";
import { after } from "next/server";
import type { TenantContext } from "@/lib/session-resolver-contract";

/** The transaction already queued work. Losing this wake-up never rolls back
 * the trade or releases a lease. The scheduled retry uses the same claims. */
export function notifyTradeSnapshotRepair(tenant: TenantContext, accountId: string) {
  if (process.env.MARKET_CYCLE_CRON_WRITE_ENABLED !== "true" || !tenant.ownerUserId || !accountId) return;
  const target = { ownerUserId: tenant.ownerUserId, accountId };
  try {
    after(async () => {
      try {
        const { runSnapshotRetry } = await import("./retry-runner");
        const result = await runSnapshotRetry(new Date(), target);
        console.info("trade_snapshot_retry", result.status);
      } catch {
        console.warn("trade_snapshot_retry_failed");
      }
    });
  } catch {
    console.warn("trade_snapshot_wakeup_unavailable");
  }
}
