import type {
  InvestmentLabScopeEventCandidate as Event, InvestmentLabScopePositionCandidate as Mark,
  InvestmentLabScopeSnapshotProvenance as Row,
} from "./investment-lab-analysis-scope.ts";
import { type ApprovedHistory, verifyClose } from "./investment-lab-personal-history.ts";
import { CANONICAL_REVIEW_RULE, canonicalBasketIncludes } from "./cairn-v2/canonical-close.ts";
import { projectReviewedHistoryTrades } from "./cairn-v2/reviewed-history-positions.ts";
import { INVESTMENT_LAB_CURRENT_SNAPSHOT_SOURCE as manual, LAB_CUTOFF_RULE, LAB_CUTOFF_SOURCE } from "./investment-lab-source-segment-authority.ts";
import { mapRiskEvidenceDateToServiceDate } from "./portfolio-risk-calendar.ts";

function byDay<T extends { snapshotDate: string; accountId: string | null }>(rows: readonly T[]) {
  const index = new Map<string, T[]>();
  for (const row of rows) {
    const key = dayKey(row), bucket = index.get(key) ?? [];
    bucket.push(row);
    index.set(key, bucket);
  }
  return index;
}
const dayKey = (row: {snapshotDate: string; accountId: string | null}) => row.accountId + "/" + row.snapshotDate;

// An approved publication is one complete account basket. Its gross flows
// replace overlapping ledger/import entries only within that same publication.
// The DAL truncates the approval at the first subsequent revision or late import.
export function reviewedComparison(input: {
  approvals: ApprovedHistory; whole: readonly Row[]; rows: readonly Row[];
  positions: Mark[]; events: Event[];
  holdingsOnly?: boolean;
}) {
  const marks = byDay(input.positions.filter(r => r.source === manual));
  // Earlier imports/reconstructions are not competing daily writers.
  const rows = byDay(input.rows.filter(r => r.source !== "base44_import" &&
    !(r.source.startsWith("broker_reconstructed_close_v1:") && r.ruleVersion === "broker_history_reconstruction_v1")));
  const whole = new Set(input.whole);
  const covered = new Set<string>();
  const flows: Event[] = [];
  const serviceKey = (e: Event) => e.accountId + "/" + mapRiskEvidenceDateToServiceDate(e.eventDate);
  for (const [accountId, approval] of input.approvals) {
    const { history, capturedRevision } = approval;
    if (!history.materialized || history.basis !== "reviewed_holdings_excluding_cash" ||
        capturedRevision == null || !Number.isSafeInteger(capturedRevision)) continue;
    const verifiedDay = (p: typeof history.points[number]) => {
      const key = accountId + "/" + p.date, candidates = rows.get(key);
      if (candidates?.length !== 1) return false;
      const [row] = candidates, positions = marks.get(key) ?? [];
      if (!whole.has(row) || row.source !== manual || row.ruleVersion !== CANONICAL_REVIEW_RULE ||
          row.numAssets !== positions.length) return false;
      const receipt = verifyClose(row, positions, approval, p, true);
      if (!receipt) return false;
      const raw = row.receipt as {reviewedTrades?:unknown};
      return { key, row, receipt, raw };
    };
    // Personal forecasts need the holdings at one close. Their bounded query
    // omits trades, so never infer a flow or publish a verified trade history.
    if (input.holdingsOnly) {
      for (const point of history.points) {
        const day = point.valueKrw !== null && verifiedDay(point);
        if (day) covered.add(day.key);
      }
      continue;
    }
    const dates = new Set<string>(), trades: Event[] = [];
    let previous: number | undefined;
    const valid = history.points.every(p => {
      if (p.valueKrw === null) return previous === undefined && !p.trades?.length;
      const day = verifiedDay(p);
      if (!day) return false;
      const { key, row, receipt, raw } = day;
      const verified = projectReviewedHistoryTrades(raw.reviewedTrades);
      if (!verified || JSON.stringify(verified) !== JSON.stringify(projectReviewedHistoryTrades(p.trades)) ||
          !verified.every(canonicalBasketIncludes(receipt))) return false;
      const net = verified.reduce((sum, t) => sum + t.flowKrw, 0);
      if (previous !== undefined && (p.dailyReturnPct === null ||
          Math.abs(p.valueKrw - previous * (1 + p.dailyReturnPct / 100) - net) > 1)) return false;
      previous = p.valueKrw;
      dates.add(key);
      for (const trade of verified) trades.push({
        accountId, account: row.account, assetId: null, legacyAssetId: null, assetName: trade.name,
        market: trade.market, currency: trade.currency, assetCurrency: trade.currency, assetType: null,
        eventType: trade.quantityDelta > 0 ? "buy" : "sell", eventDate: receipt.date,
        flowServiceDate: p.date, sequence: trades.length + 1, amountKrw: Math.abs(trade.flowKrw),
        quantityDelta: trade.quantityDelta, price: trade.price, fxRate: trade.fxRate, isCorrection: false,
      });
      return true;
    });
    if (!valid || input.events.some(e => e.accountId === accountId && e.nativeTrace &&
        e.sequence > capturedRevision && dates.has(serviceKey(e)))) continue;
    for (const day of dates) covered.add(day);
    flows.push(...trades);
  }
  const remap = <T extends Row | Mark>(list: readonly T[]) => list.flatMap(row => {
    if (!covered.has(dayKey(row))) return [row];
    return row.source === manual ? [{...row, source: LAB_CUTOFF_SOURCE, ruleVersion: LAB_CUTOFF_RULE}] : [];
  });
  const remapped = remap(input.rows);
  if (input.holdingsOnly) {
    return {positions: remap(input.positions), provenanceRows: remapped, events: input.events};
  }
  return {
    positions: remap(input.positions), provenanceRows: remapped,
    events: [...input.events.filter(e => !covered.has(serviceKey(e))), ...flows]
      .sort((a,b) => a.eventDate.localeCompare(b.eventDate) || a.sequence - b.sequence),
  };
}
