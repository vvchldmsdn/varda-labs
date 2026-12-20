import "server-only";
import { effectiveIncomeSql } from "./native-income-policy";
import { statementExecution } from "@/lib/cairn-v2/statement-execution";
import { CANONICAL_REVIEW_RULE } from "@/lib/cairn-v2/canonical-close";
import { brokerRecoverySnapshotPredicateText } from "@/lib/cairn-v2/history-read-sql";
import { getTenantSqlClient } from "@/db/tenant-client";
import type { TenantContext } from "@/lib/session-resolver-contract";
import type { NativeEvent } from "@/lib/native-portfolio-ledger";
import { datedExecution } from "@/lib/native-execution";
import { investmentEventKey } from "@/lib/native-investment-basis";
import { NATIVE_RECORD_ID, NATIVE_RECORD_LIMIT, projectNativeLedgerRecord, type NativeLedgerRecordsRead, type NativeRecordRow, type NativeRecordsFilter } from "@/lib/native-ledger-records";

// Inspect only the selected page. A superseding fill no longer carries the
// verified event identity, so an old quote cannot override a new correction.
const statementSql = `case when event->>'type'='buy' and event ? 'executionUnitPrice' then
  (select jsonb_build_object('link',snapshot.closing_performance->'statementLinks'->(event->>'id'),
    'date',snapshot.closing_performance->>'date','hash',snapshot.closing_performance->>'reviewEvidenceHash')
   from daily_portfolio_snapshots snapshot join accounts a on a.id=snapshot.account_id
     and a.canonical_owner_user_id=snapshot.canonical_owner_user_id and a.code=snapshot.account
   where snapshot.canonical_owner_user_id=$1 and snapshot.account_id=$2 and a.is_active
     and not snapshot.is_sample and snapshot.source='varda_manual_daily_snapshot' and snapshot.rule_version='${CANONICAL_REVIEW_RULE}'
     and snapshot.snapshot_date=(((event->>'at')::timestamptz at time zone 'Asia/Seoul')-interval '7 hours')::date
     and snapshot.closing_performance->>'date'=(snapshot.snapshot_date-1)::text
     and snapshot.closing_performance->'statementLinks' ? (event->>'id')
     and ${brokerRecoverySnapshotPredicateText("snapshot")}) end`;

function applyStatement(row: {event: NativeEvent; statement?: {link:unknown; date:string; hash:string}}) {
  const {event,statement} = row;
  if (statement && event.type === "buy")
    row.event = statementExecution(event,statement.link,statement.date,statement.hash) ?? event;
}

/** Owner + account are applied before the cap. The effective view preserves corrections. */
const RECORDS_QUERY = `with owned as materialized (
  select a.id,a.name,greatest(
    (select max(native_sequence) from event_ledger_entries where canonical_owner_user_id=$1::uuid and account_id=$2::uuid and native_data is not null),
    (select max(marker_sequence) from native_ledger_revisions where canonical_owner_user_id=$1::uuid and account_id=$2::uuid),0) as sequence
  from accounts a where a.canonical_owner_user_id=$1::uuid and a.id=$2::uuid
), selected as materialized (
  select e.id,e.account_id as "accountId",e.native_sequence,e.native_data->'event' as event,
    h.name as "assetName",h.ticker
  from effective_native_ledger_entries e join owned a on a.id=e.account_id
  left join assets h on h.id::text=e.native_data->'event'->>'assetId'
    and h.canonical_owner_user_id=$1::uuid and h.account_id=$2::uuid
  where e.canonical_owner_user_id=$1::uuid and e.account_id=$2::uuid and e.native_data is not null
    and ${effectiveIncomeSql()}
    and ($4::integer is null or e.native_sequence<$4)
    and ($5::date is null or coalesce((e.native_data#>>'{event,income,paidOn}')::date,(e.native_data#>>'{event,dateEvidence,reportedDate}')::date,
      ((e.native_data#>>'{event,at}')::timestamptz at time zone 'Asia/Seoul')::date)>=$5)
    and ($6::date is null or coalesce((e.native_data#>>'{event,income,paidOn}')::date,(e.native_data#>>'{event,dateEvidence,reportedDate}')::date,
      ((e.native_data#>>'{event,at}')::timestamptz at time zone 'Asia/Seoul')::date)<=$6)
    and ($7::text is null or strpos(lower(concat_ws(' ',h.name,h.ticker)),lower($7::text))>0)
  order by e.native_sequence desc,e.id desc limit $3
), budget as (select coalesce(sum(octet_length(event::text)),0)<=2097152 as bounded from selected)
select (select row_to_json(owned) from owned) as account,budget.bounded,
  case when budget.bounded then (select coalesce(jsonb_agg(to_jsonb(selected) || jsonb_build_object('statement',${statementSql}) order by native_sequence desc,id desc),'[]'::jsonb) from selected)
  else '[]'::jsonb end as rows from budget`;

