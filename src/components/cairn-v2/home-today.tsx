"use client";

import { useV42 } from "./v42/mobile";
import { ArrowDown, ArrowUp, Minus } from "lucide-react";
import { Button } from "@/components/cairn-ui";
import { useI18n } from "@/components/i18n/locale-provider";
import { displayReadMoney, type BetaView } from "@/lib/cairn-v2/read-contract";
import { movementDisplay } from "@/lib/cairn-v2/read-display";
import { investmentDay } from "@/lib/cairn-v2/investment-day";
import { dailyHeading } from "./daily/daily";
import type { BetaContext, BetaCurrency } from "@/lib/cairn-v2/navigation";
import { ManualPriceNotes } from "./home-today-manual";
import { MovementBreakdown } from "./movement-breakdown";
import { comparisonReason, movementExclusionLabel } from "./movement-exclusion-label";
import { formatPercent } from "./ui/format";
import styles from "./home-today.module.css";

export function HomeToday({ view, currency, context, onMobileDetail }: { view: BetaView; currency: BetaCurrency; context: BetaContext; onMobileDetail?: (button: HTMLButtonElement) => void }) {
  const { t } = useI18n();
  const tension = useV42();
  const domain = view.domain;
  const { market, review:reviewChange, changeKrw, returnPct:rate, scope, manualMarks } = investmentDay(view);
  const heading = dailyHeading({market, scope}, t);
  const manualNotes = manualMarks.length > 0 && <ManualPriceNotes marks={manualMarks} context={context}/>;
  const change = domain ? changeKrw : movementDisplay(view).value;
  const amount = displayReadMoney(view, change, currency, true, "dashboard");
  const unavailable = amount === "—";
  const excluded = market?.exclusions?.filter(row => row.subject !== "aggregate") ?? [];
  const hasLocalPriceEvidence = excluded.some(row => row.localPurchases);
  const missingConversion = currency === "USD" && (change != null ||
    domain?.state === "unavailable" && domain.valueState === "unavailable" && domain.moneyBasis.structure?.usdKrwRate === null);
  const reason = unavailable && !market?.includedCount && domain && ["ready", "partial"].includes(domain.state)
    && comparisonReason(domain.movementRead?.reasons, t);
  const factors = market;
  const showFactors = market ? market.includedCount > 0 : !domain && view.rows.length > 0 && change !== null;
  const notes: string[] = [];
  if (reviewChange) {
    notes.push("오전 7시 마감 평가액 대비");
    if (!manualNotes && market?.priceChangeKrw == null && !unavailable) notes.push("가격·환율 근거 확인 전");
  } else if (scope === "partial" && market) {
    notes.push("비교 " + market.includedCount + "종목 소계");
  } else if (!domain) {
    notes.push("예시 · 전일 대비");
  }
  if (market?.estimatedFx) notes.push("체결 환율 추정");
  if (currency === "USD" && rate != null) notes.push("변동률은 KRW 기준");
  const Trend = !change ? Minus : change > 0 ? ArrowUp : ArrowDown;
  const brief = market?.basis === "current_quantity_price_fx" ? t("현재 수량 기준","Fixed quantity") : t("오늘","Today");
  const qualifier = scope === "partial" ? t(" 소계"," subtotal") : "";
  const estimated = scope === "estimated" || market?.estimatedFx;
  if (onMobileDetail) return <div data-mobile-daily>
    <Button variant="bare" type="button" onClick={e => onMobileDetail(e.currentTarget)} aria-haspopup="dialog">
      {tension && !unavailable && <Trend aria-hidden size={16} data-tone={change === 0 ? "neutral" : change! < 0 ? "negative" : "positive"}/>}
      <span>{tension ? brief + qualifier + (estimated ? t(" 추정"," est.") : "") : heading}</span><b data-tone={change == null || change === 0 ? "neutral" : change < 0 ? "negative" : "positive"}>
        {amount}{!unavailable && (currency === "KRW" ? t("원"," KRW") : " USD")}</b>
      {(!unavailable || missingConversion) && rate != null && <><span aria-hidden>·</span><b data-tone={rate === 0 ? "neutral" : rate < 0 ? "negative" : "positive"}>{scope==="estimated" ? "≈ " : ""}{formatPercent(rate,2,true)}</b></>}
    </Button>
    {!tension && showFactors && <MovementBreakdown compact view={view} currency={currency}
      priceChangeKrw={domain ? factors?.priceChangeKrw ?? null : view.priceMoveKrw}
      fxChangeKrw={domain ? factors?.fxChangeKrw ?? null : view.fxMoveKrw}
/>}
    {unavailable && <small role="status">{missingConversion ? t("환산 환율 확인 필요","Conversion rate needed") : tension && market?.rows.length ? t("전체 손익 미확인 · 종목별 변동만 표시","Total P&L unavailable · holding changes only") : reason || t("비교 근거 확인 전","Comparison unavailable")}</small>}
    {!tension && scope === "partial" && market ? <small>{t("비교 " + market.includedCount + "종목 · 제외 " + market.excludedCount + "종목","Subtotal · " + market.includedCount + " included, " + market.excludedCount + " excluded")}</small> : null}
    {!tension && manualNotes && <small>{manualNotes}</small>}
    {!tension && market?.estimatedFx && <small>{t("체결 환율 추정","Estimated trade FX")}</small>}
    {currency === "USD" && rate != null && <small>{t("변동률은 원화 기준","Return in KRW")}</small>}
  </div>;
  return <div className={styles.body} data-available={!unavailable}>
    <div className={styles.headline}>
      {unavailable
        ? <p className={styles.unavailable} role="status">{missingConversion ? t("환산할 환율 확인 전","Conversion rate needed") : hasLocalPriceEvidence ? t("원화 변동액 확인 전","KRW change unavailable") : reason || t("비교 근거 확인 전","Comparison unavailable")}</p>
        : <span aria-label={`${heading} · ${currency}`} data-tone={change === 0 ? "neutral" : change !== null && change < 0 ? "negative" : "positive"}>{amount}<small>{currency === "KRW" ? t("원"," KRW") : "USD"}</small></span>}
      {rate != null && <strong data-daily-rate aria-label={scope==="partial" ? "소계 수익률 · KRW 기준" : scope==="estimated" ? "오늘 추정 수익률 · KRW 기준" : "오늘 변동률 · KRW 기준"} data-tone={rate === 0 ? "neutral" : rate > 0 ? "positive" : "negative"}>{scope==="estimated" ? "≈ " : ""}{formatPercent(rate, 2, true)}</strong>}
    </div>
    {showFactors && <MovementBreakdown compact view={view} currency={currency}
      priceChangeKrw={domain ? factors?.priceChangeKrw ?? null : view.priceMoveKrw}
      fxChangeKrw={domain ? factors?.fxChangeKrw ?? null : view.fxMoveKrw}
 />}
    <div className={styles.context} data-show-mobile={!!manualNotes || !!market?.partial || !!market?.excludedCount || currency === "USD" && rate != null || undefined}>
      {!reviewChange && !!market?.excludedCount && <details className={styles.exclusions}>
        <summary>{market.excludedCount}종목 제외</summary>
        {excluded.length ? <ul>{excluded.map((row,i) => <li key={i}>{row.assetName ?? row.ticker ?? "종목 확인 전"} · {movementExclusionLabel(row.reason)}</li>)}</ul> : <p>제외 사유 확인 전</p>}
      </details>}
      {notes.length > 0 && <p className={styles.note}>{notes.join(" · ")}{manualNotes}</p>}
    </div>
  </div>;
}
