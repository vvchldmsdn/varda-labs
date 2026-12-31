import "server-only";
import { hash } from "node:crypto";
import { personalObservations } from "@/lib/investment-lab-personal-history";
import { CANONICAL_REVIEW_RULE } from "@/lib/cairn-v2/canonical-close";
import { brokerRecoverySnapshotPredicate } from "@/db/queries/broker-recovery-snapshot-scope";

import { and, asc, eq, isNotNull, isNull, or, sql } from "drizzle-orm";
import { loadLabNativeCutoffs, loadLabNativeEvents } from "./investment-lab-native-events";

import { db } from "@/db/client";
import { loadTenantPortfolioGroupMemberships } from "@/db/queries/tenant-group-reads";
import {
  accounts,
  assets,
  dailyPortfolioSnapshots,
  dailyPositionSnapshots,
  eventLedgerEntries,
} from "@/db/schema";
import {
  buildInvestmentLabAnalysisScopeEvidence,
  type InvestmentLabAnalysisScopeEvidence,
} from "@/lib/investment-lab-analysis-scope";
import {
  buildInvestmentLabHistoricalAccountConsensus,
  resolveInvestmentLabEventAccount,
} from "@/lib/investment-lab-event-account";
import { attachBase44ImportedTickerEvidence } from "@/lib/investment-lab-special-holding-authority";
import { holdingsPortfolioSql } from "@/lib/portfolio-presentation-policy";
import { labCloseRevisionSql } from "@/lib/snapshots/holdings-revision-policy";
import type { PortfolioAnalysisScope } from "@/lib/portfolio-analysis-scope";
import type { InvestmentLabPeriodRequest } from "@/lib/investment-lab-period-selection";
import { isRiskDate } from "@/lib/portfolio-risk-calendar";
import type { TenantContext } from "@/lib/session-resolver-contract";

