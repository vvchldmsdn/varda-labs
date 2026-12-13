"use client";

import { Button, Field, Input, Select } from "@/components/cairn-ui";

import Link from "next/link";
import { ChevronDown, Search } from "lucide-react";
import { useId, useRef, useState, type CSSProperties } from "react";
import { useI18n } from "@/components/i18n/locale-provider";
import { originalCurrentComposition } from "@/lib/cairn-v2/current-value-presentation";
import { type BetaContext } from "@/lib/cairn-v2/navigation";
import { ownedManagementHref } from "@/lib/cairn-v2/owned-management-contract";
import { targetEditorHref } from "@/lib/cairn-v2/target-editor-contract";
import { displayReadMoney, type BetaView } from "@/lib/cairn-v2/read-contract";
import { remainingWorkspaceHref } from "@/lib/cairn-v2/remaining-workspace-contract";
import { normalizeTradeRecordHint } from "@/lib/trade-record-intent";
import { mobileAllocationColor } from "./mobile-allocation-palette";
import { HoldingReadStatus, useHoldingRead } from "./v16-holding-read";
import { useBetaExistingCrudAvailable, useBetaReadFreshness } from "./beta-provider";
import { useMobileTradeEntry } from "./mobile-trade-entry-context";
import css from "./mobile-asset-workspace.module.css";

type Props = { view: BetaView; context: BetaContext; onCurrency: (currency: BetaContext["currency"]) => void };
const tabs = ["holdings", "targets"] as const;
const percent = (value: number | null) => value === null ? "—" : value.toFixed(1) + "%";

function Price({amount, unit}: {amount: string; unit: string}) {
  return amount.endsWith(unit) ? <>{amount.slice(0, -unit.length)}<small>{unit.trim()}</small></> : <>{amount}</>;
}

