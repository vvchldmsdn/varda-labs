import "server-only";
import { readOriginalCurrentValue } from "./server-current-value";
import { alignCurrentValueWithReview } from "./current-value-presentation";
import { readAccountHistoryReview } from "@/db/queries/account-history-review";
import type { DashboardValuationReader } from "@/db/queries/portfolio-dashboard";
import { readRecoveredReturnCurve } from "@/db/queries/period-return-recovery";
import { getBetaHeatmapRead } from "./heatmap-read";
import { hash, randomUUID } from "node:crypto";
import { canonicalBetaReadEpoch } from "./read-freshness";
import { resolveCurrentTenantContext } from "@/lib/auth/current-tenant-context";
import { getReadOnlyTenantPortfolioAnalysisScopeContext } from "@/db/queries/portfolio-analysis-scopes";
import { getPortfolioDashboard } from "@/lib/portfolio-dashboard";
import { getBetaHistoryRead } from "./history-read";
import { historyEvidenceScope } from "./history-scope";
import { createBetaInitialTargetReadPorts } from "./target-plan-read";
import { getBetaAdditionalContributionPreview } from "./target-plan-contribution";
import { getReadOnlyTenantApprovedTargetPolicy } from "@/db/queries/target-policy";
import { readBetaDomain } from "./read-service";
import { displayBindingForScopes } from "./display-session";
import { projectHoldingGroupKeys } from "./asset-groups";
import { loadTenantPortfolioGroupMemberships } from "@/db/queries/tenant-group-reads";
import { resolveSnapshotCycle } from "@/lib/snapshots/market-calendar";
export async function getBetaDomainRead(
  params: Record<string, string | string[] | undefined>,
  options: {
    allocationOnly?: boolean;
    structureOnly?: boolean;
    skipContribution?: boolean;
    includeHeatmap?: boolean;
    includeCurrentValue?: boolean;
    historyWindow?: "recent";
  } = {},
  onAuthorized?: (binding: string, serviceDate: string) => void,
) {
  let displayBinding: string | undefined;
  let orderOwner: string | undefined;
  let readDashboardSources: DashboardValuationReader | undefined;
  const structureOnly = options.structureOnly && !options.includeHeatmap;
  const initialTargetReads = createBetaInitialTargetReadPorts();
  const read = await readBetaDomain(params, {
    session: resolveCurrentTenantContext,
    scopes: async args => {
      const scopes = await getReadOnlyTenantPortfolioAnalysisScopeContext(args);
      if (scopes.state === "ready") {
        displayBinding = displayBindingForScopes(args.tenantContext, scopes.catalog);
        orderOwner = hash("sha256", "holding-draft:" + args.tenantContext.ownerUserId);
        if (scopes.resolution.state === "resolved") {
          onAuthorized?.(displayBinding, resolveSnapshotCycle().snapshotDate);
        }
      }
      return scopes;
    },
    dashboard: args => getPortfolioDashboard({
      ...args,
      includeInvestmentReturn: !options.allocationOnly && !structureOnly,
      // Beta reads history and heatmap evidence separately. Keep today's
      // movement and manual close checks, but skip the legacy chart series.
      demand: { surface: "structure" },
      onValuationSources: options.includeCurrentValue ? read => { readDashboardSources = read; } : undefined,
    }),
    structure: initialTargetReads.structure,
    targets: initialTargetReads.targets,
    contribution: options.allocationOnly || structureOnly || options.skipContribution
      ? undefined : getBetaAdditionalContributionPreview,
    legacyPolicy: (args) =>
      args.scope.kind === "account"
        ? getReadOnlyTenantApprovedTargetPolicy({
            account: args.scope.accountCode,
            tenantContext: args.tenantContext,
          })
        : Promise.resolve({ status: "missing", policy: null }),
    history: structureOnly ? undefined : async (args) => {
      const evidence = historyEvidenceScope(args.scope, args.analysisScopes);
      const [history, recoveredReturn] = await Promise.all([
        getBetaHistoryRead({ ...args, historyWindow: options.historyWindow, includeReviewedPositions: options.includeHeatmap }),
        !options.allocationOnly && evidence.kind === "account"
          ? readRecoveredReturnCurve(args.tenantContext, evidence.accountId, true)
          : Promise.resolve(null),
      ]);
      return { ...history, recoveredReturn };
    },
    ...(options.includeHeatmap ? { heatmap: getBetaHeatmapRead } : {}),
    currentValue: options.includeCurrentValue
      ? async args => {
          const current = await readOriginalCurrentValue({
            // Even a chart-free holdings page needs the same captured and
            // historical FX candidates as home for the current valuation.
            ...args, readDashboardSources, currentOnly: options.allocationOnly,
          });
          // The asset list uses approved exclusions on legacy KRW accounts,
          // even when it does not request a history chart or recovery curve.
          if (!structureOnly || current.kind === "unavailable") return current;
          const evidence = historyEvidenceScope(args.scope, args.analysisScopes);
          const groups = args.analysisScopes.filter(scope => scope.kind === "portfolio_group");
          const [review, memberships] = await Promise.all([
            current.kind === "legacy" && args.currency === "KRW" && evidence.kind === "account"
              ? readAccountHistoryReview(args.tenantContext, evidence.accountId) : null,
            groups.length ? loadTenantPortfolioGroupMemberships({
              mode: "effective", serviceDate: args.serviceDate, tenantContext: args.tenantContext,
            }).catch(() => null) : null,
          ]);
          const visible = alignCurrentValueWithReview(current, review);
          if (!groups.length || visible.kind === "unavailable") return visible;
          const positions = visible.kind === "legacy" ? visible.data.holdings : visible.evidence.current.positions;
          return { ...visible, groupKeysByHolding: memberships ? projectHoldingGroupKeys(positions, groups, memberships) : null };
        }
      : undefined,
  });
  return {
    ...read,
    historyWindow: options.historyWindow,
    displayBinding,
    orderOwner,
    readReceipt: randomUUID(),
    readEpoch: canonicalBetaReadEpoch(params._betaRead),
  };
}
