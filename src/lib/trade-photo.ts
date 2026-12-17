import { SHARE_SCALE } from "./share-quantity.ts";
import { Decimal } from "./money.ts";
import type { BalanceTextLine } from "./balance-photo";
import type { NativeTradeEvidence } from "./native-portfolio-ledger";

export type TradePhotoCandidate = NativeTradeEvidence & {
  label: string; side: "buy" | "sell"; date: string; quantity: string;
  price: string; currency: "USD" | "KRW" | ""; gross: string;
  fractional?: boolean; orderKrw?: string;
  priceSource: "reported" | "derived" | "missing";
};
const compact = (text: string) => text.replace(/\s/g, "");
export const photoEvidenceKeys = ["executionGrossKrw", "reportedFxRate", "netSettlementKrw"] as const;
export function reviewedPhotoEvidence(input: NativeTradeEvidence): NativeTradeEvidence {
  const evidence: NativeTradeEvidence = {};
  for (const key of photoEvidenceKeys) {
    const raw = input[key];
    if (raw === undefined || raw === "") continue;
    const value = typeof raw === "string" && /^[\d,.]+$/.test(raw) && tradePhotoNumber(raw, key === "netSettlementKrw" ? 0 : 12);
    if (!value) throw new Error("invalid_execution_evidence");
    evidence[key] = value;
  }
  return evidence;
}
export function tradePhotoNumber(value: string, scale = 12): string | null {
  const text = value.trim().replace(/(?:USD|KRW|달러|원|주)$/i, "").trim();
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(text) || (text.split(".")[1]?.length ?? 0) > scale || text.length > 30) return null;
  try { const number = Decimal.from(text.replaceAll(",", "")); return number.compare(0) > 0 && number.compare("1000000000000") <= 0 ? number.toExactString() : null; } catch { return null; }
}
type PhotoAmounts = { quantity: string; price?: string; executionTotal?: string; gross?: string };
/** Compare alternative presentations only after identity, time and quantity
 * match. A displayed unit price can differ even when the broker gross agrees. */
export function photoAmountsOverlap(a: PhotoAmounts, b: PhotoAmounts): boolean {
  const priceA = a.price && tradePhotoNumber(a.price);
  const priceB = b.price && tradePhotoNumber(b.price);
  if (priceA && priceA === priceB) return true;
  const amount = (row: PhotoAmounts, price: string | undefined | null) => {
    const raw = row.executionTotal || row.gross;
    const total = raw && tradePhotoNumber(raw);
    if (total) return Decimal.from(total);
    const quantity = tradePhotoNumber(row.quantity, SHARE_SCALE);
    return price && quantity ? Decimal.from(quantity).mul(price) : null;
  };
  const left = amount(a, priceA), right = amount(b, priceB);
  return !!left && !!right && left.compare(right) === 0;
}
export function tradePhotoDate(text: string): string {
  const match = /\b(20\d{2})[.\-/](\d{1,2})[.\-/](\d{1,2})(?!\d)/.exec(text);
  if (!match) return "";
  const date = `${match[1]}-${match[2].padStart(2, "0")}-${match[3].padStart(2, "0")}`;
  return Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date ? date : "";
}
const center = (line: BalanceTextLine) => (line.bbox.y0 + line.bbox.y1) / 2;
const startsValue = (text: string) => /^(?:\d|(?:US\$|USD|KRW|\$|₩)\s*\d)/i.test(text.normalize("NFKC").trim());

/** A bare dollar sign identifies an amount but not the specific dollar currency. */
function fillMoney(text: string): { amount: string; currency: TradePhotoCandidate["currency"] | "dollar" } {
  const value = /^(US\$|USD|KRW|\$|₩)?\s*([\d,.]+)\s*(USD|KRW|달러|원|\$|₩)?$/i.exec(text.normalize("NFKC").trim());
  const amount = value && tradePhotoNumber(value[2]);
  if (!value || !amount) return { amount: "", currency: "" };
  const markers = [value[1], value[3]].filter(Boolean).join(" ");
  const won = /KRW|원|₩/i.test(markers);
  if (won && /USD|달러|\$/i.test(markers)) return { amount: "", currency: "" };
  if (won) return { amount, currency: "KRW" };
  if (/USD|US\$|달러/i.test(markers)) return { amount, currency: "USD" };
  return { amount, currency: markers.includes("$") ? "dollar" : "" };
}

function quantityLabel(lines: BalanceTextLine[]) {
  // The Korean model can read the first glyph in 체결수량 as 세. Accept this
  // isolated label only alongside a separately recognized execution-money field.
  const hasFillAmount = lines.some(line => /^체결(?:가격|단가|금액)/.test(compact(line.text)));
  return hasFillAmount ? /^(?:체결수량|세결수량$)/ : /^체결수량/;
}

