"use client";

import { useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { useV42 } from "./v42/mobile";
import { usePercent, WeekHeat } from "./v42/tension-readouts";
import { DailyMovement } from "./daily/DailyMovement";
import { movementPreview } from "@/lib/mobile-v42";
import { ChevronDown } from "lucide-react";
import { DismissButton, Button, InfoDisclosure, Select } from "@/components/cairn-ui";
import { useI18n } from "@/components/i18n/locale-provider";
import { RecoveryJourneyLink } from "@/components/recovery/recovery-return";
import { betaHref, type BetaContext } from "@/lib/cairn-v2/navigation";
import { investmentDay } from "@/lib/cairn-v2/investment-day";
import { movementDisplay } from "@/lib/cairn-v2/read-display";
import { displayReadMoney, type BetaView } from "@/lib/cairn-v2/read-contract";
import { instrumentLabel } from "@/lib/instrument-display";
import type { ExpansionOrigin } from "./beta-dialog";
import { comparisonReason, movementExclusionLabel } from "./movement-exclusion-label";
import { HomeFlow } from "./v16-home-flow";
import { ManualPriceNotes } from "./home-today-manual";
import { rankedDailyMovements,dailyMovements } from "./v16-home-summary";
import { formatPercent } from "./ui/format";
import { useMobileCardFlight } from "./use-mobile-card-flight";
import css from "./v38-movement-journey.module.css";
import tabs from "./mobile-view-tabs.module.css";

const pages = ["overview", "heat", "drivers"] as const;
type Page = typeof pages[number];
type Props = {origin:ExpansionOrigin; view:BetaView; context:BetaContext; onClosed:()=>void; drivers?: boolean; fromBrief?: boolean; hasEvidence?: boolean; onEvidence: (trigger: HTMLElement)=>void};
const tone=(value:number|null)=>value===null||value===0?"neutral":value>0?"up":"down";
export function MovementJourney({origin,view,context,onClosed,drivers,fromBrief,hasEvidence,onEvidence}:Props) {
  const tension=useV42();
  const percent=usePercent();
  const sheet=useRef<HTMLDialogElement>(null);
  const viewport=useRef<HTMLDivElement>(null);
  const { t, locale } = useI18n();
  const id = useId();
  const [current, setCurrent] = useState<Page>(drivers ? "drivers" : "overview");
  const [showHeat, setShowHeat] = useState(false);
  const [days, setDays] = useState<7 | 14>(7);
  const [sort, setSort] = useState(tension?"rate":"value");
  const positions = useRef({overview: 0, heat: 0, drivers: 0});
  const close = useMobileCardFlight({dialog: sheet, origin, onClosed});
  const labels = {
    overview: t("종목별", "Holdings"),
    heat: t("최근 흐름", "Recent trend"),
    drivers: t("변동 기여", "Contributions"),
  };
  function visit(page: Page) {
    if (current === page) return;
    positions.current[current] = viewport.current?.scrollTop ?? 0;
    if (page === "heat") setShowHeat(true);
    setCurrent(page);
  }
  useLayoutEffect(() => {
    const region = viewport.current;
    if (region) {
      region.scrollTop = positions.current[current];
      region.querySelector('[role="tab"]:focus-visible')?.scrollIntoView({block:"nearest"});
    }
  }, [current]);
  const ranked=tension?movementPreview(dailyMovements(view)).sorted:rankedDailyMovements(view);
  const seen = new Set<string>(), repeated = new Set<string>();
  for (const row of ranked) {
    const label = instrumentLabel(row);
    if (seen.has(label)) repeated.add(label);
    seen.add(label);
  }
  function rowLabel(row: typeof ranked[number]) {
    const label = instrumentLabel(row);
    if (!repeated.has(label)) return label;
    const account = ("accountLabel" in row ? row.accountLabel : null) || row.account;
    return label + " · " + (account || t("계좌 확인 전", "Unknown account"));
  }
  // Movement rows and structure rows may use different keys. Only join a unique holding in the same account and market.
  const identity = (row: {account: string | null; market?: string | null; currency?: string | null; ticker?: string | null; name: string | null}) =>
    JSON.stringify([row.account, row.market, row.currency, row.ticker, row.name]);
  const currentValues = new Map<string, number | null>();
  for (const row of view.rows) {
    const key = identity(row);
    currentValues.set(key, currentValues.has(key) ? null : row.valueKrw);
  }
  const rows = ranked.map(row => ({
    row, value: "currentValueKrw" in row ? row.currentValueKrw ?? null : "valueKrw" in row ? row.valueKrw :
      row.identityStatus === "matched" ? currentValues.get(identity(row)) ?? null : null,
  })).sort((a, b) => {
    if (sort === "rate") return 0;
    if (sort === "name") return instrumentLabel(a.row).localeCompare(instrumentLabel(b.row), locale);
    if (sort === "change") return Math.abs(b.row.changeKrw) - Math.abs(a.row.changeKrw);
    if (a.value === null || b.value === null) return Number(a.value === null) - Number(b.value === null);
    return b.value - a.value;
  });
  const peak=Math.max(1,...ranked.map(row=>Math.abs(row.changeKrw)));
  const rising=ranked.filter(row=>row.changeKrw>0),falling=ranked.filter(row=>row.changeKrw<0);
  const positive=rising.reduce((sum,row)=>sum+row.changeKrw,0),negative=falling.reduce((sum,row)=>sum+row.changeKrw,0);
  const domain = view.domain;
  const unavailable = domain && ["loading", "unavailable", "unauthorized"].includes(domain.state);
  const {review, market, changeKrw, returnPct:rate, manualMarks} = investmentDay(view);
  const partial = !review && market && (market.partial || market.excludedCount > 0) ? market : null;
  const excluded = market?.exclusions?.filter(row => row.subject !== "aggregate") ?? [];
  const manualNames = review?.manualNames.join(", ");
  const net=domain?changeKrw:movementDisplay(view).value;
  const unit=context.currency==="KRW"?t("원","KRW"):"USD";
  const money=(n:number|null,signed=true)=>displayReadMoney(view,n,context.currency,signed,"dashboard");
  const withUnit = (amount: number | null, signed = true) => {
    const formatted = money(amount, signed);
    return formatted === "—" ? formatted : formatted + " " + unit;
  };
  const amountWithUnit = (value: number | null) => {
    const formatted = money(value);
    return <>{formatted}{formatted !== "—" && <small>{unit}</small>}</>;
  };
  const dates = view.domain?.heatmap?.history?.dates.slice(-days) ?? [];
  const dateLabel = (date: string) => date.slice(5).replace("-", ".");
  const trendPeriod = dates.length > 1 ? dateLabel(dates[0]) + "–" + dateLabel(dates[dates.length - 1]) + " · KRW"
    : dates.length === 1 ? dateLabel(dates[0]) + " · KRW" : t("등락률 · KRW", "Returns · KRW");
  const caption=context.mode==="domain"?view.scopeLabel:t("예시","Demo");
  const title = tension ? t("오늘 변동", "Today’s movement") : t("종목별 변동", "Holding changes");
  const summary = <div className={css.summary}>
    <span>{market?.basis === "current_quantity_price_fx" ? t("현재 수량 기준 변동", "Fixed-quantity change") : partial ? t("오늘 투자손익 소계", "Today's P&L subtotal") : t("오늘 투자손익", "Today’s investment P&L")}</span>
    <div>
      <strong data-tone={tone(net)}>{amountWithUnit(net)}</strong>
      {rate != null && <b data-tone={tone(rate)}>{manualNames || market?.estimatedFx ? "≈ " : ""}{formatPercent(rate, 2, true)}</b>}
    </div>
    {partial && <p>{t("비교 " + partial.includedCount + "종목 소계 · 제외 " + partial.excludedCount + "종목",
      "Subtotal · " + partial.includedCount + " included, " + partial.excludedCount + " excluded")}</p>}
    {partial && partial.excludedCount > 0 && <InfoDisclosure summary={t("제외 사유", "Reasons for exclusion")}>
      {excluded.length ? <ul>{excluded.map((row, index) => <li key={index}>
        {row.assetName ?? row.ticker ?? t("종목 확인 전", "Unknown holding")} · {movementExclusionLabel(row.reason)}
      </li>)}</ul> : t("제외 사유 확인 전", "Exclusion reasons unavailable")}
    </InfoDisclosure>}
    {market?.valuationChangeKrw != null && <InfoDisclosure summary={t("평가액 증감과 순매수","Value change and net buys")}>
      <p>{t("평가액 증감", "Value change")} {withUnit(market.valuationChangeKrw)}</p>
      {market.quantityChangeKrw != null && <p>{t("순매수", "Net purchases")} {withUnit(market.quantityChangeKrw)}</p>}
      {market.priceChangeKrw != null && <p>{t("가격", "Price")} {withUnit(market.priceChangeKrw)}</p>}
      {market.fxChangeKrw != null && <p>{t("환율", "FX")} {withUnit(market.fxChangeKrw)}</p>}
      {market.estimatedFx && <p>{t("체결 환율 추정","Estimated trade FX")}</p>}
    </InfoDisclosure>}
    {review && <p>{t("오전 7시 마감 평가액 대비", "Compared with the 7 AM closing valuation")}</p>}
    {manualNames && <p><ManualPriceNotes marks={manualMarks} context={context} from="movement"/>
      {market && t("시세 비교 " + market.includedCount + "종목", market.includedCount + " holdings with market comparisons")}</p>}
    {context.currency === "USD" && (rate != null || ranked.some(row => row.returnPct != null)) &&
      <p>{t("변동률은 원화 기준", "Return in KRW")}</p>}
    {context.currency === "USD" && net != null && money(net) === "—" &&
      <p>{t("환산할 환율 확인 전", "Exchange rate unavailable")}</p>}
  </div>;
  const empty = <p role="status">{unavailable && domain?.message || !unavailable && comparisonReason(domain?.movementRead?.reasons, t) ||
    t("비교할 기준이 없어 오늘 투자손익을 계산할 수 없어요.", "There is no comparable baseline for today’s investment P&L.")}</p>;

  const navigation = <div className={`${tabs.strip} ${css.tabs}`} role="tablist" aria-label={t("변동 살펴보기", "Explore changes")}>
        {pages.map((page, index) =>
          <Button variant="bare" type="button" role="tab" key={page} id={id + "-tab-" + page}
            aria-selected={page === current} aria-controls={id + "-panel-" + page} tabIndex={page === current ? 0 : -1}
            onClick={() => visit(page)}
            onKeyDown={event => {
              const targets: Record<string, number> = {
                ArrowLeft: (index + pages.length - 1) % pages.length,
                ArrowRight: (index + 1) % pages.length,
                Home: 0, End: pages.length - 1,
              };
              const next = targets[event.key];
              if (next === undefined) return;
              event.preventDefault();
              visit(pages[next]);
              document.getElementById(id + "-tab-" + pages[next])?.focus({preventScroll:true});
            }}>{labels[page]}</Button>
        )}
      </div>;
  return <dialog data-cairn-window="" ref={sheet} className={css.dialog} data-v38-movement data-v54-movement={tension || undefined} aria-label={title}
    onClick={event=>{if(tension&&event.currentTarget===event.target)close();}}
    onCancel={event => { event.preventDefault(); close(); }}>
    <div className={css.card} data-flight-card data-beta-panel>
      <header className={css.header}>
        {!tension && <DismissButton back label={t("홈으로 돌아가기", "Back to home")} onClick={close}/>}
        <h2>{title}</h2>
        {context.mode !== "domain" && <span>{caption}</span>}
        {tension && <DismissButton className="outsideX" data-dialog-close label={fromBrief ? t("브리핑으로 돌아가기", "Back to briefing") : t("홈으로 돌아가기","Back to home")} onClick={close}/>}
      </header>
      {!tension && navigation}
      <div ref={viewport} className={css.viewport} data-beta-panel-scroll data-movement-page={current} role="region" aria-label={title} tabIndex={0}>
        {context.mode === "domain" && (!tension || current !== "overview") && <p className={css.scope}>{caption}</p>}
        <section role="tabpanel" id={id + "-panel-overview"} aria-labelledby={id + "-tab-overview"} hidden={current !== "overview"}>
          {tension ? <>
            <DailyMovement view={view} currency={context.currency}/>
            {manualMarks.length > 0 && <ManualPriceNotes marks={manualMarks} context={context} from="movement"/>}
            <Button type="button" variant="bare" className={css.related} aria-haspopup="dialog" onClick={e=>onEvidence(e.currentTarget)}>
              {hasEvidence ? t("거래 근거와 실현손익", "Trade evidence and realized P&L") : t("거래 근거", "Trade evidence")}
            </Button>
          </> : <>
          {summary}
          {rows.length > 0 && <>
            <svg className={css.landscape} viewBox="0 0 320 72" preserveAspectRatio="none" role="img" aria-label={t("종목별 오늘의 평가액 기여","Daily valuation change by holding")}>
              <path d="M3 36H317" />
              {rows.map(({row}, index) => {
                const height = Math.max(2, Math.abs(row.changeKrw) / peak * 30);
                const spacing = 310 / rows.length;
                const width = spacing * 0.74;
                const y = row.changeKrw > 0 ? 34 - height : row.changeKrw < 0 ? 38 : 35;
                return <rect key={row.key} data-tone={tone(row.changeKrw)} x={5 + index * spacing + (spacing - width) / 2}
                  y={y} width={width} height={height} rx={Math.min(width / 2, height / 2, 5)}>
                  <title>{rowLabel(row) + " " + withUnit(row.changeKrw)}</title>
                </rect>;
              })}
            </svg>
            <div className={css.key}><span data-tone="up">{t("상승","Up")} {rising.length}</span><span data-tone="down">{t("하락","Down")} {falling.length}</span></div>
          </>}
          <div className={css.tools}>
            <span>{(!partial || rows.length !== partial.includedCount) && t("비교 " + rows.length + "종목", rows.length + " holdings")}</span>
            <div className={css.sort}>
              <Select aria-label={t("종목 정렬 기준", "Sort holdings")} value={sort} onChange={event => setSort(event.target.value)}>
                {tension && <option value="rate">{t("등락률순","By return")}</option>}
                <option value="value">{t("평가액순", "By value")}</option>
                <option value="change">{tension?t("변동액 크기순","By absolute change"):t("변동 금액순", "By change")}</option>
                <option value="name">{t("이름순", "By name")}</option>
              </Select>
              <ChevronDown size={18} aria-hidden="true"/>
            </div>
          </div>
          <div className={css.listLabels}><span>{t("종목 · 평가액", "Holding · value")}</span><span>{t("오늘의 변동", "Today's change")}</span></div>
          <ul className={css.list} role="list" aria-label={t("종목별 평가액과 오늘의 변동", "Value and change by holding")}>
            {rows.map(({row, value}) => <li className={css.holding} data-rowkey={tension?row.key:undefined} key={row.key}>
              <div><b>{rowLabel(row)}</b><small>{withUnit(value, false)}</small></div>
              {tension ? <div data-tone={tone(row.returnPct)}><strong>{percent(row.returnPct)}</strong><small>{withUnit(row.changeKrw)}</small></div> :
              <div data-tone={tone(row.changeKrw)}><strong>{withUnit(row.changeKrw)}</strong><small>{formatPercent(row.returnPct, 2, true)}</small></div>}
            </li>)}
          </ul>
          {!rows.length && empty}
          </>}
          <RecoveryJourneyLink className={css.related} href={betaHref("/beta/history", context)}>{tension?t("거래 기록 보기","View trades"):t("내 거래 기록 보기", "View my trades")}</RecoveryJourneyLink>
        </section>
        {tension && navigation}
        <section role="tabpanel" id={id + "-panel-heat"} aria-labelledby={id + "-tab-heat"} hidden={current !== "heat"}>
          {tension && view.domain?.heatmap?.history ? showHeat && <WeekHeat view={view} days={days} period={setDays}/> : <>
          <div className={css.heat}>
            <div className={css.period}>
              <span>{trendPeriod}</span>
              <div role="group" aria-label={t("종목 흐름 기간", "Trend period")}>
                {([7, 14] as const).map(n => <Button type="button" variant="bare" key={n} aria-pressed={days === n}
                  onClick={() => setDays(n)}>{n}{t("일", "d")}</Button>)}
              </div>
            </div>
            {showHeat && <HomeFlow view={view} maxDates={days} journey/>}
          </div>
          <div className={css.legend}><span>−2%</span><i/><span>+2%</span><small>{t("비교 없음", "Unavailable")}</small></div>
          </>}
        </section>
        <section role="tabpanel" id={id + "-panel-drivers"} aria-labelledby={id + "-tab-drivers"} hidden={current !== "drivers"}>
          {summary}
          <div className={css.totals}>
            {[[tension?t("양의 기여","Positive"):t("상승","Up"), rising.length, positive], [tension?t("음의 기여","Negative"):t("하락","Down"), falling.length, negative]].map(([label, count, value]) =>
              <div key={label}><span>{label} {count}{t("종목", " holdings")}</span>
                <strong data-tone={tone(Number(value))}>{amountWithUnit(ranked.length ? Number(value) : null)}</strong>
              </div>)}
          </div>
          <div className={css.split} aria-hidden="true"><i data-tone="up" style={{flex:positive}}/><i data-tone="down" style={{flex:-negative}}/></div>
          <div className={css.listLabels}><span>{t("기여가 큰 종목부터", "Largest contributions first")}</span><span>{t("변동 금액", "Change")}</span></div>
          <ul className={css.list} role="list" aria-label={t("종목별 변동 기여 목록", "Contributions by holding")}>
            {[...ranked].sort((a,b) => Math.abs(b.changeKrw) - Math.abs(a.changeKrw)).map(row =>
              <li data-driver={tension||undefined} key={row.key} className={css.driver}>
                <span>{rowLabel(row)}</span><strong data-tone={tone(row.changeKrw)}>{amountWithUnit(row.changeKrw)}</strong>
                <i data-tone={tone(row.changeKrw)} style={{"--strength":100 * Math.abs(row.changeKrw) / peak + "%"} as CSSProperties}/>
              </li>)}
          </ul>
          {!ranked.length && empty}
        </section>
      </div>
    </div>
  </dialog>;
}