export async function getReadOnlyTenantInvestmentLabAnalysisScopeEvidence({
  scope,
  tenantContext,
  includeEffectiveNativeTrades = false,
  period, personalOnly=false, reviewedHoldings=false,
}: {
  personalOnly?: boolean;
  reviewedHoldings?: boolean;
  scope: PortfolioAnalysisScope;
  tenantContext: TenantContext;
  includeEffectiveNativeTrades?: boolean;
  period?: InvestmentLabPeriodRequest;
}): Promise<InvestmentLabAnalysisScopeEvidence> {
  const readNative = includeEffectiveNativeTrades;
  const startDate = period?.startServiceDate;
  const endDate = period?.endServiceDate;
  const bounded = typeof startDate === "string" && typeof endDate === "string" &&
    isRiskDate(startDate) && isRiskDate(endDate) && startDate <= endDate;
  const dayBefore = bounded ? new Date(Date.parse(startDate)-86400000).toISOString().slice(0,10) : undefined;
  // Read revision markers before the valuation queries. Recheck them with
  // the effective ledger so a concurrent correction cannot mix generations.
  const ownedAccounts = await db
      .select({
        id: accounts.id,
        code: accounts.code,
        isActive: accounts.isActive,
        // A regular close can prove its daily return on its own, but the
        // cumulative series needs an approved anchor and every intervening link.
        ...(readNative && personalOnly && dayBefore ? {
          reviewStart: sql<string | null>`(select max(s.snapshot_date)::text
            from daily_portfolio_snapshots s where s.account_id="accounts".id
              and s.canonical_owner_user_id=${tenantContext.ownerUserId} and not s.is_sample
              and s.source='varda_manual_daily_snapshot' and s.rule_version=${CANONICAL_REVIEW_RULE}
              and s.snapshot_date<=${dayBefore}::date)`,
        } : {}),
        ...(readNative ? {
          // A stale or excluded close still proves this account already existed.
          firstRecord: sql<string|null>`least(
            (select min(s.snapshot_date) from daily_portfolio_snapshots s where s.account_id="accounts".id and s.canonical_owner_user_id=${tenantContext.ownerUserId} and not s.is_sample),
            (select min(e.event_date) from event_ledger_entries e where e.account_id="accounts".id and e.canonical_owner_user_id=${tenantContext.ownerUserId}
              and not e.is_sample and e.native_data is null and e.event_type in ('buy','sell')))::text`,
          sequence: sql<number>`coalesce((${accounts.nativeState}->>'sequence')::int,-1)`,
          hasNative: sql<boolean>`${accounts.nativeState} is not null`,
          revision: sql<number>`coalesce((select max(r.marker_sequence) from public.native_ledger_revisions r
            where r.canonical_owner_user_id=${tenantContext.ownerUserId} and r.account_id="accounts"."id"),0)::int`,
          cutoffStart: sql<string | null>`case when not ${sql.raw(holdingsPortfolioSql("accounts"))} then
            (((${accounts.nativeState}->>'startedAt')::timestamptz at time zone 'Asia/Seoul' - interval '7 hours')::date+1)::text end`,
          emptySince: sql<string | null>`case when ${accounts.nativeState}->>'accountId'="accounts"."id"::text
            and jsonb_typeof(${accounts.nativeState}->'positions')='array' and not exists (
              select 1 from jsonb_array_elements(${accounts.nativeState}->'positions') p
              where (p->>'quantity')::numeric is distinct from 0)
            then (((${accounts.nativeState}->>'at')::timestamptz at time zone 'Asia/Seoul' - interval '7 hours')::date+1)::text end`,
          invested: sql<boolean>`exists (select 1 from public.assets h where h.canonical_owner_user_id=${tenantContext.ownerUserId}
            and h.account_id="accounts"."id" and h.archived_at is null and (h.quantity>0 or h.fractional_krw_value>0))`,
        } : {}),
        ...(readNative && scope.kind === "portfolio_group" ? {groupAssets: sql<string[]>`array(
          select m.asset_id::text from public.portfolio_group_asset_memberships m
          join public.assets h on h.id=m.asset_id and h.canonical_owner_user_id=m.canonical_owner_user_id
          where m.canonical_owner_user_id=${tenantContext.ownerUserId} and m.portfolio_group_id=${scope.portfolioGroupId}
            and h.account_id="accounts"."id")`} : {}),
      })
      .from(accounts)
      .where(and(eq(accounts.canonicalOwnerUserId, tenantContext.ownerUserId),
        (personalOnly || readNative) && scope.kind==="account" ? eq(accounts.id,scope.accountId) : undefined,
        readNative && scope.kind==="all" ? eq(accounts.isActive,true) : undefined));
  const memberships = await (
    scope.kind === "portfolio_group"
      ? loadTenantPortfolioGroupMemberships({
          mode: "all",
          portfolioGroupId: scope.portfolioGroupId,
          tenantContext,
        })
      : Promise.resolve(
          Object.freeze({
            accountMemberships: Object.freeze([]),
            assetMemberships: Object.freeze([]),
          }),
        ));
  const selectedIds = ownedAccounts.filter(a=>scope.kind==="all" ? a.isActive :
    scope.kind==="account" ? a.id===scope.accountId :
    a.groupAssets?.length || memberships.accountMemberships.some(m=>m.targetId===a.id)).map(a=>a.id);
  const earlier = ownedAccounts.flatMap(a=>dayBefore && a.reviewStart && a.reviewStart<dayBefore && selectedIds.includes(a.id)
    ? [{id:a.id, first:a.reviewStart}] : []);
  const previousStart = dayBefore && earlier.reduce((first,a)=>a.first<first ? a.first : first,dayBefore);
  const anchorByAccount = earlier.length
    ? sql`${JSON.stringify(Object.fromEntries(earlier.map(a=>[a.id,a.first])))}::jsonb` : undefined;
  const directAssetIds = memberships.assetMemberships.map(m => m.targetId);
  const restrict = (table: typeof dailyPositionSnapshots | typeof dailyPortfolioSnapshots) => {
    const scoped = sql`${table.accountId}=any(${sql.param(selectedIds)}::uuid[])`;
    if (personalOnly) return sql`${scoped}
      and ${table.snapshotDate} between ${previousStart ?? "0001-01-01"}::date and ${bounded?endDate:"9999-12-31"}::date
      ${anchorByAccount ? sql`and ${table.snapshotDate}>=coalesce((${anchorByAccount}->>${table.accountId}::text)::date,${dayBefore}::date)` : sql``}`;
    // Direct asset membership may refer to a different historical account.
    // Keep its full basket and provenance for close verification. Account-only
    // comparisons still need owner-wide legacy identities for ticker conflicts
    // and event-account consensus, including evidence outside the period.
    if (!readNative || directAssetIds.length) return undefined;
    return table === dailyPositionSnapshots ? or(scoped, isNotNull(dailyPositionSnapshots.legacyAssetId)) : scoped;
  };
  // Rank before narrowing. Removing an unrelated account must not reorder a
  // same-day legacy row relative to an effective native or reviewed trade.
  const orderedEvents = db.select({
    sequence: sql<number>`row_number() over (order by ${eventLedgerEntries.eventDate},
      ${eventLedgerEntries.recordedAt} asc nulls last, ${eventLedgerEntries.createdAt},
      ${eventLedgerEntries.legacyBase44Id} asc nulls last, ${eventLedgerEntries.id})`.mapWith(Number).as("ledger_order"),
    accountId: eventLedgerEntries.accountId,
    assetId: eventLedgerEntries.assetId,
    account: eventLedgerEntries.account,
    beforeValue: eventLedgerEntries.beforeValue,
    afterValue: eventLedgerEntries.afterValue,
    legacyAssetId: eventLedgerEntries.legacyAssetId,
    assetName: eventLedgerEntries.assetName,
    eventDate: eventLedgerEntries.eventDate,
    eventType: eventLedgerEntries.eventType,
    amountKrw: eventLedgerEntries.amountKrw,
    quantityDelta: eventLedgerEntries.quantityDelta,
    price: eventLedgerEntries.price,
    fxRate: eventLedgerEntries.fxRate,
    correctsEventId: eventLedgerEntries.correctsEventId,
    legacyCorrectsEventId: eventLedgerEntries.legacyCorrectsEventId,
  }).from(eventLedgerEntries)
    .innerJoin(accounts, eq(eventLedgerEntries.accountId, accounts.id))
    .where(and(
      eq(accounts.canonicalOwnerUserId, tenantContext.ownerUserId),
      eq(eventLedgerEntries.isSample, false),
      readNative ? isNull(eventLedgerEntries.nativeData) : undefined,
    )).as("owned_events");
  const [positionRows,eventRows,provenanceRows] = await Promise.all([
    db
      .select({
        snapshotDate: dailyPositionSnapshots.snapshotDate,
        assetId: dailyPositionSnapshots.assetId,
        legacyAssetId: dailyPositionSnapshots.legacyAssetId,
        accountId: dailyPositionSnapshots.accountId,
        account: dailyPositionSnapshots.account,
        source: dailyPositionSnapshots.source,
        ticker: dailyPositionSnapshots.ticker,
        assetName: dailyPositionSnapshots.assetName,
        market: dailyPositionSnapshots.market,
        currency: dailyPositionSnapshots.currency,
        assetType: dailyPositionSnapshots.assetType,
        quantity: dailyPositionSnapshots.quantity,
        marketValueKrw: dailyPositionSnapshots.marketValueKrw,
        priceSource: dailyPositionSnapshots.priceSource,
        priceBasis: dailyPositionSnapshots.priceBasis,
        ...(readNative ? {unitPrice: dailyPositionSnapshots.unitPrice, markFx: dailyPositionSnapshots.fxRate} : {}),
        currentPrice: dailyPositionSnapshots.currentPrice,
        priceDate: dailyPositionSnapshots.priceDate,
        referenceDate: dailyPositionSnapshots.referenceDate,
        capturedAt: dailyPositionSnapshots.capturedAt,
        identityKey: dailyPositionSnapshots.legacyAssetId,
      })
      .from(dailyPositionSnapshots)
      .where(
        and(
          eq(
            dailyPositionSnapshots.canonicalOwnerUserId,
            tenantContext.ownerUserId,
          ),
          restrict(dailyPositionSnapshots),
          eq(dailyPositionSnapshots.isSample, false),
          brokerRecoverySnapshotPredicate("daily_position_snapshots"),
        ),
      )
      .orderBy(
        asc(dailyPositionSnapshots.snapshotDate),
        asc(dailyPositionSnapshots.account),
        asc(dailyPositionSnapshots.source),
        sql`${dailyPositionSnapshots.ticker} asc nulls last`,
        asc(dailyPositionSnapshots.assetName),
      ),
    personalOnly ? Promise.resolve([]) : db
      .select({
        sequence: orderedEvents.sequence,
        accountId: orderedEvents.accountId,
        assetId: orderedEvents.assetId,
        account: orderedEvents.account,
        beforeValue: orderedEvents.beforeValue,
        afterValue: orderedEvents.afterValue,
        legacyAssetId: orderedEvents.legacyAssetId,
        assetName: orderedEvents.assetName,
        assetAccount: assets.account,
        eventDate: orderedEvents.eventDate,
        eventType: orderedEvents.eventType,
        amountKrw: orderedEvents.amountKrw,
        quantityDelta: orderedEvents.quantityDelta,
        price: orderedEvents.price,
        fxRate: orderedEvents.fxRate,
        assetCurrency: assets.currency,
        market: assets.market,
        currency: assets.currency,
        assetType: assets.assetType,
        correctsEventId: orderedEvents.correctsEventId,
        legacyCorrectsEventId: orderedEvents.legacyCorrectsEventId,
      })
      .from(orderedEvents)
      .leftJoin(
        assets,
        and(
          eq(orderedEvents.assetId, assets.id),
          eq(assets.canonicalOwnerUserId, tenantContext.ownerUserId),
        ),
      )
      .where(readNative ? or(
        sql`${orderedEvents.accountId}=any(${sql.param(selectedIds)}::uuid[])`,
        directAssetIds.length ? sql`${orderedEvents.assetId}=any(${sql.param(directAssetIds)}::uuid[])` : undefined,
      ) : undefined)
      .orderBy(asc(orderedEvents.sequence)),
    db
      .select({
        snapshotDate: dailyPortfolioSnapshots.snapshotDate,
        accountId: dailyPortfolioSnapshots.accountId,
        account: dailyPortfolioSnapshots.account,
        cashValue: dailyPortfolioSnapshots.cashValue,
        fxRate: dailyPortfolioSnapshots.fxRate,
        usdKrw: dailyPortfolioSnapshots.usdKrw,
        source: dailyPortfolioSnapshots.source,
        ruleVersion: dailyPortfolioSnapshots.ruleVersion,
        ...(readNative ? {
          numAssets: dailyPortfolioSnapshots.numAssets, totalMarketValue:dailyPortfolioSnapshots.totalMarketValue,
          snapshotId: dailyPortfolioSnapshots.id,
          closeRevision: sql<number>`case when ${dailyPortfolioSnapshots.accountId}=any(${sql.param(selectedIds)}::uuid[])
            then ${sql.raw(labCloseRevisionSql())} else -1 end`.mapWith(Number),
          receipt:personalOnly ? sql<unknown>`${dailyPortfolioSnapshots.closingPerformance} - 'reviewedTrades'`
            : sql<unknown>`${dailyPortfolioSnapshots.closingPerformance}`,
        } : {}),
        ...(readNative ? {cutoffId: sql<string | null>`case when ${dailyPortfolioSnapshots.nativeEvidence} is not null
          then ${dailyPortfolioSnapshots.id} end`} : {}),
      })
      .from(dailyPortfolioSnapshots)
      .where(
        and(
          eq(
            dailyPortfolioSnapshots.canonicalOwnerUserId,
            tenantContext.ownerUserId,
          ),
          restrict(dailyPortfolioSnapshots),
          eq(dailyPortfolioSnapshots.isSample, false),
          brokerRecoverySnapshotPredicate("daily_portfolio_snapshots"),
          isNotNull(dailyPortfolioSnapshots.accountId),
          readNative ? sql`(${dailyPortfolioSnapshots.nativeEvidence} is null or (
            ${dailyPortfolioSnapshots.nativeEvidence}#>>'{frame,boundary}'='before'
            and not exists (select 1 from public.native_ledger_revisions r
              where r.canonical_owner_user_id="daily_portfolio_snapshots"."canonical_owner_user_id"
              and r.account_id="daily_portfolio_snapshots"."account_id"
              and r.marker_sequence>coalesce(("daily_portfolio_snapshots"."native_evidence"->>'revision')::int,0)
              and r.affected_at<("daily_portfolio_snapshots"."native_evidence"#>>'{frame,at}')::timestamptz)
          ))` : undefined,
        ),
      ),
  ]);

  const importedPositionRows = attachBase44ImportedTickerEvidence(
    positionRows,
  );
  const historicalConsensus = buildInvestmentLabHistoricalAccountConsensus(
    importedPositionRows.flatMap((row) =>
      row.legacyAssetId
        ? [{ legacyAssetId: row.legacyAssetId, account: row.account }]
        : [],
    ),
  );
  const nativeAccounts = ownedAccounts.filter(account =>
    readNative && account.hasNative && (account.isActive || scope.kind === "portfolio_group") &&
    (scope.kind === "all" || (scope.kind === "account" ? account.id === scope.accountId :
      account.groupAssets?.length || memberships.accountMemberships.some(m => m.targetId === account.id))),
  );
  const directMemberships = memberships.assetMemberships.flatMap(m => ownedAccounts
    .filter(account => account.groupAssets?.includes(m.targetId))
    .map(account => ({ ...m, targetId: account.id })));
  const expectedMemberships = [...memberships.accountMemberships, ...directMemberships];
  const cutoffStarts = new Map(nativeAccounts.map(account => [account.id, account.cutoffStart]));
  const cutoffIds = provenanceRows.flatMap(row => {
    if (!row.cutoffId || !row.accountId) return [];
    if (bounded && (row.snapshotDate < previousStart! || row.snapshotDate > endDate)) return [];
    const start = cutoffStarts.get(row.accountId);
    if (!start || start > row.snapshotDate) return [];
    if (scope.kind === "portfolio_group" && !expectedMemberships.some(m => m.targetId === row.accountId &&
      m.validFrom <= row.snapshotDate && (!m.validTo || row.snapshotDate < m.validTo))) return [];
    return [row.cutoffId];
  });
  const selectedAccounts = ownedAccounts.filter(a=>scope.kind==="all" ? a.isActive :
    scope.kind==="account" ? a.id===scope.accountId : expectedMemberships.some(m=>m.targetId===a.id));
  const reviewedIds = [...new Set(provenanceRows.flatMap(row=>row.accountId && row.ruleVersion===CANONICAL_REVIEW_RULE &&
    selectedAccounts.some(a=>a.id===row.accountId) ? [row.accountId] : []))];
  const [approvals, cutoffs] = await Promise.all([
    readNative && reviewedIds.length ? import("./account-history-review").then(m=>m.readApprovedLabHistory(
      tenantContext,reviewedIds,personalOnly && previousStart ? previousStart : "0001-01-01",personalOnly && bounded ? endDate : "9999-12-31", !personalOnly)) : new Map(),
    cutoffIds.length ? loadLabNativeCutoffs(tenantContext, cutoffIds, scope.kind === "portfolio_group") : [],
  ]);
  // Check the revision after all pages have been read.
  const nativeEvents =
    !personalOnly && nativeAccounts.length ? await loadLabNativeEvents(tenantContext, nativeAccounts.map(a => a.id),
      nativeAccounts.map(a => ({ id: a.id, revision: a.revision ?? 0 })), scope.kind === "portfolio_group") : [];

  const stored = new Map(provenanceRows.map(r=>[r.snapshotId,r]));
  const earliest = new Map<string,string>();
  for(const event of nativeEvents) if (event.accountId && ["buy","sell"].includes(event.eventType) &&
    (earliest.get(event.accountId) ?? "9999-12-31")>event.eventDate) earliest.set(event.accountId,event.eventDate);
  return buildInvestmentLabAnalysisScopeEvidence({
    scope,
    accounts: ownedAccounts,
    accountMemberships: memberships.accountMemberships,
    directMemberships,
    assetMemberships: memberships.assetMemberships,
    requireDailyCoverage: readNative,
    comparisonApprovals: readNative && (!personalOnly || reviewedHoldings) ? approvals : undefined,
    holdingsOnly: personalOnly && reviewedHoldings,
    observe: readNative ? (marks,selected,rows,whole)=>{
      const starts=new Map(selectedAccounts.map(a=>[a.id,
        a.cutoffStart ?? [a.firstRecord,earliest.get(a.id)].filter((v):v is string=>!!v).sort()[0] ??
          (a.invested ? "0001-01-01" : "9999-12-31")]));
      const expectedAccount=(id:string,date:string)=>{
        const account=selectedAccounts.find(a=>a.id===id);
        if (!account) return true;
        if (account.cutoffStart && date<account.cutoffStart) return false;
        // A verified empty ledger has no invested assets. Do not infer cash,
        // or a zero value before the liquidation, from an archived identity.
        return !account.cutoffStart || !account.emptySince || !!account.invested || date<account.emptySince;
      };
      const history = personalObservations({marks,selected,rows,whole,approvals,
        requireReviewRevision:personalOnly && reviewedHoldings,
        from:bounded ? startDate : undefined, to:bounded ? endDate : undefined,
        expected:date=>scope.kind==="portfolio_group" ? expectedMemberships.filter(m=>m.validFrom<=date &&
          (!m.validTo || m.validTo>date) && expectedAccount(m.targetId,date)).map(m=>m.targetId) :
          selectedAccounts.filter(a=>scope.kind==="account" || (starts.get(a.id) ?? "9999-12-31")<=date)
            .filter(a=>expectedAccount(a.id,date)).map(a=>a.id)});
      const revision=hash("sha256",JSON.stringify([scope.key,
        selectedAccounts.map(a=>[a.id,a.revision,a.sequence]).sort(),[...approvals.values()].map(a=>a.hash).sort(),history]));
      return {...history,revision};
    } : undefined,
    positions: [...importedPositionRows.map((row) => {
      const { identityKey, ...position } = row;
      void identityKey;
      return position;
    }), ...cutoffs.flatMap(row => row.positions)],
    provenanceRows: [...provenanceRows.flatMap((row) =>
      row.accountId && !row.cutoffId
        ? [
            {
              snapshotDate: row.snapshotDate,
              accountId: row.accountId,
              account: row.account,
              cashValue: row.cashValue,
              usdKrw: row.usdKrw ?? row.fxRate,
              source: row.source,
              ruleVersion: row.ruleVersion,
              numAssets: row.numAssets,
              snapshotId: row.snapshotId, closeRevision: row.closeRevision, totalMarketValue: row.totalMarketValue, receipt: row.receipt,
            },
          ]
        : [],
    ), ...cutoffs.map(row => {
      const saved=stored.get(row.snapshotId);
      return {...row.provenance,snapshotId:row.snapshotId,receipt:saved?.receipt,closeRevision:saved?.closeRevision};
    })],
    events: [...eventRows.map((row) => ({
      accountId: row.accountId,
      assetId: row.assetId,
      legacyAssetId: row.legacyAssetId,
      account: resolveInvestmentLabEventAccount(
        row,
        historicalConsensus,
      ).account,
      eventDate: row.eventDate,
      eventType: row.eventType,
      sequence: row.sequence,
      amountKrw: row.amountKrw,
      quantityDelta: row.quantityDelta,
      price: row.price,
      fxRate: row.fxRate,
      assetCurrency: row.assetCurrency,
      isCorrection:
        row.correctsEventId !== null || row.legacyCorrectsEventId !== null,
      assetName: row.assetName,
      market: row.market,
      currency: row.currency,
      assetType: row.assetType,
    })), ...nativeEvents],
  });
}
