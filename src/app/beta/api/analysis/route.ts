import { resolveCurrentTenantContext } from "@/lib/auth/current-tenant-context";
import { getReadOnlyTenantPortfolioAnalysisScopeContext } from "@/db/queries/portfolio-analysis-scopes";
import { getReadOnlyTenantPortfolioRiskForScope } from "@/db/queries/portfolio-risk";
import { getReadOnlyTenantPortfolioStructureForScope } from "@/db/queries/portfolio-structure";
import { parseBetaRiskWindow } from "@/lib/beta-risk-window";
import { readBetaAnalysis } from "@/lib/cairn-v2/analysis-service";
import type { RiskSeries } from "@/lib/cairn-v2/risk-series";
import { displayBindingForScopes } from "@/lib/cairn-v2/display-session";
import { HISTORY_BINDING_HEADER } from "@/lib/cairn-v2/home-history-read";
import { canonicalBetaReadEpoch } from "@/lib/cairn-v2/read-freshness";
import { requireBetaFixtureAccess } from "@/lib/cairn-v2/server-access";
import { resolveSnapshotCycle } from "@/lib/snapshots/market-calendar";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function reply(body: object, status: number, binding?: string) {
  const headers = new Headers({ "Cache-Control": "private, no-store", Vary: "Cookie", "X-Robots-Tag": "noindex, nofollow" });
  if (binding) headers.set(HISTORY_BINDING_HEADER, binding);
  return Response.json(body, { status, headers });
}

// Only the analysis tab issues these requests. A date or binding from the browser
// is a consistency check, never a way to choose a tenant or historical valuation.
export async function GET(request: Request) {
  await requireBetaFixtureAccess();
  const query = new URL(request.url).searchParams;
  const scope = query.get("scope"), window = query.get("window"), date = query.get("serviceDate");
  const epoch = canonicalBetaReadEpoch(query.get("_betaRead") ?? undefined);
  if (!scope || scope.length > 200 || scope !== scope.trim() || !window || !parseBetaRiskWindow(window) ||
      !date || !/^\d{4}-\d{2}-\d{2}$/.test(date) || (query.has("_betaRead") && !epoch) ||
      [...query.keys()].some(key => !["scope", "window", "serviceDate", "_betaRead"].includes(key) || query.getAll(key).length !== 1))
    return reply({ error: "invalid_request" }, 400);
  try {
    const session = await resolveCurrentTenantContext();
    if (!session.ok) return reply({ error: "session_unavailable" }, session.failure.httpStatus);
    const { tenantContext } = session;
    const catalog = await getReadOnlyTenantPortfolioAnalysisScopeContext({ scope, tenantContext });
    if (catalog.state !== "ready") return reply({ error: "scope_unavailable" }, 503);
    if (catalog.resolution.state !== "resolved" || catalog.resolution.scope.key !== scope)
      return reply({ error: "scope_unavailable" }, 403);
    const binding = displayBindingForScopes(tenantContext, catalog.catalog);
    const now = new Date();
    if (request.headers.get(HISTORY_BINDING_HEADER) !== binding || resolveSnapshotCycle(now).snapshotDate !== date)
      return reply({ error: "refresh_required" }, 409);
    let series: RiskSeries | undefined;
    const onSeries = request.headers.get("X-Cairn-Risk-Series") === "1"
      ? (value: RiskSeries) => { series = value; } : undefined;
    const read = await readBetaAnalysis({ mode: "domain", scope, window, analysis: "risk" }, {
      session: async () => session, scopes: async () => catalog, now: () => now,
      risk: args => getReadOnlyTenantPortfolioRiskForScope({ ...args, onSeries }),
      structure: getReadOnlyTenantPortfolioStructureForScope,
    });
    if (!read.risk) return reply({ error: "analysis_unavailable" }, 503);
    return reply({ risk: read.risk, series, state: read.state, scope: read.context.scope,
      serviceDate: read.serviceDate, readEpoch: epoch }, 200, binding);
  } catch {
    return reply({ error: "analysis_unavailable" }, 503);
  }
}
