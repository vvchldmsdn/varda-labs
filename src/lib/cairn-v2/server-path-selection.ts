import 'server-only';
import { createHash } from 'node:crypto';
import { resolveCurrentTenantContext } from '@/lib/auth/current-tenant-context';
import { getReadOnlyTenantPortfolioAnalysisScopeContext } from '@/db/queries/portfolio-analysis-scopes';
import { readResearchRevision } from '@/db/queries/investment-lab';
import { PATH_DETAIL_LIMITS } from '../simulation-path-detail-store';
import type { InspectSimulationPath } from '../simulation-path-detail';
import { displayBindingForScopes } from './display-session';
import { requireBetaFixtureAccess } from './server-access';
import { projectBootstrapSelection } from './selected-bootstrap-path';
import { projectEconomicSelection } from './selected-economic-path';

export type PagePathSelection = {
  model: 'bootstrap' | 'economic';
  packed: string; readReceipt: string; displayBinding: string;
  scope: string; revisionHash: string; issuedAt: number;
};

// Captured by the page's encrypted closure, never accepted as a client argument.
export async function readPagePath(selection: PagePathSelection, path: number, line: number[]): ReturnType<InspectSimulationPath> {
  await requireBetaFixtureAccess();
  if (!Number.isInteger(path) || path < 0 || path >= PATH_DETAIL_LIMITS.paths ||
      !Array.isArray(line) || line.length < 2 || line.length > PATH_DETAIL_LIMITS.horizon + 1 ||
      !line.every(value => Number.isFinite(value) && value >= 0)) return {error: 'execution_mismatch'};
  if (Date.now() >= selection.issuedAt + PATH_DETAIL_LIMITS.ttlMs) return {error: 'execution_expired'};
  try {
    const session = await resolveCurrentTenantContext();
    if (!session.ok) return {error: 'authentication_required'};
    const { tenantContext } = session;
    const owned = await getReadOnlyTenantPortfolioAnalysisScopeContext({ tenantContext, scope: selection.scope });
    if (owned.state !== 'ready' || owned.resolution.state !== 'resolved' ||
        owned.resolution.scope.key !== selection.scope ||
        displayBindingForScopes(tenantContext, owned.catalog) !== selection.displayBinding) return {error: 'not_found'};
    const revision = await readResearchRevision({tenantContext, scope: owned.resolution.scope});
    if (createHash('sha256').update(revision).digest('hex') !== selection.revisionHash) return {error: 'execution_mismatch'};
    const project = selection.model === 'economic' ? projectEconomicSelection : projectBootstrapSelection;
    const detail = project(selection.packed, selection.readReceipt, path, line);
    return detail && detail.model === selection.model ? { detail } : {error: 'execution_mismatch'};
  } catch {
    return {error: 'detail_unavailable'};
  }
}
