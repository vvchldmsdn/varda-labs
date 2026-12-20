import "server-only";
import { effectiveIncomeSql } from "./native-income-policy";
export { effectiveIncomeSql } from "./native-income-policy";
import { getTenantSqlClient } from "@/db/tenant-client";
import { readValuationFixings } from "@/db/queries/daily-valuation-fx";
import { cutoffDateForValuation, valuationDateForCutoff } from "@/lib/cairn-v2/history-date";
import { summarizeIncome, type IncomeReceipt } from "@/lib/native-income";
import { projectNativeLedgerRecord, type NativeRecordRow } from "@/lib/native-ledger-records";
import type { TenantContext } from "@/lib/session-resolver-contract";

type Month = { start: string; end: string };
const LIMIT = 500;

// Compare the account state before and after the independently scoped performance read.
// No snapshots or full ledger states leave the database through this query.
export async function readIncomeMonth(tenant: TenantContext, accountId: string, range?: Month) {
  const [, result] = await getTenantSqlClient().transaction(tx => [
    tx.query("select set_config('app.current_user_id',$1,true)", [tenant.ownerUserId]),
    tx.query(`select a.updated_at::text as stamp, coalesce((a.native_state->>'sequence')::integer,0) as sequence,
      ${range ? `(select coalesce(jsonb_agg(cover order by cover.day desc,cover.id),'[]'::jsonb) from (
        select e.id,e.account_id as "accountId",e.native_data->'event' as event,
          h.name as "assetName",h.ticker,p.day
        from effective_native_ledger_entries e
        cross join lateral (select coalesce((e.native_data#>>'{event,income,paidOn}')::date,
          ((e.native_data#>>'{event,at}')::timestamptz at time zone 'Asia/Seoul')::date) as day) p
        left join assets h on h.id::text=e.native_data#>>'{event,assetId}'
          and h.account_id=$2::uuid and h.canonical_owner_user_id=$1::uuid
        where e.canonical_owner_user_id=$1::uuid and e.account_id=$2::uuid
          and e.native_data#>>'{event,type}'='dividend' and ${effectiveIncomeSql()} and p.day between $3::date and $4::date
        limit $5
      ) cover)` : "'[]'::jsonb"} as receipts
      from accounts a where a.canonical_owner_user_id=$1::uuid and a.id=$2::uuid and a.is_active`,
      [tenant.ownerUserId, accountId, ...(range ? [range.start, range.end, LIMIT + 1] : [])]),
  ], { isolationLevel: "RepeatableRead", readOnly: true });
  const row = result[0];
  if (!row) return null;
  const { sequence, stamp } = row;
  if (!Array.isArray(row.receipts) || !Number.isSafeInteger(sequence)) throw new Error("invalid_month");
  if (row.receipts.length > LIMIT) return { sequence, stamp, income: null };
  const receipts: IncomeReceipt[] = row.receipts.map((item: NativeRecordRow & {day: string}) => {
    const record = projectNativeLedgerRecord(item, accountId);
    const payment = record.amounts[0];
    if (record.type !== "dividend" || !payment || !range || item.day < range.start || item.day > range.end)
      throw new Error("invalid_income");
    return { paidOn: item.day, kind: record.income?.kind ?? "legacy", asset: record.ticker || record.assetName,
      amount: payment.amount, currency: payment.currency, withholding: record.income?.withholding ?? null,
      actualKrw: record.income?.actualKrw, reportedFxRate: record.income?.reportedFxRate };
  });
  const days = new Set(receipts.filter(r => r.currency === "USD" && r.kind !== "legacy" && !r.actualKrw && !r.reportedFxRate).map(r => cutoffDateForValuation(r.paidOn)));
  const fixes = days.size ? await readValuationFixings([...days]).catch(() => null) : [];
  const rates = new Map((fixes ?? []).map(fix => [valuationDateForCutoff(fix.day), String(fix.rate)]));
  return { sequence, stamp, income: { ...summarizeIncome(receipts, rates), fxFailed: fixes === null } };
}
