import { formatLiveValuationTime } from "@/lib/cairn-v2/history-date";
import { HoldingTrace } from "./valuation-trace";
import { useMemo } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@/components/i18n/locale-provider";
import { ringColors } from "@/lib/cairn-v2/fixtures";
import { trackedHoldingTargets } from "@/lib/cairn-v2/asset-groups";
import { instrumentLabel } from "@/lib/instrument-display";
import { compositionPriceTime, type CurrentInvestmentComposition } from "@/lib/current-investment-composition";
import { displayReadMoney, type BetaView, type ReadState } from "@/lib/cairn-v2/read-contract";
import type { BetaCurrency } from "@/lib/cairn-v2/navigation";
import { isKrxGoldManualInstrumentCandidate, KRX_GOLD_MANUAL_ASSET_BINDING } from "@/lib/market-data/manual-asset-price";
import s from "./v16-home.module.css";
import { BetaDialog, type ExpansionOrigin } from "./beta-dialog";
import { useV42 } from "./v42/mobile";
import { formatPercent } from "./ui/format";

function holdings(view: BetaView, currency: BetaCurrency, composition: CurrentInvestmentComposition | null, t: ReturnType<typeof useI18n>["t"]) {
  const source = view.domain?.currentValuePresentation;
  const targets = view.domain?.planning?.targets;
  const targetMap = source?.kind === "tracked"
    ? trackedHoldingTargets(targets, source.evidence.current.positions, composition?.complete === true)
    : new Map(
    targets?.state === "ready" && (!source || composition?.complete)
      ? targets.rows.map((row) => [row.key, row.effectiveTargetPct])
      : [],
  );
  const unit = currency === "KRW" ? t("원", " KRW") : " USD";
  const timeLabels: Record<string, string> = { "수동 평가 기록일": "Manual valuation date", "종가 기준일": "Closing date", "시세 수집 시각": "Quote received", "가격 관측": "Price observed" };
  const observations = source?.kind === "tracked"
    ? new Map(source.evidence.current.positions.map(row => [row.id, row]))
    : null;
  const scopeLabels = new Map(view.domain?.scopes?.map(scope => [scope.key, scope.label]));
  if (source)
    return (composition?.positions ?? []).map((row, index) => {
      const legacy = source.kind === "legacy" ? source.data.holdings[index] : null;
      const position = observations?.get(row.key);
      const accountId = legacy?.accountId ?? position?.accountId ?? null;
      const observed = position?.observation;
      const time = compositionPriceTime(row);
      return {
        key: row.key,
        assetClass: legacy?.assetType ?? null,
        assetId: legacy?.id ?? position?.id ?? null,
        accountId,
        name: instrumentLabel(row),
        fullName: row.name,
        ticker: row.ticker ?? "",
        account: (accountId && scopeLabels.get("account:" + accountId)) || row.account,
        market: row.market,
        weight: row.displayWeightPct,
        target: targetMap.get(row.key) ?? null,
        gold: legacy ? isKrxGoldManualInstrumentCandidate(legacy) : row.reason === "manual_gold" ||
          (row.name === KRX_GOLD_MANUAL_ASSET_BINDING.name && row.market === "korea" && !row.ticker &&
            row.currency === "KRW" && row.priceTimestampBasis === "stored_valuation" && row.manuallyEntered),
        rawValue: row.value === null ? null : Number(row.value),
        unit,
        amount:
          row.value === null
            ? "—"
            : Number(row.value).toLocaleString("ko-KR", { maximumFractionDigits: currency === "KRW" ? 0 : 2 }) + unit,
        quantity: legacy?.quantity ?? observed?.quantity ?? null,
        price: legacy?.currentPrice ?? observed?.price ?? null,
        nativeCurrency: row.currency,
        time: time.value,
        timeLabel: t(time.label, timeLabels[time.label]),
      };
    });
  return view.rows.map((row) => {
    const amount = displayReadMoney(view, row.valueKrw, currency);
    return {
      key: row.key,
      paletteIndex: view.domain ? undefined : ringColors.indexOf(row.color),
      assetId: null,
      assetClass: null,
      accountId: null,
      name: instrumentLabel(row),
      fullName: row.name,
      ticker: row.ticker ?? "",
      account: row.account,
      market: row.market,
      weight: row.weightPct,
      target: view.domain ? (targetMap.get(row.key) ?? null) : row.targetPct,
      gold: false,
      unit,
      rawValue: row.valueKrw,
      amount: amount === "—" ? amount : amount + unit,
      quantity: row.quantity,
      price: row.currentPrice,
      nativeCurrency: row.currency,
      time: row.priceAsOf,
      timeLabel: t("가격 관측", "Price observed"),
    };
  });
}

