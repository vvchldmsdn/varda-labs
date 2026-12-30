import { getReadOnlyTenantPortfolioAnalysisScopeContext } from "@/db/queries/portfolio-analysis-scopes";
import { resolveCurrentTenantContext } from "@/lib/auth/current-tenant-context";
import { displayBindingForScopes } from "@/lib/cairn-v2/display-session";
import { SIMULATION_BINDING_HEADER } from "@/lib/cairn-v2/home-simulation-read";
import { requireBetaFixtureAccess } from "@/lib/cairn-v2/server-access";
import { isRiskDate } from "@/lib/portfolio-risk-calendar";
import { resolveSnapshotCycle } from "@/lib/snapshots/market-calendar";
import { readWeightExperiment } from "@/lib/v54-weight-source";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function reply(body: object, status: number, binding?: string) {
  const headers = new Headers({"Cache-Control":"private, no-store", Vary:"Cookie", "X-Robots-Tag":"noindex, nofollow"});
  if (binding) headers.set(SIMULATION_BINDING_HEADER, binding);
  return Response.json(body, {status, headers});
}

export async function GET(request: Request) {
  await requireBetaFixtureAccess();
  const query = new URL(request.url).searchParams;
  const scope = query.get("scope"), anchor = query.get("anchor");
  const steps = ([63,126,252] as const).find(n => String(n) === query.get("steps"));
  const binding = request.headers.get(SIMULATION_BINDING_HEADER);
  // Keep the private hypothetical payment out of URLs and request histories.
  const payment = request.headers.get("X-Cairn-Monthly-Krw");
  if (!binding || !/^[a-f0-9]{64}$/.test(binding) || !scope || scope !== scope.trim() || scope.length > 128 ||
      !steps || [...query.keys()].some(k => !["scope","steps","anchor"].includes(k) || query.getAll(k).length !== 1) ||
      (anchor === null) !== (payment === null) || anchor !== null && !isRiskDate(anchor) ||
      payment !== null && !/^[1-9]\d{0,11}$/.test(payment)) return reply({error:"invalid_request"},400);
  try {
    const session = await resolveCurrentTenantContext();
    if (!session.ok) return reply({error:"session_unavailable"},session.failure.httpStatus === 401 || session.failure.httpStatus === 403 ? 403 : 503);
    const {tenantContext} = session;
    const scopes = await getReadOnlyTenantPortfolioAnalysisScopeContext({scope, tenantContext});
    if (scopes.state !== "ready") return reply({error:"scope_unavailable"},503);
    if (scopes.resolution.state !== "resolved" || scopes.resolution.scope.key !== scope) return reply({error:"scope_denied"},403);
    if (displayBindingForScopes(tenantContext, scopes.catalog) !== binding) return reply({error:"session_changed"},409);
    const report = await readWeightExperiment({
      scope:scopes.resolution.scope, tenantContext, serviceDate:resolveSnapshotCycle(new Date()).snapshotDate,
    }, steps, anchor === null ? {monthly:null} : {anchor, monthly:Number(payment)});
    return reply(report,200,binding);
  } catch {
    return reply({error:"experiment_unavailable"},503);
  }
}
