import "server-only";
import {getTenantSqlClient} from "@/db/tenant-client";
import type {TenantContext} from "@/lib/session-resolver-contract";
import type {Run,Saved} from "@/lib/forecast/personal-paths";
import type {WeightAsset} from "@/lib/v54-weight-experiment";
import type {SimulationResearchUniverseSelection} from "@/lib/simulation-research-universe-preflight";

export type ArchiveOriginal={
  opening:import("@/lib/forecast/close-basis").Mark[];
  run:Run; selection:SimulationResearchUniverseSelection; assets:WeightAsset[];
  version:string; calendar:string; inputs:string; nextOpen:string;
};
export async function archiveRows(tenant:TenantContext, scope:string,id?:string){
  const [,rows]=await getTenantSqlClient().transaction(tx=>[
    tx.query("select set_config('app.current_user_id',$1,true)",[tenant.ownerUserId]),
    tx.query(`select id,origin::text,horizon,lookback,issued_at,
      original->'run'->'model'->'bands'->-1->'mid' as median,
      case when id=$3 then original end as original from personal_forecasts
      where owner_user_id=$1::uuid and scope_key=$2 and ($3::text is null or id=$3)
      order by issued_at desc limit 50`,[tenant.ownerUserId,scope,id??null])
  ],{readOnly:true});
  return rows as (Saved & {original:ArchiveOriginal|null;issued_at:string})[];
}

export async function storeForecast(tenant:TenantContext,scope:string,source:ArchiveOriginal){
  const {run}=source;
  const [,rows]=await getTenantSqlClient().transaction(tx=>[
    tx.query("select set_config('app.current_user_id',$1,true)",[tenant.ownerUserId]),
    tx.query(`insert into personal_forecasts(owner_user_id,scope_key,id,origin,horizon,lookback,original)
      values($1::uuid,$2,$3,$4::date,$5,$6,$7::jsonb) on conflict do nothing returning id`,
      [tenant.ownerUserId,scope,run.id,run.origin,run.horizon,run.lookback,JSON.stringify(source)])
  ]);
  return rows.length===1;
}
