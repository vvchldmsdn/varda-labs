import "server-only";
import { and, asc, eq, gte, lte } from "drizzle-orm";
import { db } from "@/db/client";
import { fxRates } from "@/db/schema";
import { getTenantSqlClient } from "@/db/tenant-client";
import { projectLabCutoff } from "@/lib/investment-lab-cutoff";
import type { TenantContext } from "@/lib/session-resolver-contract";
import { LAB_TRADE_FX_AGE_MS, projectLabNativeEvents, type LabEffectiveEvent } from "@/lib/investment-lab-native-events";

// Fetch only the surviving daily frames selected by the scoped provenance
// query. Bound both row count and total JSON size before returning payloads.
export async function loadLabNativeCutoffs(tenant: TenantContext, ids: readonly string[], historicalGroup = false) {
  if (ids.length>10000) throw new Error("lab_cutoff_limit");
  if (new Set(ids).size!==ids.length) throw new Error("lab_cutoff_incomplete");
  const result: (ReturnType<typeof projectLabCutoff> & {snapshotId:string})[]=[];
  // Pin the ordered selection to immutable row ids. Revalidate the ledger
  // markers after the final page, before combining with effective trades.
  for (let offset=0;offset<ids.length;offset+=250) {
    const page=ids.slice(offset,offset+250);
    result.push(...await readCutoffPage(tenant,page,historicalGroup));
  }
  return result;
}
async function readCutoffPage(tenant:TenantContext, ids:readonly string[], historicalGroup:boolean):Promise<(ReturnType<typeof projectLabCutoff> & {snapshotId:string})[]> {
  const [, records] = await getTenantSqlClient().transaction(tx => [
    tx.query("select set_config('app.current_user_id',$1,true)", [tenant.ownerUserId]),
    tx.query(`with frames as materialized (
      select s.id, s.account_id as "accountId",a.code as account,s.snapshot_date::text as "snapshotDate",
        s.source,s.rule_version as "ruleVersion",s.native_evidence as "nativeEvidence"
      from daily_portfolio_snapshots s join accounts a
        on a.id=s.account_id and a.canonical_owner_user_id=s.canonical_owner_user_id
      where s.canonical_owner_user_id=$1::uuid and s.id=any($2::uuid[]) and (a.is_active or $3::boolean)
        and not s.is_sample and s.native_evidence is not null
    ) select * from frames where (select sum(octet_length("nativeEvidence"::text)) from frames)<=16777216`,
    [tenant.ownerUserId, ids, historicalGroup]),
  ], { isolationLevel: "RepeatableRead", readOnly: true });
  if (!records.length && ids.length>1) {
    const half=Math.floor(ids.length/2);
    return [...await readCutoffPage(tenant,ids.slice(0,half),historicalGroup),
      ...await readCutoffPage(tenant,ids.slice(half),historicalGroup)];
  }
  const returned=new Set(records.map(row=>String(row.id)));
  if (records.length !== ids.length || ids.some(id=>!returned.has(id))) throw new Error("lab_cutoff_incomplete");
  return records.map(row => ({
    ...projectLabCutoff(tenant.ownerUserId, row as Parameters<typeof projectLabCutoff>[1]),snapshotId:String(row.id),
  }));
}

// The effective view applies the latest revision plus later events. Select the
// economic event only. Request payloads and full account states stay private.
const EFFECTIVE_EVENTS_SQL = `select a.id as "accountId", a.code as account, e.native_sequence as sequence,
  case when ev.value->>'type' in ('buy','sell') then ev.value - 'memo' - 'source'
       else jsonb_build_object('type',ev.value->>'type','at',ev.value->>'at') end as event,
  h.id as "linkedAssetId", h.legacy_base44_id as "legacyAssetId", h.name as "assetName",
  h.market, h.asset_type as "assetType"
  from effective_native_ledger_entries e
  join accounts a on a.id=e.account_id and a.canonical_owner_user_id=e.canonical_owner_user_id
  cross join lateral (select e.native_data->'event' as value) ev
  left join assets h on h.id::text=ev.value->>'assetId' and h.account_id=e.account_id
    and h.canonical_owner_user_id=e.canonical_owner_user_id
  where e.canonical_owner_user_id=$1::uuid and (a.is_active or $3::boolean) and a.id=any($2::uuid[])
  order by e.account_id,e.native_sequence,e.id limit 10001`;

export async function loadLabNativeEvents(tenant: TenantContext, accounts: string | readonly string[],
  expected?: readonly { id: string; revision: number }[], historicalGroup = false) {
  const accountIds = new Set(typeof accounts === "string" ? [accounts] : accounts);
  if (!accountIds.size) return [];
  const [, records, changed] = await getTenantSqlClient().transaction(tx => [
    tx.query("select set_config('app.current_user_id',$1,true)", [tenant.ownerUserId]),
    tx.query(EFFECTIVE_EVENTS_SQL, [tenant.ownerUserId, [...accountIds], historicalGroup]),
    ...(expected ? [tx.query(`select 1 from jsonb_to_recordset($2::jsonb) as expected(id uuid, revision int)
      where expected.revision <> coalesce((select max(r.marker_sequence) from native_ledger_revisions r
        where r.canonical_owner_user_id=$1::uuid and r.account_id=expected.id),0) limit 1`,
      [tenant.ownerUserId, JSON.stringify(expected)])] : []),
  ], { isolationLevel: "RepeatableRead", readOnly: true });
  if (changed?.length) throw new Error("lab_revision_changed");
  if (records.length > 10000) throw new Error("lab_native_history_too_large");
  const rows = records as LabEffectiveEvent[];
  // A raw-to-effective transition without an owned opening is an incomplete
  // ledger, not evidence of zero activity.
  const last = new Map<string, number>();
  for (const row of rows) {
    const previous = last.get(row.accountId);
    if (!accountIds.has(row.accountId) || !Number.isSafeInteger(row.sequence) ||
        (previous !== undefined && (row.event.type === "opening" || row.sequence <= previous))) {
      throw new Error("lab_native_ledger_order_invalid");
    }
    if (previous === undefined && (row.event.type !== "opening" || row.sequence !== 0)) {
      throw new Error("lab_native_opening_missing");
    }
    last.set(row.accountId, row.sequence);
  }
  if (last.size !== accountIds.size) throw new Error("lab_native_opening_missing");
  const times = rows.flatMap(({event}) => (event.type === "buy" || event.type === "sell") &&
    (event.settlement?.currency ?? event.currency) === "USD" ? [Date.parse(event.at)] : []);
  if (!times.length) return projectLabNativeEvents(rows, []);
  const rates = await db.select({
    rate: fxRates.usdKrw, observedAt: fxRates.observedAt, fetchedAt: fxRates.fetchedAt, source: fxRates.source,
  }).from(fxRates).where(and(eq(fxRates.isSample, false), eq(fxRates.status, "ok"), eq(fxRates.rateKind, "daily_reference"),
    gte(fxRates.observedAt, new Date(Math.min(...times) - LAB_TRADE_FX_AGE_MS)),
    lte(fxRates.observedAt, new Date(Math.max(...times))))).orderBy(asc(fxRates.observedAt)).limit(5001);
  if (rates.length > 5000) throw new Error("lab_native_fx_window_too_large");
  return projectLabNativeEvents(rows, rates.flatMap(row => row.observedAt && row.fetchedAt && row.source
    ? [{ base: "USD", quote: "KRW", kind: "daily_reference", rate: row.rate, source: row.source,
        observedAt: row.observedAt.toISOString(), fetchedAt: row.fetchedAt.toISOString() }] : []));
}