async function readInvestment(tenant: TenantContext, accountId: string) {
  const { loadNativeInvestmentBasis } = await import("./native-investment-basis");
  return loadNativeInvestmentBasis(tenant, undefined, false, accountId);
}

export async function readNativeLedgerRecords(tenant: TenantContext, accountId: string, filter: NativeRecordsFilter = {},
  investment = readInvestment): Promise<NativeLedgerRecordsRead> {
  if (!NATIVE_RECORD_ID.test(tenant.ownerUserId) || !NATIVE_RECORD_ID.test(accountId)) return { state: "not_found", records: [], complete: false };
  try {
    const [, result] = await getTenantSqlClient().transaction(tx => [
      tx.query("select set_config('app.current_user_id',$1,true)", [tenant.ownerUserId]),
      tx.query(RECORDS_QUERY, [tenant.ownerUserId, accountId, NATIVE_RECORD_LIMIT + 1, filter.before ?? null, filter.from ?? null, filter.to ?? null, filter.q ?? null]),
    ], { isolationLevel: "RepeatableRead", readOnly: true });
    const row = result[0];
    if (!row?.account) return { state: "not_found", records: [], complete: false };
    if (row.account.id !== accountId || typeof row.account.name !== "string" || row.bounded !== true || !Array.isArray(row.rows) || row.rows.length > NATIVE_RECORD_LIMIT + 1) return { state: "integrity_error", records: [], complete: false };
    const sequence = row.account.sequence;
    if (filter.sequence !== undefined && sequence !== filter.sequence) return {state:"changed",records:[],complete:false};
    let previous = filter.before ?? Infinity;
    if (!Number.isSafeInteger(sequence)) throw new Error("invalid_sequence");
    for (const value of row.rows) {
      applyStatement(value);
      if (!Number.isSafeInteger(value.native_sequence) || value.native_sequence < 0 || value.native_sequence >= previous) throw new Error("invalid_sequence");
      previous = value.native_sequence;
    }
    const records = row.rows.slice(0, NATIVE_RECORD_LIMIT).map((value: NativeRecordRow) => projectNativeLedgerRecord(value, accountId));
    if (new Set(records.map(record => record.id)).size !== records.length) return { state: "integrity_error", records: [], complete: false };
    // A sale's disposed lots may originate before this page. Use the full
    // account projection once, fenced by the same effective ledger revision.
    if (records.some(record => record.type === "sell")) {
      const basis = (await investment(tenant, accountId).catch(() => [])).find(item => item.accountId === accountId);
      if (basis && basis.sourceSequence !== sequence) return { state: "changed", records: [], complete: false };
      const trades = new Map(basis?.trades.map(trade => [trade.id, trade]));
      for (const [index, record] of records.entries()) {
        const trade = trades.get(record.id);
        if (!trade || trade.eventKey !== investmentEventKey(row.rows[index].event)) continue;
        if (record.type === "sell") {
          record.disposedCostKrw = trade.costKrw;
          if (trade.costEstimated) record.costEstimated = true;
          record.realizedPnlKrw = trade.realizedPnlKrw;
        }
        if (record.executionSource === "unavailable" && trade.executionSource === "daily_reference") {
          record.grossKrw = trade.amountKrw;
          record.executionSource = trade.executionSource;
        }
      }
    } else {
      // Purchases already have the effective event on this page. No replay
      // or earlier lots are needed to translate their principal.
      const pending = records.flatMap((record, index) => {
        const event = row.rows[index].event as NativeEvent;
        return event.type === "buy" && record.executionSource === "unavailable" &&
          event.currency === "USD" && !record.legacyFxConflict ? [{record, event}] : [];
      });
      if (pending.length) {
        const now = new Date().toISOString();
        const references = await import("./native-investment-basis")
          .then(m => m.readNativeInvestmentFx(pending.map(item => item.event.at), now)).catch(() => []);
        for (const {record,event} of pending) {
          const execution = datedExecution(event, references, now);
          if (execution.source !== "daily_reference" || !execution.grossKrw) continue;
          record.grossKrw = execution.grossKrw.toExactString();
          record.executionSource = execution.source;
        }
      }
    }
    const hasMore = row.rows.length > NATIVE_RECORD_LIMIT;
    return { state: "ready", account: { id: accountId, name: row.account.name }, records, sequence,
      ...(hasMore ? { before: row.rows[NATIVE_RECORD_LIMIT - 1].native_sequence } : {}), hasMore, complete: !hasMore && filter.before === undefined, limit: NATIVE_RECORD_LIMIT };
  } catch { return { state: "unavailable", records: [], complete: false }; }
}

