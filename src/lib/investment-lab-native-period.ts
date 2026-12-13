import { mapRiskEvidenceDateToServiceDate } from './portfolio-risk-calendar.ts';
import type { InvestmentLabAnalysisScopeEvidence } from './investment-lab-analysis-scope.ts';
import { buildInvestmentLabObservedHistory, type InvestmentLabObservedHistorySegment } from './investment-lab-observed-history-segments.ts';
import { resolveInvestmentLabPeriodSelection, type InvestmentLabPeriodRequest, type InvestmentLabPeriodSelection } from './investment-lab-period-selection.ts';
import { INVESTMENT_LAB_CURRENT_SNAPSHOT_SOURCE, LAB_CUTOFF_SOURCE, listInvestmentLabCompleteSnapshotDates, listInvestmentLabLatestCurrentWriterDates } from './investment-lab-source-segment-authority.ts';

/** These are observed dates to try, never a verified alternative result. */
export function labTradePeriod(
  period: InvestmentLabPeriodSelection,
  segments: readonly InvestmentLabObservedHistorySegment[],
  evidence?: InvestmentLabAnalysisScopeEvidence['nativeTradeEvidence'],
) {
  if (!evidence || (period.reason && period.reason !== 'range_evidence_incomplete')) return null;
  const start = period.selectedStartServiceDate ?? period.availableStartServiceDate;
  const end = period.selectedEndServiceDate ?? period.availableEndServiceDate;
  if (!start || !end) return null;

  // A verified 07:00 cutoff includes the previous service day's trades.
  // Sources without that boundary still require an unambiguous anchor.
  const inside = (date: string) => {
    const cutoff = evidence.usesServiceDates ? mapRiskEvidenceDateToServiceDate(date) : date;
    return cutoff > start && cutoff <= end;
  };
  const blocked = evidence.blocked
    .filter(row => inside(row.date) || (!evidence.usesServiceDates && row.date === start))
    .map(({ date, label, reason }) => ({ date, label, reason }))
    .concat((evidence.valued ?? []).filter(row => !evidence.usesServiceDates && row.date === start)
      .map(({date}) => ({ date, label: null, reason: 'opening_boundary' as const })))
    .sort((a, b) => a.date.localeCompare(b.date));
  const valued = { recorded_krw: 0, reported_execution_krw: 0, historical_fx: 0 };
  for (const row of evidence.valued ?? []) {
    if (inside(row.date)) valued[row.basis]++;
  }
  if (blocked.length === 0 && Object.values(valued).every(count => count === 0)) return null;
  const lastBlocked = blocked.at(-1)?.date;
  const tradeDates = new Set(evidence.usesServiceDates ? [] : evidence.valued?.map(row => row.date));
  let candidate: { start: string; end: string } | null = null;
  // The observed history model orders segments and rows by service date.
  for (let i = segments.length - 1; lastBlocked && i >= 0; i--) {
    const segment = segments[i];
    if (segment.role !== 'current_writer') continue;
    const dates = segment.rows.filter(({ serviceDate }) => serviceDate > lastBlocked && serviceDate <= end);
    const first = dates.find(row => !tradeDates.has(row.serviceDate))?.serviceDate;
    const last = dates.at(-1)?.serviceDate;
    if (!first || !last || first >= last) continue;
    candidate = { start: first, end: last };
    break;
  }
  return { blocked, candidate, valued };
}

/** Pick dates from already scoped evidence; the normal loader still decides all financial results. */
export function nativeLabDefaultWindow(
  evidence: InvestmentLabAnalysisScopeEvidence,
  request?: InvestmentLabPeriodRequest,
  closes: readonly {priceDate: string}[] = [],
) {
  const { nativeTradeEvidence: trades, snapshotRows, engineAccount } = evidence;
  if (request || (!evidence.requireDailyCoverage && !trades)) return null;
  const availableServiceDates = listInvestmentLabCompleteSnapshotDates(snapshotRows, engineAccount);
  const completeEnd = availableServiceDates.at(-1);
  const latest = snapshotRows.reduce((date, row) => row.snapshotDate > date ? row.snapshotDate : date, '');
  const trailingGap = evidence.requireDailyCoverage && completeEnd && completeEnd < latest &&
    snapshotRows.every(row => row.snapshotDate <= completeEnd ||
      row.source === LAB_CUTOFF_SOURCE || row.source === INVESTMENT_LAB_CURRENT_SNAPSHOT_SOURCE);
  const base = resolveInvestmentLabPeriodSelection({
    availableServiceDates,
    defaultServiceDates: listInvestmentLabLatestCurrentWriterDates(
      trailingGap ? snapshotRows.filter(row => row.snapshotDate <= completeEnd) : snapshotRows, engineAccount),
  });
  const start = base.selectedStartServiceDate, end = trailingGap ? latest : base.selectedEndServiceDate;
  if (base.status !== 'current_writer' || !start || !end) return null;
  const observations = buildInvestmentLabObservedHistory(snapshotRows.filter(row => row.snapshotDate >= start && row.snapshotDate <= end), engineAccount);
  const segment = observations.segments.at(-1);
  if (!segment || segment.role !== 'current_writer') return null;
  const dates = segment.rows.map(row => row.serviceDate);
  const first = dates[0];
  let last = dates.at(-1);
  if (!first || !last || first >= last) return null;
  const reasons = new Set<LabWindowReason>();
  if (first !== start || last !== end) reasons.add('snapshot_gap');

  // A trade needs an admitted close on or after its date. That close is
  // effective on the NEXT service date. Never discard a trade inside a range.
  if (evidence.requireDailyCoverage && closes.length) {
    const prices = closes.map(row => row.priceDate).sort();
    const events = evidence.eventRows.filter(row => row.eventType === 'buy' || row.eventType === 'sell');
    while (last && last > first) {
      const through: string = last;
      const price = prices.findLast(date => date < through);
      if (!price) return null;
      const pending = events.find(row => (row.flowServiceDate ?? row.eventDate) > first && row.eventDate > price && (row.flowServiceDate ?? row.eventDate) <= through);
      if (!pending) break;
      reasons.add('close_pending');
      last = dates.findLast(date => date < (pending.flowServiceDate ?? pending.eventDate));
    }
  }
  if (!last || first >= last) return null;
  const decision = labTradePeriod({ ...base, selectedStartServiceDate: first, selectedEndServiceDate: last },
    [segment], trades);
  let selectedStart = first;
  let lastBlockedDate = last !== end ? end : start;
  if (decision?.blocked.length) {
    if (!decision.candidate) return null;
    selectedStart = decision.candidate.start;
    lastBlockedDate = decision.blocked[decision.blocked.length - 1].date;
    for (const row of decision.blocked) if (row.date === lastBlockedDate) reasons.add(row.reason);
  }
  if (!reasons.size) return null;
  return {
    request: { startServiceDate: selectedStart, endServiceDate: last },
    context: { originalStart: start, originalEnd: end, lastBlockedDate, reasons: [...reasons] },
  };
}

type LabWindowReason = NonNullable<InvestmentLabAnalysisScopeEvidence['nativeTradeEvidence']>['blocked'][number]['reason']
  | 'snapshot_gap' | 'close_pending';