/** Only the explicitly labeled fill-quantity cells get a numeric OCR pass. */
export function tradeQuantityRegions(lines: BalanceTextLine[], width: number, height: number) {
  const detail = lines.some(line => /체결가격|체결단가|평균체결단가|평균체결가|주문일시/.test(compact(line.text)));
  const pattern = quantityLabel(lines);
  return lines.filter(line => compact(line.text).length === 4 && pattern.test(compact(line.text))).slice(0, 50).map(label => {
    const h = label.bbox.y1 - label.bbox.y0;
    const left = Math.floor(detail ? width * .55 : Math.max(0, label.bbox.x0 - width * .025));
    const top = Math.floor(detail ? Math.max(0, label.bbox.y0 - h * .3) : label.bbox.y1 + 2);
    const right = Math.ceil(detail ? width * .96 : Math.min(width, label.bbox.x0 + width * .22));
    const bottom = Math.ceil(Math.min(height, detail ? label.bbox.y1 + h * .4 : top + h * 2.5));
    return { left, top, width: right - left, height: bottom - top };
  }).filter(rect => rect.width > 0 && rect.height > 0);
}

/** Layout evidence only. Order amounts/prices/quantities and settlement cash are never fills.
 * Dates require explicit execution evidence. Order and settlement times are unrelated. */
