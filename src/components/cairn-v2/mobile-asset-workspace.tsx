"use client";
import { useVisitSlot } from "./visit-context";
import type { ResearchPosition } from "./research-position";

import { Button, FactList, Field, Input, Select, StatusPill } from "@/components/cairn-ui";

import {workspaceScrollKey} from "./use-workspace-scroll";
import {useV42} from "./v42/mobile";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { AssetVisual } from "@/components/cairn-v2/v42/tension-asset-visual"
import { ChevronDown, Search, X } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useId, useRef, useState, type CSSProperties } from "react";
import { useI18n } from "@/components/i18n/locale-provider";
import { originalCurrentComposition } from "@/lib/cairn-v2/current-value-presentation";
import type { BetaContext } from "@/lib/cairn-v2/navigation";
import { ownedManagementHref } from "@/lib/cairn-v2/owned-management-contract";
import { targetEditorHref } from "@/lib/cairn-v2/target-editor-contract";
import { displayReadMoney, type BetaView } from "@/lib/cairn-v2/read-contract";
import { remainingWorkspaceHref } from "@/lib/cairn-v2/remaining-workspace-contract";
import { normalizeTradeRecordHint } from "@/lib/trade-record-intent";
import { mobileAllocationColor } from "./mobile-allocation-palette";
import { AssetGroups, assetGroupModel, groupEditorHref } from "./mobile-asset-groups";
import { holdingTimestamp, HoldingReadStatus, useHoldingRead, type HoldingSummary } from "./v16-holding-read";
import { trackMobileListBar } from "./mobile-list-bar";
import { useBetaExistingCrudAvailable, useBetaReadFreshness, useBetaPreferences } from "./beta-provider";
import { useMobileTradeEntry } from "./mobile-trade-entry-context";
import css from "./mobile-asset-workspace.module.css";
import viewTabs from "./mobile-view-tabs.module.css";

type Props = { view: BetaView; context: BetaContext; displayBinding?: string; onCurrency: (currency: BetaContext["currency"]) => void };
const tabs = ["holdings", "targets", "groups"] as const;
const percent = (value: number | null) => value === null ? "—" : value.toFixed(1) + "%";

function Price({amount, unit}: {amount: string; unit: string}) {
  return amount.endsWith(unit) ? <>{amount.slice(0, -unit.length)}<small>{unit.trim()}</small></> : <>{amount}</>;
}

type SummaryRow = Pick<HoldingSummary, "name" | "key" | "weight" | "target" | "amount" | "unit"> & {
  account?: string | null; partial?: boolean;
};

function allocationArcs(rows: SummaryRow[]) {
  const point = (angle: number) => [140 + 118 * Math.sin(angle), 140 - 118 * Math.cos(angle)].join(" ");
  let end = 0;
  return rows.flatMap(row => {
    if (row.weight === null || row.weight <= 0) return [];
    const start = end;
    const width = row.weight * Math.PI / 50;
    end += width;
    const gap = Math.min(.142, width * .42);
    const large = width - gap * 2 > Math.PI ? 1 : 0;
    return [{ row, weight: row.weight, path: `M${point(start + gap)} A118 118 0 ${large} 1 ${point(end - gap)}` }];
  });
}

