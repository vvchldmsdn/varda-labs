import "server-only";
import { validIncomeEvent } from "@/lib/native-income";
import { INCOME_GUARDS_SQL } from "./native-income-policy";
import { needsWideQuantity, WIDE_ASSET_QUANTITY_SQL } from "@/lib/admin-asset-quantity";
import { holdingsPortfolioSql } from "@/lib/portfolio-presentation-policy";
import { randomUUID } from "node:crypto";
import { cache } from "react";
import { getTenantSqlClient } from "@/db/tenant-client";
import type { TenantContext } from "@/lib/session-resolver-contract";
import { applyNativeEvent, createNativePortfolioState, nativeTradeImpactAt, nativeTradeTimeAllowed, nativeTradeServiceDate, type NativeEvent, type NativeOpening, type NativePortfolioState } from "@/lib/native-portfolio-ledger";
import { holdingsCutoffAppliesSql } from "@/lib/snapshots/holdings-revision-policy";
import { Decimal, isCurrency } from "@/lib/money";
import { resolveSnapshotCycle } from "@/lib/snapshots/market-calendar";
import type { PortfolioAnalysisScope } from "@/lib/portfolio-analysis-scope";
import { NATIVE_REPLAY_ACCOUNT_LIMIT, NATIVE_REPLAY_EVENT_LIMIT, replayNativeTrade, TradeReplayError, type HistoricalTrade } from "@/lib/native-ledger-replay";
import type { SaleEntry } from "@/lib/native-recorded-sales";
import type { FxEvidence } from "@/lib/currency-valuation";
import { OPENING_REVIEW_SQL, joinReviewPages, type AccountHistoryReview } from "./account-history-review";

export type NativeStoredAsset = { id: string; quantity: string; currency: string; archived: boolean; name: string; ticker: string | null; market: string; assetType: string | null };
export type NativeStoredAccount = { id: string; name: string; active?: boolean; updatedAt?: string; revision?:number; state: NativePortfolioState | null; assets: NativeStoredAsset[] };
export type NativeStoredEntry = { id: string; accountId: string; operationId: string; data: { request: unknown; event: NativeEvent | { type: "opening"; at: string }; state: NativePortfolioState; effect: { cashLegs: { currency: "KRW" | "USD"; delta: string; kind: string }[] } | null } };
const NATIVE_ACCOUNTS_QUERY = `select a.id,a.name,a.is_active as active,a.updated_at::text as "updatedAt",a.native_state as state,
  coalesce((select max(marker_sequence) from native_ledger_revisions r where r.account_id=a.id and r.canonical_owner_user_id=$1::uuid),0) as revision,
  coalesce((select jsonb_agg(jsonb_build_object('id',h.id,'quantity',h.quantity::text,'currency',h.currency,'archived',h.archived_at is not null,'name',h.name,'ticker',h.ticker,'market',h.market,'assetType',h.asset_type) order by h.id)
   from assets h where h.account_id=a.id and h.canonical_owner_user_id=$1::uuid),'[]'::jsonb) as assets
  from accounts a where a.canonical_owner_user_id=$1::uuid and (a.is_active or a.native_state is not null)
  and ($2::uuid[] is null or a.id=any($2::uuid[])) order by a.id limit 201`;
/** Check bounded IDs/count and payload size inside PostgreSQL before exporting
 * any history JSON. Each event contains a full state, not just a small delta. */
const NATIVE_EVENT_COVERAGE = `with candidate as materialized (
    select e.id,e.account_id from effective_native_ledger_entries e where e.canonical_owner_user_id=$1::uuid and e.native_data is not null
      and ($2::uuid is null or e.account_id=$2::uuid)
      order by e.recorded_at,e.native_sequence,e.account_id,e.id limit 10001
  ), counted as materialized (select count(*)<=10000 as complete from candidate), sized as materialized (
    select coalesce(sum(octet_length(e.native_data::text)),0)<=16777216 as complete
      from effective_native_ledger_entries e join candidate c on c.id=e.id and c.account_id=e.account_id where (select complete from counted)
  ), coverage as (select counted.complete and sized.complete as complete from counted,sized)`;
function boundedEventQuery(projection: string, predicate = "true") {
  return `${NATIVE_EVENT_COVERAGE}
  select coverage.complete,case when coverage.complete then coalesce((
    select jsonb_agg(row_to_json(selected)) from (
      select ${projection} from effective_native_ledger_entries e join candidate c on c.id=e.id and c.account_id=e.account_id
      where ${predicate} order by e.recorded_at,e.native_sequence,e.account_id,e.id
    ) selected),'[]'::jsonb) else '[]'::jsonb end as rows from coverage`;
}
const NATIVE_ENTRIES_QUERY = boundedEventQuery(
  'e.id,e.account_id as "accountId",e.native_operation_id as "operationId",e.native_data as data');

// Apply the same admission limits as a full ledger. Only input candidates
// cross the database boundary. A quiet trading period can put a recent buy
// outside the ordering window, so select the two windows independently.
const NATIVE_FORM_QUERY = `${NATIVE_EVENT_COVERAGE}, events as materialized (
  select e.id,e.account_id,e.recorded_at,e.native_sequence,e.native_data->'event' as event
  from effective_native_ledger_entries e join candidate c on c.id=e.id and c.account_id=e.account_id
  where e.canonical_owner_user_id=$1::uuid and (select complete from coverage)
), recent as (
  select id,account_id,recorded_at,native_sequence,event->>'type' as type,event->>'at' as at
  from events order by recorded_at desc,native_sequence desc,account_id desc,id desc limit 500
), trades as (
  select * from events where event->>'type' in ('buy','sell')
  order by recorded_at desc,native_sequence desc,account_id desc,id desc limit 100
)
select coverage.complete,
  coalesce((select jsonb_agg(jsonb_build_object('id',id,'accountId',account_id,'type',type,'at',at)
    order by recorded_at,native_sequence,account_id,id) from recent),'[]'::jsonb) as ordering,
  coalesce((select jsonb_agg(jsonb_build_object('id',id,'accountId',account_id,'event',event)
    order by recorded_at,native_sequence,account_id,id) from trades),'[]'::jsonb) as trades
from coverage`;

/** Traverse only immutable transfer links reachable from this account.
 * Both queries run in one read snapshot. SQL rechecks each state under lock. */
