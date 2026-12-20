import { currentKstDate } from "./current-kst-date.ts";
import { Decimal, isCurrency, moneyMinor, type Currency } from "./money.ts";

/** Dividend amount is already net. Standalone expenses are positive outlays.
 * Neither event posts a cash leg, including on accounts with tracked cash. */
export type NativeIncome = {
  kind: "dividend" | "distribution" | "fee" | "tax";
  paidOn: string;
  withholding?: string;
  gross?: string;
  otherDeduction?: string;
  actualKrw?: string;
  reportedFxRate?: string;
  source?: "manual" | "photo";
  broker?: string;
  reference?: string;
  reinvestmentId?: string;
  replaces?: string;
  void?: true;
  separatePayment?: true;
  separateExpense?: true;
  photoReviewed?: true;
};

const id = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

function amount(value: unknown, currency: Currency, minimum: number) {
  return typeof value === "string" && /^\d{1,16}(?:\.\d{1,2})?$/.test(value)
    && moneyMinor(value, currency) >= minimum;
}

export function validIncomeEvent(event: {
  type: unknown; at: unknown; currency: unknown; amount: unknown; cashTracking?: unknown; income?: unknown;
}) {
  const data = event.income as Partial<NativeIncome> | null;
  try {
    if (!data || typeof data !== "object" || Array.isArray(data) || !isCurrency(event.currency)
        || !amount(event.amount,event.currency,1)) return false;
    const cost = data.kind === "fee" || data.kind === "tax";
    if (cost ? data.separateExpense !== true : data.separateExpense !== undefined) return false;
    if (cost && [data.withholding,data.gross,data.otherDeduction,data.reinvestmentId].some(v=>v!==undefined)) return false;
    if (data.broker !== undefined || data.reference !== undefined) {
      if (typeof data.broker !== "string" || !/^[가-힣A-Za-z0-9._-]{1,32}$/.test(data.broker)
          || typeof data.reference !== "string" || !/^[a-zA-Z0-9._/-]{1,80}$/.test(data.reference)) return false;
    }
    if (data.source !== undefined && !["manual","photo"].includes(data.source)) return false;
    if (data.source === "photo" ? cost || data.photoReviewed !== true : data.photoReviewed !== undefined) return false;
    for (const key of [data.replaces,data.reinvestmentId])
      if (key !== undefined && (typeof key !== "string" || !id.test(key))) return false;
    if (data.void !== undefined && (!data.replaces || data.void !== true)) return false;
    if (data.separatePayment !== undefined && data.separatePayment !== true) return false;
    if (data.actualKrw !== undefined && (event.currency !== "USD" || !amount(data.actualKrw,"KRW",1))) return false;
    if (data.reportedFxRate !== undefined && (event.currency !== "USD" || typeof data.reportedFxRate !== "string"
        || !/^\d{1,8}(\.\d{1,12})?$/.test(data.reportedFxRate) || Decimal.from(data.reportedFxRate).compare(0)<=0)) return false;
    if (data.actualKrw && data.reportedFxRate) {
      const residual = Decimal.from(event.amount as string).mul(data.reportedFxRate).sub(data.actualKrw);
      if (residual.compare(1)>=0 || residual.compare(-1)<=0) return false;
    }
    for (const item of [data.withholding,data.otherDeduction]) if (item !== undefined && !amount(item,event.currency,0)) return false;
    if (data.gross !== undefined) {
      if (!amount(data.gross,event.currency,1)) return false;
      const residual = Decimal.from(data.gross).sub(event.amount as string).sub(data.withholding ?? 0).sub(data.otherDeduction ?? 0);
      if (residual.compare(0)<0 || data.otherDeduction !== undefined && data.withholding !== undefined && residual.compare(0)!==0) return false;
    }
    return event.type === (cost ? "fee" : "dividend") && event.cashTracking === "excluded"
      && typeof event.at === "string"
      && Object.keys(data).every(key => ["kind","paidOn","withholding","gross","otherDeduction","actualKrw","reportedFxRate",
        "source","broker","reference","reinvestmentId","replaces","void","separatePayment","separateExpense","photoReviewed"].includes(key))
      && (cost || data.kind === "dividend" || data.kind === "distribution")
      && typeof data.paidOn === "string" && /^\d{4}-\d{2}-\d{2}$/.test(data.paidOn)
      && data.paidOn >= "1900-01-01" && data.paidOn <= currentKstDate(new Date(event.at))
      && new Date(data.paidOn).toISOString().slice(0, 10) === data.paidOn;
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
  actualKrw?: string; reportedFxRate?: string;
};

/** Positive amount; callers apply the fee sign only in cost-inclusive returns. */
export function incomeKrw(event: {currency: Currency; amount: string; income?: NativeIncome}, fixing?: string): string|null {
  if (!event.income || event.income.void) return null;
  if (event.currency === "KRW") return Decimal.from(event.amount).toExactString();
  if (event.income.actualKrw) return Decimal.from(event.income.actualKrw).toExactString();
  const rate = event.income.reportedFxRate ?? fixing;
  return rate && Decimal.from(rate).compare(0)>0 ? Decimal.from(event.amount).mul(rate).toExactString() : null;
}

/** One immutable valuation fixing per payment day. No live rate or broker FX inference. */
export function summarizeIncome(receipts: IncomeReceipt[], rates: Map<string, string>) {
  const totals = new Map<Currency, Decimal>();
  const items = receipts.map(row => {
    const {kind} = row;
    const known = kind === "dividend" || kind === "distribution";
    const rate = row.currency === "USD" && !row.actualKrw ? row.reportedFxRate ?? rates.get(row.paidOn) : undefined;
    if (known) totals.set(row.currency, (totals.get(row.currency) ?? Decimal.from(0)).add(row.amount));
    const netKrw = known
      ? incomeKrw({currency:row.currency, amount:row.amount, income:{kind,paidOn:row.paidOn,
          actualKrw:row.actualKrw,reportedFxRate:row.reportedFxRate}}, rate) : null;
    return { ...row, netKrw, rate: netKrw === null ? null : rate ?? null };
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
