import "server-only";
import { sqlClient } from "@/db/client";
import { getPortfolioAnalysisScopeTargets } from "@/db/queries/portfolio-analysis-scope-targets";
import type { PortfolioAnalysisScope } from "@/lib/portfolio-analysis-scope";
import type { TenantContext } from "@/lib/session-resolver-contract";
import { snapshotWorkRevisionAppliesSql } from "@/lib/snapshots/holdings-revision-policy";
import { summarizeSnapshotProgress } from "@/lib/snapshots/progress";
import { holdingsPortfolioSql } from "@/lib/portfolio-presentation-policy";

type RequestScope = {tenantContext: TenantContext; scope: PortfolioAnalysisScope; serviceDate: string};

/** The current baseline and the interrupted history repair are different
 * questions. Retain sold accounts and count only work at each cutoff's revision. */
export async function readOwnedSnapshotProgress(input: RequestScope) {
  const targets = await getPortfolioAnalysisScopeTargets(input);
  const rows = await sqlClient.query(`with owned as (
    select a.id,a.canonical_owner_user_id,case when ${holdingsPortfolioSql("a")} then 'legacy' else 'native' end as stage
      ,(a.native_state is not null or exists (select 1 from assets h where h.account_id=a.id and h.canonical_owner_user_id=a.canonical_owner_user_id
        and h.archived_at is null and h.asset_type in ('etf','stock','pension','commodity')
        and (h.quantity>0 or h.fractional_krw_value>0))) as required
    from accounts a where a.canonical_owner_user_id=$1::uuid and a.is_active and a.account_type<>'cash'
      and ($3::boolean or a.id=any($4::uuid[]) or exists(select 1 from assets h where h.account_id=a.id
        and h.canonical_owner_user_id=$1::uuid and h.id=any($5::uuid[])))
  ), current_work as (
    select a.id,w.snapshot_date, w.revision,
      case when w.status='running' and (w.lease_until is null or w.lease_until<=clock_timestamp()) then
        case when w.attempts>=4 then 'failed' else 'pending' end else w.status end as status,
      w.attempts>=4 and w.status<>'completed' as exhausted
    from owned a join daily_snapshot_work w on w.account_id=a.id and w.stage=a.stage
      and w.canonical_owner_user_id=a.canonical_owner_user_id
    where w.snapshot_date<=$2::date and (w.snapshot_date=$2::date or w.revision>0)
      and w.revision=coalesce((select max(r.marker_sequence) from native_ledger_revisions r
        where r.canonical_owner_user_id=a.canonical_owner_user_id and r.account_id=a.id
          and ${snapshotWorkRevisionAppliesSql("w")}),0)
  ), coverage as (
    select * from current_work
    union all
    select a.id,$2::date,null::int,'unknown',false from owned a
      where a.required and not exists(select from current_work w where w.id=a.id and w.snapshot_date=$2::date)
  )
  select status, snapshot_date=$2::date as today, count(*)::int as count,
    min(snapshot_date)::text as first,max(snapshot_date)::text as last,
    case when min(revision)=max(revision) then max(revision)::int end as revision,bool_or(exhausted) as exhausted
    from coverage group by status,snapshot_date=$2::date order by status,today`,
    [input.tenantContext.ownerUserId, input.serviceDate, targets.includesAllOwnedAccounts,
      [...targets.wholeAccountIds], [...targets.directAssetIds]]) as {
        status: string; count: number; today: boolean; first: string; last: string; revision: number; exhausted: boolean;
      }[];
  const account = input.scope.kind === "account";
  return {
    state: summarizeSnapshotProgress(rows), today: summarizeSnapshotProgress(rows.filter(r=>r.today)),
    ranges: rows.map(r=>({...r,revision:account ? r.revision : null})),
  };
}

type Progress = Awaited<ReturnType<typeof readOwnedSnapshotProgress>>;

export function getOwnedLegacySnapshotProgress(input: RequestScope): Promise<Progress["today"]>;
export function getOwnedLegacySnapshotProgress(input: RequestScope, includeRanges: true): Promise<Progress>;
export async function getOwnedLegacySnapshotProgress(input: RequestScope, includeRanges = false) {
  const progress = await readOwnedSnapshotProgress(input);
  return includeRanges ? progress : progress.today;
}
