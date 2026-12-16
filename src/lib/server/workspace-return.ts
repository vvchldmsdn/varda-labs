import "server-only";
import { getReadOnlyTenantPortfolioAnalysisScopeContext } from "@/db/queries/portfolio-analysis-scopes";
import { resolveCurrentTenantContext } from "@/lib/auth/current-tenant-context";
import { cookies } from "next/headers";
import { PLAN_RETURN_COOKIE } from "@/lib/auth/plan-return";
import { openWorkspaceReturn } from "@/lib/auth/workspace-return-server";

export async function resumeWorkspace(token: unknown) {
  // A newly selected save intent still goes through the normal onboarding path.
  const store = await cookies();
  if (store.get(PLAN_RETURN_COOKIE)?.value === "1") return null;
  const target = openWorkspaceReturn(token);
  if (!target) return null;
  const tenant = await resolveCurrentTenantContext();
  if (!tenant.ok) return null;
  if (target.scope !== "all" || target.accountId) {
    const context = await getReadOnlyTenantPortfolioAnalysisScopeContext({
      tenantContext: tenant.tenantContext, scope: target.scope,
    });
    if (context.state !== "ready" || context.resolution.state !== "resolved") return null;
    if (target.accountId && !context.catalog.scopes.some(item => item.key === "account:" + target.accountId)) return null;
  }
  return target.href;
}
