import { isCurrency, type Currency } from "./money.ts";
import { SHARE_SCALE } from "./share-quantity.ts";
import { tradePhotoDate, tradePhotoNumber, type TradePhotoCandidate } from "./trade-photo.ts";

export const TRADE_BATCH_LIMIT = 50;
export const TRADE_FILE_LIMIT = 256 * 1024;
export const tradeCsvHeader = "체결일,체결시각,종목코드,매매구분,체결수량,체결단가,통화,원화주문금액,수수료,세금,비용통화";
export const tradeCsvExample = "2026-10-22,23:10:15,VOO,매수,0.01234567,500.25,USD,10000,0,,USD";
export const tradeCsvHeaderEn = "date,time,ticker,side,quantity,price,currency,orderKrw,fee,tax,chargeCurrency";

export type TradeCsvFields = {
  time?: string;
  fee?: string;
  tax?: string;
  chargeCurrency?: Currency | "";
};
export type TradeCsvRow = TradePhotoCandidate & TradeCsvFields & {
  source: "csv";
  csvLine: number;
  ticker?: string;
  name?: string;
};
type Issue = "large" | "empty" | "limit" | "quote" | "columns" | "unknown" | "duplicate" | "header" |
  "date" | "time" | "instrument" | "side" | "status" | "quantity" | "price" | "currency" | "order" | "charges";
export type TradeCsvError = { line: number; issue: Issue; column?: number };

const headers = {
  date: ["체결일", "체결일자", "체결일시", "거래일", "거래일자", "date", "filldate", "tradedate", "executiondate", "datetime"],
  time: ["체결시각", "체결시간", "거래시간", "시간", "time", "filltime", "executiontime", "timekst"],
  ticker: ["종목코드", "티커", "종목번호", "ticker", "symbol", "code"],
  name: ["종목명", "name", "securityname", "instrumentname"],
  label: ["종목", "instrument", "security"],
  side: ["구분", "매매구분", "매수매도", "매수매도구분", "거래구분", "거래유형", "side", "buysell", "type"],
  status: ["체결상태", "주문상태", "상태", "status", "orderstatus"],
  quantity: ["체결수량", "거래수량", "수량", "체결수량(주)", "quantity", "qty", "fillquantity", "filledqty", "shares"],
  price: ["체결가", "체결단가", "체결가격", "단가", "price", "unitprice", "fillprice", "executionprice"],
  currency: ["통화", "통화코드", "단가통화", "체결통화", "currency", "ccy", "pricecurrency"],
  orderKrw: ["원화주문금액", "주문금액(원)", "주문금액(krw)", "orderkrw", "orderamountkrw"],
  fee: ["수수료", "매매수수료", "fee", "commission"],
  tax: ["세금", "거래세", "tax"],
  chargeCurrency: ["비용통화", "수수료세금통화", "chargecurrency", "feecurrency"],
};
type Column = keyof typeof headers;
const columns = new Map<string, Column>();
for (const key of Object.keys(headers) as Column[]) {
  for (const alias of headers[key]) columns.set(alias, key);
}

// One physical line per fill. Reject unterminated/multiline fields instead of
// assigning the following trade to an earlier row. Quoted commas are common.
function cells(line: string, delimiter: string) {
  const result: string[] = [];
  let field = "", quoted = false, closed = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (line[i + 1] === '"') { field += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (c === delimiter) {
      result.push(field.trim());
      field = "";
      closed = false;
    } else if (c === '"' && !field.trim() && !closed) quoted = true;
    else if (c === '"' || (closed && c !== " ")) return null;
    else field += c;
  }
  return quoted ? null : [...result, field.trim()];
}

function amount(raw: string, scale: number) {
  return /^[\d,.]+$/.test(raw) ? tradePhotoNumber(raw, scale) : null;
}
export function tradeCharge(raw: string, currency: Currency) {
  if (/^0+(?:\.0+)?$/.test(raw) && raw.length <= 24) return "0";
  return amount(raw, currency === "USD" ? 2 : 0);
}
export function tradeClock(value: string): string | null {
  // Minute precision must not masquerade as a fill exactly at second zero.
  if (!/^(?:\d{2}:\d{2}:\d{2}|\d{6})$/.test(value)) return null;
  const parsed = /^([01]\d|2[0-3]):?([0-5]\d):?([0-5]\d)$/.exec(value);
  return parsed && [parsed[1], parsed[2], parsed[3]].join(":");
}

