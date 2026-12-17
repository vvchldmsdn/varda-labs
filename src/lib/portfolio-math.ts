import { Decimal } from "./money.ts";

// Used by the number-only dashboard estimates. Saved quantities reconcile in exact units.
export const SHARE_RECONCILIATION_TOLERANCE = 5e-9;

type Shares = string | number;
type SnapshotTrade = { quantityDelta: Shares; price: number; fxRate: number };

/** Convert an opening quote to post-action units only after the exact ledger
 * ratio explains all shares. A price change alone is never a split. */
export function verifiedSplitRatio(before: Shares | null, after: Shares | null,
  ratio: { n: string; d: string } | undefined) {
  const a = shareUnits(before), b = shareUnits(after);
  if (!ratio || !a || !b || a <= 0 || b <= 0 || !/^[1-9]\d{0,39}$/.test(ratio.n) ||
      !/^[1-9]\d{0,39}$/.test(ratio.d) || a === b || a * BigInt(ratio.n) !== b * BigInt(ratio.d)) return null;
  return Number(ratio.n) / Number(ratio.d);
}

/** At 2^26 shares the spacing between doubles exceeds one stored 1e-8 unit.
 * Only the original decimal text can establish the balance at that scale. */
export function shareUnits(value: Shares | null): bigint | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  if (typeof value === "number" && Math.abs(value) >= 2 ** 26) return null;
  try {
    const units = Decimal.from(value).mul(100_000_000);
    return units.d === BigInt(1) ? units.n : null;
  } catch { return null; }
}

export function reconciledOpeningUnits(quantity: Shares, previous: Shares | null | undefined, trades: readonly SnapshotTrade[]) {
  let opening = shareUnits(quantity);
  if (opening === null || opening < 0) return null;
  for (const trade of trades) {
    const delta = shareUnits(trade.quantityDelta);
    if (delta === null) return null;
    opening -= delta;
  }
  if (opening < 0 || previous != null && shareUnits(previous) !== opening) return null;
  return opening;
}

export function normalizeTicker(value: string | null | undefined) {
  const normalized = value?.trim().toUpperCase();
  return normalized || null;
}

export function uniqueStrings(values: string[]) {
  return [...new Set(values)];
}

export type KrwFxRateResolution =
  | {
      ok: true;
      currency: "KRW" | "USD";
      rate: number;
      requiresFx: boolean;
    }
  | {
      ok: false;
      currency: string;
      rate: null;
      requiresFx: boolean;
      reason: "missing_usd_krw_rate" | "unsupported_currency";
    };

export type FxAwarePositionMovementInput = {
  marketExposedQuantity: number;
  currentPrice: number;
  previousPrice: number;
  currentFxRate: number;
  previousFxRate: number;
  fixedKrwValue?: number;
  previousMarketValueKrw?: number | null;
};

export type FxAwareSnapshotMovementInput = {
  quantity: Shares;
  previousQuantity?: Shares | null;
  trades?: readonly SnapshotTrade[] | null;
  currentPrice: number;
  currentValueKrw: number;
  previousPrice: number;
  previousValueKrw: number;
  currentFxRate: number;
  previousFxRate: number;
  tradeFlowKrw?: number;
};

export function normalizeCurrencyCode(value: string | null | undefined) {
  return value?.trim().toUpperCase() ?? "";
}

export function resolveKrwFxRate(
  currency: string | null | undefined,
  usdKrwRate: number | null | undefined,
): KrwFxRateResolution {
  const code = normalizeCurrencyCode(currency);

  if (code === "KRW") {
    return { ok: true, currency: "KRW", rate: 1, requiresFx: false };
  }

  if (code === "USD") {
    return typeof usdKrwRate === "number" && Number.isFinite(usdKrwRate) && usdKrwRate > 0
      ? { ok: true, currency: "USD", rate: usdKrwRate, requiresFx: true }
      : {
          ok: false,
          currency: "USD",
          rate: null,
          requiresFx: true,
          reason: "missing_usd_krw_rate",
        };
  }

  return {
    ok: false,
    currency: code || "UNKNOWN",
    rate: null,
    requiresFx: true,
    reason: "unsupported_currency",
  };
}

export function convertToKrw(value: number, currency: string, usdKrwRate: number) {
  const resolved = resolveKrwFxRate(currency, usdKrwRate);
  return resolved.ok ? value * resolved.rate : null;
}

export function calculateFxAwarePositionMovementKrw({
  marketExposedQuantity,
  currentPrice,
  previousPrice,
  currentFxRate,
  previousFxRate,
  fixedKrwValue = 0,
  previousMarketValueKrw = null,
}: FxAwarePositionMovementInput) {
  const currentBaseValueKrw = marketExposedQuantity * currentPrice * currentFxRate;
  const currentValueKrw = currentBaseValueKrw + fixedKrwValue;
  const inferredPreviousValueKrw =
    marketExposedQuantity * previousPrice * previousFxRate + fixedKrwValue;
  const previousValueKrw = previousMarketValueKrw ?? inferredPreviousValueKrw;
  const priceChangeKrw =
    marketExposedQuantity * (currentPrice - previousPrice) * previousFxRate;
  const fxChangeKrw =
    marketExposedQuantity * currentPrice * (currentFxRate - previousFxRate);

  return {
    currentValueKrw,
    previousValueKrw,
    changeKrw: currentValueKrw - previousValueKrw,
    priceChangeKrw,
    fxChangeKrw,
  };
}