export function percent(value: number | null) {
  return value == null ? "—" : value.toLocaleString("ko-KR", { maximumFractionDigits: 2 }) + "%";
}

export type HoldingReadProps = {
  view: BetaView;
  currency: BetaCurrency;
  composition: CurrentInvestmentComposition | null;
};
export type HoldingSummary = ReturnType<typeof holdings>[number];

/** Keep the open drawer in the themed shell while responsive preview rows trade places. */
export function HoldingDetailDialog({origin,onClosed,selected,view,composition}: Pick<HoldingReadProps,"view"|"composition"> & {
  origin: ExpansionOrigin; onClosed: () => void; selected?: HoldingSummary;
}) {
  const {t} = useI18n();
  const shell = origin.trigger.closest("[data-home-dashboard]") ?? origin.trigger.ownerDocument.body;
  return createPortal(
    <BetaDialog v16 mobilePage homeMotion origin={origin} onClosed={onClosed} label={selected?.name ?? t("종목 상세","Holding details")}>
      <HoldingFacts selected={selected} view={view} composition={composition}/>
    </BetaDialog>,
    shell
  );
}

function holdingState(view: BetaView, composition: CurrentInvestmentComposition | null): ReadState {
  const domain = view.domain;
  if (!domain) return view.rows.length ? "ready" : "empty";
  if (domain.state === "unauthorized" || domain.state === "loading") return domain.state;
  if (!domain.currentValuePresentation) return domain.valueState;
  if (domain.currentValuePresentation.kind === "unavailable" || !composition) return "unavailable";
  if (!composition.positions.length) return "empty";
  return composition.complete ? "ready" : "partial";
}

export function useHoldingRead({view, currency, composition}: HoldingReadProps) {
  const { t } = useI18n();
  const state = holdingState(view, composition);
  const hasRead = state === "empty" || state === "ready" || state === "partial";
  const rows = useMemo(() => hasRead ? holdings(view, currency, composition, t)
    .sort((a, b) => (b.rawValue ?? -1) - (a.rawValue ?? -1))
    // Assign once in donut order so searching or sorting a list keeps its colors.
    .map((row, index) => ({ ...row, paletteIndex: ("paletteIndex" in row ? row.paletteIndex : undefined) ?? index }))
    : [], [hasRead, view, currency, composition, t]);
  // A structure-only partial read omits unvalued holdings from its rows.
  const count = !hasRead || (state === "partial" && !composition) ? null : rows.length;
  return { state, count, rows };
}

export function HoldingReadStatus({state, className}: {state: ReadState; className: string}) {
  const {t} = useI18n();
  const text = {
    loading: t("보유 내역을 불러오는 중이에요.", "Loading holdings…"),
    unauthorized: t("로그인과 계좌 조회 권한을 확인해 주세요.", "Check your sign-in and account access."),
    unavailable: t("현재 보유 내역을 확인할 수 없어요.", "Holdings are currently unavailable."),
    partial: t("현재 평가할 수 있는 종목이 없어요.", "No holdings have a confirmed value."),
  };
  return <p className={className} role="status">
    {state === "empty" || state === "ready" ? t("이 범위에 보유 종목이 없어요.", "There are no holdings in this scope.") : text[state]}
  </p>;
}

export function holdingTimestamp(time: string | null | undefined) {
  if (!time) return "—";
  return /^\d{4}-\d{2}-\d{2}$/.test(time) ? time.replaceAll("-", ".") : formatLiveValuationTime(time, true);
}