const REPLAY_SCOPE = `with recursive connected(id) as (
  select $2::uuid union
  select (e.native_data#>>'{event,peerAccountId}')::uuid
    from effective_native_ledger_entries e join connected on connected.id=e.account_id
    where e.canonical_owner_user_id=$1::uuid and e.native_data#>>'{event,type}'='transfer'
), scoped as materialized (select id from connected limit ${NATIVE_REPLAY_ACCOUNT_LIMIT+1})`;
export async function readReplayScope(tenant: TenantContext, accountId: string | string[]) {
  const args = [tenant.ownerUserId, accountId];
  const scope = Array.isArray(accountId) ? REPLAY_SCOPE.replace("select $2::uuid union", "select unnest($2::uuid[]) union") : REPLAY_SCOPE;
  const [, accounts, coverage] = await getTenantSqlClient().transaction(tx => [
    tx.query("select set_config('app.current_user_id',$1,true)", [tenant.ownerUserId]),
    tx.query(scope + " " + NATIVE_ACCOUNTS_QUERY.replace("($2::uuid[] is null or a.id=any($2::uuid[]))", "a.id in (select id from scoped)"), args),
    tx.query(scope + ", " + NATIVE_ENTRIES_QUERY.replace(/^with /, "")
      .replace("($2::uuid is null or e.account_id=$2::uuid)", "e.account_id in (select id from scoped)"), args),
  ], { isolationLevel: "RepeatableRead", readOnly: true });
  const entries = coverage[0]?.rows as NativeStoredEntry[];
  if (!coverage[0]?.complete || accounts.length > NATIVE_REPLAY_ACCOUNT_LIMIT || entries.length > NATIVE_REPLAY_EVENT_LIMIT) return null;
  return { accounts: accounts as NativeStoredAccount[], entries };
}
const NATIVE_SALES_QUERY = boundedEventQuery(
  `e.id,e.account_id as "accountId",jsonb_build_object('event',e.native_data->'event',
    'effect',jsonb_build_object('realized',e.native_data#>'{effect,realized}')) as data`,
  "e.native_data#>>'{event,type}'='sell'");

type NativeSnapshotRange = { snapshotFrom?: string; snapshotTo?: string };
function snapshotPageQuery(observationsOnly = false, fxOnly = false) {
  // Rank all candidates before slicing. A publication change, account
  // revision, duplicate cutoff or shifted page invalidates the whole read.
  const fields = fxOnly ? `e.account_id as "accountId",e.native_evidence#>>'{frame,at}' as at,e.native_evidence->>'capturedAt' as "capturedAt",
   e.native_evidence->'availableCurrencies' as currencies,e.native_evidence->'fx' as fx,
   not exists (select 1 from jsonb_array_elements(e.native_evidence#>'{frame,positions}') p
    where (p->>'ownerId') is distinct from e.canonical_owner_user_id::text or (p->>'accountId') is distinct from e.account_id::text) as owned`
    : 'e.account_id as "accountId",e.native_evidence as evidence';
  return `with ranked as materialized (
    select e.id, e.account_id, e.captured_at, e.native_evidence#>>'{frame,at}' as at,
      coalesce((e.native_evidence->>'revision')::integer,0) as revision,
      dense_rank() over(partition by e.account_id,e.native_evidence#>>'{frame,at}'
        order by coalesce((e.native_evidence->>'revision')::integer,0) desc,
          (e.native_evidence#>>'{frame,boundary}'='before') desc nulls last) as priority
    from daily_portfolio_snapshots e where e.canonical_owner_user_id=$1::uuid and e.native_evidence is not null
      and ($2::uuid is null or e.account_id=$2::uuid)
      and ($3::date is null or e.snapshot_date >= $3::date) and ($4::date is null or e.snapshot_date <= $4::date)
      ${observationsOnly ? "" : `and not exists(select 1 from native_ledger_revisions r where r.canonical_owner_user_id=e.canonical_owner_user_id and r.account_id=e.account_id and r.marker_sequence>coalesce((e.native_evidence->>'revision')::integer,0) and ((e.native_evidence->'frame'->>'at')::timestamptz>r.affected_at or ((e.native_evidence->'frame'->>'at')::timestamptz=r.affected_at and e.native_evidence->'frame'->>'boundary' is distinct from 'before')))`}
  ), selected as materialized (
    select * from ranked where priority=1 order by captured_at desc,id limit 12001
  ), stamp as (
    select count(*)::int as total, count(*)=count(distinct (account_id,at)) and count(*)<=12000 as valid,
      md5(coalesce(string_agg(id::text||':'||revision::text,',' order by captured_at desc,id),'')||'/'||
        coalesce((select string_agg(a.id::text||':'||coalesce(a.native_state->>'sequence',''),',' order by a.id)
        from accounts a where a.canonical_owner_user_id=$1::uuid and ($2::uuid is null or a.id=$2::uuid)),'')) as fingerprint
    from selected
  ), candidate as materialized (
    select id,captured_at from selected order by captured_at desc,id limit 1000 offset $5
  ), sized as materialized (
    select c.*,sum(octet_length(e.native_evidence::text)) over(order by c.captured_at desc,c.id) as bytes
    from candidate c join daily_portfolio_snapshots e on e.id=c.id
  ), page as materialized (
    select * from sized where bytes<=6000000
  ) select stamp.*, (select count(*)::int from page) as taken, (select coalesce(max(bytes),0)::int from page) as bytes,
    coalesce((select jsonb_agg(row_to_json(projected)) from (
      select ${fields} from daily_portfolio_snapshots e join page p on e.id=p.id where stamp.valid
      ${fxOnly ? `and e.native_evidence->'version'='1'::jsonb and e.native_evidence#>>'{frame,boundary}'='before'
       and jsonb_array_length(e.native_evidence->'fx')>0` : ""}
      order by p.captured_at desc,p.id
    ) projected),'[]'::jsonb) as rows from stamp`;
}
const NATIVE_SNAPSHOTS_QUERY = snapshotPageQuery();
const NATIVE_OBSERVATIONS_QUERY = snapshotPageQuery(true);
const NATIVE_CAPTURED_FX_QUERY = snapshotPageQuery(false, true);