function AssetSummary({ rows, count, colors, total, label, partial, searching, grouped, unit, groupSelection, setGroupSelection }: {
  label: string;
  rows: SummaryRow[]; count: number | null; colors: Map<string,string>;
  total: string; partial: boolean; searching: boolean; grouped: boolean; unit?: string;
  groupSelection: string; setGroupSelection: (key: string) => void;
}) {
  const { t } = useI18n();
  const { selected, setSelected } = useBetaPreferences();
  if (searching) return null;
  const parts = allocationArcs(rows);
  const active = parts.find(part => part.row.key === (grouped ? groupSelection : selected))?.row;
  const largest = parts.slice(0, 3);
  const combined = grouped ? parts.reduce((max, p) => Math.max(max, p.weight), 0)
    : largest.reduce((sum, part) => sum + part.weight, 0);
  const detail = active ? t("목표 ", "Target ") : grouped ? t("가장 큰 그룹 ", "Largest group ")
    : t(`상위 ${largest.length}종목 `, `Top ${largest.length} `);
  const detailValue = percent(active ? active.target : combined);
  const account = active?.account;
  function pick(row?: SummaryRow) {
    (grouped ? setGroupSelection : setSelected)(!row || row === active ? "" : row.key);
  }
  return <section className={css.summary} aria-label={t("보유 자산 요약","Asset summary")}>
    {parts.length > 0 && <div className={css.ring}>
      <svg viewBox="0 0 280 280" role="group" aria-label={grouped ? t("그룹별 보유 비중","Allocation by group") : partial ? t("확인된 소계 내 비중","Allocation within subtotal") : t("종목별 보유 비중","Allocation by holding")}>
        {parts.map(({ row, path }) => <path key={row.key} d={path} fill="none" stroke={colors.get(row.key)}
          strokeWidth="26" strokeLinecap="round" opacity={active && active !== row ? .32 : 1}
          role="button" tabIndex={0} aria-pressed={active === row}
          aria-label={[row.name, row.account, percent(row.weight)].filter(Boolean).join(" · ")}
          onClick={() => pick(row)} onKeyDown={event => {
            if (event.key === "Enter" || event.key === " ") { event.preventDefault(); pick(row); }
          }}/>)}
      </svg>
      <Button type="button" variant="bare" className={css.ringLabel} disabled={!active}
        aria-label={active ? [active.name, active.account, percent(active.weight), detail + detailValue, t("전체 포트 보기","Show all")].filter(Boolean).join(", ") : undefined}
        onClick={() => pick()}>
        <span>{active?.name ?? (grouped ? t("보유 그룹","Held groups") : count == null ? t("확인된 보유","Confirmed holdings") : t("보유 종목","Holdings"))}</span>
        <strong>{active ? active.weight?.toFixed(1) : count ?? rows.length}<small>{active ? "%" : grouped ? t("그룹","") : t("종목","")}</small></strong>
        <span>{detail}<b>{detailValue}</b></span>
      </Button>
    </div>}
    <div className={css.caption} aria-live="polite" aria-atomic="true">
      <span>{active ? [active.name, account].filter(Boolean).join(" · ") + (active.partial ? t(" 확인 소계"," confirmed subtotal") : t(" 평가액"," value")) : label}</span>
      <strong>{active ? active.amount : total + (total === "—" ? "" : unit ?? rows[0]?.unit ?? "")}</strong>
      {partial && active && <span>{t("확인된 소계 내 비중","Weight in confirmed subtotal")}</span>}
    </div>
  </section>;
}

