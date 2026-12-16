import "server-only";

import {
  and,
  desc,
  eq,
  getTableColumns,
  inArray,
  isNull,
  or,
  type SQL,
} from "drizzle-orm";
import { cache } from "react";

import { db } from "@/db/client";
import { getPortfolioAnalysisScopeTargets } from "@/db/queries/portfolio-analysis-scope-targets";
import { loadUsablePortfolioFxRows } from "@/db/queries/portfolio-fx-rates";
import { loadPortfolioOpeningFx } from "@/db/queries/portfolio-opening-fx";
import { RECENT_FX_OBSERVATION_LIMIT, selectCurrentValuationFx } from "@/lib/market-data/current-valuation-fx";
import { resolveCurrentUsdKrwRate } from "@/lib/market-data/fx-rate-admission";
import {
  loadActiveTenantAllocationGroupBundle,
  type TenantAllocationGroupMemberRow,
  type TenantAllocationGroupRow,
} from "@/db/queries/tenant-group-reads";
import {
  loadLatestTenantPortfolioSettingsRows,
  type TenantPortfolioSettingsRow,
} from "@/db/queries/tenant-settings";
import {
  accounts,
  assets,
  fxRates,
  livePriceQuotes,
} from "@/db/schema";
import {
  buildPortfolioStructure,
  normalizeStructureAccount,
  type PortfolioStructureAccount,
  type PortfolioStructureIdentityScope,
  type PortfolioStructureResult,
} from "@/lib/portfolio-structure";
import { NAMED_PORTFOLIO_ACCOUNTS } from "@/lib/portfolio-account-scope";
import type { PortfolioAnalysisScope } from "@/lib/portfolio-analysis-scope";
import { normalizeTicker, uniqueStrings } from "@/lib/portfolio-math";
import type { TenantContext } from "@/lib/session-resolver-contract";

const INVESTMENT_ASSET_TYPES = new Set(["etf", "stock", "pension", "commodity"]);

export type ReadOnlyTenantPortfolioStructureOptions = {
  account?: string | string[] | null;
  tenantContext: TenantContext;
};

export async function getReadOnlyTenantPortfolioStructure({
  account,
  tenantContext,
}: ReadOnlyTenantPortfolioStructureOptions): Promise<PortfolioStructureResult> {
  const selectedAccount = normalizePortfolioStructureAccount(account);
  return loadReadOnlyTenantPortfolioStructure(
    tenantContext,
    selectedAccount,
  );
}

export async function getReadOnlyTenantPortfolioStructureForScope({
  scope,
  serviceDate,
  tenantContext,
}: {
  scope: PortfolioAnalysisScope;
  serviceDate: string;
  tenantContext: TenantContext;
}): Promise<PortfolioStructureResult> {
  const targets = await getPortfolioAnalysisScopeTargets({
    scope,
    serviceDate,
    tenantContext,
  });
  const assetScopePredicate = targets.includesAllOwnedAccounts
    ? undefined
    : combineScopePredicates([
        inArrayWhenPresent(accounts.id, targets.wholeAccountIds),
        inArrayWhenPresent(assets.id, targets.directAssetIds),
      ]);

  return loadTenantPortfolioStructureRows({
    assetScopePredicate,
    assetSelection: "preselected",
    identityScope:
      scope.kind === "account"
        ? "account_scoped"
        : "cross_account_exposure",
    namedAccountsOnly: false,
    selectedAccount: "all",
    tenantContext,
  });
}

const loadReadOnlyTenantPortfolioStructure = cache(
  loadTenantPortfolioStructure,
);

async function loadTenantPortfolioStructure(
  tenantContext: TenantContext,
  selectedAccount: PortfolioStructureAccount,
): Promise<PortfolioStructureResult> {
  return loadTenantPortfolioStructureRows({
    assetScopePredicate: undefined,
    assetSelection: "legacy_account_filter",
    identityScope:
      selectedAccount === "all"
        ? "cross_account_exposure"
        : "account_scoped",
    namedAccountsOnly: true,
    selectedAccount,
    tenantContext,
  });
}

