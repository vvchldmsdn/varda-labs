
import type { investmentDay } from "@/lib/cairn-v2/investment-day";
import type { BetaMovementRow, BetaView } from "@/lib/cairn-v2/read-contract";
import { instrumentLabel } from "../../../lib/instrument-display.ts";

type Domain = NonNullable<BetaView["domain"]>;
type Day = ReturnType<typeof investmentDay>;
type DayInput = Pick<Day, "market" | "scope" | "changeKrw">;
export function dailyHeading({scope, market}: Pick<Day, "scope" | "market">, t: (ko: string, en: string) => string = ko => ko) {
  const title = market?.basis === "current_quantity_price_fx"
    ? t("현재 수량 기준 변동", "Fixed-quantity change") : t("오늘 투자손익", "Today's investment P&L");
  return title + (scope === "partial" ? t(" 소계", " subtotal") : "")
    + (scope === "estimated" || market?.estimatedFx ? t(" · 추정", " · estimated") : "");
}
const finite = (n: number | null | undefined) => typeof n === "number" && Number.isFinite(n) ? n : null;

function readRow(row: BetaMovementRow) {
  const matched = row.identityStatus === "matched";
  const name = matched ? row.name?.trim() : null;
  const ticker = matched ? row.ticker?.trim() : null;
  return {
    key: row.key,
    matched,
    name: ticker || name ? instrumentLabel(row) : "종목 확인 전",
    fullName: name || null,
    account: matched ? row.accountLabel || row.account || "계좌 확인 전" : "연결 확인 전",
    priceChangeKrw: finite(row.priceChangeKrw),
    fxChangeKrw: finite(row.fxChangeKrw),
    changeKrw: finite(row.changeKrw),
    tradeFlowKrw: finite(row.tradeFlowKrw),
    previousValueKrw: finite(row.previousValueKrw),
    currentValueKrw: finite(row.currentValueKrw),
    returnPct: finite(row.returnPct),
  };
}

/** Consume the already-scoped investmentDay result. Never aggregate by ticker
 * or derive missing attribution by subtraction. This is a KRW-only read model. */
export function dailyRead(domain: Pick<Domain, "state" | "snapshotDate"> | undefined, day: DayInput | null) {
  // A fully sold position can have an execution-adjusted change even if nothing is held.
  if (!domain || !day || !(domain.state === "ready" || domain.state === "partial" ||
    (domain.state === "empty" && day.market?.basis === "execution_adjusted_price_fx" && day.market.includedCount > 0))) return null;
  const { market, scope } = day;
  if (!market) return null;
  const rows = market.rows.map(readRow);
  const changeKrw = scope === "unavailable" ? null : finite(day.changeKrw);
  // Reconciled manual marks are carried at their confirmed price. They remain
  // outside the quote comparison but inside the estimated portfolio return.
  const partial = scope === "partial";
  const verified = market.basis === "execution_adjusted_price_fx";
  const estimated = scope === "estimated" || !!market.estimatedFx;
  const largest = largestMovement(rows);
  return {
    title: dailyHeading(day),
    snapshotDate: domain.snapshotDate,
    verified, estimated, partial,
    estimatedFx: !!market.estimatedFx,
    includedCount: market.includedCount,
    excludedCount: market.excludedCount,
    exclusions: scope === "estimated" ? [] : (market.exclusions ?? []).filter(x => x.subject !== "aggregate")
      .map(x => ({ asset: x.assetName || x.ticker || "종목 확인 전", reason: x.reason })),
    changeKrw,
    priceChangeKrw: changeKrw == null ? null : finite(market.priceChangeKrw),
    fxChangeKrw: changeKrw == null ? null : finite(market.fxChangeKrw),
    quantityChangeKrw: verified ? finite(market.quantityChangeKrw) : null,
    largest, rows,
  };
}

export type DailyRow = ReturnType<typeof readRow>;
export type DailySort = "impact" | "price" | "fx" | "rising" | "falling" | "value" | "rate" | "name";

export function largestMovement(rows: DailyRow[]) {
  return rows.reduce<DailyRow | null>((prev, row) =>
    row.changeKrw != null && Math.abs(row.changeKrw) > Math.abs(prev?.changeKrw ?? 0) ? row : prev, null);
}

export function sortMovements(rows: DailyRow[], sort: DailySort, locale: string) {
  const absolute = (n: number | null) => n == null ? null : Math.abs(n);
  const score = (row: DailyRow) => {
    switch (sort) {
      case "price": return absolute(row.priceChangeKrw);
      case "fx": return absolute(row.fxChangeKrw);
      case "rising": return row.changeKrw;
      case "falling": return row.changeKrw == null ? null : -row.changeKrw;
      case "value": return row.currentValueKrw;
      case "rate": return row.returnPct;
      default: return absolute(row.changeKrw);
    }
  };
  return [...rows].sort((a, b) => {
    if (sort === "name") return a.name.localeCompare(b.name, locale);
    const first = score(a), second = score(b);
    return first == null || second == null ? Number(first == null) - Number(second == null) : second - first;
  });
}

export function contributionPct(change: number | null, total: number | null) {
  if (change == null || !total) return null;
  return finite(change / total * 100);
}

const numeric = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 0, signDisplay: "exceptZero" });
export function dailyWon(n: number | null) {
  return n == null || !Number.isFinite(n) ? "미확인" : numeric.format(n) + "원";
}
