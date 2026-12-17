import "server-only";
import { CANONICAL_REVIEW_RULE } from "@/lib/cairn-v2/canonical-close";
import { runTenantReadTransaction } from "@/db/tenant-transaction-context";
import type { TenantContext } from "@/lib/session-resolver-contract";
import { projectReviewedHistoryPositions, projectReviewedHistoryTrades, type ReviewedHistoryPosition, type ReviewedHistoryTrade } from "@/lib/cairn-v2/reviewed-history-positions";

export type { ReviewedHistoryPosition, ReviewedHistoryTrade } from "@/lib/cairn-v2/reviewed-history-positions";

export type ReviewedHistoryPoint = {
  date: string;
  valueKrw: number | null;
  dailyReturnPct: number | null;
  returnPct: number | null;
  segment: string | null;
  estimated: boolean;
  positions?: ReviewedHistoryPosition[];
  trades?: ReviewedHistoryTrade[];
};
export type AccountHistoryReview = {
  source: "broker_account_review_v1";
  materialized?: true;
  currency: "KRW";
  basis: "reviewed_holdings_excluding_cash";
  startDate: string;
  endDate: string;
  excludedLabels: string[];
  excludedTickers?: string[];
  usesEstimates: boolean;
  points: ReviewedHistoryPoint[];
};

// Pick the latest publication before restricting the request window so an older
// estimate cannot silently reappear while a corrected interval is selected.
// An event on valuation day D can affect cutoff D+1. Cutoff D closed the previous
// day and remains eligible. Backdated edits use the earliest affected day, and
// native date-only records keep the conservative time adjustment.
type ReviewDetail = "values" | "positions" | "attribution";
// Trades remain part of the approval evidence. Once written, quantity, price
// and FX for those instruments come from the same closing rows as the chart.
const reviewedScalars = "(p.value - 'positions' - 'trades')";
// Review DTOs use the morning cutoff date. Stored receipts use the valuation date.
const scalars = `case when s.snapshot_date is null then ${reviewedScalars} else ${reviewedScalars} || jsonb_build_object(
  'valueKrw',s.total_market_value,'returnPct',s.closing_performance->'returnPct',
  'dailyReturnPct',s.closing_performance->'dailyReturnPct','estimated',s.closing_performance->'reviewEstimated',
  'segment',(s.closing_performance->>'segment')::date + 1) end`;
const storedPositions = `case when s.snapshot_date is null then p.value else (${scalars}) || jsonb_build_object(
  'trades',s.closing_performance->'reviewedTrades','positions',(
    select jsonb_agg(jsonb_build_object('key',h.currency || ':' || coalesce(h.ticker,case when h.asset_name='금현물' then 'KRD040200002' end),
        'name',h.asset_name,'ticker',h.ticker,'market',h.market,'currency',h.currency,'quantity',h.quantity,
        'price',h.unit_price,'fxRate',h.fx_rate,'valueKrw',h.market_value_krw) order by h.market,h.ticker,h.asset_name)
    from public.daily_position_snapshots h where h.canonical_owner_user_id=s.canonical_owner_user_id
      and h.account_id=s.account_id and h.snapshot_date=s.snapshot_date and h.source=s.source and not h.is_sample
  )) end`;
