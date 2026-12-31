import "server-only";
import { getTenantSqlClient } from "@/db/tenant-client";
import { contributionBrief } from "@/lib/cairn-v2/contribution-brief";
import type { TenantContext } from "@/lib/session-resolver-contract";
import type { EffectTrade, SavedContributionEffect } from "@/lib/contribution-effect";

/** One saved comparison and only its explicitly linked effective buys.
 * Opening the briefing never needs a valuation or a full ledger replay. */
export async function readContributionBrief(tenant: TenantContext, accountIds: string[]) {
  if (!accountIds.length) return null;
  const [, rows] = await getTenantSqlClient().transaction(tx => [
    tx.query("select set_config('app.current_user_id',$1,true)", [tenant.ownerUserId]),
    tx.query(`with recent as (
      select c.id,c.account_id,c.document,c.trade_ids
      from contribution_effects c join accounts a on a.id=c.account_id
        and a.canonical_owner_user_id=c.owner_user_id and a.is_active
      where c.owner_user_id=$1::uuid and c.account_id=any($2::uuid[])
      order by c.created_at desc,c.id limit 1
    )
    select r.id,r.account_id as "accountId",r.document,r.trade_ids as "tradeIds",
      (select coalesce(jsonb_agg(jsonb_build_object(
        'id',e.id,'accountId',e.account_id,'assetId',e.native_data#>>'{event,assetId}',
        'type',e.native_data#>>'{event,type}','at',e.native_data#>>'{event,at}',
        'currency',e.native_data#>>'{event,currency}','dateOnly',e.native_data#>>'{event,dateEvidence}' is not null
      )), '[]'::jsonb)
      from effective_native_ledger_entries e
      where e.canonical_owner_user_id=$1::uuid and e.account_id=r.account_id
        and e.id in (select jsonb_array_elements_text(r.trade_ids)::uuid)) as trades
    from recent r`, [tenant.ownerUserId, accountIds]),
  ], {readOnly:true});
  const latest = rows[0] as (SavedContributionEffect & {accountId:string; trades: EffectTrade[]}) | undefined;
  return latest ? contributionBrief(latest.accountId, latest, latest.trades) : null;
}
