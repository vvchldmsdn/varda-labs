import type { InvestmentLabAnchorBasketScenario } from "./investment-lab-anchor-basket-scenario.ts";
import type { InvestmentLabAnchorValueWeightScenario } from "./investment-lab-anchor-value-weight-scenario.ts";
import type { InvestmentLabAnchorScheduledRebalanceScenario } from "./investment-lab-anchor-scheduled-rebalance.ts";
import type {
  InvestmentLabAccountComposition,
  InvestmentLabAccountCompositionScenarioId,
  InvestmentLabNamedAnchors,
  InvestmentLabNamedAnchorValueWeights,
  InvestmentLabNamedAnchorScheduledRebalances,
  InvestmentLabNamedModels,
} from "./investment-lab-account-composition-contract.ts";
import type { InvestmentLabCounterfactualReadModel } from "./investment-lab-counterfactual-read-model.ts";
import {
  NAMED_PORTFOLIO_ACCOUNTS,
  type NamedPortfolioAccount,
  type PortfolioAccountScope,
} from "./portfolio-account-scope.ts";

export const INVESTMENT_LAB_ACCOUNT_FUNDING_POLICY = Object.freeze({
  version: "account_local_same_flow_funding_preflight_v1",
  authority: "existing_ordered_upstream_path_results",
  accountIsolation: "one_account_initial_value_and_flows_only",
  allAggregation: "complete_named_account_results_only",
  crossAccountFunding: "forbidden",
  futureFlowNetting: "forbidden_by_upstream_execution_order",
  failedScopeHandling: "omit_only_failed_account_scenario",
  executionClaims: Object.freeze({
    productEligibility: "not_evaluated",
    transactionCosts: "not_evaluated",
    tax: "not_evaluated",
    fxSpread: "not_evaluated",
    orderFeasibility: "not_evaluated",
  }),
} as const);

export type InvestmentLabFundingReason =
  | "observed_path_unavailable"
  | "upstream_scenario_unavailable"
  | "scenario_not_requested"
  | "account_composition_unavailable";

export type InvestmentLabFundingResolution = Readonly<{
  status: "ready" | "unavailable" | "not_requested";
  reasonCodes: readonly InvestmentLabFundingReason[];
}>;

export type InvestmentLabFundingAccountRow = Readonly<{
  account: NamedPortfolioAccount;
  status: "ready" | "partial" | "unavailable";
  scenarios: Readonly<
    Record<
      InvestmentLabAccountCompositionScenarioId,
      InvestmentLabFundingResolution
    >
  >;
}>;

export type InvestmentLabAccountFundingPreflight = Readonly<{
  status: "ready" | "partial" | "unavailable";
  policy: typeof INVESTMENT_LAB_ACCOUNT_FUNDING_POLICY;
  accountScope: PortfolioAccountScope;
  accountRows: readonly InvestmentLabFundingAccountRow[];
  aggregateScenarios: Readonly<
    Record<
      InvestmentLabAccountCompositionScenarioId,
      InvestmentLabFundingResolution
    >
  >;
  coverage: Readonly<{
    accountCount: number;
    requestedScenarioCells: number;
    readyScenarioCells: number;
    unavailableScenarioCells: number;
    notRequestedScenarioCells: number;
  }>;
}>;

const SCENARIO_IDS = Object.freeze([
  "actual",
  "zero_return",
  "kodex200",
  "voo",
  "fixed_mix",
  "preperiod_min_volatility",
  "anchor_basket",
  "anchor_value_weight",
  "anchor_current_weight_monthly",
  "anchor_equal_weight_monthly",
] as const satisfies readonly InvestmentLabAccountCompositionScenarioId[]);