/** Follow only the authenticated account's immutable replacement links.
 * A tombstone never turns a stale draft into a new trade. */
export async function readNativeTradeSuccessor(tenant: TenantContext, accountId: string, id: string) {
  if (![tenant.ownerUserId, accountId, id].every(value => NATIVE_RECORD_ID.test(value))) return null;
  const [, rows] = await getTenantSqlClient().transaction(tx => [
    tx.query("select set_config('app.current_user_id',$1,true)", [tenant.ownerUserId]),
    tx.query(`with recursive chain(id,voided,depth) as (
      select $3::uuid,false,0 union all
      select e.native_operation_id,coalesce(e.native_data#>>'{request,history,void}'='true',false),c.depth+1
      from chain c join event_ledger_entries e on e.canonical_owner_user_id=$1::uuid and e.account_id=$2::uuid
        and e.native_data#>>'{request,accountId}'=$2::text and e.native_data#>>'{request,history,replaces}'=c.id::text
      where not c.voided and c.depth<100
    ) select id,voided from chain where depth>0 order by depth desc limit 1`,[tenant.ownerUserId,accountId,id]),
  ], { readOnly: true });
  if (!rows.length) return null;
  if (rows[0].voided) return { voided: true as const };
  return readNativeTradeForCorrection(tenant, accountId, rows[0].id);
}

/** Edit from the effective event, independently of either list's pagination. */
export async function readNativeTradeForCorrection(tenant: TenantContext, accountId: string, id: string) {
  if (![tenant.ownerUserId, accountId, id].every(value => NATIVE_RECORD_ID.test(value))) return null;
  const [, rows] = await getTenantSqlClient().transaction(tx => [
    tx.query("select set_config('app.current_user_id',$1,true)", [tenant.ownerUserId]),
    tx.query(`select selected.*, ${statementSql} as statement from (
      select e.id, e.account_id as "accountId", e.native_data->'event' as event
      from effective_native_ledger_entries e
      join accounts a on a.id=e.account_id and a.canonical_owner_user_id=e.canonical_owner_user_id
      where e.canonical_owner_user_id=$1::uuid and e.account_id=$2::uuid and e.id=$3::uuid
        and e.native_data->'event'->>'type' in ('buy','sell') limit 2) selected`, [tenant.ownerUserId, accountId, id]),
  ], { isolationLevel: "RepeatableRead", readOnly: true });
  if (!rows.length) return null;
  const row = rows[0];
  if (rows.length !== 1 || row.id !== id || row.accountId !== accountId) throw new Error("invalid_native_record");
  applyStatement(row as {event: NativeEvent});
  projectNativeLedgerRecord({ id, accountId, event: row.event, assetName: null, ticker: null }, accountId);
  const { type, at, dateEvidence, assetId, quantity, currency, price, executionUnitPrice, executionTotal,
    orderUnitPrice, settlement, settlementStatus, fee, tax, memo, fractionalOrder,
    executionGrossKrw, reportedFxRate, netSettlementKrw } = row.event as Extract<NativeEvent, { type: "buy" | "sell" }>;
  if (type !== "buy" && type !== "sell") throw new Error("invalid_native_trade");
  return { id, accountId, event: { type, at, dateEvidence, assetId, quantity, currency, price, executionUnitPrice,
    executionTotal, orderUnitPrice, settlement, settlementStatus, fee, tax, memo, executionGrossKrw, reportedFxRate, netSettlementKrw,
    ...(fractionalOrder ? { fractionalOrder } : {}) } };
}
