import type {
  InvestmentLabSourceEventRow,
  InvestmentLabSourceSnapshotRow,
} from "./investment-lab-counterfactual-read-model.ts";
import type { InvestmentLabAnchorPositionRow } from "./investment-lab-anchor-basket-anchor.ts";
import { matchesDecisionSupportSpecialHolding } from "./portfolio-analysis-special-holding-authority.ts";
import type { LabNativeAmountBasis, LabNativeTrace, LabNativeTradeIssue } from "./investment-lab-native-events.ts";
import {
  NAMED_PORTFOLIO_ACCOUNTS,
  isNamedPortfolioAccount,
  type PortfolioAccountScope,
} from "./portfolio-account-scope.ts";
import type { PortfolioAnalysisScope } from "./portfolio-analysis-scope.ts";
import { mapRiskEvidenceDateToServiceDate } from "./portfolio-risk-calendar.ts";
import { reviewedComparison } from "./investment-lab-reviewed-comparison.ts";
import type { ApprovedHistory } from "./investment-lab-personal-history.ts";
import {
  INVESTMENT_LAB_CURRENT_SNAPSHOT_SOURCE, LAB_CUTOFF_SOURCE, LAB_CUTOFF_RULE, isLabWriterRule,
} from "./investment-lab-source-segment-authority.ts";

export const INVESTMENT_LAB_ANALYSIS_SCOPE_POLICY = Object.freeze({
  version: "effective_dated_investment_lab_scope_v1",
  membershipWindow: "valid_from_inclusive_valid_to_exclusive",
  membershipUnion: "whole_account_or_direct_asset",
  overlapBehavior: "single_source_row_counted_once",
  historicalValuationBasis: "stored_position_snapshot_market_value_krw",
  missingValuationBehavior: "retain_date_as_incomplete_without_imputation",
  excludedHolding: "fount",
  legacyEngineAdapterAccount: "brokerage",
} as const);

export type InvestmentLabScopeAccount = Readonly<{
  id: string;
  code: string;
  isActive: boolean;
  cutoffStart?: string | null;
  emptySince?: string | null;
  invested?: boolean;
}>;

export type InvestmentLabScopeMembership = Readonly<{
  targetId: string;
  validFrom: string;
  validTo: string | null;
}>;

export type InvestmentLabScopePositionCandidate =
  InvestmentLabAnchorPositionRow &
    Readonly<{
      accountId: string | null;
      assetId: string | null;
    }>;

export type InvestmentLabScopeEventCandidate = InvestmentLabSourceEventRow &
  Readonly<{
    nativeTrace?: LabNativeTrace;
    accountId: string | null;
    assetId: string | null;
    assetName: string | null;
    market: string | null;
    currency: string | null;
    assetType: string | null;
  }>;

export type InvestmentLabScopeSnapshotProvenance = Readonly<{
  snapshotDate: string;
  accountId: string;
  account: string;
  cashValue: string | number | null;
  usdKrw: string | number | null;
  source: string;
  ruleVersion: string | null;
  numAssets?: number | null;
  closeRevision?: number;
  receipt?: unknown;
  totalMarketValue?: string | number | null;
  snapshotId?: string;
}>;

export type InvestmentLabAnalysisScopeEvidence = Readonly<{
  personalHistory?: import("./investment-lab-personal-history").PersonalHistory;
  requireDailyCoverage?: boolean;
  saleFunding?: import("./investment-lab-counterfactual-read-model.ts").LabSaleFunding;
  nativeTradeEvidence?: {
    usesServiceDates?: true;
    blocked: readonly {date: string; reason: LabNativeTradeIssue; label: string | null}[];
    valued: readonly {date: string; basis: LabNativeAmountBasis}[];
  };
  policy: typeof INVESTMENT_LAB_ANALYSIS_SCOPE_POLICY;
  engineAccount: PortfolioAccountScope;
  supportsLegacyTargetPolicy: boolean;
  includedAccountCodes: readonly string[];
  snapshotRows: readonly InvestmentLabSourceSnapshotRow[];
  eventRows: readonly InvestmentLabSourceEventRow[];
  anchorPositionRows: readonly InvestmentLabAnchorPositionRow[];
  fountAdjustment: Readonly<{
    status: "not_applicable" | "applied";
    excludedPositionRowCount: number;
    excludedEventRowCount: number;
    adjustedDateCount: number;
  }>;
}>;

