import { isRiskDate, shiftRiskDate } from "./portfolio-risk-calendar.ts";
import { closeCalendarReferenceDateForAsset } from "./snapshots/market-calendar.ts";

/** Older Korean calendars are partial. Unknown years must not imply an open session. */
export const SIMULATION_MARKET_CALENDAR = Object.freeze({
  version: "kr_us_exchange_sessions_2015_2027_v3",
  sourceDateFrom: "2015-01-01",
  sourceDateTo: "2027-12-31",
} as const);
// Weekday closures from XKRX/XNYS (exchange_calendars 4.13.4), with
// Korea's 2027 Constitution Day substitute (KASA 2027 calendar). Keep
// the existing service calendar for its audited 2024–26 interval.
const researchClosures: Record<string, string> = {
  "korea-2015": "0101 0218 0219 0220 0501 0505 0525 0814 0928 0929 1009 1225 1231",
  "korea-2016": "0101 0208 0209 0210 0301 0413 0505 0506 0606 0815 0914 0915 0916 1003 1230",
  "korea-2017": "0127 0130 0301 0501 0503 0505 0509 0606 0815 1002 1003 1004 1005 1006 1009 1225 1229",
  "korea-2018": "0101 0215 0216 0301 0501 0507 0522 0606 0613 0815 0924 0925 0926 1003 1009 1225 1231",
  "korea-2019": "0101 0204 0205 0206 0301 0501 0506 0606 0815 0912 0913 1003 1009 1225 1231",
  "korea-2020": "0101 0124 0127 0415 0430 0501 0505 0817 0930 1001 1002 1009 1225 1231",
  "korea-2021": "0101 0211 0212 0301 0505 0519 0816 0920 0921 0922 1004 1011 1231",
  "korea-2022": "0131 0201 0202 0301 0309 0505 0601 0606 0815 0909 0912 1003 1010 1230",
  "korea-2023": "0123 0124 0301 0501 0505 0529 0606 0815 0928 0929 1002 1003 1009 1225 1229",
  "korea-2027": "0101 0208 0209 0301 0503 0505 0513 0719 0816 0914 0915 0916 1004 1011 1227 1231",
  "us-2015": "0101 0119 0216 0403 0525 0703 0907 1126 1225",
  "us-2016": "0101 0118 0215 0325 0530 0704 0905 1124 1226",
  "us-2017": "0102 0116 0220 0414 0529 0704 0904 1123 1225",
  "us-2018": "0101 0115 0219 0330 0528 0704 0903 1122 1205 1225",
  "us-2019": "0101 0121 0218 0419 0527 0704 0902 1128 1225",
  "us-2020": "0101 0120 0217 0410 0525 0703 0907 1126 1225",
  "us-2021": "0101 0118 0215 0402 0531 0705 0906 1125 1224",
  "us-2022": "0117 0221 0415 0530 0620 0704 0905 1124 1226",
  "us-2023": "0102 0116 0220 0407 0529 0619 0704 0904 1123 1225",
  "us-2027": "0101 0118 0215 0326 0531 0618 0705 0906 1125 1224",
};
function researchClose(market: string, source: string) {
  for (let day = source; day >= SIMULATION_MARKET_CALENDAR.sourceDateFrom; day = shiftRiskDate(day, -1)) {
    const year = day.slice(0, 4);
    if (year >= "2024" && year <= "2026") {
      return closeCalendarReferenceDateForAsset({ market, currency: market === "us" ? "USD" : "KRW" }, shiftRiskDate(day, 1));
    }
    const list = researchClosures[market + "-" + year];
    if (!list) return null;
    const weekday = new Date(day + "T00:00:00Z").getUTCDay();
    if (weekday !== 0 && weekday !== 6 && !list.includes(day.slice(5, 7) + day.slice(8))) return day;
  }
  return null;
}
export function simulationExpectedCloseDate(market: string, serviceDate: string): string | null {
  if (!isRiskDate(serviceDate) || !["korea", "us"].includes(market)) return null;
  const sourceDate = shiftRiskDate(serviceDate, -1);
  if (sourceDate < SIMULATION_MARKET_CALENDAR.sourceDateFrom || sourceDate > SIMULATION_MARKET_CALENDAR.sourceDateTo) return null;
  return researchClose(market, sourceDate);
}
/** Build expected dates only, never prices. Missing open sessions remain on the axis. */
export function simulationExpectedServiceDates(markets: readonly string[], from: string, endServiceDate: string) {
  if (!isRiskDate(from) || !isRiskDate(endServiceDate) ||
    shiftRiskDate(endServiceDate,-1) > SIMULATION_MARKET_CALENDAR.sourceDateTo || !markets.length ||
    markets.some(market => !["korea", "us"].includes(market))) return Object.freeze([] as string[]);
  const dates: string[] = [];
  const supportedStart = from < SIMULATION_MARKET_CALENDAR.sourceDateFrom ? SIMULATION_MARKET_CALENDAR.sourceDateFrom : from;
  for (let sourceDate = supportedStart; sourceDate < endServiceDate; sourceDate = shiftRiskDate(sourceDate, 1)) {
    const serviceDate = shiftRiskDate(sourceDate, 1);
    if (markets.some(market => simulationExpectedCloseDate(market, serviceDate) === sourceDate)) dates.push(serviceDate);
  }
  return Object.freeze(dates);
}
