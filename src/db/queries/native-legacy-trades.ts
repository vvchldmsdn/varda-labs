import { investmentEventKey } from "@/lib/native-investment-basis";
import { loadNativeInvestmentBasis } from "./native-investment-basis";
import "server-only";
import { getTenantSqlClient } from "@/db/tenant-client";
import type { TenantContext } from "@/lib/session-resolver-contract";
import type { eventLedgerEntries } from "@/db/schema";
import { projectNativeHoldingCosts, projectNativeLegacyTrade } from "@/lib/native-legacy-trade-projection";
import type { NativePortfolioState } from "@/lib/native-portfolio-ledger";

type NativeReadBoundary = { asOf?: Date; boundary?: "before" | "inclusive"; accountIds?: readonly string[];
  investment?: boolean; investmentBasis?: Awaited<ReturnType<typeof loadNativeInvestmentBasis>> };

/** Read current cost lots, or the effective state at a requested valuation
 * boundary (exclusive by default). Never fill history with today's state. */
export async function loadNativeHoldingCosts(tenant: TenantContext, options: NativeReadBoundary = {}) {
  const asOf = options.asOf?.toISOString() ?? null;
  const result = await getTenantSqlClient().transaction(tx => [
    tx.query("select set_config('app.current_user_id',$1,true)", [tenant.ownerUserId]),
    tx.query(`select a.id as "accountId",a.code as account,
      case when $2::timestamptz is null then a.native_state else prior.state end as state,
      coalesce((select jsonb_agg(jsonb_build_object('id',h.id,'currency',h.currency))
        from assets h where h.account_id=a.id and h.canonical_owner_user_id=$1::uuid),'[]'::jsonb) as assets
      from accounts a
      left join lateral (
        select e.native_data->'state' as state from effective_native_ledger_entries e
        where $2::timestamptz is not null and e.account_id=a.id and e.canonical_owner_user_id=$1::uuid
          and ((e.native_data->'event'->>'at')::timestamptz<$2::timestamptz
            or ($3::boolean and (e.native_data->'event'->>'at')::timestamptz=$2::timestamptz))
        order by e.native_sequence desc limit 1
      ) prior on true
      where a.canonical_owner_user_id=$1::uuid and a.is_active and a.native_state is not null
        ${options.accountIds ? "and a.id=any($4::uuid[])" : ""}
        and ($2::timestamptz is null or (a.native_state->>'startedAt')::timestamptz<$2::timestamptz
          or ($3::boolean and (a.native_state->>'startedAt')::timestamptz=$2::timestamptz))
      order by a.id limit 201`, [tenant.ownerUserId, asOf, options.boundary === "inclusive", ...(options.accountIds ? [options.accountIds] : [])]),
  ], { readOnly: true });
  if (result[1].length > 200) throw new Error("native_holding_cost_scope_too_large");
  const investment = options.investmentBasis ?? await loadNativeInvestmentBasis(tenant, asOf ?? undefined, options.boundary === "inclusive");
  return result[1].flatMap(row => {
    if (!row.state) throw new Error("native_holding_cost_state_missing");
    return projectNativeHoldingCosts({ accountId: String(row.accountId), account: String(row.account),
      state: row.state as NativePortfolioState, assets: row.assets as { id: string; currency: string }[], asOf, boundary: options.boundary }).map(cost => { const current = investment.find(a => a.accountId === row.accountId && a.sourceSequence === (row.state as NativePortfolioState).sequence)?.positions.find(p => p.assetId === cost.assetId && p.currency === cost.currency && p.quantity === cost.quantity); return { ...cost, costKrw: current?.costKrw ?? null }; });
  });
}

/** Read the revision-aware ledger, including archived holdings. Never rewrite
 * owner data to make an older reader understand a newly recorded transaction. */