export function HoldingFacts({ selected, view, composition }: Pick<HoldingReadProps, "view" | "composition"> & {selected?: HoldingSummary}) {
  const { t } = useI18n();
  const mobile = useV42();
  if (!selected) return <p>{t("현재 조회 범위에서 이 종목을 확인할 수 없어요.", "This holding is unavailable in the selected scope.")}</p>;
  const market = selected.market?.toLowerCase();
  const marketName = market === "us" ? t("미국", "US") : market === "korea" || market === "kr" ? t("한국", "Korea") : selected.market;
  const stamp = holdingTimestamp(selected.time);
  const shares = selected.ticker && (selected.assetClass === "stock" || selected.assetClass === "etf");
  const quantityUnit = selected.gold ? "g" : shares ? t("주", " shares") : "";
  const price = Number(selected.price) > 0 && Number.isFinite(Number(selected.price))
    ? Number(selected.price).toLocaleString("ko-KR", { maximumFractionDigits: 6 }) : null;
  const showPrice = mobile && selected.rawValue != null && price && selected.nativeCurrency;
  const source = view.domain?.currentValuePresentation;
  // Only the legacy read provides an account-matched per-position return. Never infer it from the chart.
  const matches = source?.kind === "legacy" ? source.data.investmentReturn?.rows?.filter(row => row.key === selected.key) : null;
  const performance = matches?.length === 1 && matches[0].valueKrw === selected.rawValue ? matches[0] : null;
  const rate = performance?.returnPct;
  const weight = <div><dt>{composition && !composition.complete ? t("확인 소계 내 비중", "Weight in confirmed subtotal") : t("현재 비중", "Weight")}</dt><dd>{percent(selected.weight)}</dd></div>;
  const target = <div><dt>{t("목표 비중", "Target")}</dt><dd>{percent(selected.target)}</dd></div>;
  const valueLabel = t("현재 평가액", "Current value");
  const priceLabel = selected.rawValue == null && price
    ? t("관측 단가 · 평가 제외", "Observed price · excluded")
    : t("평가 단가", "Price per unit");
  return <div className={mobile ? s.holdingDetail : s.stockDetail}>
    <p>{[selected.fullName === selected.name ? null : selected.fullName, selected.account, marketName].filter(Boolean).join(" · ")}</p>
    <span>{showPrice ? priceLabel : valueLabel}</span>
    <strong>{showPrice ? <>{price} <small>{selected.nativeCurrency}</small></> : selected.amount}</strong>
    <HoldingTrace key={selected.key} positionKey={selected.key} view={view} assetId={selected.assetId} mobile={mobile}/>
    {mobile && <dl className={s.holdingStats}>
      {showPrice && <div><dt>{valueLabel}</dt><dd>{selected.amount}</dd></div>}
      {rate != null && <div>
        <dt>{performance?.costEstimated ? t("보유 수익률 · 추정", "Est. return") : t("보유 수익률", "Holding return")}</dt>
        <dd data-direction={rate > 0 ? "up" : rate < 0 ? "down" : undefined}>{formatPercent(rate, 2, true)}</dd>
      </div>}
      {weight}
      {rate == null && target}
    </dl>}
    <dl className={mobile ? s.holdingRows : undefined}>
      <div><dt>{t("보유 수량", "Quantity")}</dt>
        <dd>{selected.quantity != null ? Number(selected.quantity).toLocaleString("ko-KR", { maximumFractionDigits: 8 }) + quantityUnit : "—"}</dd>
      </div>
      {!showPrice && <div><dt>{priceLabel}</dt><dd>{price ? [price, selected.nativeCurrency].filter(Boolean).join(" ") : "—"}</dd></div>}
      {!mobile && weight}
      {(!mobile || rate != null) && target}
      <div><dt>{selected.timeLabel}</dt><dd>{stamp}</dd></div>
    </dl>
    {source?.kind === "tracked" && selected.target == null && (
      <p>{t("이 평가 기록에서 같은 계좌의 목표 설정을 확인할 수 없어요.", "This valuation does not identify a target for the same account.")}</p>
    )}
  </div>;
}