function readRow(fields: Partial<Record<Column, string>>, csvLine: number): TradeCsvRow | Issue {
  const stamp = /^(20\d\d(?:[./-]\d{1,2}[./-]\d{1,2}|\d{4}))(?:[T ](\d[\d:]*))?$/.exec(fields.date!);
  const date = stamp && tradePhotoDate(stamp[1].replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3"));
  if (!date) return "date";
  const clock = stamp[2] || fields.time;
  const time = clock ? tradeClock(clock) : "";
  if (time === null || (stamp[2] && fields.time)) return "time";
  const { ticker, name } = fields;
  const label = fields.label || [ticker, name].filter(Boolean).join(" · ");
  if (!label || label.length > 160 || [ticker, name, fields.label].some((v) => v && (/^[=+@-]/.test(v) || /\p{Cc}/u.test(v)))) return "instrument";
  const kind = fields.side!.toLowerCase();
  const side = ["매수", "buy", "b"].includes(kind) ? "buy" : ["매도", "sell", "s"].includes(kind) ? "sell" : null;
  if (!side) return "side";
  if (fields.status !== undefined && !["체결", "체결완료", "완료", "filled", "executed"].includes(fields.status.toLowerCase())) return "status";
  const currency = fields.currency!.toUpperCase();
  if (!isCurrency(currency)) return "currency";
  const quantity = amount(fields.quantity!, SHARE_SCALE);
  if (!quantity) return "quantity";
  const price = amount(fields.price!, 12);
  if (!price) return "price";
  const orderKrw = fields.orderKrw ? amount(fields.orderKrw, 0) : "";
  if (orderKrw === null || (orderKrw && currency !== "USD")) return "order";
  const charges: TradeCsvFields = {};
  if (fields.fee || fields.tax || fields.chargeCurrency) {
    const unit = fields.chargeCurrency?.toUpperCase();
    if (!isCurrency(unit) || (!fields.fee && !fields.tax)) return "charges";
    charges.chargeCurrency = unit;
    for (const key of ["fee", "tax"] as const) {
      const value = fields[key];
      if (!value) continue;
      const normalized = tradeCharge(value, unit);
      if (normalized === null) return "charges";
      charges[key] = normalized;
    }
  }
  return {
    source: "csv", csvLine, ticker, name, label, side, quantity, price, currency, date,
    gross: "", priceSource: "reported", ...(time ? { time } : {}), ...charges,
    ...(orderKrw ? { fractional: true, orderKrw } : {}),
  };
}

/** No partial success. Keep raw text editable in memory until all rows parse.
 * No account/owner identifiers, settlement estimates, or order prices are accepted. */
export function parseTradeCsv(text: string, available = TRADE_BATCH_LIMIT): { rows: TradeCsvRow[]; errors: TradeCsvError[] } {
  const invalid = (issue: Issue, line = 0, column?: number) => ({ rows: [], errors: [{ issue, line, column }] });
  if (text.length > TRADE_FILE_LIMIT || new TextEncoder().encode(text).length > TRADE_FILE_LIMIT) return invalid("large");
  const lines = text.replace(/^\uFEFF/, "").split(/\r\n?|\n/);
  const start = lines.findIndex((line) => line.trim());
  if (start < 0) return invalid("empty");
  const delimiter = lines[start].includes("\t") ? "\t" : lines[start].includes(";") ? ";" : ",";
  const header = cells(lines[start], delimiter);
  if (!header) return invalid("quote", start + 1);
  const keys: Column[] = [];
  for (const [i, name] of header.entries()) {
    const key = columns.get(name.normalize("NFKC").toLowerCase().replace(/[\s_\-/·]/g, ""));
    if (!key) return invalid("unknown", start + 1, i + 1);
    if (keys.includes(key)) return invalid("duplicate", start + 1, i + 1);
    keys.push(key);
  }
  if (!["date", "side", "quantity", "price", "currency"].every((k) => keys.includes(k as Column)) ||
      (keys.includes("label") === (keys.includes("ticker") || keys.includes("name")))) return invalid("header", start + 1);
  const rows: TradeCsvRow[] = [], errors: TradeCsvError[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    if (rows.length + errors.length >= Math.min(available, TRADE_BATCH_LIMIT)) return invalid("limit", i + 1);
    const values = cells(lines[i], delimiter);
    if (!values || values.length !== keys.length) {
      errors.push({ line: i + 1, issue: values ? "columns" : "quote" });
      continue;
    }
    const row = readRow(Object.fromEntries(keys.map((key, j) => [key, values[j]])), i + 1);
    if (typeof row === "string") errors.push({ line: i + 1, issue: row });
    else rows.push(row);
  }
  if (!rows.length && !errors.length) return invalid("empty");
  return { rows: errors.length ? [] : rows, errors };
}

export function csvInstrument(row: TradeCsvRow, assets: readonly { id: string; ticker?: string | null; name: string; currency: string }[]) {
  const same = (a: string | undefined | null, b: string) => a?.trim().toUpperCase() === b.toUpperCase();
  const matches = assets.filter((asset) => asset.currency === row.currency &&
    (row.ticker || row.name
      ? (!row.ticker || same(asset.ticker, row.ticker)) && (!row.name || same(asset.name, row.name))
      : same(asset.ticker, row.label) || same(asset.name, row.label)));
  return matches.length === 1 ? matches[0].id : "";
}
