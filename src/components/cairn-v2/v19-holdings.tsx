import { useBackStep, type BackStepRef } from "./use-transient-back";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/cairn-ui";
import { CairnMark } from "@/components/brand-logo";
import { useI18n } from "@/components/i18n/locale-provider";
import { BetaDialog, type ExpansionOrigin } from "./beta-dialog";
import { HoldingDetailDialog, HoldingFacts, HoldingReadStatus, percent, useHoldingRead, type HoldingReadProps, type HoldingSummary } from "./v16-holding-read";
import css from "./v19-holdings.module.css";

type MarketGroup = "us" | "korea" | "gold" | "other";
const groupColors: Record<MarketGroup, string> = {us:"#7e9dab", korea:"#d3a28f", gold:"#d6b686", other:"#a8b0ae"};
function group(row: HoldingSummary): MarketGroup {
  if (row.gold) return "gold";
  if (row.market === "us") return "us";
  if (row.market === "korea" && row.ticker) return "korea";
  return "other";
}

function HoldingRows({rows, partial, open, restoredFocus}: {
  rows: HoldingSummary[]; partial: boolean; open: (row: HoldingSummary, el: HTMLButtonElement) => void; restoredFocus?: string | null;
}) {
  const { t } = useI18n();
  const restoreRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (restoredFocus) restoreRef.current?.focus({ preventScroll: true });
  }, [restoredFocus]);
  return <div className={css.rows}>{rows.map(row => {
    const description = row.fullName !== row.name ? row.fullName : [row.account, row.market].filter(Boolean).join(" · ");
    const hasAmount = row.amount !== "—";
    return <Button key={row.key} variant="bare" type="button" className={css.row}
      ref={row.key === restoredFocus ? restoreRef : undefined}
      data-mobile-holding data-group={group(row)} onClick={event => open(row, event.currentTarget)}>
      <span className={css.symbol} aria-hidden>{row.gold ? "Au" : (row.ticker && !/^\d/.test(row.ticker) ? row.ticker : row.name).slice(0,1)}</span>
      <span className={css.identity}><b>{row.name}</b><small>{description}</small></span>
      <span className={css.amount}><strong>{hasAmount ? row.amount.slice(0, -row.unit.length) : row.amount}
        {hasAmount && <small>{row.unit.trim()}</small>}</strong>
        <small>{partial ? t("소계 비중", "Subtotal weight") : t("비중", "Weight")} {percent(row.weight)}</small>
      </span>
    </Button>;
  })}</div>;
}

function MarketSummary({rows, count, partial, onOpen}: {
  rows: HoldingSummary[]; count: string; partial: boolean; onOpen: (el: HTMLButtonElement) => void;
}) {
  const {t} = useI18n();
  const names = { us:t("해외", "Overseas"), korea:t("국내", "Domestic"), gold:t("금", "Gold"), other:t("미분류", "Unclassified") };
  const amounts = { us:0, korea:0, gold:0, other:0 };
  for (const row of rows) if (row.weight != null && row.weight > 0) amounts[group(row)] += row.weight;
  let end = 0;
  const segments = (Object.keys(amounts) as MarketGroup[]).filter(key => amounts[key] > 0).map(key => {
    const start = end;
    end += amounts[key];
    return {key, weight: amounts[key], stop: groupColors[key] + " " + start + "% " + end + "%"};
  });
  const stops = [...segments.map(segment => segment.stop), "var(--v16-line) " + end + "% 100%"];
  return <Button type="button" variant="bare" data-mobile-structure className={css.structure} onClick={e => onOpen(e.currentTarget)}>
    <span className={css.structureTitle}><CairnMark/><span><b>{t("포트 구조", "Allocation")}</b>
      <small>{partial ? t("상장시장 · 확인 소계 기준","Listing market · confirmed subtotal") : t("상장시장 기준","By listing market")}</small></span></span>
    <span className={css.structureCount}>{count}
      <span aria-hidden className={css.ring} style={segments.length ? {background: "conic-gradient(" + stops.join(",") + ")"} : undefined}/></span>
    {!!segments.length && <span className={css.legend}>{segments.map(({key,weight}) =>
      <span key={key}><i style={{background:groupColors[key]}}/>{names[key]} {weight.toFixed(1)}%</span>)}</span>}
  </Button>;
}

