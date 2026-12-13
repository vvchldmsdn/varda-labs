import { isRiskDate, shiftRiskDate } from "../shared-domain/portfolio-risk-calendar.ts";
import { MACRO_CATALOG } from "./macro-catalog.ts";
import type { MacroState } from "./conditional.ts";
import type { ResearchQuery } from "./series.ts";

export const STATE_POLICY = Object.freeze({
  version: "forecast_policy_252_v1",
  trainingSteps: 252,
  releaseRule: "daily_lag_or_third_month_start_strictly_before_anchor_v1",
  factors: ["us_fed_target_midpoint", "kr_base_rate", "usdkrw", "us_cpi", "us_industrial_production"],
  lagDays: [2, 1, 10],
  maxAge: [12, 12, 24, 131, 131],
  annualChange: "same_month_one_year_earlier",
  minimumRows: 189,
  uniformShare: 0.5,
  pathState: "fixed_at_issue",
  retrospectiveVintage: "revised_with_lag",
} as const);
export type Observation = {
  series: string;
  date: string;
  value: number;
  published: string | null;
  received: string;
  fingerprint: string;
};
const day = (iso: string) => iso.slice(0, 10);
function plusMonths(month: string, offset: number) {
  const date = new Date(month + "T00:00:00Z");
  date.setUTCMonth(date.getUTCMonth() + offset);
  return day(date.toISOString());
}

// Inputs are public only. Freeze the receipt frontier for the whole batch.
// Historical analogues use revised data with an explicit publication proxy.
// A later release can delay a feature but never bring it forward.
export async function readStateHistory(query: ResearchQuery, asOf: string, from: string, to: string) {
  const keys = STATE_POLICY.factors;
  const catalog = keys.map((key) => MACRO_CATALOG.find((s) => s.key === key)!);
  const rows = await query(
    `select distinct on (o.series,o.period)
      o.series,o.period::text as date,o.value, o.fingerprint,
      to_char(o.released_at at time zone 'Asia/Seoul','YYYY-MM-DD') as published,
      to_char(o.received_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as received
    from cairn_forecast.observations o
    join unnest($1::text[],$2::text[],$3::text[],$4::text[]) k(key,src,sid,unit)
      on (o.series,o.source,o.series_id,o.unit)=(k.key,k.src,k.sid,k.unit)
    where o.period between $5::date and $6::date and o.received_at<=least(now(),$7::timestamptz)
      and (o.released_at is null or o.released_at<=least(now(),$7::timestamptz)) and o.value is not null
    order by o.series,o.period,o.received_at desc,o.id desc`,
    [
      keys,
      catalog.map((s) => s.source),
      catalog.map((s) => s.sourceSeriesId),
      catalog.map((s) => s.unit),
      from,
      to,
      asOf,
    ],
  );
  return rows as unknown as Observation[];
}

export function stateInputs(rows: readonly Observation[], dates: readonly string[], asOf?: string) {
  if (
    dates.length !== STATE_POLICY.trainingSteps + 1 ||
    dates.some((d, i) => !isRiskDate(d) || (i > 0 && d <= dates[i - 1]))
  )
    throw Error("invalid_state_axis");
  const history = STATE_POLICY.factors.map((key, i) => {
    const values = new Map<string, Observation>();
    for (const row of rows) {
      if (row.series !== key || row.date >= dates.at(-1)!) continue;
      if (
        !isRiskDate(row.date) ||
        !Number.isFinite(row.value) ||
        (i >= 2 && row.value <= 0) ||
        (i >= 3 && !row.date.endsWith("-01")) ||
        (row.published !== null && !isRiskDate(row.published)) ||
        values.has(row.date)
      )
        throw Error("invalid_macro_history");
      values.set(row.date, row);
    }
    const points = Array.from(values.values())
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((row) => {
        const lag = i < 3 ? shiftRiskDate(row.date, STATE_POLICY.lagDays[i]!) : plusMonths(row.date, 3);
        return { row, available: row.published && row.published > lag ? row.published : lag };
      });
    return { values, points };
  });
  const used = new Map<string, Observation>();
  const missing = new Set<string>();
  const currentDates: string[] = [];
  function at(date: string, latest: boolean): MacroState | null {
    const vector = history.map(({ values, points }, index) => {
      const min = shiftRiskDate(date, -STATE_POLICY.maxAge[index]);
      const row = points.findLast((p) => p.available < date && p.row.date >= min)?.row;
      const base = row && index >= 3 ? values.get(plusMonths(row.date, -12)) : null;
      if (!row || (index >= 3 && (!base || (base.published && base.published >= date)))) {
        if (latest) missing.add(STATE_POLICY.factors[index]);
        return null;
      }
      if (latest) currentDates.push(row.date);
      for (const item of [row, base]) if (item) used.set(item.fingerprint, item);
      return base ? 100 * (row.value / base.value - 1) : row.value;
    });
    if (vector.includes(null)) return null;
    const [usRate, krRate, fx, inflation, production] = vector as number[];
    return { usRate, krRate, fx, inflation, production };
  }
  const states = dates.slice(0, -1).map((date) => at(date, false));
  const current = at(dates.at(-1)!, true);
  return {
    axis: dates,
    asOf,
    states,
    current,
    observed: states.filter(Boolean).length,
    missing: [...missing],
    currentDates,
    sources: Array.from(used.values())
      .map(({ fingerprint, received }) => ({ fingerprint, received }))
      .sort((a, b) => a.fingerprint.localeCompare(b.fingerprint)),
  };
}
export type StateInput = ReturnType<typeof stateInputs>;
