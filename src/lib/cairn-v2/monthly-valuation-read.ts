import "server-only";

import type { PortfolioAnalysisScope } from "../portfolio-analysis-scope";
import type { TenantContext } from "../session-resolver-contract";
import type { PeriodAttributionRange } from "./period-attribution";
import { readAttributionEvidence } from "./period-attribution-read";
import { buildMonthlyValuation, monthlyWindow, type MonthlyPayout, type MonthlyValuation } from "./monthly-valuation";

export async function readMonthlyValuation({ tenantContext, scope, range, now = new Date(), payouts }: {
  tenantContext: TenantContext;
  scope: PortfolioAnalysisScope;
  range: PeriodAttributionRange;
  now?: Date;
  payouts?: readonly MonthlyPayout[];
}): Promise<MonthlyValuation> {
  if (scope.kind !== "account" || !scope.accountId) throw new Error("monthly_valuation_account_required");
  const window = monthlyWindow(range, now);
  // A single tenant read supplies the original or reviewed observations and
  // executions. No live mark, external price read or cash-flow query is needed.
  const evidence = await readAttributionEvidence({ tenantContext, scope, range: window }, "monthly");
  return buildMonthlyValuation(window, scope.accountId, evidence, payouts);
}