export function buildInvestmentLabNamedAccountFundingPreflight(input: Readonly<{
  account: NamedPortfolioAccount;
  model: InvestmentLabCounterfactualReadModel;
  anchorBasketScenario: InvestmentLabAnchorBasketScenario;
  anchorValueWeightScenario: InvestmentLabAnchorValueWeightScenario;
  anchorCurrentWeightMonthlyScenario: InvestmentLabAnchorScheduledRebalanceScenario;
  anchorEqualWeightMonthlyScenario: InvestmentLabAnchorScheduledRebalanceScenario;
}>): InvestmentLabAccountFundingPreflight {
  const row = accountRow(
    input.account,
    input.model,
    input.anchorBasketScenario,
    input.anchorValueWeightScenario,
    input.anchorCurrentWeightMonthlyScenario,
    input.anchorEqualWeightMonthlyScenario,
  );
  return preflight(input.account, [row], row.scenarios);
}

export function buildInvestmentLabAllAccountFundingPreflight(input: Readonly<{
  namedModels: InvestmentLabNamedModels;
  namedAnchors: InvestmentLabNamedAnchors;
  namedAnchorValueWeights: InvestmentLabNamedAnchorValueWeights;
  namedAnchorCurrentWeightMonthly: InvestmentLabNamedAnchorScheduledRebalances;
  namedAnchorEqualWeightMonthly: InvestmentLabNamedAnchorScheduledRebalances;
  composition: InvestmentLabAccountComposition;
}>): InvestmentLabAccountFundingPreflight {
  const rows = Object.freeze(
    NAMED_PORTFOLIO_ACCOUNTS.map((account) =>
      accountRow(
        account,
        input.namedModels[account],
        input.namedAnchors[account],
        input.namedAnchorValueWeights[account],
        input.namedAnchorCurrentWeightMonthly[account],
        input.namedAnchorEqualWeightMonthly[account],
      ),
    ),
  );
  const aggregateScenarios = scenarioRecord((scenarioId) => {
    return aggregateFunding(input.composition.scenarios[scenarioId]);
  });
  return preflight("all", rows, aggregateScenarios);
}

function aggregateFunding(composed: InvestmentLabAccountComposition["scenarios"]["actual"]) {
  if (composed.status === "ready") return readyResolution();
  if (composed.status === "not_requested") return notRequestedResolution();
  return unavailableResolution("account_composition_unavailable");
}

function primaryFunding(model: InvestmentLabCounterfactualReadModel) {
  return {
    actual: model.observedPath.status === "ready"
      ? readyResolution()
      : unavailableResolution("observed_path_unavailable"),
    kodex200: model.status === "ready"
      ? readyResolution()
      : unavailableResolution("upstream_scenario_unavailable"),
  };
}

export function primaryFundingPreflight(input:
  | { account: NamedPortfolioAccount; model: InvestmentLabCounterfactualReadModel }
  | { account: "all"; namedModels: InvestmentLabNamedModels;
      scenarios: Pick<InvestmentLabAccountComposition["scenarios"], "actual" | "kodex200"> }
) {
  const accountRows = input.account === "all"
    ? NAMED_PORTFOLIO_ACCOUNTS.map(account => ({
        account, scenarios: primaryFunding(input.namedModels[account]),
      }))
    : [{account: input.account, scenarios: primaryFunding(input.model)}];
  return {
    policy: INVESTMENT_LAB_ACCOUNT_FUNDING_POLICY,
    accountScope: input.account,
    accountRows,
    aggregateScenarios: input.account === "all" ? {
      actual: aggregateFunding(input.scenarios.actual),
      kodex200: aggregateFunding(input.scenarios.kodex200),
    } : accountRows[0].scenarios,
  };
}

