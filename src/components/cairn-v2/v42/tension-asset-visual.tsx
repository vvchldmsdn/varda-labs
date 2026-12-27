"use client";
import { Button, Select } from "@/components/cairn-ui";

import { ChevronDown } from "lucide-react";
import { useI18n } from "@/components/i18n/locale-provider";
import { useBetaPreferences } from "@/components/cairn-v2/beta-provider";
import { ringShapes } from "@/components/cairn-v2/v38-mobile-allocation";
import type { HoldingSummary } from "@/components/cairn-v2/v16-holding-read";
import { layoutPortfolioTreemap } from "@/lib/portfolio-structure-treemap";

const pct = (value: number | null) => value == null ? "—" : value.toFixed(1) + "%";

export function AssetVisual({rows,partial}:{rows:HoldingSummary[];partial:boolean}) {
  const {t}=useI18n();
  const {selected,setSelected,structureView,setStructureView}=useBetaPreferences();
  const parts = ringShapes(rows,true);
  const holdings = parts.map(part=>({ ...part, row:rows.find(item=>part.key===item.key)! }));
  const active = holdings.find(item=>item.key===selected) ?? holdings[0];
  if(!active)return null;
  const {row} = active;
  const label = (item: HoldingSummary) => [item.name,item.account,pct(item.weight)].filter(Boolean).join(" · ");
  const gap = partial || row.weight == null || row.target == null ? null : Number((row.weight - row.target).toFixed(1));
  const tiles = structureView==="map" ? layoutPortfolioTreemap(holdings.map(item=>({key:item.key,value:item.row.weight!})),100,100) : [];
  return <details className="txStructure" onToggle={revealSection}>
    <summary>{t("포트 구조 상세","Portfolio structure")}<ChevronDown size={16} aria-hidden/></summary>
    <div role="group" aria-label={t("비중 차트","Allocation chart")} className="txViews">
      {(["ring","map"] as const).map(mode=><Button variant="bare" key={mode} type="button" aria-pressed={structureView===mode} onClick={()=>setStructureView(mode)}>{mode==="ring" ? t("원형","Ring") : t("비중 지도","Map")}</Button>)}
    </div>
    <div className="txGraph">
      {structureView==="ring" ? <>
        <svg viewBox="0 0 160 160" role="group" aria-label={t("종목별 비중","Allocation")}>
          {holdings.map(item=><path key={item.key} d={item.d} fill={item.color}
            role="button" tabIndex={0} aria-pressed={item.key===row.key} aria-label={label(item.row)}
            onClick={()=>setSelected(item.key)}
            onKeyDown={e=>{if(e.key===" "||e.key==="Enter"){e.preventDefault();setSelected(item.key)}}}/>)}
        </svg>
        <div className="txRingLabel" aria-hidden><span>{row.name}</span><strong>{pct(row.weight)}</strong></div>
      </> : tiles.map(({key,x,y,width,height})=>{
        const item=holdings.find(entry=>entry.key===key)!;
        const roomy=width>17&&height>14;
        return <Button variant="bare" key={key} type="button" aria-pressed={key===row.key} aria-label={label(item.row)} onClick={()=>setSelected(key)}
          style={{left:x+"%",top:y+"%",width:width+"%",height:height+"%"}}>
          <span style={{background:"color-mix(in srgb, "+item.color+" var(--tx-tint,52%), var(--face))"}}>
            {roomy&&<b>{item.row.name}</b>}
            {roomy&&height>22&&<span>{pct(item.row.weight)}</span>}
          </span>
        </Button>
      })}
    </div>
    <div className="txFocus" aria-live="polite">
      <div>
        <i style={{background:active.color}} aria-hidden/>
        <Select presentation="bare" aria-label={t("상세 종목 선택","Choose asset")} value={row.key} onChange={e=>setSelected(e.target.value)}>
          {holdings.map(item=><option key={item.key} value={item.key}>{[item.row.name,item.row.account].filter(Boolean).join(" · ")}</option>)}
        </Select>
        <b>{row.amount}</b>
      </div>
      <dl>
        <div><dt>{partial?t("소계 내 비중","Subtotal share"):t("현재","Current")}</dt><dd>{pct(row.weight)}</dd></div>
        <div><dt>{t("목표","Target")}</dt><dd>{pct(row.target)}</dd></div>
        <div><dt>{t("차이","Gap")}</dt><dd>{gap==null?"—":(gap>0?"+":"")+gap.toFixed(1)+"%p"}</dd></div>
      </dl>
    </div>
  </details>;
}
/** When a disclosure opens at the very bottom, bring its content above the floating nav. */
export function revealSection(event: React.SyntheticEvent<HTMLDetailsElement>) {
  const node=event.currentTarget;
  if (!node.open) return;
  requestAnimationFrame(()=>{
    if(!node.isConnected || !node.open) return;
    const box=node.getBoundingClientRect();
    const height=window.visualViewport?.height ?? window.innerHeight;
    if(box.bottom<=height-92 || box.top<height*.35) return;
    const reduced=window.matchMedia("(prefers-reduced-motion: reduce)").matches || node.closest('[data-reduced="true"]');
    window.scrollBy({top:box.top-72,behavior:reduced?"instant":"smooth"});
  });
}