import type { AccountHistoryReview } from "../db/queries/account-history-review.ts";
import type { NativeStoredAccount } from "../db/queries/native-portfolio-ledger.ts";
import { valuationDateForCutoff } from "./cairn-v2/history-date.ts";
import { canonicalBasketIncludes } from "./cairn-v2/canonical-close.ts";
import { projectReviewedHistoryPositions, projectReviewedHistoryTrades, reviewedPositionKey } from "./cairn-v2/reviewed-history-positions.ts";
import { Decimal } from "./money.ts";
import { allocateNativeSale, nativeDateOnlyAt, nativeTradeServiceDate, type NativeCostLot } from "./native-portfolio-ledger.ts";
import { projectInvestmentAccount, type InvestmentEntry, type InvestmentReadBoundary } from "./native-investment-basis.ts";

/** Investment reads only. Reviewed won flows can include historical
 * reference FX. They must never become confirmed settlements or new orders. */
function reviewedEntries(
  account: NativeStoredAccount, entries: readonly InvestmentEntry[],
  approved: { accountId: string; history: AccountHistoryReview },
) {
  const history = approved.history;
  if (account.id !== approved.accountId || !account.active || !account.state ||
      history.source !== "broker_account_review_v1" || history.basis !== "reviewed_holdings_excluding_cash" ||
      history.currency !== "KRW" || !history.materialized) throw new Error("review_scope_invalid");
  const original = entries.filter(e => e.accountId === account.id);
  const openings = original.filter(e => e.data.event.type === "opening");
  if (openings.length !== 1) throw new Error("review_opening_missing");
  const opening = structuredClone(openings[0]);
  const cutoff = nativeTradeServiceDate(Date.parse(opening.data.state.startedAt));
  let hasValuation = false;
  const points = history.points.filter(p => p.date <= cutoff).map(p => {
    const positions = projectReviewedHistoryPositions(p.positions, p.valueKrw);
    const trades = projectReviewedHistoryTrades(p.trades);
    if (!positions || !trades || (p.valueKrw === null && (hasValuation || positions.length || trades.length))) {
      throw new Error("review_evidence_incomplete");
    }
    if (p.valueKrw !== null) hasValuation = true;
    return { date: p.date, positions, trades };
  });
  if (!points.length || points[0].date !== history.startDate || points.at(-1)?.date !== cutoff ||
      history.endDate < cutoff || points.some((p,i) => i > 0 && valuationDateForCutoff(p.date) !== points[i-1].date)) {
    throw new Error("review_interval_incomplete");
  }
  const used = new Set<string>();
  const includes = canonicalBasketIncludes({excludedLabels:history.excludedLabels,excludedTickers:history.excludedTickers ?? []});
  const restored: string[] = [];
  const unresolved: { assetId: string; reason: string }[] = [];
  for (const position of opening.data.state.positions) {
    if (Decimal.from(position.quantity).compare(0) === 0) continue;
    const id = position.assetId;
    const skip = (reason: string) => unresolved.push({ assetId:id, reason });
    const asset = account.assets.find(a => a.id === id);
    const key = asset && reviewedPositionKey(asset.ticker, asset.market, asset.currency);
    if (key && used.has(key)) throw new Error("review_identity_ambiguous");
    if (key) used.add(key);
    if (position.costLots !== null) continue;
    if (!asset || !key || asset.currency !== position.currency || (!asset.ticker && asset.name !== "금현물") ||
        !includes(asset)) {
      skip("instrument_unverified");
      continue;
    }
    if (original.some(({data:{event:e}}) => e.type === "cost_basis" && e.assetId === id)) {
      skip("later_cost_basis");
      continue;
    }
    let held = Decimal.from(0);
    let lots: NativeCostLot[] = [];
    let reason = "";
    for (const point of points) {
      const changes = point.trades.filter(t => t.key === key);
      if (changes.some(t => t.quantityDelta > 0) && changes.some(t => t.quantityDelta < 0)) {
        reason = "intraday_order_unknown";
        break;
      }
      for (const change of changes) {
        const delta = Decimal.from(change.quantityDelta);
        if (delta.compare(0) > 0) {
          const reportedDate = valuationDateForCutoff(point.date);
          lots.push({ amount: Decimal.from(change.flowKrw).toExactString(), currency: "KRW",
            source: "reviewed_flow_estimate", remaining: { n:"1", d:"1" }, at: nativeDateOnlyAt(reportedDate),
            dateEvidence: { reportedDate, precision:"date_only", policy:"service_day_midpoint", timeZone:"Asia/Seoul" } });
        } else {
          const sold = delta.mul(-1);
          if (held.compare(sold) < 0) { reason = "prior_quantity_missing"; break; }
          lots = allocateNativeSale(lots, held, sold).retained!;
        }
        held = held.add(delta);
      }
      if (reason) break;
      const closing = point.positions.find(p => p.key === key);
      if (held.compare(closing?.quantity ?? 0) !== 0) { reason = "daily_quantity_mismatch"; break; }
    }
    if (reason || held.compare(position.quantity) !== 0 || !lots.length) {
      skip(reason || "opening_quantity_mismatch");
      continue;
    }
    position.costLots = lots;
    restored.push(id);
  }
  return { cutoff, restored, unresolved, entries: original.map(e => e === openings[0] ? opening : e) };
}

export function previewReviewedOpening(account: NativeStoredAccount, entries: readonly InvestmentEntry[],
  approved: { accountId: string; history: AccountHistoryReview }) {
  const { cutoff, restored, unresolved, entries: reviewed } = reviewedEntries(account, entries, approved);
  const projected = projectInvestmentAccount(account, reviewed);
  if (!projected) throw new Error("review_projection_missing");
  return { cutoff, restored, unresolved, projected };
}

/** A missing or invalid supplement must not suppress independently known lots.
 * Never replace the ledger used for writes, cash or settlement reporting. */
export function projectWithOpeningReview(account: NativeStoredAccount, entries: readonly InvestmentEntry[],
  reviews: ReadonlyMap<string, AccountHistoryReview> | undefined, boundary: InvestmentReadBoundary) {
  const history = reviews?.get(account.id);
  let effective = entries;
  if (history) {
    try {
      effective = reviewedEntries(account, entries, { accountId:account.id, history }).entries;
    } catch (error) {
      if (!(error instanceof Error && error.message.startsWith("review_"))) throw error;
    }
  }
  return projectInvestmentAccount(account, effective, boundary);
}