export function buildInvestmentLabAnalysisScopeEvidence({
  accountMemberships = [],
  directMemberships = [],
  accounts,
  assetMemberships = [],
  events,
  positions,
  provenanceRows,
  observe,
  comparisonApprovals,
  holdingsOnly = false,
  requireDailyCoverage = false,
  scope,
}: {
  accountMemberships?: readonly InvestmentLabScopeMembership[];
  directMemberships?: readonly InvestmentLabScopeMembership[];
  accounts: readonly InvestmentLabScopeAccount[];
  assetMemberships?: readonly InvestmentLabScopeMembership[];
  events: readonly InvestmentLabScopeEventCandidate[];
  positions: readonly InvestmentLabScopePositionCandidate[];
  provenanceRows: readonly InvestmentLabScopeSnapshotProvenance[];
  comparisonApprovals?: ApprovedHistory;
  holdingsOnly?: boolean;
  observe?: (marks: readonly InvestmentLabScopePositionCandidate[], selected: readonly InvestmentLabScopePositionCandidate[],
    rows: readonly InvestmentLabScopeSnapshotProvenance[], whole: readonly InvestmentLabScopeSnapshotProvenance[]) =>
    import("./investment-lab-personal-history").PersonalHistory;
  requireDailyCoverage?: boolean;
  scope: PortfolioAnalysisScope;
}): InvestmentLabAnalysisScopeEvidence {
  const accountById = new Map(accounts.map((account) => [account.id, account]));
  const activeAccountIds = new Set(
    accounts.filter((account) => account.isActive).map((account) => account.id),
  );
  let selectedPositions = positions.filter((row) =>
    isIncludedAtDate({
      accountMemberships,
      assetMemberships,
      activeAccountIds,
      date: row.snapshotDate,
      row,
      scope,
    }),
  );
  let selectedEvents = events.filter((row) =>
    isIncludedAtDate({
      accountMemberships,
      assetMemberships,
      activeAccountIds,
      date: row.eventDate,
      row,
      scope,
    }),
  );
  const wholeAccount = (row: InvestmentLabScopeSnapshotProvenance) => includesAccountCashAtDate({
    accountId: row.accountId, accountMemberships, activeAccountIds, date: row.snapshotDate, scope,
  });
  let selectedCashProvenance = provenanceRows.filter(wholeAccount);
  const personalHistory = observe?.(positions, selectedPositions, provenanceRows, selectedCashProvenance);
  if (requireDailyCoverage && comparisonApprovals?.size) {
    ({positions: selectedPositions, events: selectedEvents, provenanceRows} = reviewedComparison({
      approvals: comparisonApprovals, rows: provenanceRows, whole: selectedCashProvenance,
      positions: selectedPositions, events: selectedEvents, holdingsOnly,
    }));
    selectedCashProvenance = provenanceRows.filter(wholeAccount);
  }
  const fountIdentity = collectFountIdentity(selectedPositions);
  const scopedPositions = selectedPositions.filter(
    (row) => !matchesFountPosition(row),
  );
  const includedEvents = selectedEvents.filter(
    (row) => !matchesFountEvent(row, fountIdentity),
  );
  // Legacy rows use recorded ledger order. Native rows use the effective
  // replay sequence. Between these sources a shared date has no joint order.
  const legacyTradeDates = new Set(includedEvents.filter(row => !row.nativeTrace && (row.eventType === "buy" || row.eventType === "sell"))
    .map(row => JSON.stringify([row.accountId, row.eventDate])));
  const hasNative = includedEvents.some(row => row.nativeTrace);
  const scopedEvents = hasNative ? includedEvents.map(row =>
    row.nativeTrace && "basis" in row.nativeTrace && legacyTradeDates.has(JSON.stringify([row.accountId, row.eventDate]))
      ? { ...row, amountKrw: null, nativeTrace: { reason: "unsupported" as const } }
      : row,
  ).sort((left, right) => left.eventDate.localeCompare(right.eventDate) || left.sequence - right.sequence) : includedEvents;
  const includedAccountCodes = Object.freeze(
    [
      ...new Set(
        [
          ...selectedPositions,
          ...selectedEvents,
          ...selectedCashProvenance,
        ].flatMap((row) => {
          if (!row.accountId) return [];
          const account = accountById.get(row.accountId);
          return account ? [account.code] : [];
        }),
      ),
    ].sort(),
  );
  const engine = resolveEngineAccount(scope, includedAccountCodes);
  // Daily-table and ledger-backed accounts share the same service day. Join
  // only independently verified accounts. Never sum two marks of one account.
  const daily = requireDailyCoverage
    ? prepareDailyScope(scopedPositions, provenanceRows, selectedCashProvenance, scope,
        accountMemberships, directMemberships, accounts, scopedEvents, positions)
    : { positions: scopedPositions, provenanceRows, incomplete: new Set<string>(), missingCash: new Set<string>() };
  const snapshotRows = buildSnapshotRows({
    requireDailyCoverage,
    accountMemberships,
    activeAccountIds,
    engineAccount: engine.account,
    positions: daily.positions,
    provenanceRows: daily.provenanceRows,
    incomplete: daily.incomplete,
    missingCash: daily.missingCash,
    scope,
  });
  const remapAccount = engine.account !== "all" && engine.rewritesAccounts;
  const anchorPositionRows = Object.freeze(
    daily.positions.map((row) => {
      const { accountId, ...position } = row;
      void accountId;
      return Object.freeze({
        ...position,
        account: remapAccount ? engine.account : position.account,
        identityAccount: position.account,
      });
    }),
  );
  const eventRows = Object.freeze(
    scopedEvents.map((row, index) =>
      Object.freeze({
        legacyAssetId: row.legacyAssetId,
        account: remapAccount ? engine.account : row.account,
        eventDate: row.eventDate,
        ...(row.flowServiceDate ? {flowServiceDate: row.flowServiceDate} :
          requireDailyCoverage && row.nativeTrace ? {flowServiceDate: mapRiskEvidenceDateToServiceDate(row.eventDate)} : {}),
        eventType: row.eventType,
        sequence: index + 1,
        amountKrw: row.amountKrw,
        quantityDelta: row.quantityDelta,
        price: row.price,
        fxRate: row.fxRate,
        assetCurrency: row.assetCurrency,
        isCorrection: row.isCorrection,
      }),
    ),
  );
  const excludedPositions = selectedPositions.filter(matchesFountPosition);
  const excludedEvents = selectedEvents.filter((row) =>
    matchesFountEvent(row, fountIdentity),
  );
  const saleAccounts = new Set(scopedEvents.filter(row => row.eventType === "sell").map(row => row.accountId));
  const saleFunding = requireDailyCoverage && remapAccount && includedAccountCodes.length > 1 && saleAccounts.size
    ? {
        eventAccounts: scopedEvents.map(row => row.accountId),
        values: accountPositionValues(scopedPositions, saleAccounts),
      } : undefined;

  return Object.freeze({
    ...(personalHistory ? {personalHistory} : {}),
    policy: INVESTMENT_LAB_ANALYSIS_SCOPE_POLICY,
    ...(requireDailyCoverage ? { requireDailyCoverage: true } : {}),
    ...(saleFunding ? { saleFunding } : {}),
    engineAccount: engine.account,
    supportsLegacyTargetPolicy: engine.supportsLegacyTargetPolicy,
    includedAccountCodes,
    snapshotRows,
    eventRows,
    ...(hasNative ? {nativeTradeEvidence: {
      ...(requireDailyCoverage && {usesServiceDates: true as const}),
      blocked: scopedEvents.flatMap(row => row.nativeTrace && "reason" in row.nativeTrace
        ? [{ date: row.eventDate, reason: row.nativeTrace.reason, label: row.assetName }] : []),
      valued: scopedEvents.flatMap(row => row.nativeTrace && "basis" in row.nativeTrace
        ? [{ date: row.eventDate, basis: row.nativeTrace.basis }] : []),
    }} : {}),
    anchorPositionRows,
    fountAdjustment: Object.freeze({
      status:
        excludedPositions.length + excludedEvents.length > 0
          ? "applied"
          : "not_applicable",
      excludedPositionRowCount: excludedPositions.length,
      excludedEventRowCount: excludedEvents.length,
      adjustedDateCount: new Set(
        excludedPositions.map((row) => row.snapshotDate),
      ).size,
    }),
  });
}