export function calculateFxAwareSnapshotMovementKrw({
  quantity,
  previousQuantity,
  trades,
  currentPrice,
  currentValueKrw,
  previousPrice,
  previousValueKrw,
  currentFxRate,
  previousFxRate,
  tradeFlowKrw = 0,
}: FxAwareSnapshotMovementInput) {
  const changeKrw = currentValueKrw - previousValueKrw - tradeFlowKrw;
  const hasTradeEvidence = trades !== null && (tradeFlowKrw === 0 || trades !== undefined);
  const legs = trades ?? [];
  const opening = reconciledOpeningUnits(quantity, previousQuantity, legs);
  const baselineQuantity = opening === null ? NaN : Number(previousQuantity ?? `${opening}e-8`);
  let priceChangeKrw = baselineQuantity * (currentPrice - previousPrice) * previousFxRate;
  let fxChangeKrw = baselineQuantity * currentPrice * (currentFxRate - previousFxRate);
  for (const trade of legs) {
    const delta = Number(trade.quantityDelta);
    priceChangeKrw += delta * (currentPrice - trade.price) * trade.fxRate;
    fxChangeKrw += delta * currentPrice * (currentFxRate - trade.fxRate);
  }
  // Stored valuations may include fixed KRW balances. Only publish a complete
  // attribution when the observed values and transaction legs reconcile.
  const toleranceKrw = Math.max(0.01, Math.abs(changeKrw) * 1e-10);
  const validPrices = previousPrice > 0 && currentPrice > 0 && previousFxRate > 0 && currentFxRate > 0 &&
    legs.every((trade) => trade.price > 0 && trade.fxRate > 0);
  const reconciled = hasTradeEvidence && opening !== null && validPrices &&
    Number.isFinite(priceChangeKrw) && Number.isFinite(fxChangeKrw) &&
    Math.abs(priceChangeKrw + fxChangeKrw - changeKrw) <= toleranceKrw;

  return {
    currentValueKrw,
    previousValueKrw,
    changeKrw,
    priceChangeKrw: reconciled ? priceChangeKrw : null,
    fxChangeKrw: reconciled ? fxChangeKrw : null,
    tradeFlowKrw,
  };
}

/** No closing price exists for a sold-out holding. Value actual local
 * proceeds at opening FX. For a same-day round trip use the acquisition FX
 * weighted by local purchase consideration, independent of fill ordering. */
export function calculateClosedPositionMovementKrw(
  legs: readonly SnapshotTrade[],
  flow: number, openingLocal: number, previousValue: number, openingFx?: number,
): { priceKrw: number; fxKrw: number } | "trade" | "valuation" {
  let localProceeds = 0, localPurchases = 0, krwPurchases = 0;
  for (const leg of legs) {
    const consideration = Number(leg.quantityDelta) * leg.price;
    if (consideration < 0) localProceeds -= consideration;
    else { localPurchases += consideration; krwPurchases += consideration * leg.fxRate; }
  }
  const baseFx = openingFx ?? (localPurchases > 0 ? krwPurchases / localPurchases : null);
  if (baseFx === null || !Number.isFinite(baseFx) || baseFx <= 0 || !localProceeds) return "trade";
  const priceKrw = (localProceeds - localPurchases - openingLocal) * baseFx;
  const fxKrw = legs.reduce((sum, leg) => sum - Number(leg.quantityDelta) * leg.price * (leg.fxRate - baseFx), 0);
  const change = -flow - previousValue;
  return Math.abs(priceKrw + fxKrw - change) <= Math.max(.01, Math.abs(change) * 1e-10)
    ? { priceKrw, fxKrw } : "valuation";
}

export function percentOrNull(
  numerator: number | null,
  denominator: number | null,
) {
  return numerator !== null && denominator !== null && denominator > 0
    ? (numerator / denominator) * 100
    : null;
}

export function diffDays(laterDate: string, earlierDate: string) {
  const later = Date.parse(`${laterDate}T00:00:00Z`);
  const earlier = Date.parse(`${earlierDate}T00:00:00Z`);
  if (!Number.isFinite(later) || !Number.isFinite(earlier)) return 0;
  return Math.round((later - earlier) / 86_400_000);
}

export function sumBy<T>(
  rows: T[],
  selector: (row: T) => number | null | undefined,
) {
  return rows.reduce((sum, row) => sum + (selector(row) ?? 0), 0);
}

/** Financial totals are unknown when any required component is unknown. */
export function sumComplete<T>(rows: readonly T[], selector: (row: T) => number | null) {
  let total = 0;
  for (const row of rows) {
    const value = selector(row);
    if (value === null || !Number.isFinite(value)) return null;
    total += value;
  }
  return Number.isFinite(total) ? total : null;
}

export function toNumber(value: unknown) {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}