export function MobileAssetWorkspace({ view, context, onCurrency, displayBinding }: Props) {
  const { t } = useI18n();
  const tension = useV42();
  const canManage = useBetaExistingCrudAvailable(), freshness = useBetaReadFreshness();
  const openTrade = useMobileTradeEntry();
  const panelId = useId();
  const searchInput = useRef<HTMLInputElement>(null);
  const { positions,setSelected } = useBetaPreferences();
  const pathname = usePathname();
  const filters = useVisitSlot<NonNullable<ReturnType<ResearchPosition["assetFilters"]>>>("asset-list", {coordinates:true});
  const filterKey = context.mode==="domain" && !displayBinding ? null :
    JSON.stringify([context.mode,context.scope,context.fixture,displayBinding]);
  const [saved] = useState(()=>{
    if (typeof window==="undefined" || location.hash || new URLSearchParams(location.search).has("assetId")) return;
    if (filters) return filters.read();
    if (filterKey) return positions?.assetFilters(filterKey);
  });
  const [tab, setTab] = useState<typeof tabs[number]>(saved?.tab ?? "holdings");
  const [searching,setSearching]=useState(saved?.searching ?? false);
  const anchor=useRef<{row:HTMLElement;top:number}|null>(null);
  const pendingId=useRef<string|null>(null);
  const requested=useRef<string|null>(null);
  const [query, setQuery] = useState(saved?.query ?? "");
  const [sort, setSort] = useState(saved?.sort ?? "value");
  const [expanded, setExpanded] = useState<string | null>(saved?.expanded ?? null);
  const [groupSelection, setGroupSelection] = useState(saved?.groupSelection ?? "");
  const [openGroups, setOpenGroups] = useState<string[]>(saved?.openGroups ?? []);
  useLayoutEffect(()=>{
    if (!filterKey) return;
    const value = {key:filterKey,tab,searching,query,sort,expanded,groupSelection,openGroups};
    if (filters) filters.save(value);
    else positions?.saveAssets(value);
  },[filters,filterKey,positions,tab,searching,query,sort,expanded,groupSelection,openGroups]);
  const rememberList = () => positions?.navigate("assets","assets",
    workspaceScrollKey(pathname, context), window.scrollY);
  const source = view.domain?.currentValuePresentation;
  const composition = useMemo(()=>source ? originalCurrentComposition(source, context.currency) : null,[source,context.currency]);
  const { rows, state, count } = useHoldingRead({ view, composition, currency: context.currency });
  const usdMissing = context.currency==="USD" && (state==="ready" || state==="partial" || (state==="unavailable" && source?.kind==="legacy" && source.data.holdings.length>0)) &&
    !rows.some(row=>row.amount!=="—" && row.rawValue!==null);
  const partial = state === "partial" || (context.currency==="USD" && !usdMissing && rows.some(row=>row.amount==="—" || row.rawValue===null));
  const noAccounts = rows.length>0 && rows.every(row=>!row.account?.trim() && !row.accountId);
  useLayoutEffect(()=>{
    const snapshot=anchor.current;
    if (!snapshot || !snapshot.row.isConnected) return;
    anchor.current=null;
    const dy=snapshot.row.getBoundingClientRect().top-snapshot.top;
    if(Math.abs(dy)>1) window.scrollBy({top:dy,behavior:"instant"});
  },[expanded]);
  useEffect(()=>{
    if (state==="loading" || state==="unauthorized")return;
    const url=new URL(location.href);
    if (url.hash==="#targets" && requested.current!=="#targets") {
      requested.current="#targets";
      setTab("targets");
      return;
    }
    const id=url.searchParams.get("assetId") ?? url.hash.match(/^#asset-([\w-]+)$/)?.[1] ?? pendingId.current;
    if(!id || requested.current===id) return;
    const match=rows.find(row=>row.assetId===id);
    if(context.currency==="USD" && (!match || match.rawValue===null || match.amount==="—") && source){
      const krw=originalCurrentComposition(source,"KRW");
      if(krw?.positions.some((row,i)=>row.value!==null && (source.kind==="legacy" ? source.data.holdings[i]?.id : row.key)===id)){
        if (pendingId.current===id) return;
        pendingId.current=id;
        onCurrency("KRW");
        return;
      }
    }
    if(match) {
      pendingId.current=null;
      requested.current=id;
      setQuery("");
      setSearching(false);
      setExpanded(match.key);
      requestAnimationFrame(()=>document.getElementById(panelId+"-asset-"+match.key)?.closest("details")?.scrollIntoView({block:"center"}));
    }
  },[context.currency,onCurrency,rows,source,state,panelId]);
  const hasValues = state === "ready" || partial;
  const editors = context.mode === "domain" && canManage && state !== "unauthorized" && state !== "loading";
  const availableTabs = editors && tension ? tabs : tabs.slice(0,2);
  const currentTab = tab==="groups" && (!editors || !tension) ? "holdings" : tab;
  const groupTab = currentTab === "groups";
  const epoch = freshness?.store.pendingEpoch();
  const total = usdMissing ? "—" : composition?.amount != null ? Number(composition.amount).toLocaleString("ko-KR", {maximumFractionDigits:context.currency === "KRW" ? 0 : 2})
    : source || !hasValues ? "—" : displayReadMoney(view, partial ? view.domain?.knownSubtotalKrw ?? null : view.totalKrw, context.currency);
  const weightLabel = partial ? t("확인된 소계 내 비중", "Weight in confirmed subtotal") : t("현재 비중", "Current weight");
  const totalLabel = context.scope === "all"
    ? partial ? t("확인 가능한 소계", "Confirmed subtotal") : t("전체 평가액", "Total value")
    : view.scopeLabel + (partial ? t(" · 확인 소계", " · Confirmed subtotal") : t(" · 평가액", " · Value"));
  const term = query.trim().toLocaleLowerCase();
  const groups = useMemo(() => groupTab ? assetGroupModel(rows,view,context,t) : null, [groupTab,rows,view,context,t]);
  const colors = new Map(rows.map((row,index) => [row.key,mobileAllocationColor(index, tension ? row.key : undefined, "paletteIndex" in row ? row.paletteIndex : undefined)]));
  const visible = rows.filter(row => [row.name, row.fullName, row.ticker, row.account].some(value=>value?.toLocaleLowerCase().includes(term)));
  if (sort === "name") visible.sort((a,b)=>a.name.localeCompare(b.name,"ko") || a.key.localeCompare(b.key));
  const targetTab = tab === "targets";
  const gapSize = (row: HoldingSummary) => partial || row.weight == null || row.target == null
    ? -1 : Math.abs(row.weight - row.target);
  const bound = Math.max(1, ...rows.map(gapSize));
  const searchMode=searching || !!query;
  const searchScroll = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (!tension || searchScroll.current === null) return;
    window.scrollTo({ top: searchMode ? 0 : searchScroll.current, behavior: "instant" });
    if (!searchMode) searchScroll.current = null;
  }, [tension, searchMode]);
  const findButton=useRef<HTMLButtonElement>(null);
  const closeSearch=()=>{setSearching(false);setQuery("");requestAnimationFrame(()=>findButton.current?.focus({preventScroll:true}))};
  const targetMissing = view.domain?.planning?.targets.state === "missing";
  const targetStatus = targetMissing ? t("목표 미설정","No target set") : t("목표 확인 전","Target unconfirmed");
  const allTargetsUnknown = rows.length > 0 && rows.every(row => row.target == null);
  const byGap = tension && targetTab && !partial && !allTargetsUnknown;
  if (byGap && sort === "value") visible.sort((a,b) => gapSize(b) - gapSize(a));
  const scopeTrade = (accountId: string, assetId: string, action?: string) =>
    remainingWorkspaceHref("ledger", { ...context, scope: "account:" + accountId }, freshness?.store.pendingEpoch(), { accountId, assetId, action });
  const settings = <div className={css.settings}>
      {editors && <>
        {(!tension || !hasValues || usdMissing) && <Link prefetch={false} onNavigate={rememberList} href={ownedManagementHref("groups",context,epoch)}>{t("그룹 관리","Manage groups")}</Link>}
        <Link prefetch={false} onNavigate={rememberList} href={targetEditorHref(context,epoch)}>{targetMissing ? t("목표 설정","Set targets") : t("목표 편집","Edit targets")}</Link>
      </>}
    </div>;
  const sortField = <Field className={css.sort}><Select aria-label={t("종목 정렬","Sort holdings")} value={sort} onChange={e=>setSort(e.target.value)}>
    <option value="value">{byGap ? t("차이순","By gap") : t("평가액순","By value")}</option><option value="name">{t("이름순","By name")}</option></Select><ChevronDown aria-hidden="true" size={17}/></Field>;

  return <section data-tx-assets="" data-asset-list={tension ? currentTab : undefined} className={css.workspace} aria-label={t("자산", "Assets")}>
    {tension && hasValues && !usdMissing ?
      <AssetSummary label={totalLabel} rows={groups?.summary ?? rows} count={groups ? groups.summary.length : count}
        colors={groups ? new Map(groups.summary.map(g => [g.key,g.color])) : colors}
        groupSelection={groupSelection} setGroupSelection={setGroupSelection}
        grouped={groupTab} unit={rows[0]?.unit} total={total} partial={partial} searching={searchMode}/>
    : <section className={css.overview} aria-label={t("보유 자산 요약", "Asset summary")}>
      <div className={css.valueTitle}>
        <span>{totalLabel}</span>
      <div className={css.currency} role="group" aria-label={t("자산 평가액 표시 통화", "Asset display currency")}>
        {(["KRW","USD"] as const).map(currency => <Button key={currency} type="button" variant="bare"
          aria-pressed={context.currency===currency} onClick={()=>{if (context.currency!==currency) onCurrency(currency);}}>{currency}</Button>)}
      </div>
      </div>
      {!usdMissing && <strong>{total}{total !== "—" && <small>{context.currency === "KRW" ? t("원", "KRW") : "USD"}</small>}</strong>}
      {!usdMissing && rows.some(row => row.weight !== null && row.weight > 0) && <div className={css.strip} aria-hidden="true">
        {rows.filter(row=>row.weight!==null && row.weight>0).map(row=><i key={row.key} style={{ flexGrow:row.weight!, background:colors.get(row.key) }}/>)}
      </div>}
    </section>}
    {(!tension || !hasValues || usdMissing) && settings}
    {usdMissing ? <div className={css.empty} role="status"><p>{t("달러 평가 자료가 없어요.","USD valuations are unavailable.")}</p>
      <Button type="button" variant="bare" onClick={()=>onCurrency("KRW")}>{t("원화로 보기","Show KRW")}</Button></div>
    : !hasValues ? <HoldingReadStatus state={state} className={css.status}/> : <>
      <div data-tx-bar="" ref={tension ? trackMobileListBar : undefined} className={css.toolbar}>
        <div role="tablist" aria-label={t("자산 보기","Asset view")} className={`${viewTabs.strip} ${css.tabs}`} onKeyDown={e=>{
          const shift = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
          const next = e.key==="Home" ? availableTabs[0] : e.key==="End" ? availableTabs.at(-1) : shift
            ? availableTabs[(availableTabs.indexOf(currentTab)+shift+availableTabs.length)%availableTabs.length] : null;
          if (next) { e.preventDefault(); setTab(next); document.getElementById(panelId + "-" + next)?.focus(); }
        }}>
          {availableTabs.map(value=><Button variant="bare" type="button" key={value} id={panelId + "-" + value} role="tab" aria-selected={currentTab===value} tabIndex={currentTab===value?0:-1} aria-controls={panelId} onClick={()=>setTab(value)}>
            {value === "holdings" ? t("보유","Holdings") : value === "groups" ? t("그룹","Groups") : t("목표","Targets")}
          </Button>)}
        </div>
        <div data-tx-tools="" className={css.actions}>
        {tension && !searchMode && <Button type="button" variant="bare" className={css.money}
          aria-label={t(`자산 평가액 표시 통화 ${context.currency}, ${context.currency === "KRW" ? "USD" : "KRW"}로 전환`,
            `Asset display currency ${context.currency}, switch to ${context.currency === "KRW" ? "USD" : "KRW"}`)}
          onClick={() => onCurrency(context.currency === "KRW" ? "USD" : "KRW")}>{context.currency}</Button>}
        {tension && !searchMode && (groupTab ? <Link className={css.groupLink} prefetch={false} onNavigate={rememberList}
          href={groupEditorHref(context,epoch)} aria-label={t("새 그룹 만들기","Create group")}>{t("+ 새 그룹","+ Group")}</Link> : sortField)}
        {tension && searchMode ? <Field presentation="bare" className="txFind"><Search size={16} aria-hidden/><Input ref={searchInput} type="search" inputMode="search" autoComplete="off" aria-label={groupTab?t("그룹 검색","Search groups"):t("종목 검색","Search holdings")} placeholder={groupTab?t("그룹 검색","Search groups"):t("종목 검색","Search holdings")} value={query} onChange={e=>setQuery(e.target.value)} onKeyDown={e=>{if(e.key==="Escape"&&!e.nativeEvent.isComposing){e.preventDefault();closeSearch()}}}/></Field> : null}
        <Button ref={findButton} type="button" variant="bare" className={css.searchButton} aria-label={searchMode?t("검색 닫기","Close search"):groupTab?t("그룹 검색","Search groups"):t("종목 검색","Search holdings")} aria-expanded={searchMode}
           onClick={()=>{if(searchMode){closeSearch();return}if(tension)searchScroll.current=window.scrollY;setSearching(true);requestAnimationFrame(()=>searchInput.current?.focus({preventScroll:true}))}}>
           {searchMode ? <X size={18} aria-hidden/> : <Search size={18} aria-hidden/>}</Button>
        {!tension && sortField}</div>
      </div>
      {!tension && (searching || !!query) && <Field className={css.search}><Search aria-hidden="true" size={18}/><Input ref={searchInput} type="search" inputMode="search" autoComplete="off" aria-label={t("종목 검색","Search holdings")} placeholder={t("종목 검색","Search holdings")} value={query} onChange={e=>setQuery(e.target.value)}/></Field>}
      {noAccounts && <p className={css.status}>{t("계좌 정보 미제공","Account information unavailable")}</p>}
      {partial && tension && searchMode
        ? <p role="status" className={css.status}>{weightLabel} · {context.currency}</p>
        : partial && context.currency==="USD" && <p role="status">{t("달러 평가액이 확인된 종목만 합산했어요.","Only confirmed USD amounts are included.")}</p>}
      <section id={panelId} role="tabpanel" aria-labelledby={panelId + "-" + currentTab}>
        {groups ? <AssetGroups model={groups} view={view} context={context} composition={composition}
          openGroups={openGroups} toggleGroup={(key,open) => setOpenGroups(keys => keys.includes(key) === open
            ? keys : open ? [...keys,key] : keys.filter(k => k !== key))}
          term={term} epoch={epoch} rememberList={rememberList} selectHolding={setSelected}/> : <>
        {targetTab && allTargetsUnknown && <StatusPill>{targetStatus}</StatusPill>}
        <div className={css.columns} data-tx-head=""><span aria-live="polite">{term ? t(`검색 결과 ${visible.length}건`, `${visible.length} matches`) : count === null ? t("확인된 보유", "Confirmed holdings") : t(`${count}개 보유`, `${count} holdings`)}</span>
          {targetTab ? allTargetsUnknown ? <span>{weightLabel}</span> : <span className={css.targetColumns} data-tx-pair=""><span>{t("현재","Current")}</span><span>{t("목표","Target")}</span></span> : <span>{partial ? weightLabel : t("평가액 · 비중","Value · weight")}</span>}</div>
        <div data-tx-rows="" className={css.list}>{visible.map(row=>{
          const target = row.target;
          const identity = normalizeTradeRecordHint({assetId:row.assetId,accountId:row.accountId});
          const recordable = context.mode === "domain" && canManage && !!identity.assetId && !!identity.accountId;
          const diff = row.weight === null || target === null || partial ? null : row.weight-target;
          const gap = diff === null ? t("목표 편차 미제공","Drift unavailable") : Number(diff.toFixed(1)) === 0 ? t("목표와 같음","On target") : t("차이 ","Gap ") + (diff>0?"+":"−") + Math.abs(diff).toFixed(1)+"%p";
          return <details key={row.key} className={css.row} style={{"--asset-stone":colors.get(row.key)} as CSSProperties} open={row.key===expanded} onToggle={e=>{
            if(e.currentTarget.open) setExpanded(row.key);
            else setExpanded(current=>current===row.key?null:current);
          }}>
            <summary onClick={event=>{
              event.preventDefault();
              const el=event.currentTarget;
              if(expanded && row.key!==expanded) anchor.current={row:el,top:el.getBoundingClientRect().top};
              if(tension && row.key!==expanded) setSelected(row.key);
              setExpanded(row.key===expanded ? null : row.key);
            }} aria-controls={panelId + "-asset-" + row.key}><i aria-hidden="true" className={css.stone}/><span className={css.rowTitle} data-tx-name=""><b>{row.name}{tension && !noAccounts && row.account && <span className="txAccount" aria-label={t("계좌 ","Account ")+row.account}> · {row.account}</span>}</b>
              {targetTab ? target == null ? !allTargetsUnknown && <small>{targetStatus}</small> : <small>{gap}</small> : row.fullName!==row.name ? <small data-asset-full-name>{row.fullName}</small> : row.ticker && row.ticker!==row.name ? <small>{row.ticker}</small> : null}
              {(!tension || !row.account) && !noAccounts && <small>{row.account || t("계좌 정보 미제공","Account unavailable")}</small>}</span>
              {targetTab ? allTargetsUnknown ? <span>{percent(row.weight)}</span> : <span className={css.targetValues} data-tx-pair=""><span>{percent(row.weight)}</span><b>{percent(target)}</b></span> : <span className={css.rowValue} data-wide={row.amount.length>12 || undefined}><strong><Price amount={row.amount} unit={row.unit}/></strong><small>{percent(row.weight)}</small></span>}
              <ChevronDown size={14} aria-hidden="true" className={css.caret}/>
              {!tension && targetTab && !allTargetsUnknown && <span className={css.track} aria-hidden="true">{row.weight !== null && <i style={{width:row.weight + "%"}}/>}{target !== null && <em style={{left:`clamp(1px, ${target}%, calc(100% - 1px))`}}/>}</span>}
              {tension && targetTab && diff!=null && <span className="txDeviation" aria-hidden="true"><i style={{background:colors.get(row.key),left:(diff<0?50+50*diff/bound:50)+"%",width:(50*Math.abs(diff)/bound)+"%"}}/></span>}
            </summary>
            <div id={panelId + "-asset-" + row.key} className={css.detail} data-tx-sub="">
              {row.fullName && row.fullName!==row.name && <p>{row.fullName}</p>}
              <FactList rows={[
                {label:t("계좌","Account"),value:row.account || "—"},
                {label:t("종목 통화","Holding currency"),value:row.nativeCurrency ?? t("미제공","Unavailable")},
                {label:row.timeLabel ?? t("가격 기준","Price basis"),value:row.time ? holdingTimestamp(row.time) : t("미제공","Unavailable")},
                ...(targetTab ? [{label:t("평가액","Value"),value:<Price amount={row.amount} unit={row.unit}/>}] :
                  target == null ? [{label:t("목표","Target"),value:<StatusPill>{targetStatus}</StatusPill>}] : [
                    {label:t("목표 비중","Target weight"),value:percent(target)},
                    {label:t("목표 편차","Target drift"),value:gap},
                  ]),
              ]}/>
              {recordable && <><div className={css.links}>{(["buy","sell"] as const).map(action=><Link key={action} prefetch={false} href={scopeTrade(identity.accountId!,identity.assetId!,action)}
                onClick={e=>{ if (openTrade && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) {e.preventDefault(); openTrade(e.currentTarget, {...identity,action});} }}>
                {action==="buy"?t("매수 기록","Record buy"):t("매도 기록","Record sell")}</Link>)}</div>
                <Link className={css.history} prefetch={false} href={scopeTrade(identity.accountId!,identity.assetId!)}>{t("이 종목 기록","Records for this holding")}</Link></>}
            </div>
          </details>;
        })}{!visible.length && <div className={css.empty}><i aria-hidden="true"/><p>{term ? t("찾는 종목이 없어요", "No matching holdings") : t("표시할 보유 종목이 없어요.", "No holdings to display.")}</p>{term && <Button variant="bare" type="button" onClick={()=>{setQuery("");searchInput.current?.focus();}}>{t("검색 지우기","Clear search")}</Button>}</div>}</div>
        {!tension && targetTab && !allTargetsUnknown && <p className={css.key}><i/>{weightLabel}<span/>{t("목표 비중","Target weight")}</p>}
        {tension && targetTab && !allTargetsUnknown && !partial && <div className="txKey"><span>{t("부족","Under")}</span><span>{t("목표 대비 차이","Target deviation")}</span><span>{t("초과","Over")}</span></div>}
        </>}
      </section>
      {tension && !groupTab && settings}
      {tension && !groupTab && rows.length>0 && !term && <AssetVisual rows={rows} partial={partial}/>}
    </>}
  </section>;
}
