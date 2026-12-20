import { validIncomeEvent } from "./native-income.ts";

// Only one payment per image. No inferred currency, instrument, tax or FX.
export function incomePhotoCandidate(raw: string, today: string) {
  if (!raw || raw.length > 25000) return null;
  const text = raw.normalize("NFKC").replace(/[ \t]/g, "").replace(/\r/g, "").toUpperCase();
  if (!/배당|분배금/.test(text) || /예상|예정|취소|주당|공시|배당락|미지급|미입금|체결|매수|매도|잔고|주식배당|자본환급|분할|기준일/.test(text)) return null;
  const days = [...text.matchAll(/(?:입금일|지급일)(?:자|시)?[:：]?\n?(\d{4})[./-](\d{2})[./-](\d{2})(?!\d)/g)];
  if (days.length !== 1) return null;
  const paidOn = days[0].slice(1).join("-");
  const rows = [...text.matchAll(/(?:^|\n)(실수령액|실수령금액|세후수령액|실입금액|입금금액|세후배당금|세전배당금|세전금액|원천징수세액|원천징수)[:：]?\n?([₩$]|USD|KRW)?(\d{1,3}(?:,\d{3})+|\d+)(\.\d{1,2})?(원|달러|USD|KRW)?(?=\n|$)/g)];
  const values: Record<string,string> = {};
  let currency = "";
  for (const [,label,prefix,integer,fraction,suffix] of rows) {
    const key = label.startsWith("원천") ? "withholding" : label.startsWith("세전") ? "gross" : "amount";
    if (values[key] !== undefined || (!prefix && !suffix)) return null;
    for (const unit of [prefix,suffix]) {
      if (!unit) continue;
      const current = /원|KRW|₩/.test(unit) ? "KRW" : "USD";
      if (currency && current !== currency) return null;
      currency = current;
    }
    // A dropped decimal point can turn USD 8.50 into 850. Keep the
    // original visible for manual entry instead of guessing the cents.
    if (currency === "USD" && fraction?.length !== 3) return null;
    values[key] = integer.replaceAll(",", "") + (fraction ?? "");
  }
  const kind = text.includes("분배금") ? "distribution" : "dividend";
  const { amount, gross, withholding } = values;
  if (!validIncomeEvent({type:"dividend",at:today+"T00:00:00Z",amount,currency,cashTracking:"excluded",
    income:{kind,paidOn,gross,withholding}})) return null;
  return { incomeKind:kind, paidOn, currency, incomeSource:"photo", ...values };
}
