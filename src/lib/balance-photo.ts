import { SHARE_QUANTITY } from "./share-quantity.ts";
import { photoInstrumentHint } from "./photo-instruments.ts";

/** Untrusted OCR is a draft, never an instrument identity or a ledger event. */
export type BalanceTextLine = { text: string; confidence: number; bbox: { x0: number; y0: number; x1: number; y1: number } };
export type BalancePhotoRow = { label: string; quantity: string; confidence: number; averageCost?: string; costCurrency?: 'USD' | 'KRW' };
export type BalancePhotoResult = { state: "review" | "not_balance" | "layout_unknown"; rows: BalancePhotoRow[] };
const compact = (text: string) => text.replace(/\s/g, "");
export function balanceQuantity(value: string): string | null {
  const text = value.trim().replace(/주$/, "");
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(text)) return null;
  const normalized = text.replace(/,/g, "");
  return SHARE_QUANTITY.test(normalized) && Number(normalized) > 0 && Number.isFinite(Number(normalized)) && Number(normalized) <= 1e12 ? normalized : null;
}

/** Card-style balance lists show market value beside the name and quantity
 * underneath it. Require a share unit (or an explicit quantity label), never
 * discard a malformed share suffix and never take a value from another card. */
function balanceCards(lines: BalanceTextLine[]): BalancePhotoRow[] {
  const cards: { heading: BalanceTextLine; body: string[] }[] = [];
  for (const line of lines.toSorted((a,b) => a.bbox.y0-b.bbox.y0 || a.bbox.x0-b.bbox.x0)) {
    const text = line.text.normalize("NFKC").trim();
    if (/최근조회|최근본종목|관심종목|추천종목|인기종목/.test(compact(text))) break;
    const name = text.replace(/^(?:종\s*목\s*명|상\s*품\s*명)\s*[:：]?\s*/, "")
      .replace(/\s+(?:(?:USD|KRW|US\$|₩|\$)\s*[\d,.]+|[\d,.]+\s*(?:달\s*러|USD|원|KRW|₩|\$))(?:\s.*)?$/i, "").trim();
    const title = name && (/^[A-Za-z가-힣]/.test(name) || /^\d{6}$/.test(name)) &&
      !/^(?:보유|내주식|내투자|매도|잔고|평가|수익|손익|합계|총자산|매입|평균|기준일|조회일|해외주식|국내주식|투자금|USD|KRW|달러)/i.test(compact(name)) &&
      !/[%:+₩$]/.test(name) && (name !== text || !!photoInstrumentHint(name).ticker || /^[A-Z]{2,6}$/.test(name) || /^\d{6}$/.test(name) || line.bbox.x0 < 200);
    if (title) cards.push({ heading: { ...line, text: name }, body: [] });
    else cards.at(-1)?.body.push(compact(text));
  }
  return cards.flatMap(({heading,body}) => {
    const quantities = body.filter(value => /^(?:보유수량|잔고수량)[:：]?[\d,.]+주?$|^[\d,.]+주(?:[+-].*|$)/.test(value));
    const price = body.map(value => /^(?:평균매입단가|매입평균가|평균매입가)[:：]?([\d,.]+)(원|KRW|달러|USD)$/i.exec(value)).filter(v => v !== null);
    const averageCost = price.length === 1 ? balanceQuantity(price[0][1]) : null;
    if (!quantities.length && !body.some(value => /^(?:보유수량|잔고수량|[\d,.]+[가-힣])/.test(value) && !/원|달러/.test(value))) return [];
    return [{label: heading.text, confidence: heading.confidence,
      quantity: quantities.length === 1 ? balanceQuantity(quantities[0].replace(/^(?:보유수량|잔고수량)[:：]?/, "").replace(/주.*$/, "")) ?? "" : "",
      ...(averageCost && (averageCost.split(".")[1]?.length ?? 0) <= 4 ? {averageCost, costCurrency: /원|KRW/i.test(price[0][2]) ? "KRW" as const : "USD" as const} : {})}];
  });
}

export function parseBalancePhoto(lines: readonly BalanceTextLine[], width: number, height: number): BalancePhotoResult {
  const safe = lines.filter(line => line.text.length < 160 && Object.values(line.bbox).every(Number.isFinite));
  const text = compact(safe.map(line => line.text).join(" "));
  // A trade quantity cannot establish a current position.
  if (/주문내역|주문일시|체결수량|체결금액/.test(text)) return { state: "not_balance", rows: [] };
  const header = safe.find(line => /보유수량|잔고수량/.test(compact(line.text)));
  if (!(width > 0 && height > 0) || lines.length > 4000) return { state: "layout_unknown", rows: [] };
  if (!header || /\d/.test(header.text)) {
    const rows = balanceCards(safe);
    return {state: rows.length ? "review" : "layout_unknown", rows};
  }
  const center = (header.bbox.x0 + header.bbox.x1) / 2;
  // Locate only the explicitly labelled holdings column, never price/cost columns.
  const tolerance = Math.max(header.bbox.x1 - header.bbox.x0, width * .13) * .72;
  // Recommendations / recently viewed rows below a balance table are not holdings.
  const sectionEnd = Math.min(height, ...safe.filter(line => line.bbox.y0 > header.bbox.y1 && /최근조회|최근본종목|관심종목|추천종목|인기종목/.test(compact(line.text))).map(line => line.bbox.y0));
  // Keep unreadable cells in the layout. Discarding them here would promote
  // the saleable balance above them to a confirmed holding.
  const numbers = safe.filter(line => line.bbox.y0 < sectionEnd && line.bbox.y0 > header.bbox.y1
    && Math.abs((line.bbox.x0 + line.bbox.x1) / 2 - center) < tolerance);
  const lastQuantityY = Math.max(header.bbox.y1, ...numbers.map(line => line.bbox.y1));
  const names = safe.filter(line => line.bbox.y0 > header.bbox.y1 && line.bbox.y0 < Math.min(lastQuantityY, sectionEnd) && line.bbox.x1 < center - tolerance
    && line.bbox.x0 < width * .3 && /[가-힣A-Za-z]/.test(line.text)
    && !/수수료|평가금액|포함|매도가능|보유종목|기본예탁금/.test(compact(line.text)))
    .sort((a, b) => a.bbox.y0 - b.bbox.y0);
  const groups: BalanceTextLine[] = [];
  for (const line of names) {
    const previous = groups.at(-1);
    if (previous && line.bbox.y0 - previous.bbox.y1 < height * .018) {
      previous.text += " " + line.text; previous.bbox.y1 = line.bbox.y1;
      previous.confidence = Math.min(previous.confidence, line.confidence);
    } else groups.push({ ...line, bbox: { ...line.bbox } });
  }
  const rows = groups.map((line, index) => {
    const next = groups[index + 1];
    const candidates = numbers.filter(number => number.bbox.y0 >= line.bbox.y0 - height * .035
      && number.bbox.y1 < Math.min(next ? next.bbox.y0 - height * .035 : Infinity, line.bbox.y1 + height * .035));
    // Brokers often stack saleable quantity over holdings. The lower cell is the holdings cell.
    const chosen = candidates.sort((a, b) => a.bbox.y0 - b.bbox.y0).at(-1);
    const quantity = chosen && balanceQuantity(compact(chosen.text));
    return { label: line.text.trim(), quantity: quantity ?? "", confidence: chosen && quantity ? Math.min(line.confidence, chosen.confidence) : 0 };
  });
  if (!rows.length) rows.push(...balanceCards(safe));
  return { state: rows.length ? "review" : "layout_unknown", rows };
}
