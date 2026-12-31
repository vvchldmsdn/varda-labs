import { Decimal } from "@/lib/money";
import { nativeRecordNumber, type NativeLedgerRecord } from "@/lib/native-ledger-records";
import styles from "./journal.module.css";

// Only executions count. The order budget and the account cash movement are
// different amounts, even for a fractional purchase paid for in won.
export function JournalTotals({ rows, locale, limited }: {
  rows: NativeLedgerRecord[]; locale: "ko" | "en"; limited: boolean;
}) {
  const t = (ko: string, en: string) => locale === "ko" ? ko : en;
  const trades = rows.filter(row => row.type === "buy" || row.type === "sell");
  const executions = trades.map(row => row.amounts.find(amount => amount.kind === "execution"));
  const usd = trades.some(row => row.grossKrw == null) && executions.every(amount => amount?.currency === "USD");
  const totals = { buy: Decimal.from(0), sell: Decimal.from(0) };
  const counts = { buy: 0, sell: 0 };
  const missing = { buy: 0, sell: 0 };
  const estimated = { buy: false, sell: false };
  trades.forEach((row, index) => {
    const side = row.type;
    if (side !== "buy" && side !== "sell") return;
    counts[side]++;
    const execution = executions[index];
    const amount = usd || (row.grossKrw === undefined && execution?.currency === "KRW")
      ? execution?.amount : row.grossKrw;
    if (amount == null) missing[side]++;
    else {
      totals[side] = totals[side].add(amount);
      if (!usd && row.executionSource === "daily_reference") estimated[side] = true;
    }
  });
  const net = totals.buy.sub(totals.sell);
  const direction = net.compare(0);
  const incomplete = missing.buy + missing.sell > 0;
  const formatter = new Intl.NumberFormat(locale, { minimumFractionDigits: usd ? 2 : 0, maximumFractionDigits: usd ? 2 : 0 });
  const format = (value: Decimal) => {
    const exact = value.toExactString();
    const rounded = formatter.format(exact as `${number}`);
    const amount = !/[1-9]/.test(rounded) && value.compare(0) !== 0 ? nativeRecordNumber(exact) : rounded;
    return amount + (usd ? " USD" : t("원", " KRW"));
  };
  const unknown = t("미확인", "Unknown");
  const sideTitle = (side: "buy" | "sell") => {
    const partial = missing[side] > 0 && missing[side] < counts[side];
    if (side === "buy") return partial ? t("매수 소계", "Purchase subtotal") : t("매수 합계", "Purchases");
    return partial ? t("매도 소계", "Sale subtotal") : t("매도 합계", "Sales");
  };
  return <>
    {limited && <small className={styles.scopeNote}>{t("현재 페이지 기준", "This page only")}</small>}
    <dl className={styles.totals} aria-label={t("기간별 거래금액", "Execution amounts for this period")} aria-live="polite" aria-atomic="true">
      {(["buy", "sell"] as const).map(side => <div key={side} data-kind={side}>
        <dt>{sideTitle(side)}</dt>
        <dd>{missing[side] && missing[side] === counts[side] ? unknown : format(totals[side])}</dd>
        <dd>{counts[side]}{t("건", " trades")}
          {missing[side] > 0 && t(` · ${missing[side]}건 제외`, ` · ${missing[side]} excluded`)}
          {estimated[side] && t(" · 추정", " · Est.")}</dd>
      </div>)}
      <div data-kind={incomplete || !direction ? undefined : direction > 0 ? "buy" : "sell"}>
        <dt>{t("순투입 · 수수료 제외", "Net buys before fees")}</dt>
        <dd>{incomplete ? unknown : format(net)}</dd>
        <dd>{incomplete ? t("원화 체결대금 부족", "Missing KRW amounts")
          : direction > 0 ? t("매수 우세", "Net buying") : direction < 0 ? t("매도 우세", "Net selling") : t("동일", "Even")}
          {!incomplete && (estimated.buy || estimated.sell) && t(" · 추정", " · Est.")}</dd>
      </div>
    </dl>
  </>;
}