function snapshotParams(tenant: TenantContext, accountId: string | undefined, range: NativeSnapshotRange, offset = 0) {
  return [tenant.ownerUserId, accountId ?? null, range.snapshotFrom ?? null, range.snapshotTo ?? null, offset];
}
async function finishSnapshotRead(tenant: TenantContext, accountId: string | undefined, range: NativeSnapshotRange, query: string, first: Record<string, unknown>) {
  const rows: unknown[] = [];
  let page = first, offset = 0, bytes = 0;
  for (;;) {
    if (!page?.valid || page.fingerprint !== first.fingerprint || page.total !== first.total || !Array.isArray(page.rows)) return null;
    const taken = Number(page.taken);
    bytes += Number(page.bytes);
    if (!Number.isSafeInteger(taken) || taken < page.rows.length || offset + taken > Number(first.total) || bytes > 64000000) return null;
    rows.push(...page.rows);
    offset += taken;
    if (offset === first.total) return rows;
    if (!taken) return null;
    const [, batch] = await getTenantSqlClient().transaction(tx => [
      tx.query("select set_config('app.current_user_id',$1,true)", [tenant.ownerUserId]),
      tx.query(query, snapshotParams(tenant, accountId, range, offset)),
    ], { isolationLevel: "RepeatableRead", readOnly: true });
    page = batch[0];
  }
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const hasNativeLedger = cache(async (tenant: TenantContext, scope?: PortfolioAnalysisScope) => {
  const group = scope?.kind === "portfolio_group";
  const [, rows] = await getTenantSqlClient().transaction(tx => [
    tx.query("select set_config('app.current_user_id',$1,true)", [tenant.ownerUserId]),
    tx.query(`select exists(select 1 from accounts a where a.canonical_owner_user_id=$1::uuid and a.native_state is not null and ($2::uuid is null or a.id=$2::uuid)
      ${group ? `and (exists(select 1 from portfolio_group_account_memberships m where m.account_id=a.id and m.canonical_owner_user_id=$1::uuid and m.portfolio_group_id=$3::uuid and m.valid_from <= $4::date and (m.valid_to is null or m.valid_to > $4::date))
        or exists(select 1 from assets h join portfolio_group_asset_memberships m on m.asset_id=h.id and m.canonical_owner_user_id=$1::uuid where h.account_id=a.id and h.canonical_owner_user_id=$1::uuid and m.portfolio_group_id=$3::uuid and m.valid_from <= $4::date and (m.valid_to is null or m.valid_to > $4::date)))` : ""}) as present`, [tenant.ownerUserId, scope?.kind === "account" ? scope.accountId : null, ...(group ? [scope.portfolioGroupId, resolveSnapshotCycle(new Date()).snapshotDate] : [])]),
  ], { readOnly: true });
  return rows[0]?.present === true;
});

/** Existing holdings portfolios keep their KRW presentation after recording trades. */
export const requiresNativePortfolioSurface = cache(async (tenant: TenantContext, scope?: PortfolioAnalysisScope) => {
  const group = scope?.kind === "portfolio_group";
  const [, rows] = await getTenantSqlClient().transaction(tx => [
    tx.query("select set_config('app.current_user_id',$1,true)", [tenant.ownerUserId]),
    tx.query(`select exists(select 1 from accounts a where a.canonical_owner_user_id=$1::uuid and a.is_active and a.native_state is not null and not ${holdingsPortfolioSql("a")} and ($2::uuid is null or a.id=$2::uuid)
      ${group ? `and (exists(select 1 from portfolio_group_account_memberships m where m.account_id=a.id and m.canonical_owner_user_id=$1::uuid and m.portfolio_group_id=$3::uuid and m.valid_from <= $4::date and (m.valid_to is null or m.valid_to > $4::date))
        or exists(select 1 from assets h join portfolio_group_asset_memberships m on m.asset_id=h.id and m.canonical_owner_user_id=$1::uuid where h.account_id=a.id and h.canonical_owner_user_id=$1::uuid and m.portfolio_group_id=$3::uuid and m.valid_from <= $4::date and (m.valid_to is null or m.valid_to > $4::date)))` : ""}) as present`, [tenant.ownerUserId, scope?.kind === "account" ? scope.accountId : null, ...(group ? [scope.portfolioGroupId, resolveSnapshotCycle(new Date()).snapshotDate] : [])]),
  ], { readOnly: true });
  return rows[0]?.present === true;
});

/** The SQL connection remains the tenant role; owner predicates AND RLS apply. */
export async function readNativeLedger(tenant: TenantContext, accountId?: string, options: NativeSnapshotRange & { includeSnapshots?: boolean; includeOpeningReview?: boolean } = {}) {
  if (!UUID.test(tenant.ownerUserId) || (accountId && !UUID.test(accountId))) throw new Error("native_invalid_scope");
  const sql = getTenantSqlClient();
  const result = await sql.transaction(tx => [
    tx.query("select set_config('app.current_user_id',$1,true)", [tenant.ownerUserId]),
    tx.query(NATIVE_ACCOUNTS_QUERY, [tenant.ownerUserId, accountId ? [accountId] : null]),
    tx.query(NATIVE_ENTRIES_QUERY, [tenant.ownerUserId, accountId ?? null]),
    ...(options.includeSnapshots === false ? [] : [tx.query(NATIVE_SNAPSHOTS_QUERY, snapshotParams(tenant, accountId, options))]),
    ...(options.includeOpeningReview ? [tx.query(OPENING_REVIEW_SQL,
      [tenant.ownerUserId, accountId ? [accountId] : null, "0001-01-01", "9999-12-31"])] : []),
  ], { isolationLevel: "RepeatableRead", readOnly: true });
  const accountsComplete = result[1].length <= 200;
  const entriesComplete = result[2][0]?.complete === true;
  // Omitted history is not complete history. Full readers keep their existing contract.
  const snapshots = options.includeSnapshots !== false && accountsComplete && entriesComplete
    ? await finishSnapshotRead(tenant, accountId, options, NATIVE_SNAPSHOTS_QUERY, result[3][0]) : null;
  const historyComplete = snapshots !== null;
  // Current balances and original cost lots live in account state. A bounded
  // historical read must not make that state, or future transactions, unusable.
  // Do not present a truncated ledger as complete cash-flow/performance evidence.
  const reviews = new Map<string, AccountHistoryReview>();
  if (options.includeOpeningReview && accountsComplete && entriesComplete) {
    const pages = result.at(-1)!;
    for (const account of result[1] as NativeStoredAccount[]) {
      const selected = pages.filter(p => p.account_id === account.id);
      if (!selected.length || !account.state || Number(selected[0].captured_revision) > account.state.sequence) continue;
      const history = joinReviewPages(selected, "positions");
      if (history?.materialized) reviews.set(account.id, history);
    }
  }
  return { accounts: result[1].slice(0, 200) as NativeStoredAccount[], accountsComplete, entriesComplete, historyComplete,
    ...(options.includeOpeningReview && { reviews }),
    entries: (entriesComplete ? result[2][0].rows : []) as NativeStoredEntry[], snapshots: (snapshots ?? []) as { accountId: string; evidence: unknown }[] };
}

/** Form-only hints. A correction outside the window still uses an account-bound
 * record lookup, and writes validate against the full effective history. */
export async function readNativeLedgerForm(tenant: TenantContext) {
  if (!UUID.test(tenant.ownerUserId)) throw new Error("native_invalid_scope");
  const [, accounts, result] = await getTenantSqlClient().transaction(tx => [
    tx.query("select set_config('app.current_user_id',$1,true)", [tenant.ownerUserId]),
    tx.query(NATIVE_ACCOUNTS_QUERY, [tenant.ownerUserId, null]),
    tx.query(NATIVE_FORM_QUERY, [tenant.ownerUserId, null]),
  ], { isolationLevel: "RepeatableRead", readOnly: true });
  const hints = result[0];
  if (!Array.isArray(hints?.ordering) || !Array.isArray(hints.trades)) throw new Error("native_form_unavailable");
  return {
    accounts: accounts.slice(0, 200) as NativeStoredAccount[], accountsComplete: accounts.length <= 200,
    entriesComplete: hints.complete === true,
    ordering: hints.complete === true ? hints.ordering : [],
    trades: hints.complete === true ? hints.trades : [],
  };
}

/** Use the same revision, size and ownership admission as the full history
 * reader, transferring only sale evidence and saved FX observations. */
export async function readNativeSaleLedger(tenant:TenantContext, accountId?:string, range: NativeSnapshotRange = {}) {
  if (!UUID.test(tenant.ownerUserId) || (accountId && !UUID.test(accountId))) throw new Error("native_invalid_scope");
  const args = [tenant.ownerUserId,accountId ?? null];
  const result = await getTenantSqlClient().transaction(tx=>[
    tx.query("select set_config('app.current_user_id',$1,true)",[tenant.ownerUserId]),
    tx.query(NATIVE_ACCOUNTS_QUERY,[tenant.ownerUserId,accountId ? [accountId] : null]),
    tx.query(NATIVE_SALES_QUERY,args),
    tx.query(NATIVE_CAPTURED_FX_QUERY,snapshotParams(tenant, accountId, range)),
  ],{isolationLevel:"RepeatableRead",readOnly:true});
  const accountsComplete = result[1].length <= 200;
  const fx = accountsComplete && result[2][0]?.complete === true
    ? await finishSnapshotRead(tenant, accountId, range, NATIVE_CAPTURED_FX_QUERY, result[3][0]) : null;
  const historyComplete = fx !== null;
  const captures = (fx ?? []) as {accountId:string; at:string; capturedAt:string|null; currencies:string[]|null; fx:FxEvidence[]; owned:boolean}[];
  if (captures.some(row=>!row.owned)) throw new Error("native_snapshot_owner_mismatch");
  return {accounts:result[1].slice(0,200) as NativeStoredAccount[], accountsComplete, historyComplete,
    entries:(historyComplete ? result[2][0].rows : []) as SaleEntry[], captures};
}

/** Import needs account choices, but duplicate/order evidence only for the account
 * being reviewed. Keep bounded reads and RLS; snapshots are not trade evidence. */
export async function readNativeImportLedger(tenant: TenantContext, accountId?: string) {
  if (!UUID.test(tenant.ownerUserId) || (accountId && !UUID.test(accountId))) throw new Error('native_invalid_scope');
  const result = await getTenantSqlClient().transaction(tx => [
    tx.query("select set_config('app.current_user_id',$1,true)", [tenant.ownerUserId]),
    tx.query(NATIVE_ACCOUNTS_QUERY, [tenant.ownerUserId, null]),
    tx.query(NATIVE_ENTRIES_QUERY, [tenant.ownerUserId, accountId ?? null]),
  ], { isolationLevel: 'RepeatableRead', readOnly: true });
  const accounts = result[1].slice(0, 200) as NativeStoredAccount[];
  const accountsComplete = result[1].length <= 200;
  const entriesComplete = result[2][0]?.complete === true;
  return { accounts, accountsComplete, entriesComplete,
    entries: (entriesComplete ? result[2][0].rows : []) as NativeStoredEntry[] };
}

/** Private reconstruction input only. Invalid quantities/valuations never return
 * through readNativeLedger; the cutoff builder may reuse immutable market quotes. */
export async function readNativeSnapshotObservations(tenant:TenantContext,accountId:string,range: NativeSnapshotRange = {}) {
  if(!UUID.test(tenant.ownerUserId)||!UUID.test(accountId)) throw new Error("native_invalid_scope");
  const result=await getTenantSqlClient().transaction(tx=>[
    tx.query("select set_config('app.current_user_id',$1,true)",[tenant.ownerUserId]),
    tx.query(NATIVE_OBSERVATIONS_QUERY,snapshotParams(tenant, accountId, range)),
  ],{readOnly:true});
  const observations = await finishSnapshotRead(tenant, accountId, range, NATIVE_OBSERVATIONS_QUERY, result[1][0]);
  if (!observations) throw new Error("native_snapshot_range_incomplete");
  return observations as {accountId:string;evidence:unknown}[];
}

/** Mutation preflight reads at most the affected two accounts, an exact retry,
 * and each account's latest capture. The SQL writer rechecks under its owner lock. */
async function readNativeMutationContext(tenant: TenantContext, input: NativeMutation) {
  if (!UUID.test(tenant.ownerUserId)) throw new Error("native_invalid_scope");
  const ids = input.event?.type === "transfer" ? [input.accountId, input.event.peerAccountId] : [input.accountId];
  const wide = (input.event && "quantity" in input.event && needsWideQuantity(input.event.quantity))
    || input.opening?.positions.some(position => needsWideQuantity(position.quantity));
  const receipt = input.event && "income" in input.event && input.event.income;
  const result = await getTenantSqlClient().transaction(tx => [
    tx.query("select set_config('app.current_user_id',$1,true)", [tenant.ownerUserId]),
    tx.query(NATIVE_ACCOUNTS_QUERY, [tenant.ownerUserId, ids]),
    tx.query(`select native_data->'request' as request from event_ledger_entries
      where canonical_owner_user_id=$1::uuid and native_operation_id=$2::uuid and native_data is not null limit 1`, [tenant.ownerUserId, input.operationId]),
    tx.query(`select distinct on (account_id) account_id as "accountId",(native_evidence->'frame'->>'at') as at,native_evidence->'frame'->>'boundary' as boundary
      from daily_portfolio_snapshots where canonical_owner_user_id=$1::uuid and account_id=any($2::uuid[]) and native_evidence is not null
      order by account_id,(native_evidence->'frame'->>'at')::timestamptz desc,(native_evidence->'frame'->>'boundary' is null) desc`, [tenant.ownerUserId, ids]),
    tx.query("select 1 from native_operation_cancellations where canonical_owner_user_id=$1::uuid and operation_id=$2::uuid",[tenant.ownerUserId,input.operationId]),
    ...(input.newAsset ? [tx.query(`select id from assets where canonical_owner_user_id=$1::uuid and account_id=$2::uuid
      and upper(ticker)=$3 and market=$4 and currency=$5 and asset_type is null
      and created_by_id ~ '^broker_account_review_close_v1:[0-9a-f]{64}$' limit 2`,
      [tenant.ownerUserId,input.accountId,input.newAsset.ticker,input.newAsset.market,input.newAsset.currency])] : []),
    ...(wide ? [tx.query(WIDE_ASSET_QUANTITY_SQL, [])] : []),
    ...(receipt ? [tx.query(INCOME_GUARDS_SQL,[tenant.ownerUserId,input.accountId,JSON.stringify(input.event)])] : []),
  ], { isolationLevel: "RepeatableRead", readOnly: true });
  return { accounts: result[1] as NativeStoredAccount[], duplicate: result[2][0], captures: result[3] as { accountId: string; at: string; boundary?: string }[],cancelled:result[4].length>0,
    incomeGuards: receipt ? result.at(-1)?.[0] : null,
    precisionReady: !wide || result.at(-1)?.length === 1,
    reviewedIdentityId: input.newAsset && result[5]?.length === 1 ? result[5][0].id : null };
}

type NativeUserEvent = NativeEvent extends infer E ? E extends NativeEvent ? Omit<E, "id" | "sequence" | "source"> : never : never;
export type NativeMutation = {
  operationId: string; accountId: string; expectedSequence: number | null;
  opening?: NativeOpening;
  event?: NativeUserEvent;
  newAsset?: { id: string; name: string; ticker: string; market: "us" | "korea"; currency: "USD" | "KRW"; assetType: "stock" | "etf" };
  history?: HistoricalTrade;
};

function strictKeys(value: object, keys: string[]) { return Object.keys(value).every(key => keys.includes(key)); }
/** No owner, source, fixture or provider evidence is accepted from the browser. */
export function validNativeMutation(value: unknown): value is NativeMutation {
  try { return validNativeMutationChecked(value); } catch { return false; }
}
function validNativeMutationChecked(value: unknown): value is NativeMutation {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as NativeMutation;
  if (!strictKeys(v, ["operationId", "accountId", "expectedSequence", "opening", "event", "newAsset", "history"]) || typeof v.operationId !== "string" || typeof v.accountId !== "string" || !UUID.test(v.operationId) || !UUID.test(v.accountId) || (v.expectedSequence !== null && (!Number.isSafeInteger(v.expectedSequence) || v.expectedSequence < 0))) return false;
  if ([v.opening, v.event, v.history, v.newAsset].some(field => field !== undefined && (!field || typeof field !== "object" || Array.isArray(field)))) return false;
  if (Number(!!v.opening) + Number(!!v.event) + Number(v.history?.void === true) !== 1) return false;
  if (v.history) {
    const h = v.history;
    if (!strictKeys(h, ["reason", "notInOpening", "replaces", "afterEventId", "void"]) || h.notInOpening !== true || typeof h.reason !== "string" || !h.reason.trim() || h.reason.length > 300 || v.expectedSequence === null) return false;
    for (const id of [h.replaces, h.afterEventId]) if (id !== undefined && (typeof id !== "string" || !UUID.test(id))) return false;
    if (h.void !== undefined ? h.void !== true || !h.replaces || h.afterEventId || v.newAsset : !v.event || !["buy", "sell"].includes(v.event.type) || h.replaces && v.newAsset) return false;
  }
  if (v.opening) {
    if (v.expectedSequence !== null || v.newAsset || !Array.isArray(v.opening.positions)) return false;
    if (v.opening.cashTracking === "excluded") {
      if (!strictKeys(v.opening, ["at", "cashTracking", "positions"])) return false;
    } else if (!strictKeys(v.opening, ["at", "cash", "positions"]) || !v.opening.cash) return false;
  }
  if (v.event) {
    const tradeFields = ["assetId", "quantity", "price", "currency", "settlement", "settlementStatus", "executionUnitPrice", "executionTotal", "memo", "orderUnitPrice", "fractionalOrder", "fee", "tax", "executionGrossKrw", "reportedFxRate", "netSettlementKrw"];
    const fields: Record<string, string[]> = { deposit: ["amount", "currency"], withdraw: ["amount", "currency"], dividend: ["amount", "currency", "assetId", "cashTracking", "income"], fee: ["amount", "currency", "assetId", "cashTracking", "income"], buy: tradeFields, sell: tradeFields, exchange: ["debit", "credit", "fee"], transfer: ["direction", "amount", "currency", "transferId", "peerAccountId"], split: ["assetId", "ratio"], cost_basis: ["assetId", "costLots"] };
    if ((v.event.type === "dividend" || v.event.type === "fee") && v.event.cashTracking !== undefined && v.event.cashTracking !== "excluded") return false;
    if ((v.event.type === "dividend" || v.event.type === "fee") && v.event.income !== undefined &&
        (!validIncomeEvent(v.event) || (v.event.assetId !== undefined && (typeof v.event.assetId !== "string" || !UUID.test(v.event.assetId))))) return false;
    if (!fields[v.event.type] || !strictKeys(v.event, ["type", "at", "dateEvidence", ...fields[v.event.type]]) || v.expectedSequence === null) return false;
    if (v.event.type === "buy" || v.event.type === "sell") {
      for (const value of [v.event.executionGrossKrw, v.event.reportedFxRate, v.event.netSettlementKrw]) {
        if (value !== undefined && (typeof value !== "string" || !/^\d{1,16}(?:\.\d{1,12})?$/.test(value))) return false;
      }
    }
    if ((v.event.type === "buy" || v.event.type === "sell") && v.event.fractionalOrder !== undefined) {
      const order = v.event.fractionalOrder;
      if (!order || typeof order !== "object" || Array.isArray(order) || !strictKeys(order, ["amountKrw", "reportedFxRate"])) return false;
      if (typeof order.amountKrw !== "string" || (order.reportedFxRate !== undefined && typeof order.reportedFxRate !== "string")) return false;
    }
    if ((v.event.type === "buy" || v.event.type === "sell") && v.event.memo !== undefined && (typeof v.event.memo !== "string" || v.event.memo.length > 300)) return false;
    if (v.event.dateEvidence !== undefined && (!v.event.dateEvidence || !["buy", "sell"].includes(v.event.type) || !strictKeys(v.event.dateEvidence, ["precision", "reportedDate", "timeZone", "policy"]))) return false;
    if ((v.event.type === "buy" || v.event.type === "sell") && v.event.settlementStatus !== undefined && (v.event.settlementStatus !== "unconfirmed" || v.event.settlement !== undefined)) return false;
    if (v.event.type === "buy" || v.event.type === "sell") for (const money of [v.event.settlement, v.event.executionTotal, v.event.executionUnitPrice, v.event.orderUnitPrice, v.event.fee, v.event.tax]) {
      if (money != null && (!strictKeys(money, ["amount", "currency"]) || typeof money.amount !== "string" || !isCurrency(money.currency))) return false;
    }
  }
  if (v.newAsset) {
    const a = v.newAsset;
    if (!strictKeys(a, ["id", "name", "ticker", "market", "currency", "assetType"]) || v.event?.type !== "buy"
      || typeof a.id !== "string" || !UUID.test(a.id) || typeof a.name !== "string" || !a.name.trim() || a.name.length > 100
      || typeof a.ticker !== "string" || !/^[A-Z0-9.-]{1,20}$/.test(a.ticker)
      || !["us", "korea"].includes(a.market) || !["stock", "etf"].includes(a.assetType) || !isCurrency(a.currency)) return false;
    if ((v.event as NativeEvent & { assetId: string; currency: string }).assetId !== a.id || (v.event as NativeEvent & { currency: string }).currency !== a.currency || (a.market === "us") !== (a.currency === "USD")) return false;
  }
  const lots = v.opening?.positions.flatMap(p => p.costLots ?? []) ?? (v.event?.type === "cost_basis" ? v.event.costLots : []);
  if (!Array.isArray(lots) || lots.some(lot => lot.source !== "user_native_ledger")) return false;
  return true;
}

export async function writeNativeMutation(tenant: TenantContext, input: NativeMutation) {
  if (!validNativeMutation(input)) return { status: "invalid" as const, reason: "invalid_input" };
  if (input.event?.type === "transfer" && !UUID.test(input.event.peerAccountId ?? "")) return { status: "invalid" as const, reason: "transfer_peer_missing" };
  const ledger = await readNativeMutationContext(tenant, input);
  const duplicate = ledger.duplicate;
  if (duplicate) return { status: canonical(duplicate.request) === canonical(input) ? "existing" as const : "conflict" as const };
  if(ledger.cancelled) return {status:"invalid" as const,reason:"operation_cancelled"};
  const account = ledger.accounts.find(row => row.id === input.accountId);
  if (account?.active === false) return { status: "inactive" as const };
  if (!account || (account.state?.sequence ?? null) !== input.expectedSequence) return { status: "conflict" as const };
  if (input.event && "income" in input.event && input.event.income) {
    const evidence = ledger.incomeGuards;
    if (!evidence || evidence.target !== true) return { status: "conflict" as const };
    const receipt = input.event.income;
    if (!receipt.void) {
      if (evidence.reinvestment !== true) return { status:"invalid" as const,reason:"invalid_reinvestment" };
      if (evidence.duplicate !== false) return { status:"invalid" as const,reason:"income_reference_used" };
      if (evidence.similar !== false && !receipt.separatePayment) return { status:"invalid" as const,reason:"similar_income" };
    }
  }
  if (!ledger.precisionReady) return { status: "invalid" as const, reason: "quantity_precision_unavailable" };
  const changes: NonNullable<ReturnType<typeof change>>[] = [];
  let newAsset = input.newAsset;
  let userEvent = input.event;
  // Rebuy uses the existing identity, including an archived zero holding. The
  // original request remains the idempotency key's payload, not its projection.
  if (newAsset && userEvent?.type === "buy") {
    const matches = account.assets.filter(a => a.ticker?.toUpperCase() === newAsset!.ticker && a.market === newAsset!.market);
    if (matches.length > 1 || matches.some(a => a.currency !== newAsset!.currency ||
        (a.assetType !== newAsset!.assetType && a.id !== ledger.reviewedIdentityId))) return { status: "invalid" as const, reason: "instrument_identity_conflict" };
    if (matches.length === 1) { userEvent = { ...userEvent, assetId: matches[0].id }; newAsset = undefined; }
  }
  if (userEvent && "assetId" in userEvent && userEvent.assetId && !newAsset && !account.assets.some(asset => asset.id === userEvent.assetId)) return { status: "invalid" as const, reason: "holding_scope_mismatch" };
  const at = input.opening?.at ?? input.event?.at ?? "";
  if (!input.history?.void && !nativeTradeTimeAllowed(at, userEvent?.dateEvidence)) return { status: "invalid" as const, reason: "invalid_time" };
  const trade = userEvent?.type === "buy" || userEvent?.type === "sell";
  const affectedAt = nativeTradeImpactAt(at,userEvent?.dateEvidence);
  const frozen = input.event && ledger.captures.some(s => (Date.parse(s.at) > Date.parse(affectedAt) || (s.boundary !== "before" && Date.parse(s.at) === Date.parse(affectedAt))));
  if (trade && account.state && userEvent?.dateEvidence && userEvent.dateEvidence.reportedDate <= nativeTradeServiceDate(Date.parse(account.state.startedAt)) && !input.history?.replaces)
    return { status: "invalid" as const, reason:"opening_day_order_unknown" };
  async function revise() {
    const complete = await readReplayScope(tenant, input.accountId);
    if (!complete) return { status: "invalid" as const, reason: "historical_scope_too_large" };
    if (complete.accounts.find(row => row.id === input.accountId)?.state?.sequence !== input.expectedSequence) {
      // An identical request may commit between the two repeatable-read
      // preflights. Resolve its original operation before treating a changed
      // replay sequence as a conflict; never replay the same command twice.
      const current = await readNativeMutationContext(tenant, input);
      if (current.duplicate) return { status: canonical(current.duplicate.request) === canonical(input) ? "existing" as const : "conflict" as const };
      if (current.cancelled) return { status: "invalid" as const, reason: "operation_cancelled" };
      return { status: "conflict" as const };
    }
    if (complete.entries.some(row => row.id === input.operationId)) return { status: "conflict" as const };
    let replay;
    try {
      replay = replayNativeTrade(complete.accounts, complete.entries, {
        ...input, event: userEvent, history: input.history ?? { reason: "Historical execution", notInOpening: true },
      }).map(change => change.accountId === input.accountId && newAsset ? { ...change, newAsset } : change);
    } catch (error) {
      if (error instanceof TradeReplayError) return { status: "invalid" as const, reason: error.message, issue: error.issue };
      if (error instanceof Error && error.message === "historical_original_missing") return { status: "conflict" as const };
      return { status: "invalid" as const, reason: error instanceof Error ? error.message : "historical_replay_invalid" };
    }
    // The revision row and command each have a separate PostgreSQL size bound.
    if (replay.some(row => Buffer.byteLength(JSON.stringify(row.effective)) > 7_000_000)
      || Buffer.byteLength(JSON.stringify(replay)) > 14_000_000) return { status: "invalid" as const, reason: "historical_scope_too_large" };
    const result = await getTenantSqlClient().transaction(tx => [
      tx.query("select set_config('app.current_user_id',$1,true),set_config('lock_timeout','2000',true),set_config('statement_timeout','8000',true),set_config('app.trade_reliability_version','0059',true)", [tenant.ownerUserId]),
      tx.query("select pg_advisory_xact_lock(hashtextextended($1,0))", [`varda.portfolio_mutation.v1:${tenant.ownerUserId}`]),
      tx.query("select apply_native_trade_revision($1::uuid,$2::uuid,$3::jsonb,$4::jsonb) as status", [tenant.ownerUserId,input.operationId,JSON.stringify(input),JSON.stringify(replay)]),
    ], { isolationLevel: "ReadCommitted" });
    const status = result[2][0]?.status;
    if (status === "operation_cancelled") return {status:"invalid" as const,reason:status};
    if (!["created", "existing", "conflict"].includes(String(status))) throw new Error("native_write_unavailable");
    return { status: status as "created" | "existing" | "conflict" };
  }
  if (input.history || trade && account.state && (frozen || Date.parse(at) < Date.parse(account.state.at)
    || (account.state.dateEvidence || userEvent?.dateEvidence) && nativeTradeServiceDate(Date.parse(account.state.at)) === nativeTradeServiceDate(Date.parse(at)))) return revise();
  if (frozen) return { status: "invalid" as const, reason: "event_precedes_recorded_snapshot" };
  let rejection = "state_or_event_mismatch";
  function change(a: NativeStoredAccount, event: NativeEvent | null) {
    if (a.state && a.assets.some(asset => !asset.archived && !a.state!.positions.some(p => p.assetId === asset.id && p.currency === asset.currency && Decimal.from(p.quantity).compare(asset.quantity) === 0))) return null;
    if (a.state && a.state.positions.some(p => !a.assets.some(asset => asset.id === p.assetId && asset.currency === p.currency && Decimal.from(asset.quantity).compare(p.quantity) === 0 && asset.archived === (Decimal.from(p.quantity).compare(0) === 0)))) return null;
    const result = event && a.state ? applyNativeEvent(a.state, event) : createNativePortfolioState({ ...input.opening!, accountId: a.id });
    if (!result.ok) {
      if (event?.type === "sell" && result.reason === "insufficient_quantity") rejection = result.reason;
      return null;
    }
    const next = "next" in result ? result.next : result.state;
    if (!a.state && (a.assets.filter(x => !x.archived).some(asset => !next.positions.some(p => p.assetId === asset.id && p.currency === asset.currency && Decimal.from(p.quantity).compare(asset.quantity) === 0)) || next.positions.some(p => !a.assets.some(asset => !asset.archived && asset.id === p.assetId && asset.currency === p.currency && Decimal.from(asset.quantity).compare(p.quantity) === 0)))) return null;
    return { accountId: a.id, expectedState: a.state, expectedAssets: a.assets, next, event: event ?? { type: "opening", at }, effect: "next" in result ? { cashLegs: result.cashLegs, quantityDelta: result.quantityDelta, realized: result.realized, execution: result.execution } : null, entryId: randomUUID(), serviceDate: event?.dateEvidence?.reportedDate ?? resolveSnapshotCycle(new Date(at)).snapshotDate, newAsset: a.id === input.accountId ? newAsset ?? null : null };
  }
  const event = userEvent ? { ...userEvent, id: input.operationId, sequence: (account.state?.sequence ?? 0) + 1, source: "user_native_ledger" } as NativeEvent : null;
  // New zero-quantity instrument is introduced only as part of its actual first buy.
  const primary = change(account, event);
  if (!primary) return { status: "invalid" as const, reason: rejection };
  changes.push(primary);
  if (event?.type === "transfer") {
    const peer = ledger.accounts.find(a => a.id === event.peerAccountId);
    if (!peer?.state || peer.active === false || peer.id === account.id || event.transferId !== input.operationId) return { status: "invalid" as const, reason: "transfer_peer_missing" };
    const other = change(peer, { ...event, direction: event.direction === "out" ? "in" : "out", peerAccountId: account.id, sequence: peer.state.sequence + 1 });
    if (!other) return { status: "invalid" as const, reason: "transfer_peer_mismatch" };
    changes.push(other);
  }
  const resultRows = await getTenantSqlClient().transaction(tx => [
    tx.query("select set_config('app.current_user_id',$1,true),set_config('lock_timeout','2000',true),set_config('statement_timeout','8000',true),set_config('app.trade_reliability_version','0059',true)", [tenant.ownerUserId]),
    tx.query("select 1/(case when rolsuper or rolbypassrls then 0 else 1 end) as safe from pg_roles where rolname=current_user"),
    tx.query("select pg_advisory_xact_lock(hashtextextended($1,0))", [`varda.portfolio_mutation.v1:${tenant.ownerUserId}`]),
    // The native writer already fences cash-inclusive captures. Holdings-only
    // accounts publish a different snapshot source under this same owner lock.
    // Route a late fill through the revision writer so its historical holdings
    // valuations are invalidated and queued atomically with the corrected ledger.
    tx.query(`select case when $3::jsonb->'event'->>'type' in ('buy','sell')
      and exists(select 1 from daily_portfolio_snapshots s
        where s.canonical_owner_user_id=$1::uuid and s.account_id=($3::jsonb->>'accountId')::uuid
          and ((s.source='varda_manual_daily_snapshot' and not s.is_sample and (${holdingsCutoffAppliesSql("s","$5::timestamptz")}))
            or (s.native_evidence is not null and (
              (s.native_evidence#>>'{frame,at}')::timestamptz > $5::timestamptz
              or ((s.native_evidence#>>'{frame,at}')::timestamptz = $5::timestamptz and s.native_evidence#>>'{frame,boundary}' is distinct from 'before')
            ))))
      and not exists(select 1 from event_ledger_entries e
        where e.canonical_owner_user_id=$1::uuid and e.native_operation_id=$2::uuid)
      and not exists(select 1 from native_operation_cancellations c
        where c.canonical_owner_user_id=$1::uuid and c.operation_id=$2::uuid)
      then 'event_precedes_recorded_snapshot'
      else apply_native_portfolio_tenant_mutation($1::uuid,$2::uuid,$3::jsonb,$4::jsonb)
      end as status`, [tenant.ownerUserId, input.operationId, JSON.stringify(input), JSON.stringify(changes), affectedAt]),
  ], { isolationLevel: "ReadCommitted" });
  const rows = resultRows[3];
  const status = rows[0]?.status;
  // A holdings close or a native capture can commit after preflight. The
  // append writer has made no changes in this case. Preserve the request ID.
  if (status === "event_precedes_recorded_snapshot" && trade) return revise();
  if (status === "event_precedes_recorded_snapshot" || status === "operation_cancelled") return { status: "invalid" as const, reason: status };
  if (!["created", "existing", "conflict", "inactive"].includes(String(status))) throw new Error("native_write_unavailable");
  return { status: status as "created" | "existing" | "conflict" | "inactive" };
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  return JSON.stringify(value);
}

/** A missing row is unconfirmed, never proof that a timed-out POST failed. */
export async function readNativeOperationReceipt(tenant: TenantContext, operationId: string) {
  if (!UUID.test(operationId) || !UUID.test(tenant.ownerUserId)) throw new Error("invalid_request");
  const [, rows] = await getTenantSqlClient().transaction(tx => [
    tx.query("select set_config('app.current_user_id',$1,true)", [tenant.ownerUserId]),
    tx.query(`select e.account_id as "accountId",e.native_sequence as sequence,
        coalesce((select max(r.marker_sequence) from native_ledger_revisions r
          where r.canonical_owner_user_id=$1::uuid and r.account_id=e.account_id and r.marker_sequence<=e.native_sequence),0) as revision,
        coalesce(e.native_data#>>'{event,affectedAt}',e.native_data#>>'{event,at}') as "affectedAt",
        e.native_data#>'{event,dateEvidence}' as "dateEvidence"
      from event_ledger_entries e
      where e.canonical_owner_user_id=$1::uuid and e.native_operation_id=$2::uuid and e.native_data is not null
        and e.native_data#>>'{request,accountId}'=e.account_id::text limit 1`, [tenant.ownerUserId,operationId]),
  ], { readOnly: true });
  const row = rows[0];
  if (!row) return null;
  const affectedAt = nativeTradeImpactAt(row.affectedAt, row.dateEvidence);
  return { operationId, accountId: row.accountId, sequence: row.sequence, revision: row.revision,
    affectedAt, affectedFrom: nativeTradeServiceDate(Date.parse(affectedAt)) };
}

export async function readNativeOperation(tenant: TenantContext, operationId: string) {
  if (!UUID.test(operationId) || !UUID.test(tenant.ownerUserId)) throw new Error("invalid_request");
  const result = await getTenantSqlClient().transaction(tx => [
    tx.query("select set_config('app.current_user_id',$1,true)", [tenant.ownerUserId]),
    tx.query("select 1 from event_ledger_entries where canonical_owner_user_id=$1::uuid and native_operation_id=$2::uuid and native_data is not null limit 1", [tenant.ownerUserId,operationId]),
    tx.query("select 1 from native_operation_cancellations where canonical_owner_user_id=$1::uuid and operation_id=$2::uuid",[tenant.ownerUserId,operationId]),
  ], { isolationLevel:"RepeatableRead",readOnly: true });
  return result[1].length ? "committed" as const : result[2].length ? "cancelled" as const : "unconfirmed" as const;
}

export async function cancelNativeOperation(tenant:TenantContext,operationId:string) {
  if(!UUID.test(operationId)||!UUID.test(tenant.ownerUserId)) throw new Error("invalid_request");
  const result=await getTenantSqlClient().transaction(tx=>[
    tx.query("select set_config('app.current_user_id',$1,true),set_config('lock_timeout','2000',true),set_config('statement_timeout','8000',true),set_config('app.trade_reliability_version','0059',true)",[tenant.ownerUserId]),
    tx.query("select cancel_native_operation($1::uuid,$2::uuid) as status",[tenant.ownerUserId,operationId]),
  ],{isolationLevel:"ReadCommitted"});
  const status=result[1][0]?.status;
  if(status!=="committed"&&status!=="cancelled") throw new Error("unavailable");
  return status as "committed"|"cancelled";
}
