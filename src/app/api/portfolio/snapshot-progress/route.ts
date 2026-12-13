import { resolveCurrentTenantContext } from "@/lib/auth/current-tenant-context";
import { getReadOnlyTenantPortfolioAnalysisScopeContext } from "@/db/queries/portfolio-analysis-scopes";
import { readOwnedSnapshotProgress } from "@/db/queries/snapshot-progress";
import { resolveSnapshotCycle } from "@/lib/snapshots/market-calendar";

export const dynamic = "force-dynamic";
const reply = (body: object, status=200) => Response.json(body, {
  status, headers: {"Cache-Control":"private, no-store","X-Robots-Tag":"noindex, nofollow"},
});
export async function GET(request:Request) {
  const params=new URL(request.url).searchParams, scope=params.get("scope");
  if (params.size!==1 || !scope || !/^(all|(?:account|portfolio):[a-f0-9-]{36})$/.test(scope)) return reply({},400);
  try {
    const tenant=await resolveCurrentTenantContext();
    if (!tenant.ok) return reply({},tenant.failure.httpStatus);
    const {tenantContext}=tenant;
    const result=await getReadOnlyTenantPortfolioAnalysisScopeContext({tenantContext,scope});
    if (result.state!=="ready") return reply({},503);
    if (result.resolution.state!=="resolved" || result.resolution.scope.key!==scope) return reply({},404);
    return reply(await readOwnedSnapshotProgress({tenantContext,scope:result.resolution.scope,serviceDate:resolveSnapshotCycle().snapshotDate}));
  } catch {return reply({},503);}
}