export function MobileAssetWorkspace({ view, context, onCurrency }: Props) {
  const { t } = useI18n();
  const canManage = useBetaExistingCrudAvailable(), freshness = useBetaReadFreshness();
  const openTrade = useMobileTradeEntry();
  const panelId = useId();
  const searchInput = useRef<HTMLInputElement>(null);
  const [tab, setTab] = useState<typeof tabs[number]>("holdings");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState("value");
  const [expanded, setExpanded] = useState<string | null>(null);
  const source = view.domain?.currentValuePresentation;
  const composition = source ? originalCurrentComposition(source, context.currency) : null;
  const { rows, state, count } = useHoldingRead({ view, composition, currency: context.currency });
  const partial = state === "partial";
  const hasValues = state === "ready" || partial;
  const editors = context.mode === "domain" && canManage && state !== "unauthorized" && state !== "loading";
  const epoch = freshness?.store.pendingEpoch();
  const total = composition?.amount != null ? Number(composition.amount).toLocaleString("ko-KR", {maximumFractionDigits:context.currency === "KRW" ? 0 : 2})
    : source || !hasValues ? "—" : displayReadMoney(view, partial ? view.domain?.knownSubtotalKrw ?? null : view.totalKrw, context.currency);
  const weightLabel = partial ? t("확인된 소계 내 비중", "Weight in confirmed subtotal") : t("현재 비중", "Current weight");
  const term = query.trim().toLocaleLowerCase();
  const colors = new Map(rows.map((row,index) => [row.key,mobileAllocationColor(index)]));
  const visible = rows.filter(row => [row.name, row.fullName, row.ticker, row.account].some(value=>value?.toLocaleLowerCase().includes(term)));
  if (sort === "name") visible.sort((a,b)=>a.name.localeCompare(b.name,"ko") || a.key.localeCompare(b.key));
  const targetTab = tab === "targets";
  const scopeTrade = (accountId: string, assetId: string, action?: string) =>
    remainingWorkspaceHref("ledger", { ...context, scope: "account:" + accountId }, freshness?.store.pendingEpoch(), { accountId, assetId, action });

  return <section className={css.workspace} aria-labelledby={panelId + "-heading"}>
    <header className={css.heading}><h1 id={panelId + "-heading"}>{t("자산", "Assets")}</h1>
      {context.mode !== "domain" && <span>{t("예시", "Example")}</span>}</header>
    <section className={css.overview} aria-label={t("보유 자산 요약", "Asset summary")}>
      <span>{partial ? t("확인 가능한 소계", "Confirmed subtotal") : t("전체 평가액", "Total value")}</span>
      <strong>{total}{total !== "—" && <small>{context.currency === "KRW" ? t("원", "KRW") : "USD"}</small>}</strong>
      {rows.some(row => row.weight !== null && row.weight > 0) && <div className={css.strip} aria-hidden="true">
        {rows.filter(row=>row.weight!==null && row.weight>0).map(row=><i key={row.key} style={{ flexGrow:row.weight!, background:colors.get(row.key) }}/>)}
      </div>}
    </section>
    <div className={css.settings}>
      <div className={css.currency} role="group" aria-label={t("자산 평가액 표시 통화", "Asset display currency")}>
        {(["KRW","USD"] as const).map(currency => <Button key={currency} type="button" variant="bare"
          aria-pressed={context.currency===currency} onClick={()=>{if (context.currency!==currency) onCurrency(currency);}}>{currency}</Button>)}
      </div>
      {editors && <>
        <Link prefetch={false} href={ownedManagementHref("groups",context,epoch)}>{t("그룹 관리","Manage groups")}</Link>
        <Link prefetch={false} href={targetEditorHref(context,epoch)}>{t("목표 편집","Edit targets")}</Link>
      </>}
    </div>
    {!hasValues ? <HoldingReadStatus state={state} className={css.status}/> : <>
      <div className={css.toolbar}>
        <div role="tablist" aria-label={t("자산 보기","Asset view")} className={css.tabs} onKeyDown={e=>{
          const next = e.key === "Home" ? "holdings" : e.key === "End" ? "targets" : ["ArrowLeft","ArrowRight"].includes(e.key) ? (targetTab ? "holdings" : "targets") : null;
          if (next) { e.preventDefault(); setTab(next); document.getElementById(panelId + "-" + next)?.focus(); }
        }}>
          {tabs.map(value=><Button variant="bare" type="button" key={value} id={panelId + "-" + value} role="tab" aria-selected={tab===value} tabIndex={tab===value?0:-1} aria-controls={panelId} onClick={()=>setTab(value)}>
            {value === "holdings" ? t("보유","Holdings") : t("목표","Targets")}
          </Button>)}
        </div>
        <Field className={css.sort}><Select aria-label={t("종목 정렬","Sort holdings")} value={sort} onChange={e=>setSort(e.target.value)}>
          <option value="value">{t("평가액순","By value")}</option><option value="name">{t("이름순","By name")}</option></Select><ChevronDown aria-hidden="true" size={17}/></Field>
      </div>
      <Field className={css.search}><Search aria-hidden="true" size={18}/><Input ref={searchInput} type="search" inputMode="search" autoComplete="off" aria-label={t("종목 검색","Search holdings")} placeholder={t("종목 검색","Search holdings")} value={query} onChange={e=>setQuery(e.target.value)}/></Field>
      <section id={panelId} role="tabpanel" aria-labelledby={panelId + "-" + tab}>
        <div className={css.columns}><span aria-live="polite">{term ? t(`검색 결과 ${visible.length}건`, `${visible.length} matches`) : count === null ? t("확인된 보유", "Confirmed holdings") : t(`${count}개 보유`, `${count} holdings`)}</span>
          {targetTab ? <span className={css.targetColumns}><span>{t("현재","Current")}</span><span>{t("목표","Target")}</span></span> : <span>{partial ? weightLabel : t("평가액 · 비중","Value · weight")}</span>}</div>
        <div className={css.list}>{visible.map(row=>{
          const target = row.target;
          const identity = normalizeTradeRecordHint({assetId:row.assetId,accountId:row.accountId});
          const recordable = context.mode === "domain" && canManage && !!identity.assetId && !!identity.accountId;
          const diff = row.weight === null || target === null || partial ? null : row.weight-target;
          const gap = diff === null ? t("목표 편차 미제공","Drift unavailable") : Number(diff.toFixed(1)) === 0 ? t("목표와 같음","On target") : t("차이 ","Gap ") + (diff>0?"+":"−") + Math.abs(diff).toFixed(1)+"%p";
          return <details key={row.key} className={css.row} style={{"--asset-stone":colors.get(row.key)} as CSSProperties} open={row.key===expanded} onToggle={e=>{
            if(e.currentTarget.open) setExpanded(row.key);
            else setExpanded(current=>current===row.key?null:current);
          }}>
            <summary aria-controls={panelId + "-asset-" + row.key}><i aria-hidden="true" className={css.stone}/><span className={css.rowTitle}><b>{row.name}</b>
              {targetTab ? <small>{gap}</small> : row.fullName!==row.name ? <small>{row.fullName}</small> : row.ticker && row.ticker!==row.name ? <small>{row.ticker}</small> : null}
              <small>{row.account || t("계좌 정보 미제공","Account unavailable")}</small></span>
              {targetTab ? <span className={css.targetValues}><span>{percent(row.weight)}</span><b>{percent(target)}</b></span> : <span className={css.rowValue}><strong><Price amount={row.amount} unit={row.unit}/></strong><small>{percent(row.weight)}</small></span>}
              <ChevronDown size={14} aria-hidden="true" className={css.caret}/>
              {targetTab && <span className={css.track} aria-hidden="true">{row.weight !== null && <i style={{width:row.weight + "%"}}/>}{target !== null && <em style={{left:`clamp(1px, ${target}%, calc(100% - 1px))`}}/>}</span>}
            </summary>
            <div id={panelId + "-asset-" + row.key} className={css.detail}><dl>{[[t("평가액","Value"),<Price key="price" amount={row.amount} unit={row.unit}/>],[weightLabel,percent(row.weight)],[t("목표 비중","Target"),percent(target)]].map(([label,value])=><div key={String(label)}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
              <p>{gap}</p>
              {recordable && <><div className={css.links}>{(["buy","sell"] as const).map(action=><Link key={action} prefetch={false} href={scopeTrade(identity.accountId!,identity.assetId!,action)}
                onClick={e=>{ if (openTrade && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) {e.preventDefault(); openTrade(e.currentTarget, {...identity,action});} }}>
                {action==="buy"?t("매수 기록","Record buy"):t("매도 기록","Record sell")}</Link>)}</div>
                <Link className={css.history} prefetch={false} href={scopeTrade(identity.accountId!,identity.assetId!)}>{t("이 종목 기록","Records for this holding")}</Link></>}
            </div>
          </details>;
        })}{!visible.length && <div className={css.empty}><i aria-hidden="true"/><p>{term ? t("찾는 종목이 없어요", "No matching holdings") : t("표시할 보유 종목이 없어요.", "No holdings to display.")}</p>{term && <Button variant="bare" type="button" onClick={()=>{setQuery("");searchInput.current?.focus();}}>{t("검색 지우기","Clear search")}</Button>}</div>}</div>
        {targetTab && <p className={css.key}><i/>{weightLabel}<span/>{t("목표 비중","Target weight")}</p>}
      </section>
    </>}
  </section>;
}
