export type MacroSeries = Readonly<{
  key: string;
  name: string;
  source: "FRED" | "ECOS" | "BOK" | "Fed+FRED";
  sourceSeriesId: string;
  frequency: "daily" | "monthly" | "event";
  unit: string;
  fromDate: string;
  maxSpanDays: number;
  maxLagDays: number;
  requiresEcosKey: boolean;
}>;

export type MacroObservation = {
  date: string;
  value: number | null;
  releasedAt: string | null;
  details: Record<string, unknown>;
};

export type MacroCollection = {
  observations: MacroObservation[];
  issues: string[];
  providerCallCount: number;
};

function series(
  key: string,
  name: string,
  source: MacroSeries["source"],
  sourceSeriesId: string,
  frequency: MacroSeries["frequency"],
  unit: string,
  fromDate = "2000-01-01",
  maxLagDays = frequency === "daily" ? 7 : 90,
): MacroSeries {
  return Object.freeze({
    key, name, source, sourceSeriesId, frequency, unit, fromDate, maxLagDays,
    maxSpanDays: frequency === "event" ? 366 : source === "ECOS" ? 1000 : 3660,
    requiresEcosKey: source === "ECOS",
  });
}

// fromDate is the lower bound of the research window, not the first release.
// FRED and ECOS provide the current vintage. A month starts on day 01 and
// cannot establish availability on that day, even for a non-revised series.
export const MACRO_CATALOG: readonly MacroSeries[] = Object.freeze([
  series("us_fed_target_lower", "미국 연방기금 목표 하한", "FRED", "DFEDTARL", "daily", "%", "2008-12-16"),
  series("us_fed_target_upper", "미국 연방기금 목표 상한", "FRED", "DFEDTARU", "daily", "%", "2008-12-16"),
  series("us_fed_target_midpoint", "미국 연방기금 목표 중간값", "FRED", "DFEDTARL,DFEDTARU", "daily", "%", "2008-12-16"),
  series("us_effr", "미국 실효 연방기금금리", "FRED", "EFFR", "daily", "%", "2000-07-03"),
  series("kr_base_rate", "한국은행 기준금리 적용 수준", "BOK", "baseRate/01", "daily", "%", "2008-03-07"),
  series("usdkrw", "미국 연준 원·달러 참고환율", "FRED", "DEXKOUS", "daily", "KRW/USD", "2000-01-01", 14),
  series("us_2y_yield", "미국 국채 2년", "FRED", "DGS2", "daily", "%"),
  series("us_10y_yield", "미국 국채 10년", "FRED", "DGS10", "daily", "%"),
  series("kr_3y_yield", "한국 국고채 3년", "ECOS", "817Y002/010200000", "daily", "%"),
  series("kr_10y_yield", "한국 국고채 10년", "ECOS", "817Y002/010210000", "daily", "%", "2000-12-18"),
  series("us_core_pce", "미국 근원 개인소비지출 물가지수", "FRED", "PCEPILFE", "monthly", "index 2017=100 SA"),
  series("us_cpi", "미국 소비자물가지수", "FRED", "CPIAUCSL", "monthly", "index 1982-84=100 SA"),
  series("us_core_cpi", "미국 근원 소비자물가지수", "FRED", "CPILFESL", "monthly", "index 1982-84=100 SA"),
  series("kr_cpi", "한국 소비자물가지수", "ECOS", "901Y009/0", "monthly", "index 2020=100"),
  series("kr_core_cpi", "한국 식료품·에너지 제외 소비자물가지수", "ECOS", "901Y010/DB", "monthly", "index 2020=100"),
  series("us_industrial_production", "미국 산업생산지수", "FRED", "INDPRO", "monthly", "index 2022=100 SA"),
  series("kr_industrial_production", "한국 광공업생산지수", "ECOS", "901Y033/AB00/2", "monthly", "index 2020=100 SA"),
  series("us_unemployment", "미국 실업률", "FRED", "UNRATE", "monthly", "%"),
  series("vix", "미국 Cboe 변동성지수", "FRED", "VIXCLS", "daily", "index"),
  series("us_fomc_decision", "미국 FOMC 결정", "Fed+FRED", "FOMC/DFEDTARL,DFEDTARU", "event", "%", "2009-01-01"),
  series("kr_bok_decision", "한국은행 통화정책방향 결정", "BOK", "crncyPolicyDrcMtg/A+baseRate/01", "event", "%", "2008-03-07"),
  series("us_semiconductor_production", "미국 반도체 및 기타 전자부품 생산", "FRED", "IPG3344S", "monthly", "index 2022=100 SA"),
  series("us_vehicle_production", "미국 자동차 및 부품 생산", "FRED", "IPG3361T3S", "monthly", "index 2022=100 SA"),
  series("us_pharma_production", "미국 의약품 생산", "FRED", "IPG3254S", "monthly", "index 2022=100 SA"),
]);

export class MacroIssue extends Error {}

export function isDateKey(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value))
    && new Date(value).toISOString().slice(0, 10) === value;
}

export function shiftDay(date: string, offset: number) {
  return new Date(Date.parse(date) + offset * 86_400_000).toISOString().slice(0, 10);
}

export function parseValue(raw: unknown, unit: string): number {
  if (typeof raw !== "string" || !/^-?\d+(?:\.\d+)?$/.test(raw)) {
    throw new MacroIssue("invalid_observation");
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || (unit === "%" ? Math.abs(value) > 100 : value <= 0)) {
    throw new MacroIssue("invalid_observation");
  }
  return value;
}

export function observation(
  date: string,
  value: number | null,
  details: Record<string, unknown> = {},
): MacroObservation {
  if (!isDateKey(date)) throw new MacroIssue("invalid_observation");
  return { date, value, releasedAt: null, details };
}

export function sortedUnique(rows: MacroObservation[]) {
  rows.sort((a, b) => a.date.localeCompare(b.date));
  if (rows.some((row, i) => row.date === rows[i - 1]?.date)) {
    throw new MacroIssue("duplicate_date");
  }
  return rows;
}