function accountRow(
  account: NamedPortfolioAccount,
  model: InvestmentLabCounterfactualReadModel,
  anchor: InvestmentLabAnchorBasketScenario,
  anchorValueWeight: InvestmentLabAnchorValueWeightScenario,
  anchorCurrentWeightMonthly: InvestmentLabAnchorScheduledRebalanceScenario,
  anchorEqualWeightMonthly: InvestmentLabAnchorScheduledRebalanceScenario,
): InvestmentLabFundingAccountRow {
  const primary = primaryFunding(model);
  const scenarios = scenarioRecord((scenarioId) => {
    switch (scenarioId) {
      case "actual":
      case "kodex200":
        return primary[scenarioId];
      case "voo":
        return model.vooComparison?.status === "ready"
          ? readyResolution()
          : unavailableResolution("upstream_scenario_unavailable");
      case "zero_return":
        return model.cashComparison?.status === "ready"
          ? readyResolution()
          : unavailableResolution("upstream_scenario_unavailable");
      case "fixed_mix":
        if (model.fixedMixScenario === null) return notRequestedResolution();
        return model.fixedMixScenario.status === "ready"
          ? readyResolution()
          : unavailableResolution("upstream_scenario_unavailable");
      case "preperiod_min_volatility":
        return model.preperiodMinVolatility.status === "ready"
          ? readyResolution()
          : unavailableResolution("upstream_scenario_unavailable");
      case "anchor_basket":
        return anchor.status === "ready"
          ? readyResolution()
          : unavailableResolution("upstream_scenario_unavailable");
      case "anchor_value_weight":
        return anchorValueWeight.status === "ready"
          ? readyResolution()
          : unavailableResolution("upstream_scenario_unavailable");
      case "anchor_current_weight_monthly":
        return anchorCurrentWeightMonthly.status === "ready"
          ? readyResolution()
          : unavailableResolution("upstream_scenario_unavailable");
      case "anchor_equal_weight_monthly":
        return anchorEqualWeightMonthly.status === "ready"
          ? readyResolution()
          : unavailableResolution("upstream_scenario_unavailable");
    }
  });
  return Object.freeze({
    account,
    status: overallStatus(scenarios),
    scenarios,
  });
}

function preflight(
  accountScope: PortfolioAccountScope,
  accountRows: readonly InvestmentLabFundingAccountRow[],
  aggregateScenarios: InvestmentLabAccountFundingPreflight["aggregateScenarios"],
): InvestmentLabAccountFundingPreflight {
  const cells = accountRows.flatMap((row) =>
    SCENARIO_IDS.map((scenarioId) => row.scenarios[scenarioId]),
  );
  const readyScenarioCells = cells.filter(
    (cell) => cell.status === "ready",
  ).length;
  const unavailableScenarioCells = cells.filter(
    (cell) => cell.status === "unavailable",
  ).length;
  const notRequestedScenarioCells = cells.filter(
    (cell) => cell.status === "not_requested",
  ).length;
  return Object.freeze({
    status: overallStatus(aggregateScenarios),
    policy: INVESTMENT_LAB_ACCOUNT_FUNDING_POLICY,
    accountScope,
    accountRows: Object.freeze([...accountRows]),
    aggregateScenarios,
    coverage: Object.freeze({
      accountCount: accountRows.length,
      requestedScenarioCells: cells.length - notRequestedScenarioCells,
      readyScenarioCells,
      unavailableScenarioCells,
      notRequestedScenarioCells,
    }),
  });
}

function scenarioRecord(
  resolve: (
    scenarioId: InvestmentLabAccountCompositionScenarioId,
  ) => InvestmentLabFundingResolution,
) {
  return Object.freeze(
    Object.fromEntries(
      SCENARIO_IDS.map((scenarioId) => [scenarioId, resolve(scenarioId)]),
    ) as Record<
      InvestmentLabAccountCompositionScenarioId,
      InvestmentLabFundingResolution
    >,
  );
}

function overallStatus(
  scenarios: InvestmentLabAccountFundingPreflight["aggregateScenarios"],
) {
  if (scenarios.actual.status !== "ready") return "unavailable" as const;
  return SCENARIO_IDS.some(
    (scenarioId) => scenarios[scenarioId].status === "unavailable",
  )
    ? ("partial" as const)
    : ("ready" as const);
}

function readyResolution(): InvestmentLabFundingResolution {
  return Object.freeze({ status: "ready" as const, reasonCodes: [] as const });
}

function unavailableResolution(
  reason: Exclude<InvestmentLabFundingReason, "scenario_not_requested">,
): InvestmentLabFundingResolution {
  return Object.freeze({
    status: "unavailable" as const,
    reasonCodes: [reason] as const,
  });
}

function notRequestedResolution(): InvestmentLabFundingResolution {
  return Object.freeze({
    status: "not_requested" as const,
    reasonCodes: ["scenario_not_requested"] as const,
  });
}
