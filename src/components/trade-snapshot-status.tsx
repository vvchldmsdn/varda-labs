"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type { readOwnedSnapshotProgress } from "@/db/queries/snapshot-progress";
import { T } from "@/components/i18n/localized-text";
import { snapshotProgressMessage } from "@/lib/snapshots/progress";

type Result = Awaited<ReturnType<typeof readOwnedSnapshotProgress>>;
type Props = {hideComplete?:boolean;silent?:boolean; initial?:Result; accountId?:string; scope?:string; saved?:boolean | string | null; epoch?:string | null};
export function TradeSnapshotStatus({accountId,scope="all",saved,epoch,initial,silent,hideComplete}:Props) {
  const key=accountId ? "account:"+accountId : scope;
  return <Status key={JSON.stringify([key,saved,epoch,initial])} initial={initial} scope={key} hideComplete={hideComplete} silent={silent} saved={!!saved}/>;
}
function Status({scope,saved,initial,silent,hideComplete}:{hideComplete?:boolean;silent?:boolean;scope:string;saved:boolean;initial?:Result}) {
  const router=useRouter();
  const [data,setData]=useState<Result|null>(initial ?? null);
  const [failed,setFailed]=useState(false);
  useEffect(()=>{
    const activeWork=(s:Result)=>s.ranges.some(r=>r.status==="pending" || r.status==="running" || r.status==="failed" && !r.exhausted);
    if (initial && !activeWork(initial)) return;
    const completed=(s:Result)=>JSON.stringify(s.ranges.filter(r=>r.status==="completed"));
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>|undefined, tries=0, previous=initial ? completed(initial) : "";
    async function check() {
      try {
        const response=await fetch("/api/portfolio/snapshot-progress?scope="+encodeURIComponent(scope),{
          cache:"no-store",signal:controller.signal,
        });
        if(!response.ok) throw new Error();
        const next:Result=await response.json();
        if(controller.signal.aborted) return;
        setData(next);
        const active=activeWork(next);
        const version=completed(next);
        if(previous && previous!==version) router.refresh();
        previous=version;
        if(active && tries<5) timer=setTimeout(check,[3000,6000,12000,24000,45000][tries++]);
      } catch { if (!controller.signal.aborted) setFailed(true); }
    }
    if(initial) timer=setTimeout(check,3000); else void check();
    return ()=>{controller.abort();clearTimeout(timer);};
  },[scope,router,initial]);
  if (hideComplete && !failed && !saved && data?.state==="completed" && (data.today==="completed" || data.today==="unknown")) return null;
  if (silent || (!failed && !saved && (!data || !data.ranges.length))) return null;
  return <div role="status" className="my-2 text-sm leading-5" data-snapshot-status={data?.state}>
    {saved && <strong><T ko="거래 저장 완료" en="Trade saved"/> · </strong>}
    {failed ? <T ko="반영 상태 조회 실패" en="Could not check progress"/> :
      !data ? <T ko="반영 상태 확인 중" en="Checking progress"/> :
      !data.ranges.length ? <T ko="확인할 마감 작업 없음" en="No closing work on record"/> :
      <T {...snapshotProgressMessage(data.state)}/>}
    {data && data.today!==data.state && data.today!=="unknown" && <> · <T ko="오늘 기준" en="Today"/> <T {...snapshotProgressMessage(data.today)}/></>}
    {data && data.ranges.length>0 && data.state!=="completed" && <details>
      <summary><T ko="반영 범위" en="Closing records"/></summary>
      {data.ranges.map(r=><p key={r.status+String(r.today)}>
        {r.first}{r.first!==r.last && " – "+r.last} · {r.count}<T ko="건" en=" records"/>
        {r.revision!=null && " · r"+r.revision} · <T {...snapshotProgressMessage(r.status as Result["state"])}/>
        {r.exhausted && <T ko=" 운영 확인 필요" en=" Operator review needed"/>}
      </p>)}
    </details>}
  </div>;
}
