import { holdingsPortfolioSql } from "@/lib/portfolio-presentation-policy";
import "server-only";
import { sql, and, asc, eq, inArray } from "drizzle-orm";
import { db } from "@/db/client";
import { accounts, appUsers } from "@/db/schema";
import { readNativeCutoffEvidence } from "@/db/queries/native-cutoff-evidence";
import { saveNativeCutoffSnapshots } from "@/db/queries/native-portfolio-snapshots";
import { resolveSnapshotCycle } from "./market-calendar";
import { buildTrackedCurrencyPortfolio } from "@/lib/currency-tracked-portfolio";
import { mapWithConcurrency } from "@/lib/async/map-with-concurrency";
import type { TenantContext } from "@/lib/session-resolver-contract";
import { runSnapshotWork, type RepairTarget } from "./durable-work";

/** Reconstruct the selected 07:00 cutoff, independently of worker delay. */
export async function runNativeDailySnapshotJob({ dryRun = true, now = new Date(), snapshotDate = resolveSnapshotCycle(now).snapshotDate, durable = false, discover = true, target }: { dryRun?: boolean; now?: Date; snapshotDate?: string; durable?:boolean; discover?:boolean; target?: RepairTarget } = {}) {
  if (durable && !dryRun) {
    const result=await runSnapshotWork("native",snapshotDate,async work=>{
      const tenant:TenantContext={ownerUserId:work.ownerUserId,role:work.role};
      const at=new Date().toISOString();
      const evidence=await readNativeCutoffEvidence(tenant,work.accountId,work.snapshotDate,at);
      if(!evidence) return {status:"blocked",reason:"cutoff_evidence_missing"};
      const saved=await saveNativeCutoffSnapshots(tenant,evidence,work.snapshotDate,at);
      if (saved.status === "ready") return {status:"completed"};
      if (saved.status === "stale") return {status:"deferred",reason:saved.status};
      const issues = buildTrackedCurrencyPortfolio({ ...evidence, reporting: "KRW" }).current?.issues;
      if (issues?.length && issues.every(issue => ["native_price_evidence_missing", "fx_missing", "fx_stale"].includes(issue.code))) {
        const missingPrice = issues.some(issue => issue.code === "native_price_evidence_missing");
        return {status:"blocked",reason:missingPrice ? "missing_cutoff_price_evidence" : "missing_fx_rate"};
      }
      return {status:"blocked",reason:saved.status};
    },{discover,target});
    return {status:result.failedCount||result.blockedCount ? "partial" as const : "completed" as const,dryRun,...result,created:result.writtenCount};
  }
  const targets = await db.select({ accountId: accounts.id, code: accounts.code, name: accounts.name, ownerUserId: appUsers.id, role: appUsers.role })
    .from(accounts).innerJoin(appUsers, eq(accounts.canonicalOwnerUserId, appUsers.id))
    .where(and(eq(accounts.isActive,true),sql.raw(`not ${holdingsPortfolioSql("accounts")}`), eq(appUsers.status, "active"), inArray(appUsers.role, ["user", "admin"])))
    .orderBy(asc(appUsers.id), asc(accounts.id));
  const owners = Map.groupBy(targets, row => row.ownerUserId);
  const results = await mapWithConcurrency([...owners.values()], 2, async group => {
    const asOf = now;
    return mapWithConcurrency(group, 2, async row => {
      try {
        const tenant: TenantContext = { ownerUserId: row.ownerUserId, role: row.role as TenantContext["role"] };
        const evidence = await readNativeCutoffEvidence(tenant, row.accountId, snapshotDate, asOf.toISOString());
        if (!evidence) return { status: "blocked", created: 0 };
        const ready = buildTrackedCurrencyPortfolio({ ...evidence, reporting: "KRW" }).current?.complete;
        if (!ready) return { status: "blocked", created: 0 };
        return dryRun ? { status: "ready", created: 0 } : await saveNativeCutoffSnapshots(tenant, evidence, snapshotDate, asOf.toISOString());
      } catch {
        // One missing provider observation/account cannot suppress other owners.
        return { status: "failed", created: 0 };
      }
    });
  });
  const flat = results.flat();
  return { status: flat.some(row => row.status !== "ready") ? "partial" as const : "completed" as const, dryRun,
    targetCount: targets.length, created: flat.reduce((sum, row) => sum + row.created, 0),
    blockedCount: flat.filter(row => !["ready", "failed"].includes(row.status)).length,
    failedCount: flat.filter(row => row.status === "failed").length };
}