export function parseTradePhoto(lines: BalanceTextLine[], width: number, height: number) {
  const rows: TradePhotoCandidate[] = []; let excluded = 0;
  if (width <= 0 || height <= 0 || lines.length > 4000) return { rows, excluded };
  const sorted = lines.filter(line => line.text.trim()).toSorted((a, b) => center(a) - center(b) || a.bbox.x0 - b.bbox.x0);
  const markers = sorted.filter(line => /^(매수|매도)(?:$|(?=접수|처리|완료|체결|가능|취소|미체결|소수점|정정|일부|부분|자동|예약|대기|일반))/.test(compact(line.text)));
  if (markers.length === 1 && sorted[0] !== markers[0]) {
    // A single detail sheet can place the security name above the side.
    const marker = markers[0];
    markers[0] = { ...marker, bbox: { ...marker.bbox, y0: sorted[0].bbox.y0 } };
  }
  // The receipt -> processing -> completed strip describes ONE order. Keep its
  // same-row markers together; pending cards still bound the preceding card.
  const groups: BalanceTextLine[][] = [];
  for (const marker of markers) {
    const prior = groups.at(-1);
    if (prior && Math.abs(center(marker) - center(prior[0])) <= Math.max(12, (prior[0].bbox.y1 - prior[0].bbox.y0) * .65)) prior.push(marker);
    else groups.push([marker]);
  }
  for (let index = 0; index < groups.length; index++) {
    const group = groups[index];
    if (new Set(group.map(line => compact(line.text).slice(0, 2))).size !== 1) continue;
    const candidates = group.filter(line => !/접수|처리|가능|예약|대기/.test(compact(line.text)));
    const start = candidates.find(line => /완료|체결/.test(line.text)) ?? candidates[0];
    if (!start) { excluded++; continue; }
    const top = Math.min(...group.map(line => line.bbox.y0)), end = groups[index + 1]?.[0].bbox.y0 ?? height;
    const block = sorted.filter(line => center(line) >= top && center(line) < end);
    const cancelled = block.some(line => /취소/.test(compact(line.text).replace(/취소(?:수량|금액)/g,"")));
    const partialCancellation = cancelled && block.some(line => /부분체결|일부체결/.test(compact(line.text)));
    const unfilled = block.some(line => /미체결/.test(compact(line.text).replace(/미체결(?:수량|금액|잔량)/g, "")));
    const pending = block.some(line=>/^(?:주문)?(?:접수|예약|대기|처리중)$/.test(compact(line.text))) &&
      !block.some(line=>/완료|부분체결|일부체결/.test(compact(line.text)));
    if (pending || unfilled || (cancelled && !partialCancellation)) { excluded++; continue; }
    const quantityPattern = quantityLabel(block);
    const quantityHeader = block.find(line => quantityPattern.test(compact(line.text)));
    if (!quantityHeader) continue;
    const detail = block.some(line => /체결가격|체결단가|평균체결단가|평균체결가|주문일시/.test(compact(line.text)));
    function field(pattern: RegExp) {
      const labels = block.filter(line => compact(line.text).match(pattern)?.index === 0);
      if (labels.length !== 1) return "";
      const label=labels[0];
      const inline = compact(label.text).replace(pattern, "").replace(/^[:：]/, "");
      if (startsValue(inline)) return inline;
      const candidates = block.filter(line => line !== label && startsValue(line.text));
      const near = detail ? candidates.filter(line => line.bbox.x0 > label.bbox.x1 && Math.abs(center(line) - center(label)) <= Math.max(24, label.bbox.y1 - label.bbox.y0))
        : candidates.filter(line => line.bbox.y0 >= label.bbox.y1 && line.bbox.y0 - label.bbox.y1 < height * .055 && Math.abs(line.bbox.x0 - label.bbox.x0) < width * .09);
      return near.toSorted((a, b) => Math.abs(center(a) - center(label)) - Math.abs(center(b) - center(label)))[0]?.text ?? "";
    }
    const rawQuantity = field(quantityPattern);
    if (/^0(?:\.0+)?(?:주)?$/.test(compact(rawQuantity))) { excluded++; continue; }
    const quantity = /^[\d,.]+\s*주?$/.test(rawQuantity.trim()) ? tradePhotoNumber(rawQuantity, SHARE_SCALE) ?? "" : "";
    const rawPrice = detail ? field(/체결가격|체결단가|평균체결단가|평균체결가/) : "";
    const unit = fillMoney(rawPrice), total = fillMoney(field(/체결금액/));
    // A total in another currency cannot be used as the execution price's total.
    const mixedCurrency = unit.currency && total.currency && unit.currency !== total.currency &&
      (unit.currency === "KRW" || total.currency === "KRW");
    const gross = mixedCurrency ? "" : total.amount;
    const currency = [unit.currency, mixedCurrency ? "" : total.currency].find(c => c === "USD" || c === "KRW") ?? "";
    // Only fields explicitly labelled as gross fills, actual FX or net cash.
    // Generic payment or order amounts cannot establish any of these.
    const krw = fillMoney(field(/^(?:원화체결금액|원화체결대금|원화매매대금)/));
    const executionGrossKrw = (krw.currency === "KRW" || !krw.currency ? krw.amount : "") ||
      (unit.currency === "USD" && total.currency === "KRW" ? total.amount : "");
    const reportedFxRate = currency === "USD" ? tradePhotoNumber(field(/^(?:실제)?적용환율/)) : null;
    const net = fillMoney(field(compact(start.text).startsWith("매수") ? /^순출금액/ : /^순입금액/));
    let price = unit.amount;
    let priceSource: TradePhotoCandidate["priceSource"] = price ? "reported" : "missing";
    // A completed status (including a progress strip) is not itself evidence of
    // a fill. Partial cancellation needs an explicit positive executed portion.
    if ((group.length > 1 || /완료|체결/.test(start.text) || partialCancellation) && (!quantity || (!price && !gross))) {
      if (partialCancellation) excluded++;
      continue;
    }
    // A list's left column is the LIMIT ORDER price. Derive only from the actual fill columns.
    if (!detail && quantity && gross) {
      try { price = tradePhotoNumber(Decimal.from(gross).div(quantity).toExactString()) ?? ""; if (price) priceSource = "derived"; } catch { /* Recurring averages need an explicit price; never round it. */ }
    }
    const executionDateLabel = /^(?:체결일(?:시|자)?|거래일자?|매매일)/;
    const dateLabels = block.filter(line => executionDateLabel.test(compact(line.text)));
    const date = dateLabels.length === 1 ? tradePhotoDate(dateLabels[0].text) || tradePhotoDate(field(executionDateLabel)) : "";
    const fractional = block.some(line => /소수점/.test(compact(line.text)));
    const krwOrder = block.some(line => /^원화주문금액/.test(compact(line.text)));
    const order = fillMoney(field(krwOrder ? /^원화주문금액/ : /^주문금액/));
    const orderKrw = order.currency === "KRW" || (!order.currency && krwOrder) ? order.amount : "";
    const firstField = block.find(line => /주문일시|주문금액|체결가격|체결단가|평균체결단가|평균체결가/.test(compact(line.text)))?.bbox.y0 ?? quantityHeader.bbox.y0;
    const labels = block.filter(line => !group.includes(line) && !/^(매수|매도)/.test(compact(line.text)) && line.bbox.y0 < firstField && line.bbox.x0 < width * .7 &&
      /[가-힣A-Za-z]/.test(line.text) && !/^(접수|처리|대기|가능)$/.test(compact(line.text)) && !/예약|주문|체결|결제|소수점|완료|정정|취소|USD|KRW|계좌|확인|국내|해외|일반/.test(compact(line.text)) && !tradePhotoDate(line.text));
    const nameLines = detail && labels.length ? labels.filter(line => line.bbox.y0 <= labels[0].bbox.y1) : labels;
    const label = nameLines.map(line => line.text.trim().replace(/^(?:종\s*목\s*명|상\s*품\s*명)\s*[:：]?\s*/, "")).filter(Boolean).join(" · ").slice(0, 120);
    // No usable fill evidence: don't fabricate a blank transaction from a clipped card.
    if (!quantity && !gross && !price) continue;
    rows.push({ label: label || "종목 확인 필요", ...(fractional ? {fractional, orderKrw} : {}), side: compact(start.text).startsWith("매수") ? "buy" : "sell", date, quantity, price, currency, gross, priceSource,
      ...(executionGrossKrw ? { executionGrossKrw } : {}), ...(reportedFxRate ? { reportedFxRate } : {}),
      ...(net.currency === "KRW" ? { netSettlementKrw: net.amount } : {}) });
  }
  return { rows, excluded };
}
