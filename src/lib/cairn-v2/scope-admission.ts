import "server-only";
import { resolveSnapshotCycle } from "../snapshots/market-calendar";
import { displayBindingForScopes } from "./display-session";
import type { TenantContext } from "../session-resolver-contract";
import type { PortfolioAnalysisScopeCatalog, PortfolioAnalysisScopeResolution } from "../portfolio-analysis-scope";

export type Admission = (binding: string, serviceDate: string) => void;
type ScopeResult = {state:"ready";catalog:PortfolioAnalysisScopeCatalog;resolution:PortfolioAnalysisScopeResolution}
  | {state:"unavailable"|"integrity_error"};

// Reuse the service's own authorized catalog (including the narrower snapshot
// catalog). Never request a second catalog, or substitute an all-accounts read.
export function withAdmission<A extends {tenantContext:TenantContext}, R extends ScopeResult>(
  resolve:(args:A)=>Promise<R>, admitted?:Admission,
) {
  return async (args:A) => {
    const scopes = await resolve(args);
    if (admitted && scopes.state === "ready" && scopes.resolution.state === "resolved") {
      admitted(displayBindingForScopes(args.tenantContext,scopes.catalog), resolveSnapshotCycle().snapshotDate);
    }
    return scopes;
  };
}