function accountPositionValues(rows: readonly InvestmentLabScopePositionCandidate[], accounts: ReadonlySet<string | null>) {
  const result = new Map<string, Map<string, number>>();
  for (const row of rows) {
    if (!row.accountId || !accounts.has(row.accountId)) continue;
    const values = result.get(row.accountId) ?? new Map<string, number>();
    const value = finiteNonNegative(row.marketValueKrw);
    if (value !== null) values.set(row.snapshotDate, (values.get(row.snapshotDate) ?? 0) + value);
    result.set(row.accountId, values);
  }
  return result;
}

function prepareDailyScope(
  positions: readonly InvestmentLabScopePositionCandidate[],
  provenanceRows: readonly InvestmentLabScopeSnapshotProvenance[],
  cashRows: readonly InvestmentLabScopeSnapshotProvenance[],
  scope: PortfolioAnalysisScope,
  memberships: readonly InvestmentLabScopeMembership[],
  directMemberships: readonly InvestmentLabScopeMembership[],
  owned: readonly InvestmentLabScopeAccount[],
  events: readonly InvestmentLabScopeEventCandidate[],
  originalPositions: readonly InvestmentLabScopePositionCandidate[],
) {
  const scoped = new Set(cashRows);
  const positionKeys = new Set(positions.map(row => provenanceKey(row.snapshotDate, row.accountId ?? "", row.source ?? "")));
  const byDate = new Map<string, Set<string>>();
  const required = new Set<string>();
  const active = new Map(owned.filter(a => a.isActive || scope.kind === "portfolio_group").map(a => [a.id, a]));
  const counts = new Map<string, number>();
  for (const row of originalPositions) {
    const key = provenanceKey(row.snapshotDate, row.accountId ?? "", row.source ?? "");
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  if (scope.kind === "all") {
    for (const account of active.values()) if (account.invested) required.add(account.id);
    for (const event of events) {
      if (event.accountId && (event.eventType === "buy" || event.eventType === "sell")) required.add(event.accountId);
    }
  }
  const incomplete = new Set<string>();
  const missingCash = new Set<string>();
  const combined = new Set<string>();
  const admitted = new Set<string>();
  for (const row of provenanceRows) {
    const key = provenanceKey(row.snapshotDate, row.accountId, row.source);
    if (!scoped.has(row) && !positionKeys.has(key) &&
        !directMemberships.some(m => m.targetId === row.accountId && isActiveOn(m, row.snapshotDate))) continue;
    if (row.source !== INVESTMENT_LAB_CURRENT_SNAPSHOT_SOURCE && row.source !== LAB_CUTOFF_SOURCE) continue;
    const accounts = byDate.get(row.snapshotDate) ?? new Set<string>();
    if (accounts.has(row.accountId) || !isLabWriterRule(row) ||
        (row.source === INVESTMENT_LAB_CURRENT_SNAPSHOT_SOURCE && row.numAssets !== (counts.get(key) ?? 0))) {
      incomplete.add(row.snapshotDate);
    }
    accounts.add(row.accountId);
    byDate.set(row.snapshotDate, accounts);
    if (scope.kind === "all") required.add(row.accountId);
    if (row.source === LAB_CUTOFF_SOURCE) combined.add(row.snapshotDate);
    admitted.add(key);
  }
  for (const [date, accounts] of byDate) {
    const missing = (id: string) => {
      const account = active.get(id);
      if (accounts.has(id) || (account?.cutoffStart && account.cutoffStart > date)) return false;
      // A fully liquidated ledger has no invested positions after its latest
      // state. This proves nothing about the cash balance on a missing day.
      if (account?.cutoffStart && account.emptySince && account.emptySince <= date && !account.invested) {
        if (scope.kind === "all" || memberships.some(m => m.targetId === id && isActiveOn(m, date))) missingCash.add(date);
        return false;
      }
      return true;
    };
    if ([...required].some(missing) || (scope.kind === "portfolio_group" &&
        [...memberships, ...directMemberships].some(m => isActiveOn(m, date) && missing(m.targetId)))) {
      incomplete.add(date);
    }
  }
  for (const row of positions) {
    if (row.source === INVESTMENT_LAB_CURRENT_SNAPSHOT_SOURCE &&
        !admitted.has(provenanceKey(row.snapshotDate, row.accountId ?? "", row.source))) incomplete.add(row.snapshotDate);
  }
  const merge = (row: {snapshotDate: string; accountId: string | null; source: string | null}) =>
    combined.has(row.snapshotDate) && !incomplete.has(row.snapshotDate) &&
    admitted.has(provenanceKey(row.snapshotDate, row.accountId ?? "", row.source ?? ""));
  return {
    incomplete,
    missingCash,
    positions: positions.map(row => merge(row) ? { ...row, source: LAB_CUTOFF_SOURCE } : row),
    provenanceRows: provenanceRows.map(row => merge(row)
      ? { ...row, source: LAB_CUTOFF_SOURCE, ruleVersion: LAB_CUTOFF_RULE } : row),
  };
}

function resolveEngineAccount(
  scope: PortfolioAnalysisScope,
  accountCodes: readonly string[],
) {
  if (
    scope.kind === "account" &&
    isNamedPortfolioAccount(scope.accountCode)
  ) {
    return Object.freeze({
      account: scope.accountCode,
      rewritesAccounts: false,
      supportsLegacyTargetPolicy: true,
    });
  }

  const sortedNamedAccounts = [...NAMED_PORTFOLIO_ACCOUNTS].sort();
  if (
    scope.kind === "all" &&
    accountCodes.length === sortedNamedAccounts.length &&
    accountCodes.every((account, index) => account === sortedNamedAccounts[index])
  ) {
    return Object.freeze({
      account: "all" as const,
      rewritesAccounts: false,
      supportsLegacyTargetPolicy: true,
    });
  }

  return Object.freeze({
    account: INVESTMENT_LAB_ANALYSIS_SCOPE_POLICY.legacyEngineAdapterAccount,
    rewritesAccounts: true,
    supportsLegacyTargetPolicy: false,
  });
}

function buildSnapshotRows({
  requireDailyCoverage,
  accountMemberships,
  activeAccountIds,
  engineAccount,
  positions,
  provenanceRows,
  incomplete,
  missingCash,
  scope,
}: {
  accountMemberships: readonly InvestmentLabScopeMembership[];
  activeAccountIds: ReadonlySet<string>;
  engineAccount: PortfolioAccountScope;
  positions: readonly InvestmentLabScopePositionCandidate[];
  provenanceRows: readonly InvestmentLabScopeSnapshotProvenance[];
  incomplete: ReadonlySet<string>;
  missingCash: ReadonlySet<string>;
  requireDailyCoverage: boolean;
  scope: PortfolioAnalysisScope;
}) {
  const provenance = new Map(
    provenanceRows.map((row) => [
      provenanceKey(row.snapshotDate, row.accountId, row.source),
      row,
    ]),
  );
  const groups = new Map<string, InvestmentLabScopePositionCandidate[]>();

  for (const row of positions) {
    const key = snapshotGroupKey({
      account: row.account,
      engineAccount,
      snapshotDate: row.snapshotDate,
      source: row.source,
    });
    const current = groups.get(key);
    if (current) current.push(row);
    else groups.set(key, [row]);
  }

  // A portfolio can legitimately contain cash without any position rows. Seed
  // those dates from the portfolio snapshot instead of dropping the account.
  for (const row of provenanceRows) {
    if (
      !includesAccountCashAtDate({
        accountId: row.accountId,
        accountMemberships,
        activeAccountIds,
        date: row.snapshotDate,
        scope,
      })
    ) {
      continue;
    }
    const key = snapshotGroupKey({
      account: row.account,
      engineAccount,
      snapshotDate: row.snapshotDate,
      source: row.source,
    });
    if (!groups.has(key)) groups.set(key, []);
  }

  return Object.freeze(
    [...groups.entries()]
      .map(([key, rows]) => {
        const [snapshotDate, account, source] = key.split("\u0000");
        const values = rows.map((row) => finiteNonNegative(row.marketValueKrw));
        const totalMarketValue = values.every(
          (value): value is number => value !== null,
        )
          ? values.reduce((sum, value) => sum + value, 0)
          : null;
        const positionAccountIds = [
          ...new Set(
            rows.flatMap((row) => (row.accountId ? [row.accountId] : [])),
          ),
        ];
        const cashEvidenceRows = provenanceRows.filter(
          (row) =>
            row.snapshotDate === snapshotDate &&
            row.source === source &&
            (engineAccount !== "all" || row.account === account) &&
            includesAccountCashAtDate({
              accountId: row.accountId,
              accountMemberships,
              activeAccountIds,
              date: snapshotDate,
              scope,
            }),
        );
        const accountIds = [
          ...new Set([
            ...positionAccountIds,
            ...cashEvidenceRows.map((row) => row.accountId),
          ]),
        ];
        const evidenceRows = accountIds.map((accountId) =>
          provenance.get(provenanceKey(snapshotDate, accountId, source)),
        );
        const ruleVersions = new Set(
          evidenceRows.map((row) => row?.ruleVersion ?? null),
        );
        const ruleVersion =
          ruleVersions.size === 1 ? [...ruleVersions][0] : null;
        const cashAccountIds = accountIds.filter((accountId) =>
          includesAccountCashAtDate({
            accountId,
            accountMemberships,
            activeAccountIds,
            date: snapshotDate,
            scope,
          }),
        );
        const cashValues = cashAccountIds.map((accountId) =>
          finiteNonNegative(
            provenance.get(provenanceKey(snapshotDate, accountId, source))
              ?.cashValue,
          ),
        );
        const cashValue =
          cashValues.length === 0
            ? 0
            : cashValues.every((value): value is number => value !== null)
              ? cashValues.reduce((sum, value) => sum + value, 0)
              : null;
        const usdKrw = resolveConsistentPositiveValue(
          evidenceRows.map((row) => row?.usdKrw),
        );

        return Object.freeze({
          snapshotDate,
          account,
          cashValue: missingCash.has(snapshotDate) ? null : cashValue,
          ...(requireDailyCoverage && {valuationBasis: "invested_positions_only" as const}),
          totalMarketValue: incomplete.has(snapshotDate) ? null : totalMarketValue,
          usdKrw,
          source: source || null,
          ruleVersion,
        });
      })
      .sort(
        (left, right) =>
          left.snapshotDate.localeCompare(right.snapshotDate) ||
          left.account.localeCompare(right.account) ||
          String(left.source).localeCompare(String(right.source)),
      ),
  );
}

function snapshotGroupKey({
  account,
  engineAccount,
  snapshotDate,
  source,
}: {
  account: string;
  engineAccount: PortfolioAccountScope;
  snapshotDate: string;
  source: string | null;
}) {
  const outputAccount = engineAccount === "all" ? account : engineAccount;
  return `${snapshotDate}\u0000${outputAccount}\u0000${source ?? ""}`;
}

function includesAccountCashAtDate({
  accountId,
  accountMemberships,
  activeAccountIds,
  date,
  scope,
}: {
  accountId: string;
  accountMemberships: readonly InvestmentLabScopeMembership[];
  activeAccountIds: ReadonlySet<string>;
  date: string;
  scope: PortfolioAnalysisScope;
}) {
  if (scope.kind === "all") return activeAccountIds.has(accountId);
  if (scope.kind === "account") return scope.accountId === accountId;

  return accountMemberships.some(
    (membership) =>
      membership.targetId === accountId && isActiveOn(membership, date),
  );
}

function resolveConsistentPositiveValue(
  values: readonly (string | number | null | undefined)[],
) {
  if (values.length === 0) return null;
  const normalized = values.map(finitePositive);
  if (!normalized.every((value): value is number => value !== null)) {
    return null;
  }

  const reference = normalized[0];
  return normalized.every((value) => Math.abs(value - reference) <= 1e-6)
    ? reference
    : null;
}

function isIncludedAtDate({
  accountMemberships,
  activeAccountIds,
  assetMemberships,
  date,
  row,
  scope,
}: {
  accountMemberships: readonly InvestmentLabScopeMembership[];
  activeAccountIds: ReadonlySet<string>;
  assetMemberships: readonly InvestmentLabScopeMembership[];
  date: string;
  row: Readonly<{ accountId: string | null; assetId: string | null }>;
  scope: PortfolioAnalysisScope;
}) {
  if (scope.kind === "all") {
    return row.accountId !== null && activeAccountIds.has(row.accountId);
  }
  if (scope.kind === "account") return row.accountId === scope.accountId;

  return (
    (row.accountId !== null &&
      accountMemberships.some(
        (membership) =>
          membership.targetId === row.accountId &&
          isActiveOn(membership, date),
      )) ||
    (row.assetId !== null &&
      assetMemberships.some(
        (membership) =>
          membership.targetId === row.assetId && isActiveOn(membership, date),
      ))
  );
}

function isActiveOn(membership: InvestmentLabScopeMembership, date: string) {
  return (
    membership.validFrom <= date &&
    (membership.validTo === null || date < membership.validTo)
  );
}

function collectFountIdentity(
  rows: readonly InvestmentLabScopePositionCandidate[],
) {
  const assetIds = new Set<string>();
  const legacyAssetIds = new Set<string>();
  for (const row of rows) {
    if (!matchesFountPosition(row)) continue;
    if (row.assetId) assetIds.add(row.assetId);
    if (row.legacyAssetId) legacyAssetIds.add(row.legacyAssetId);
  }
  return Object.freeze({ assetIds, legacyAssetIds });
}

function matchesFountPosition(row: InvestmentLabScopePositionCandidate) {
  return matchesFountMetadata(row);
}

function matchesFountEvent(
  row: InvestmentLabScopeEventCandidate,
  identity: Readonly<{
    assetIds: ReadonlySet<string>;
    legacyAssetIds: ReadonlySet<string>;
  }>,
) {
  return (
    matchesFountMetadata(row) ||
    (row.assetId != null && identity.assetIds.has(row.assetId)) ||
    (row.legacyAssetId != null &&
      identity.legacyAssetIds.has(row.legacyAssetId))
  );
}

function matchesFountMetadata(row: Readonly<{
  account?: string | null;
  assetName?: string | null;
  market?: string | null;
  currency?: string | null;
  assetType?: string | null;
}>) {
  return matchesDecisionSupportSpecialHolding(row, "fount");
}

function provenanceKey(date: string, accountId: string, source: string) {
  return `${date}\u0000${accountId}\u0000${source}`;
}

function finiteNonNegative(value: string | number | null | undefined) {
  if (value === null || value === undefined || value === "") return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric >= 0 ? numeric : null;
}

function finitePositive(value: string | number | null | undefined) {
  const numeric = finiteNonNegative(value);
  return numeric !== null && numeric > 0 ? numeric : null;
}