const pointProjection = {
  values: scalars,
  positions: `case when p.value->>'date' >= (least(g.end_date,g.last_unaffected_cutoff,$4::date)-31)::text then ${storedPositions} else ${scalars} end`,
  attribution: storedPositions,
};
function accountHistoryReviewSql(detail: ReviewDetail, approved = false, includeTrades = false, opening = false) {
  return `
with selected as (
  select distinct on (r.account_id) r.canonical_owner_user_id, r.account_id, r.captured_revision, r.created_at,
    r.start_date,r.end_date,r.excluded_labels,r.points,r.evidence_hash
    ${opening ? `,(((a.native_state->>'startedAt')::timestamptz at time zone 'Asia/Seoul')-interval '7 hours')::date opening_date` : ""}
  from public.account_history_reviews r
  join public.accounts a on a.id=r.account_id and a.canonical_owner_user_id=r.canonical_owner_user_id and a.is_active
  where ${opening ? `($2::uuid[] is null or r.account_id=any($2::uuid[])) and a.native_state is not null
    and exists (select 1 from public.event_ledger_entries e where e.account_id=r.account_id
      and e.canonical_owner_user_id=r.canonical_owner_user_id and not e.is_sample
      and e.native_data#>>'{event,type}'='opening'
      and e.native_data#>'{state,positions}' @> '[{"costLots":null}]'::jsonb)` :
    approved ? 'r.account_id=any($2::uuid[])' : 'r.account_id=$2::uuid'} and r.canonical_owner_user_id=$1::uuid
    and r.canonical_owner_user_id=nullif(current_setting('app.current_user_id',true),'')::uuid
  order by r.account_id,r.created_at desc,r.evidence_hash desc
)${opening ? `, bounded as (
  select selected.*,sum(octet_length(points::text)) over () as review_bytes from selected
  where opening_date between start_date and end_date
)` : ""}, guarded as (
  select s.*,least(
    (select min((((v.affected_at - case when (e.native_data#>>'{request,event,dateEvidence,precision}'='date_only' or e.id is null)
      and (v.affected_at at time zone 'Asia/Seoul')::time<>'07:00' then interval '12 hours' else interval '0 hours' end) at time zone 'Asia/Seoul')-interval '7 hours')::date)
     from public.native_ledger_revisions v left join public.event_ledger_entries e on e.account_id=v.account_id and
       e.canonical_owner_user_id=v.canonical_owner_user_id and e.native_sequence=v.marker_sequence and e.native_operation_id=v.operation_id
       and not e.is_sample
     where v.account_id=s.account_id and v.canonical_owner_user_id=s.canonical_owner_user_id and v.marker_sequence>s.captured_revision),
    (select min(t.event_date) from public.event_ledger_entries t where t.account_id=s.account_id
      and t.canonical_owner_user_id=s.canonical_owner_user_id and not t.is_sample and t.native_data is null
      and t.event_type in ('buy','sell','split') and coalesce(t.recorded_at,t.created_at)>s.created_at),
    (select min((b.trade->>'tradeDate')::date) from public.broker_recovery_batches batch
      cross join lateral jsonb_array_elements(batch.manifest->'trades') b(trade)
      where batch.account_id=s.account_id and batch.canonical_owner_user_id=s.canonical_owner_user_id
      and batch.recorded_at>s.created_at)
    ) as last_unaffected_cutoff
  from ${opening ? "bounded" : "selected"} s where s.start_date<=$4::date and s.end_date>=$3::date
    ${opening ? "and s.review_bytes<=16777216" : ""}
)
select g.account_id::text,g.evidence_hash,g.captured_revision,
  ((p.ordinality-1)/366)::int as page, min(p.ordinality)::int as first_point,max(p.ordinality)::int as last_point,
  g.start_date::text as start_date,least(g.end_date,g.last_unaffected_cutoff)::text as end_date,g.excluded_labels,
  bool_or(p.value->>'valueKrw' is not null) and bool_and(p.value->>'valueKrw' is null or s.snapshot_date is not null) as materialized,
  jsonb_agg(${approved ? (includeTrades ? "p.value" : "(p.value - 'trades')") : pointProjection[detail]} order by p.ordinality) as points
from guarded g cross join lateral jsonb_array_elements(g.points) with ordinality p(value,ordinality)
left join public.daily_portfolio_snapshots s on s.canonical_owner_user_id=g.canonical_owner_user_id and s.account_id=g.account_id
  and s.snapshot_date=${opening ? "g.start_date + (p.ordinality::int - 1) and s.snapshot_date::text=p.value->>'date'" : "(p.value->>'date')::date"}
  and s.source='varda_manual_daily_snapshot' and not s.is_sample
  and s.rule_version='${CANONICAL_REVIEW_RULE}' and s.closing_performance->>'reviewEvidenceHash'=g.evidence_hash
  and s.total_market_value is not null
where p.value->>'date' between greatest(g.start_date,$3::date)::text and least(g.end_date,g.last_unaffected_cutoff,$4::date)::text
  ${opening ? "and g.opening_date<=least(g.end_date,g.last_unaffected_cutoff) and p.value->>'date'<=g.opening_date::text" : ""}
group by g.account_id,g.evidence_hash,g.captured_revision,g.start_date,g.end_date,g.last_unaffected_cutoff,g.excluded_labels,((p.ordinality-1)/366)
order by g.account_id,page`;
}

export const ACCOUNT_HISTORY_REVIEW_SQL = accountHistoryReviewSql("values");
export const ACCOUNT_HISTORY_ATTRIBUTION_SQL = accountHistoryReviewSql("attribution");
// The native ledger reader runs this in its own repeatable-read transaction.
// Restrict to the latest approved evidence through the opening, never raw uploads.
export const OPENING_REVIEW_SQL = accountHistoryReviewSql("values", true, true, true);

const isDate = (x: unknown): x is string => typeof x === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x)
  && Number.isFinite(Date.parse(x)) && new Date(x + "T00:00:00Z").toISOString().slice(0, 10) === x;
const numberOrNull = (x: unknown) => x === null || typeof x === "number" && Number.isFinite(x);

export function projectAccountHistoryReview(row: Readonly<Record<string, unknown>> | undefined,
  detail: ReviewDetail = "values"): AccountHistoryReview | null {
  if (!row || !isDate(row.start_date) || !isDate(row.end_date) || row.start_date > row.end_date
    || !Array.isArray(row.excluded_labels) || !row.excluded_labels.every(label => typeof label === "string" && label.length > 0 && label.length <= 120)
    || !Array.isArray(row.points) || !row.points.length || row.points.length > 366) return null;
  const points: ReviewedHistoryPoint[] = [];
  for (const p of row.points) {
    if (!p || !isDate(p.date) || p.date < row.start_date || p.date > row.end_date ||
      (points.length && Date.parse(p.date) - Date.parse(points.at(-1)!.date) !== 86_400_000) ||
      !numberOrNull(p.valueKrw) || p.valueKrw !== null && p.valueKrw <= 0 || !numberOrNull(p.returnPct) ||
      !numberOrNull(p.dailyReturnPct) || typeof p.estimated !== "boolean" ||
      (p.segment !== null && (!isDate(p.segment) || p.segment > p.date)) ||
      (p.valueKrw === null && (p.returnPct !== null || p.dailyReturnPct !== null)) ||
      (p.returnPct !== null && p.segment === null)) return null;
    const point: ReviewedHistoryPoint = {date:p.date,valueKrw:p.valueKrw,returnPct:p.returnPct,dailyReturnPct:p.dailyReturnPct,segment:p.segment,estimated:p.estimated};
    if (detail !== "values") {
      const positions = projectReviewedHistoryPositions(p.positions, point.valueKrw);
      const trades = projectReviewedHistoryTrades(p.trades);
      if (positions) point.positions = positions;
      if (trades) point.trades = trades;
    }
    points.push(point);
  }
  const exclusions = row.points[0]?.excludedTickers;
  const excludedTickers = Array.isArray(exclusions) && exclusions.length <= 100 &&
    exclusions.every(ticker => typeof ticker === "string" && /^[A-Z0-9][A-Z0-9.-]{0,15}$/.test(ticker)) ? exclusions : undefined;
  return {source:"broker_account_review_v1",basis:"reviewed_holdings_excluding_cash",currency:"KRW",
    ...(row.materialized === true && {materialized: true}),
    startDate:row.start_date,endDate:row.end_date,excludedLabels:row.excluded_labels,
    ...(excludedTickers && {excludedTickers}),
    usesEstimates:points.some(point=>point.estimated),points};
}

export async function readAccountHistoryReview(tenant: TenantContext, accountId: string, range?: {start:string;end:string},
  detail: ReviewDetail = "values") {
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(accountId) ||
    (range && (!isDate(range.start) || !isDate(range.end) || range.start > range.end))) return null;
  const [rows] = await runTenantReadTransaction(tenant.ownerUserId, tx => [
    tx.query(accountHistoryReviewSql(detail),[tenant.ownerUserId,accountId,range?.start ?? "0001-01-01",range?.end ?? "9999-12-31"]),
  ]);
  return joinReviewPages(rows, detail);
}

/** Pages come from one statement, pinned to one publication per account.
 * Verify cross-page boundaries before exposing any part of the requested run. */
export function joinReviewPages(rows: readonly Readonly<Record<string, unknown>>[], detail: ReviewDetail = "values") {
  let history: AccountHistoryReview | null = null;
  let previous = 0;
  for (const row of rows) {
    const part = projectAccountHistoryReview(row, detail);
    if (!part || row.account_id !== rows[0].account_id || row.evidence_hash !== rows[0].evidence_hash ||
        row.captured_revision !== rows[0].captured_revision || !Number.isInteger(row.first_point) ||
        Number(row.last_point) - Number(row.first_point) + 1 !== part.points.length) return null;
    if (history) {
      if (row.first_point !== previous + 1 ||
          Date.parse(part.points[0].date) - Date.parse(history.points.at(-1)!.date) !== 86400000 ||
          JSON.stringify(part.excludedTickers) !== JSON.stringify(history.excludedTickers) ||
          JSON.stringify(part.excludedLabels) !== JSON.stringify(history.excludedLabels)) return null;
      history.points.push(...part.points);
      history.usesEstimates ||= part.usesEstimates;
      if (!part.materialized) delete history.materialized;
    } else history = part;
    previous = Number(row.last_point);
  }
  return history;
}

export async function readApprovedLabHistory(tenant: TenantContext, ids: string[], start: string, end: string, includeTrades = false) {
  const result = new Map<string, { hash: string; history: AccountHistoryReview; capturedRevision: number }>();
  if (!ids.length) return result;
  const [rows] = await runTenantReadTransaction(tenant.ownerUserId, tx => [
    tx.query(accountHistoryReviewSql("values", true, includeTrades), [tenant.ownerUserId, ids, start, end]),
  ]);
  for (const id of ids) {
    const pages = rows.filter(row => row.account_id === id);
    const history = joinReviewPages(pages, "positions");
    const hash = pages[0]?.evidence_hash;
    if (history && typeof hash === "string") result.set(id, {hash, history, capturedRevision:Number(pages[0].captured_revision)});
  }
  return result;
}