export function MobileHomeHoldings({onOpen, onAllHoldings, ...props}: HoldingReadProps & {
  onOpen: (kind: "structure" | "heatmap", trigger: HTMLElement) => void;
  onAllHoldings: (trigger: HTMLElement) => void;
}) {
  const {t} = useI18n();
  const {rows, state, count} = useHoldingRead(props);
  const partial = state === "partial";
  const top = rows.filter(row => row.rawValue != null && row.amount !== "—").slice(0,3);
  const [detail, setDetail] = useState<{key:string; origin:ExpansionOrigin} | null>(null);
  const selected = rows.find(row => row.key === detail?.key);
  const countLabel = count == null ? "—" : t(count + "종목", count + " holdings");
  return <section className={css.group} data-mobile-assets aria-label={t("내 투자 종목", "My holdings")}>
    <header><h2>{t("내 투자 종목", "My holdings")}</h2>
      <Button type="button" variant="bare" className={css.all} data-mobile-all-holdings
        onClick={e => onAllHoldings(e.currentTarget)}>{count == null ? t("전체 보기","View all") : t("전체 " + count + "종목", "All " + count + " holdings")}</Button>
    </header>
    {top.length > 0 ? <>
      <p className={css.note}>{t("보유액 상위 " + top.length + "종목", "Top " + top.length + " by value")} · {partial ? t("확인된 소계 내 비중", "Weight in confirmed subtotal") : t("전체 포트 비중", "Portfolio weight")}</p>
      <HoldingRows rows={top} partial={partial} open={(row,el) => setDetail({key:row.key,origin:{trigger:el,rect:el.getBoundingClientRect()}})}/>
    </> : <HoldingReadStatus state={state} className={css.empty}/>}
    <MarketSummary rows={rows} count={countLabel} partial={partial} onOpen={el=>onOpen("structure",el)}/>
    {detail && <HoldingDetailDialog selected={selected} view={props.view} composition={props.composition}
      origin={detail.origin} onClosed={()=>setDetail(null)}/>}
  </section>;
}

export function MobileHoldingsDialog({origin, onClosed, backStepRef, ...props}: HoldingReadProps & {
  origin: ExpansionOrigin; onClosed: () => void; backStepRef?: BackStepRef;
}) {
  const {t} = useI18n();
  const {rows, state, count} = useHoldingRead(props);
  const [selection, setSelection] = useState<string | null>(null);
  const [restored, setRestored] = useState<string | null>(null);
  const selected = rows.find(row => row.key === selection);
  const heading = useRef<HTMLHeadingElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const listScroll = useRef(0);
  const back = useCallback(() => { setRestored(selection); setSelection(null); }, [selection]);
  useBackStep(backStepRef, selection ? back : null);
  useLayoutEffect(() => {
    const scroller = (selection ? heading.current : list.current)?.closest<HTMLElement>("[data-beta-panel-scroll]");
    if (scroller) scroller.scrollTop = selection ? 0 : listScroll.current;
    if (selection) heading.current?.focus({preventScroll:true});
  }, [selection]);
  return <BetaDialog v16 mobilePage homeMotion origin={origin} onClosed={onClosed}
    label={selection ? selected?.name ?? t("종목 상세", "Holding details") : t("전체 보유 종목", "All holdings")}
    onBack={selection ? back : undefined}>
    {selection ? <><h2 className={css.readerOnly} ref={heading} tabIndex={-1}>{selected?.name ?? t("종목 상세", "Holding details")}</h2>
      <HoldingFacts selected={selected} view={props.view} composition={props.composition}/></> :
      <div ref={list} className={css.fullList} data-mobile-holdings-list>
        <h3><span>{t("나의 자산들", "My assets")}</span>{count != null && count > 0 && <small>{t(count + "개 종목", count + " holdings")}</small>}</h3>
        {rows.length ? <HoldingRows rows={rows} partial={state === "partial"} restoredFocus={restored} open={(row, button) => {
          listScroll.current = button.closest<HTMLElement>("[data-beta-panel-scroll]")?.scrollTop ?? 0;
          setSelection(row.key);
        }}/> : <HoldingReadStatus state={state} className={css.empty}/>}
      </div>}
  </BetaDialog>;
}
