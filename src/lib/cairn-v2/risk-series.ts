import { isBetaRiskCount } from "../beta-risk-window.ts";
import { shiftRiskDate } from "../portfolio-risk-calendar.ts";
import { riskReturnCoverage } from "../portfolio-risk-input.ts";
import {
  composeAlignedRiskModel, maxOrNull, PORTFOLIO_RISK_READ_POLICY,
  type preparePortfolioRiskRead, summarizeMissingEvidence,
} from "../portfolio-risk-read-model.ts";

// Share aligned KRW returns, never raw closes, FX rates, quantities or account IDs.
// Preserve gaps as dated rows: slicing the last N *valid* returns would bridge them.
export function riskSeries({ input, sourceRows, queryRange }: ReturnType<typeof preparePortfolioRiskRead>) {
  if (input.status === "blocked" || input.policy.requestedReturnObservations !== 252) return null;
  const returns = new Map(input.returnRows.map(row => [row.serviceDate, row.returns.map(item => item.value)]));
  return {
    queryRange, sourceRows,
    selectedHoldingCount: input.selectedHoldingCount,
    eligibleHoldingCount: input.eligibleHoldingCount,
    exclusions: input.exclusions,
    invalidPriceRowCount: input.invalidPriceRowCount,
    invalidFxRowCount: input.invalidFxRowCount,
    weightAsOfDate: input.weightAsOfDate,
    instruments: input.instruments.map(({instrumentKey, ticker, market, currency, names, accounts, weight}) =>
      ({instrumentKey, ticker, market, currency, names, accounts, weight})),
    rows: input.valueRows.map(row => ({
      date: row.serviceDate,
      price: maxOrNull(row.observations.map(item => item.priceCarryDays)),
      fx: maxOrNull(row.observations.filter(item => item.sourceFxDate !== null).map(item => item.fxCarryDays)),
      missing: row.missing.map(({ reason, lastSourceDate }) => ({ reason, lastSourceDate })),
      values: returns.get(row.serviceDate) ?? null,
    })),
  };
}

export type RiskSeries = NonNullable<ReturnType<typeof riskSeries>>;

export function riskAtWindow(series: RiskSeries, days: number) {
  if (!isBetaRiskCount(days)) throw new RangeError("Invalid risk window");
  const { queryRange, sourceRows, instruments, weightAsOfDate } = series;
  const rows = series.rows.slice(-(days + 1));
  const firstServiceDate = rows[0]?.date ?? null;
  // Very sparse sources can cross the shorter query's history boundary.
  // In that case ask the server for an exact read instead of reusing older evidence.
  if (firstServiceDate && days !== 252 && shiftRiskDate(firstServiceDate, -PORTFOLIO_RISK_READ_POLICY.maxPriceCarryDays)
      < shiftRiskDate(queryRange.serviceCycleDate, -(days * 2 + 45))) return null;
  // A stale observation outside the selected query would be absent in a direct read.
  const priceFrom = shiftRiskDate(queryRange.sourceDateTo, -(days * 2 + 45));
  const fxFrom = shiftRiskDate(priceFrom, -PORTFOLIO_RISK_READ_POLICY.maxFxCarryDays);
  const returnRows = rows.slice(1).flatMap(({ date, values }, i) => {
    if (!values) return [];
    if (values.length !== instruments.length || !values.every(Number.isFinite)) throw new Error("Invalid aligned returns");
    return [{
      serviceDate: date, previousServiceDate: rows[i].date,
      returns: instruments.map(({ instrumentKey }, j) => ({ instrumentKey, value: values[j] })),
    }];
  });
  const hasWeights = weightAsOfDate && firstServiceDate && weightAsOfDate >= firstServiceDate;
  return composeAlignedRiskModel({ account: "all", window: days }, queryRange, {
    ...riskReturnCoverage(instruments.length, returnRows.length, {
      ...PORTFOLIO_RISK_READ_POLICY, requestedReturnObservations: days,
    }),
    firstServiceDate, lastServiceDate: rows.at(-1)?.date ?? null, returnRows,
    instruments: hasWeights ? instruments : instruments.map(item => ({ ...item, weight: null })),
    weightAsOfDate: hasWeights ? weightAsOfDate : null,
    selectedHoldingCount: series.selectedHoldingCount, eligibleHoldingCount: series.eligibleHoldingCount,
    exclusions: series.exclusions, blockers: [],
    invalidPriceRowCount: series.invalidPriceRowCount, invalidFxRowCount: series.invalidFxRowCount,
  }, sourceRows, {
    maxObservedPriceCarryDays: maxOrNull(rows.flatMap(row => row.price ?? [])),
    maxObservedFxCarryDays: maxOrNull(rows.flatMap(row => row.fx ?? [])),
    missingEvidence: summarizeMissingEvidence(rows.map(row => ({ serviceDate: row.date, missing: row.missing.map(({reason, lastSourceDate}) => {
      if (lastSourceDate && reason === "stale_price" && lastSourceDate < priceFrom) return {reason: "missing_price" as const};
      if (lastSourceDate && reason === "stale_fx" && lastSourceDate < fxFrom) return {reason: "missing_fx" as const};
      return {reason};
    }) }))),
  });
}
