import { currentKstDate } from "./current-kst-date.ts";
import { Decimal, isCurrency, moneyMinor, type Currency } from "./money.ts";

/** amount is already net. Never subtract withholding again or post a cash leg. */
export type NativeIncome = {
  kind: "dividend" | "distribution";
  paidOn: string;
  withholding?: string;
};

function amount(value: unknown, currency: Currency, minimum: number) {
  return typeof value === "string" && /^\d{1,16}(?:\.\d{1,2})?$/.test(value)
    && moneyMinor(value, currency) >= minimum;
}

export function validIncomeEvent(event: {
  type: unknown; at: unknown; currency: unknown; amount: unknown; cashTracking?: unknown; income?: unknown;
}) {
  const data = event.income as Partial<NativeIncome> | null;
  try {
    return event.type === "dividend" && event.cashTracking === "excluded"
      && typeof event.at === "string" && isCurrency(event.currency) && amount(event.amount, event.currency, 1)
      && !!data && typeof data === "object" && !Array.isArray(data)
      && Object.keys(data).every(key => ["kind", "paidOn", "withholding"].includes(key))
      && (data.kind === "dividend" || data.kind === "distribution")
      && typeof data.paidOn === "string" && /^\d{4}-\d{2}-\d{2}$/.test(data.paidOn)
      && data.paidOn >= "1900-01-01" && data.paidOn <= currentKstDate(new Date(event.at))
      && new Date(data.paidOn).toISOString().slice(0, 10) === data.paidOn
      && (data.withholding === undefined || amount(data.withholding, event.currency, 0));
  } catch { return false; }
}

export function incomeMonth(month: string, today: string) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month < "1900-01" || month > today.slice(0, 7)) return null;
  const start = month + "-01";
  const last = new Date(start);
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  const end = last.toISOString().slice(0, 10);
  return { start, end: end > today ? today : end };
}

export type IncomeReceipt = {
  paidOn: string; kind: NativeIncome["kind"] | "legacy"; asset: string | null;
  currency: Currency; amount: string; withholding: string | null;
};

/** One immutable valuation fixing per payment day. No live rate or broker FX inference. */
export function summarizeIncome(receipts: IncomeReceipt[], rates: Map<string, string>) {
  const totals = new Map<Currency, Decimal>();
  const items = receipts.map(row => {
    const known = row.kind !== "legacy";
    const rate = row.currency === "USD" ? rates.get(row.paidOn) : "1";
    if (known) totals.set(row.currency, (totals.get(row.currency) ?? Decimal.from(0)).add(row.amount));
    const netKrw = known && rate && Decimal.from(rate).compare(0) > 0
      ? Decimal.from(row.amount).mul(rate).toExactString() : null;
    return { ...row, netKrw, rate: row.currency === "USD" && netKrw !== null ? rate : null };
  });
  return {
    items,
    totals: Array.from(totals, ([currency, value]) => ({ currency, net: value.toExactString() })),
  };
}

export function closedIncomeKrw(items: ReturnType<typeof summarizeIncome>["items"], closingDate: string | null) {
  if (!closingDate) return null;
  let total = Decimal.from(0);
  for (const row of items) {
    if (row.paidOn > closingDate) continue;
    if (row.netKrw === null) return null;
    total = total.add(row.netKrw);
  }
  return total.toNumber();
}