async function loadTenantPortfolioStructureRows({
  assetScopePredicate,
  assetSelection,
  identityScope,
  namedAccountsOnly,
  selectedAccount,
  tenantContext,
}: {
  assetScopePredicate: SQL | null | undefined;
  assetSelection: "legacy_account_filter" | "preselected";
  identityScope: PortfolioStructureIdentityScope;
  namedAccountsOnly: boolean;
  selectedAccount: PortfolioStructureAccount;
  tenantContext: TenantContext;
}): Promise<PortfolioStructureResult> {
  const ownedAccountPredicates = activeOwnedAccountPredicates(
    tenantContext,
    namedAccountsOnly,
  );
  const asOf = new Date();
  const [assetRows, legacyGroupRows, latestFxRows, settingsRows] =
    await Promise.all([
      assetScopePredicate === null
        ? Promise.resolve([])
        : db
            .select({
              ...getTableColumns(assets),
              account: accounts.code,
            })
            .from(assets)
            .innerJoin(accounts, eq(assets.accountId, accounts.id))
            .where(
              and(
                ...ownedAccountPredicates,
                eq(assets.canonicalOwnerUserId, tenantContext.ownerUserId),
                isNull(assets.archivedAt),
                assetScopePredicate,
              ),
            ),
      loadActiveTenantAllocationGroupBundle(tenantContext),
      loadUsablePortfolioFxRows(RECENT_FX_OBSERVATION_LIMIT, {asOf, includeHistory:true}),
      loadLatestTenantPortfolioSettingsRows(tenantContext),
    ]);

  const selectedGroupIdByAssetId = new Map(
    assetRows.flatMap((asset) =>
      asset.groupId === null ? [] : [[asset.id, asset.groupId] as const],
    ),
  );
  const memberRows = legacyGroupRows.members.filter(
    (member) => selectedGroupIdByAssetId.get(member.assetId) === member.groupId,
  );

  return buildStructureFromRows({
    assetRows,
    groupRows: legacyGroupRows.groups,
    memberRows,
    latestFxRows,
    asOf,
    settingsRows,
    selectedAccount,
    assetSelection,
    identityScope,
  });
}

export function normalizePortfolioStructureAccount(
  account: string | string[] | null | undefined,
): PortfolioStructureAccount {
  const rawAccount = Array.isArray(account) ? account[0] : account;
  return normalizeStructureAccount(rawAccount);
}

async function buildStructureFromRows({
  assetRows,
  groupRows,
  memberRows,
  latestFxRows,
  asOf,
  settingsRows,
  selectedAccount,
  assetSelection = "legacy_account_filter",
  identityScope,
}: {
  assetRows: (typeof assets.$inferSelect)[];
  groupRows: readonly TenantAllocationGroupRow[];
  memberRows: readonly TenantAllocationGroupMemberRow[];
  latestFxRows: (typeof fxRates.$inferSelect)[];
  asOf: Date;
  settingsRows: readonly TenantPortfolioSettingsRow[];
  selectedAccount: PortfolioStructureAccount;
  assetSelection?: "legacy_account_filter" | "preselected";
  identityScope?: PortfolioStructureIdentityScope;
}) {
  const structureAssetRows = assetRows.filter((asset) =>
    INVESTMENT_ASSET_TYPES.has(asset.assetType ?? "etf"),
  );
  const [quoteRows, openingFx] = await Promise.all([
    loadLiveQuoteRows(structureAssetRows),
    structureAssetRows.some(asset => asset.currency === "USD") ? loadPortfolioOpeningFx(latestFxRows, asOf) : null,
  ]);
  const valuationFx = openingFx ?? selectCurrentValuationFx(latestFxRows, asOf);
  // Conflicting or stale market evidence cannot silently pick a different
  // portfolio value. Settings only apply when no shared evidence exists.
  const usdKrwRate = valuationFx ? Number(valuationFx.rate)
    : latestFxRows.length ? null : resolveCurrentUsdKrwRate([], settingsRows[0]?.usdKrwRate);

  return buildPortfolioStructure({
    assets: structureAssetRows,
    groups: [...groupRows],
    groupMembers: [...memberRows],
    liveQuotes: quoteRows,
    usdKrwRate,
    usdKrwObservedAt: valuationFx?.observedAt ?? null,
    selectedAccount,
    assetSelection,
    identityScope,
  });
}

async function loadLiveQuoteRows(
  assetRows: (typeof assets.$inferSelect)[],
): Promise<(typeof livePriceQuotes.$inferSelect)[]> {
  const tickers = uniqueStrings(
    assetRows
      .map((asset) => normalizeTicker(asset.ticker))
      .filter((ticker): ticker is string => Boolean(ticker)),
  );

  if (tickers.length === 0) return [];

  return db
    .select()
    .from(livePriceQuotes)
    .where(inArray(livePriceQuotes.ticker, tickers))
    .orderBy(
      desc(livePriceQuotes.fetchedAt),
      desc(livePriceQuotes.priceAsOf),
      desc(livePriceQuotes.updatedAt),
    )
    .limit(Math.max(100, tickers.length * 4));
}

function activeOwnedAccountPredicates(
  tenantContext: TenantContext,
  namedAccountsOnly: boolean,
) {
  const predicates = [
    eq(accounts.canonicalOwnerUserId, tenantContext.ownerUserId),
    eq(accounts.isActive, true),
  ];
  if (namedAccountsOnly) {
    predicates.push(inArray(accounts.code, NAMED_PORTFOLIO_ACCOUNTS));
  }
  return predicates;
}

function inArrayWhenPresent(column: typeof accounts.id, values: readonly string[]): SQL | null;
function inArrayWhenPresent(column: typeof assets.id, values: readonly string[]): SQL | null;
function inArrayWhenPresent(
  column: typeof accounts.id | typeof assets.id,
  values: readonly string[],
) {
  return values.length > 0 ? inArray(column, values) : null;
}

function combineScopePredicates(predicates: readonly (SQL | null)[]) {
  const available = predicates.filter((predicate): predicate is SQL => predicate !== null);
  if (available.length === 0) return null;
  if (available.length === 1) return available[0];
  return or(...available) ?? null;
}
