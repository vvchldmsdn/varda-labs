import { priceInstrumentKey } from "@/lib/market-data/price-instrument-identity";

export const HOME_ALLOCATION_COLORS = ["#F39579", "#868A84", "#DDBE9D", "#AFBEAC", "#718895", "#EE8A72", "#D2C4AF", "#B9C1BE"];
const INSTRUMENT_COLORS = ["#eaa37d", "#d4c092", "#91a7ac", "#b6a8bb", "#a6ba9a", "#d5a398", "#a8bbd0"];

export function instrumentAllocationColor(row: { name: string; ticker?: string | null; market?: string | null; currency?: string | null }) {
  const key = priceInstrumentKey({ ticker: row.ticker, market: row.market, currency: row.currency }) ??
    [row.market, row.currency, row.ticker || row.name].map(field => (field ?? "").normalize("NFC").trim().toUpperCase()).join("\u0000");
  let index = 0;
  for (const character of key) index = (index * 31 + character.codePointAt(0)!) % INSTRUMENT_COLORS.length;
  return INSTRUMENT_COLORS[index];
}
