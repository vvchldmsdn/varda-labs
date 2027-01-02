"use client";

import { useState, type CSSProperties, type ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { BriefingIcon } from "./HomeActions";
import { Button, Field, Select } from "@/components/cairn-ui";
import { useI18n } from "@/components/i18n/locale-provider";
import { investmentDay } from "@/lib/cairn-v2/investment-day";
import { instrumentLabel } from "@/lib/instrument-display";
import { originalCurrentComposition } from "@/lib/cairn-v2/current-value-presentation";
import type { BetaCurrency } from "@/lib/cairn-v2/navigation";
import { displayReadMoney, type BetaView } from "@/lib/cairn-v2/read-contract";
import { percentOrNull } from "@/lib/portfolio-math";
import { comparisonReason, movementExclusionLabel } from "../movement-exclusion-label";
import { formatPercent } from "../ui/format";
import { contributionPct, dailyHeading, dailyRead, largestMovement, sortMovements, type DailyRow, type DailySort } from "./daily";
import s from "./daily.module.css";

type Props = {
  view: BetaView;
  currency: BetaCurrency;
  movementSheet?: boolean;
  briefing?: boolean;
  tableOnly?: boolean;
  summary?: ReactNode;
  open?: (kind: "today" | "structure" | "drift" | "contributors", trigger: HTMLElement) => void;
  onMovement?: (trigger: HTMLElement, drivers: boolean) => void;
  comparison?: ReactNode;
};

function demoRows(view: BetaView): DailyRow[] {
  // Use only the existing example view, never fill a missing live quote.
  return view.rows.map(row => {
    const change = row.priceMove + row.fxMove;
    return {
      key: row.key, matched: true, name: instrumentLabel(row), fullName: row.name, account: row.account,
      changeKrw: change, currentValueKrw: row.valueKrw, previousValueKrw: null, tradeFlowKrw: null,
      priceChangeKrw: row.priceMove, fxChangeKrw: row.fxMove, returnPct: percentOrNull(change, row.valueKrw - change),
    };
  });
}

function AllocationBrief({ view, currency, open, onMovement }: Props) {
  const { t } = useI18n();
  const source = view.domain?.currentValuePresentation;
  const composition = source && originalCurrentComposition(source, currency);
  const targets = view.domain?.planning?.targets;
  const target = (!source || source.kind === "legacy" && composition?.complete) && targets?.state === "ready"
    ? targets.maxDrift : null;
  const drift = view.domain ? target?.driftPct : view.drift ? view.drift.weightPct - view.drift.targetPct : null;
  const holding = view.domain ? target : view.drift;
  const weights = source ? composition?.complete ? composition.positions.map(p => p.displayWeightPct) : null
    : !view.domain || view.domain.valueState === "ready" ? view.rows.map(p => p.weightPct) : null;
  const top = weights && weights.length > 3 && weights.every(n => typeof n === "number" && Number.isFinite(n))
    ? (weights as number[]).sort((a,b)=>b-a).slice(0,3).reduce((a,b)=>a+b,0) : null;
  return <>
    {drift != null && Number.isFinite(drift) &&
      <Button className={s.drift} variant="bare" type="button" aria-haspopup="dialog" onClick={e=>open?.("drift",e.currentTarget)}>
        <span><strong>{holding && instrumentLabel(holding)}</strong> {t(onMovement ? "비중은 목표보다" : "비중이 목표보다", "weight is")} <b>{Math.abs(drift).toFixed(1)}%p {drift > 0 ? t("높아요.","above target.") : drift < 0 ? t("낮아요.","below target.") : t("차이예요.","from target.")}</b>
          {onMovement && <small>{t("목표 비중 차이","Target differences")}</small>}</span>
        <ChevronRight aria-hidden size={16} strokeWidth={1.5}/>
      </Button>}
    <Button variant="bare" type="button" aria-haspopup="dialog" onClick={e=>open?.("structure",e.currentTarget)}>
      <span>{onMovement && top != null ? <>{t("상위 3종목이 전체의 ","Top three positions account for ")}<b>{top.toFixed(1)}%</b>{t("예요.",".")}<small>{t("포트 구성 보기","View allocation")}</small></> : t("포트 구성 보기","View allocation")}</span>
      <ChevronRight aria-hidden size={16} strokeWidth={1.5}/>
    </Button>
  </>;
}

export function DailyMovement({ view, currency, movementSheet, briefing, tableOnly, summary, open, onMovement, comparison }: Props) {
  const { t, locale } = useI18n();
  const [sort, setSort] = useState<DailySort>("impact");
  const [expanded, setExpanded] = useState(false);
  const day = investmentDay(view);
  const d = view.domain;
  const read = dailyRead(d, day);
  const rows = d ? read?.rows ?? [] : demoRows(view);
  const preview = tableOnly && rows.length > 6;
  const total = d ? read?.changeKrw ?? null : rows.length ? view.todayMoveKrw : null;
  const price = d ? read?.priceChangeKrw ?? null : total == null ? null : view.priceMoveKrw;
  const fx = d ? read?.fxChangeKrw ?? null : total == null ? null : view.fxMoveKrw;
  const largest = d ? read?.largest : largestMovement(rows);
  const mobileBrief = !!(briefing && onMovement);
  const repeated = new Set<string>();
  const names = new Set<string>();
  const marks = new Map<string,number>();
  let maxImpact = 0;
  for (const row of rows) {
    if (names.has(row.name)) repeated.add(row.name);
    names.add(row.name);
    marks.set(row.key, marks.size);
    if (row.changeKrw != null) maxImpact = Math.max(maxImpact,Math.abs(row.changeKrw));
  }
  const unit = currency === "KRW" ? t("원"," KRW") : " USD";
  const label = (row: DailyRow) => row.matched ? row.name : t("종목 확인 전", "Unknown holding");
  const account = (row: DailyRow) => !row.matched ? t("연결 확인 전","Unmatched") :
    row.account === "계좌 확인 전" ? t("계좌 확인 전","Unknown account") : row.account;
  const identity = (row: DailyRow) => repeated.has(row.name) || !row.matched
    ? label(row) + " · " + account(row) : label(row);
  const message = d?.state === "loading" ? t("변동 자료를 읽고 있어요.", "Loading changes…")
    : d?.state === "unauthorized" ? t("계좌 연결을 확인해 주세요.", "Check account access.")
    : d?.state === "unavailable" ? t("자료를 불러오지 못했어요. 다시 조회해 주세요.", "Could not load the data. Please try again.")
    : d?.state === "empty" || !d && !rows.length ? t("비교할 종목이 없어요.", "No positions to compare.")
    : comparisonReason(d?.movementRead?.reasons, t) || t("비교 근거가 부족해요.", "Comparison data is unavailable.");
  function money(n: number | null, signed = true) {
    const amount = displayReadMoney(view, n, currency, signed, "dashboard");
    const tone = amount === "—" || !signed || !n ? undefined : n > 0 ? "up" : "down";
    return <b data-change={tone}>{amount === "—" ? t("미확인","Unknown") : amount + unit}</b>;
  }
  function move(trigger: HTMLElement, drivers = false) {
    if (onMovement) onMovement(trigger, drivers);
    else open?.(drivers ? "contributors" : "today", trigger);
  }
  const options: [DailySort, string][] = [
    ["impact",t("영향 큰 순","Largest impact")], ["price",t("가격 영향순","Price impact")], ["fx",t("환율 영향순","FX impact")],
    ["rising",t("상승순","Gains first")], ["falling",t("하락순","Losses first")],
    ["value",t("평가액순","Value")], ["rate",t("등락률순","Return")], ["name",t("이름순","Name")],
  ];
  const heading = dailyHeading(day, t);
  const sentence = mobileBrief && total != null && currency === "KRW" && !read?.partial && !read?.estimated;
  const totalHeading = <>
    <span className={!briefing && !movementSheet && !read?.partial && !read?.estimated && (read?.verified || !d) ? s.srOnly : undefined}>
      {heading}{sentence && t("은","")}
    </span>
    <span>{money(total)}{sentence && t("이에요.","")}</span>
    {movementSheet && read && total != null && day.returnPct != null && <small>
      {read.partial ? t("비교 소계 기준", "Included holdings") : t("기준 평가액 대비", "Return on baseline")}
      {" "}{read.estimated && "≈ "}{formatPercent(day.returnPct, 2, true)}
    </small>}
  </>;
  return <section className={s.daily} data-daily-sheet={movementSheet || undefined} data-daily-table={tableOnly || undefined} data-daily-brief={mobileBrief || undefined} aria-label={briefing ? t("오늘의 브리핑","Daily briefing") : t("오늘 변동","Daily changes")}>
    {summary ?? (!tableOnly && <>
      <p className={briefing && !mobileBrief ? s.srOnly : undefined}>{view.scopeLabel}{d ? read?.snapshotDate && <> · <time dateTime={read.snapshotDate}>{read.snapshotDate.replaceAll("-",".")}</time> {t("기준","baseline")}</> : t(" · 예시"," · Demo")}</p>
      {briefing ? <Button className={s.total} type="button" variant="bare" aria-haspopup="dialog" onClick={e=>move(e.currentTarget)}>{totalHeading}</Button>
        : <div className={s.total}>{totalHeading}</div>}
      {mobileBrief ? <p className={s.narrative}>
        {largest && <>{t("가장 큰 영향을 준 종목은 ", "The largest impact came from ")}<b>{identity(largest)}</b>{t("예요. ", ". ")}</>}
        {read?.partial ? t("비교 소계의 ","For the included positions, ") : !d || read?.verified ? t("전체 자산의 ","For the portfolio, ") : null}
        {t("가격 영향은 ","price impact ")}{money(price)}{t(", 환율 영향은 ",", FX impact ")}{money(fx)}{t("이에요.",".")}
      </p> : <div className={s.factors}>
        <span>{briefing ? t("가격 영향","Price impact") : t("가격","Price")} {money(price)}</span>
        <span>{briefing ? t("환율 영향","FX impact") : t("환율","FX")} {money(fx)}</span>
      </div>}
      {read?.partial && <p role="status">{t(`비교 ${read.includedCount}종목 · 제외 ${read.excludedCount}종목`,`${read.includedCount} included · ${read.excludedCount} excluded`)}</p>}
      {read && day.scope === "estimated" && <p>{t(`시세 비교 ${read.includedCount}종목 · 확인가 유지 `, `${read.includedCount} quoted · Unchanged manual prices for `)}
        {day.manualMarks.map(mark => mark.name).join(", ")}</p>}
      {read?.estimatedFx && <p>{t("체결 환율이 추정치예요.","Estimated trade FX rates.")}</p>}
      {read && !read.verified && <p>{t("현재 수량을 고정하고 가격과 환율만 비교했어요.", "Price and FX changes use current quantities.")}</p>}
      {read?.quantityChangeKrw != null && read.quantityChangeKrw !== 0 && <p>{t("손익과 구분한 순매수","Net purchases excluded from P&L")} {money(read.quantityChangeKrw)}</p>}
      {currency === "USD" && <p>{t("원화 손익의 달러 환산 · 등락률은 원화 기준","KRW changes converted to USD · returns in KRW")}</p>}
      {read && read.exclusions.length > 0 && <details><summary>{t("제외된 종목과 사유","Exclusions")}</summary>
        {read.exclusions.map(({asset,reason},i)=><p key={i}>{asset} · {comparisonReason([reason],t) || t(movementExclusionLabel(reason),"Evidence needed")}</p>)}
      </details>}
    </>)}
    {summary && read?.quantityChangeKrw != null && read.quantityChangeKrw !== 0 &&
      <p>{t("손익과 구분한 순매수","Net purchases excluded from P&L")} {money(read.quantityChangeKrw)}</p>}
    {!rows.length && !summary && <p role="status">{message}</p>}
    {briefing ? <div className={s.brief}>
      <h3><BriefingIcon/>{t("오늘의 브리핑","Daily briefing")}</h3>
      {largest ? <Button type="button" variant="bare" aria-haspopup="dialog" onClick={e=>move(e.currentTarget)}>
        <span>{!mobileBrief ? <>{t("가장 큰 영향을 준 종목은 ","The largest impact came from ")}<strong>{identity(largest)}</strong>{t("예요.",".")}</> : <>{t("손익 기여 1위","Largest impact")} · {identity(largest)} {money(largest.changeKrw)}</>}
          {mobileBrief && <small>{t("종목별 변동","Changes by holding")}</small>}</span>
        <ChevronRight aria-hidden size={16} strokeWidth={1.5}/>
      </Button> : rows.length > 0 && <p>{rows.every(r=>r.changeKrw===0) ? t("비교한 종목의 변동이 없어요.","No holding changed.") : t("종목별 손익 미확인","Holding changes unavailable")}</p>}
      {largest && <Button type="button" variant="bare" aria-haspopup="dialog" onClick={e=>move(e.currentTarget,true)}>
        <span>{mobileBrief ? <>{t("가격","Price")} {money(price)} · {t("환율","FX")} {money(fx)}</> : <>{t("가격으로 ","Price impact ")}{money(largest.priceChangeKrw)}{t(", 환율로 ",", FX impact ")}{money(largest.fxChangeKrw)}{t("이 반영됐어요.",".")}</>}
          {mobileBrief && <small>{t("종목별 손익 기여도","Contributions by holding")}</small>}</span>
        <ChevronRight aria-hidden size={16} strokeWidth={1.5}/>
      </Button>}
      {open && (!d || d.state==="ready" || d.state==="partial") && <>
        <AllocationBrief view={view} currency={currency} open={open} onMovement={onMovement}/>
        {comparison}
      </>}
    </div> : rows.length > 0 && <>
      <div className={s.tools}>
        <h3>{t("종목별 변동","Holdings")} <small>{rows.length}</small></h3>
        <Field presentation="bare">
          <Select presentation="bare" aria-label={t("종목 정렬 기준","Sort holdings")} value={sort} onChange={e=>setSort(e.target.value as DailySort)}>
            {options.map(([key,text])=><option key={key} value={key}>{text}</option>)}
          </Select>
          <ChevronDown aria-hidden size={15} strokeWidth={1.4}/>
        </Field>
      </div>
      <div className={s.columns} aria-hidden>
        {[t("종목","Holding"),t("평가액","Value"),t("가격 영향","Price impact"),t("환율 영향","FX impact"),t("손익 합계","Total change"),t("등락률","Return")].map(x=><span key={x}>{x}</span>)}
      </div>
      {sortMovements(rows,sort,locale).slice(0,preview && !expanded ? 6 : undefined).map(row => {
        const share = contributionPct(row.changeKrw,total);
        return <details className={s.row} key={row.key} style={{"--order":marks.get(row.key)} as CSSProperties}>
          <summary>
            <span>{label(row)}{(repeated.has(row.name) || !row.matched) && <small>{account(row)}</small>}</span>
            <span>{money(row.currentValueKrw,false)}</span>
            <span><i>{t("가격","Price")}</i> {money(row.priceChangeKrw)}</span>
            <span><i>{t("환율","FX")}</i> {money(row.fxChangeKrw)}</span>
            <span>{money(row.changeKrw)}
              {row.changeKrw != null && maxImpact > 0 && <em aria-hidden data-change={row.changeKrw > 0 ? "up" : "down"} style={{width:Math.abs(row.changeKrw) / maxImpact * 100 + "%"}}/>}
            </span>
            <span data-change={row.returnPct ? row.returnPct > 0 ? "up" : "down" : undefined}>{formatPercent(row.returnPct,2,true)}</span>
            {movementSheet && <ChevronDown aria-hidden size={15} strokeWidth={1.6}/>}
          </summary>
          <div className={s.facts}>
          <p>{row.fullName || label(row)} · {account(row)}</p>
          <dl>
            <dt>{t("기준 평가액","Baseline value")}</dt><dd>{money(row.previousValueKrw,false)}</dd>
            <dt>{t("현재 평가액","Current value")}</dt><dd>{money(row.currentValueKrw,false)}</dd>
            <dt>{t("기준 평가액 대비 손익률","Return on baseline")}</dt><dd>{formatPercent(row.returnPct,2,true)}</dd>
            {share != null && <><dt>{read?.partial ? t("소계 손익 대비","Share of subtotal") : t("합산 손익 대비","Share of total P&L")}</dt><dd>{formatPercent(share,2,true)}</dd></>}
            <dt>{t("가격 영향","Price impact")}</dt><dd>{money(row.priceChangeKrw)}</dd>
            <dt>{t("환율 영향","FX impact")}</dt><dd>{money(row.fxChangeKrw)}</dd>
            {read?.verified && row.tradeFlowKrw != null && row.tradeFlowKrw !== 0 &&
              <><dt>{t("순매수","Net purchases")}</dt><dd>{money(row.tradeFlowKrw)}</dd></>}
          </dl>
          {read?.verified && <p>{currency === "KRW" ? t("원화 기준","KRW") : t("달러 환산","Converted to USD")} · {t("입출금과 거래대금 제외","Deposits, withdrawals and trade principal excluded")}</p>}
          </div>
        </details>;
      })}
      {preview && <Button className={s.showAll} type="button" variant="bare" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>
        {expanded ? t("6종목만 보기", "Show six holdings") : t(`전체 ${rows.length}종목 보기`, `Show all ${rows.length} holdings`)}
      </Button>}
    </>}
  </section>;
}
