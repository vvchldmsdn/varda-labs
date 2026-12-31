import { getReadOnlyTenantPortfolioAnalysisScopeContext } from "@/db/queries/portfolio-analysis-scopes";
import { resolveCurrentTenantContext } from "@/lib/auth/current-tenant-context";
import { displayBindingForScopes } from "@/lib/cairn-v2/display-session";
import { SIMULATION_BINDING_HEADER } from "@/lib/cairn-v2/home-simulation-read";
import { requireBetaFixtureAccess } from "@/lib/cairn-v2/server-access";
import { isSameOriginAuthRequest, readBoundedRequestBody } from "@/lib/auth/auth-request-validation";
import { resolveSnapshotCycle } from "@/lib/snapshots/market-calendar";
import { personalReport } from "@/lib/forecast/server-personal";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function reply(body: object, status: number, binding?: string) {
  const headers = new Headers({"Cache-Control":"private, no-store", Vary:"Cookie", "X-Robots-Tag":"noindex, nofollow"});
  if (binding) headers.set(SIMULATION_BINDING_HEADER, binding);
  return Response.json(body, {status, headers});
}

async function respond(request: Request) {
  await requireBetaFixtureAccess();
  const query = new URL(request.url).searchParams;
  const scope=query.get("scope"), mode=query.get("mode");
  const horizon=([63,126,252] as const).find(n=>String(n)===query.get("horizon"));
  const lookback=([90,252,504] as const).find(n=>String(n)===query.get("lookback"));
  const binding=request.headers.get(SIMULATION_BINDING_HEADER);
  const save=request.method==="POST";
  const id=request.headers.get("X-Cairn-Forecast");
  if (save && (!isSameOriginAuthRequest(request)||!id||await readBoundedRequestBody(request,0)!=="")) return reply({error:"invalid_request"},403);
  if (!scope||scope!==scope.trim()||scope.length>128||!horizon||!lookback||!binding||!/^[a-f0-9]{64}$/.test(binding)||
      (mode!=="past"&&mode!=="future")||id!==null&&(mode!=="future"||!/^[a-f0-9]{64}$/.test(id))||
      [...query.keys()].some(k=>!["scope","mode","horizon","lookback"].includes(k)||query.getAll(k).length!==1))
    return reply({error:"invalid_request"},400);
  try {
    const session = await resolveCurrentTenantContext();
    if (!session.ok) return reply({error:"session_unavailable"},session.failure.httpStatus === 401 || session.failure.httpStatus === 403 ? 403 : 503);
    const {tenantContext} = session;
    const scopes = await getReadOnlyTenantPortfolioAnalysisScopeContext({scope, tenantContext});
    if (scopes.state !== "ready") return reply({error:"scope_unavailable"},503);
    if (scopes.resolution.state !== "resolved" || scopes.resolution.scope.key !== scope) return reply({error:"scope_denied"},403);
    if (displayBindingForScopes(tenantContext, scopes.catalog) !== binding) return reply({error:"session_changed"},409);
    const report=await personalReport({scope:scopes.resolution.scope,tenantContext,serviceDate:resolveSnapshotCycle(new Date()).snapshotDate,
      horizon,lookback,future:mode==="future",id,save,signal:request.signal});
    if (save&&report.receipt!==id)return reply({error:"forecast_changed"},409);
    return reply(report,200,binding);
  } catch(error) {
    return error instanceof Error && error.message==="forecast_changed"
      ?reply({error:"forecast_changed"},409):reply({error:"forecast_unavailable"},503);
  }
}

export {respond as GET,respond as POST};