export async function loadNativeLegacyTrades(tenant: TenantContext, options: NativeReadBoundary = {}) {
  const asOf = options.asOf?.toISOString() ?? null;
  const result = await getTenantSqlClient().transaction(tx => [
    tx.query("select set_config('app.current_user_id',$1,true)", [tenant.ownerUserId]),
    tx.query(`select e.id,e.account_id as "accountId",e.native_data as data,e.recorded_at as "recordedAt",
      origin.recorded_at as "enteredAt",origin.native_sequence as "originalSequence",a.native_state->>'sequence' as "accountSequence",
      a.code,a.name as "accountName",a.sort_order as "accountSortOrder",
      h.id as "assetId",h.name,h.ticker,h.legacy_base44_id as "legacyBase44Id"
      from effective_native_ledger_entries e
      left join event_ledger_entries origin on origin.canonical_owner_user_id=e.canonical_owner_user_id
        and origin.account_id=e.account_id and origin.native_operation_id=e.native_operation_id and origin.native_data is not null and not origin.is_sample
      join accounts a on a.id=e.account_id and a.canonical_owner_user_id=e.canonical_owner_user_id
      join assets h on h.id::text=e.native_data->'event'->>'assetId'
        and h.account_id=a.id and h.canonical_owner_user_id=e.canonical_owner_user_id
      where e.canonical_owner_user_id=$1::uuid and a.is_active
        ${options.accountIds ? "and a.id=any($4::uuid[])" : ""}
        and e.native_data->'event'->>'type' in ('buy','sell')
        and ($2::timestamptz is null or (e.native_data->'event'->>'at')::timestamptz<$2::timestamptz
          or ($3::boolean and (e.native_data->'event'->>'at')::timestamptz=$2::timestamptz))
      order by e.recorded_at,e.native_sequence limit 10001`, [tenant.ownerUserId, asOf, options.boundary === "inclusive", ...(options.accountIds ? [options.accountIds] : [])]),
  ], { readOnly: true });
  if (result[1].length > 10000) throw new Error("native_trade_history_too_large");
  const investment = options.investment ? options.investmentBasis ?? await loadNativeInvestmentBasis(tenant, asOf ?? undefined, options.boundary === "inclusive") : [];
  return result[1].flatMap(row => {
    const projected = projectNativeLegacyTrade(row as Parameters<typeof projectNativeLegacyTrade>[0], {
      id: String(row.accountId), code: String(row.code),
      assets: [{ id: String(row.assetId), name: String(row.name), ticker: row.ticker as string | null, legacyBase44Id: row.legacyBase44Id as string | null }],
    });
    if (!projected) throw new Error("native_trade_projection_unavailable");
    let executionSource;
    if (options.investment) {
      const accountBasis = investment.find(a => a.accountId === row.accountId);
      if (row.accountSequence != null && accountBasis && Number(row.accountSequence) !== accountBasis.ledgerSequence) {
        throw new Error("investment_state_changed");
      }
      const basis = accountBasis?.trades.find(t => t.id === row.id && t.eventKey === investmentEventKey(projected.nativeData.event as import("@/lib/native-portfolio-ledger").NativeEvent));
      executionSource = basis?.executionSource;
      projected.amountKrw = basis?.amountKrw ?? null;
      projected.nativeRemainingCostKrw = basis?.remainingCostKrw ?? null;
      projected.afterValue.trade_metrics.disposed_cost_krw = basis?.costKrw ?? null;
      projected.afterValue.trade_metrics.realized_pnl_krw = basis?.realizedPnlKrw ?? null;
      projected.afterValue.trade_metrics.native_cost_basis_status = basis?.costKrw != null ? "available" : "unavailable";
      projected.nativeCostBasisStatus = projected.afterValue.trade_metrics.native_cost_basis_status;
    }
    const time = new Date(String(row.recordedAt));
    return [{ legacyBase44Id: null, canonicalOwnerUserId: tenant.ownerUserId,
      ruleVersion: "native_legacy_read_v1", brokerRecoveryBatchId: null, brokerRecoveryData: null,
      brokerRecoveryAssetId: null, nativeSequence: null, nativeOperationId: null,
      groupId: null, legacyGroupId: null, groupName: null, correctsEventId: null, legacyCorrectsEventId: null,
      source: "native_ledger_v1", description: null, isSample: false, base44CreatedAt: null, base44UpdatedAt: null,
      updatedAt: time, ...projected, executionSource, recordedAt: time,
      createdAt: row.enteredAt ? new Date(String(row.enteredAt)) : time, originalSequence: row.originalSequence,
      beforeValue: JSON.stringify(projected.beforeValue), afterValue: JSON.stringify(projected.afterValue),
      accountName: String(row.accountName), accountSortOrder: Number(row.accountSortOrder),
    } as typeof eventLedgerEntries.$inferSelect & Pick<typeof projected, "nativeProjection" | "nativeCostBasisStatus" | "nativeRemainingCostKrw"> & { accountName: string; accountSortOrder: number }];
  });
}
