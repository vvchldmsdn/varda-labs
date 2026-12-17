import { holdingImpact, type AttributionTrade } from "./cairn-v2/period-attribution.ts";
import { holdingTradeAmount } from "./cairn-v2/period-performance.ts";
import { percentOrNull, shareUnits, toNumber } from "./portfolio-math.ts";
import {
  eventMatchesHolding, positionSnapshotMatchesHolding, isInvestmentSnapshot,
  type PortfolioMovementContribution, type PortfolioMovementEventInput as Event,
  type PortfolioMovementExclusion, type PortfolioMovementHoldingInput, type PortfolioMovementPositionSnapshotInput as Snapshot,
} from "./portfolio-movement.ts";

type Exit = { account: string; id: string; snapshots: Snapshot[]; fills: Event[] };

function close(exit: Exit): PortfolioMovementContribution | null {
  const { account, id, snapshots, fills } = exit;
  const first = fills[0], opening = snapshots[0];
  if (!first || snapshots.length > 1) return null;
  const previousValueKrw = opening ? toNumber(opening.marketValueKrw) : 0;
  const quantity = opening ? shareUnits(opening.quantity ?? null) : BigInt(0);
  if (previousValueKrw === null || previousValueKrw < 0 || quantity === null || quantity < 0 ||
      (quantity === BigInt(0)) !== (previousValueKrw === 0)) return null;
  const name = opening?.assetName ?? first.assetName ?? first.ticker;
  if (!name) return null;
  const ticker = opening?.ticker ?? first.ticker;
  const currency = opening?.currency ?? first.currency ?? null;
  const trades: AttributionTrade[] = [];
  let remaining = quantity, flow = 0;
  for (const fill of fills) {
    const q = toNumber(fill.quantityDelta);
    if (fill.movementEvidence || !q || !["buy","sell"].includes(fill.eventType)) return null;
    const sign = fill.eventType === "sell" ? -1 : 1;
    const amount = toNumber(fill.amountKrw);
    const leg = { assetId: id, accountId: account, date: fill.eventDate, currency: fill.currency ?? currency,
      price: toNumber(fill.price), fxRate: toNumber(fill.fxRate), quantityDelta: sign * Math.abs(q),
      flowKrw: amount === null ? null : sign * Math.abs(amount) };
    const evidence = holdingTradeAmount(leg, currency);
    if (!evidence) return null;
    remaining += evidence.units;
    flow += evidence.amount;
    trades.push(leg);
  }
  if (remaining !== BigInt(0)) return null;
  const previousPrice = toNumber(opening?.unitPrice) ?? toNumber(opening?.closePrice) ?? toNumber(opening?.currentPrice);
  const previousFxRate = currency === "KRW" ? 1 : toNumber(opening?.fxRate) ?? toNumber(opening?.previousFxRate);
  const impact = holdingImpact(opening ? { assetId:id, name, ticker, market:null, currency, quantity:opening.quantity!,
    price:previousPrice, fxRate:previousFxRate, marketValueKrw:previousValueKrw, fixedKrw:null } : undefined, undefined, trades);
  if (impact === "valuation") return null;
  const changeKrw = -previousValueKrw - flow;
  return { holdingId:id, previousValueKrw, tradeFlowKrw:flow, changeKrw, returnPct:percentOrNull(changeKrw,previousValueKrw),
    priceChangeKrw:typeof impact === "string" ? null : impact.priceKrw, fxChangeKrw:typeof impact === "string" ? null : impact.fxKrw,
    previousPrice, previousFxRate, currentPrice:null, currentFxRate:null, closed:{ name, ticker, account, currency },
    source: opening ? "daily_position_snapshot" : "trade_execution" };
}

/** The effective ledger can contain a complete round trip with neither endpoint.
 * Don't invent a closing quote or quietly drop an unmatched opening position. */
export function closedInvestmentMovements(holdings: PortfolioMovementHoldingInput[], snapshots: Snapshot[], events: Event[]) {
  const exits = new Map<string, Exit>();
  const rows: PortfolioMovementContribution[] = [], exclusions: PortfolioMovementExclusion[] = [];
  function group(account: string, id: string) {
    const key = JSON.stringify([account,id]);
    const row: Exit = exits.get(key) ?? { account, id, snapshots:[], fills:[] };
    exits.set(key,row);
    return row;
  }
  const unverified = new Set(events.filter(e => e.eventType==="ledger_evidence_unavailable").map(e=>e.account));
  for (const p of snapshots) {
    if (!isInvestmentSnapshot(p)) continue;
    if (toNumber(p.marketValueKrw) === 0 && toNumber(p.quantity) === 0 || holdings.some(h => positionSnapshotMatchesHolding(p,h))) continue;
    if (p.account && p.assetId) group(p.account,p.assetId).snapshots.push(p);
    else exclusions.push({subject:"snapshot",reason:"ambiguous_baseline_identity",source:"daily_position_snapshot",
      snapshotId:p.id,holdingId:null,account:p.account,currency:p.currency??null,ticker:p.ticker,assetName:p.assetName,valueKrw:toNumber(p.marketValueKrw)});
  }
  for (const e of events) {
    if (e.eventType==="ledger_evidence_unavailable" || holdings.some(h => eventMatchesHolding(e,h,"all"))) continue;
    if (e.account && e.assetId) group(e.account,e.assetId).fills.push(e);
    else exclusions.push({subject:"snapshot",reason:"ambiguous_trade_identity",source:"trade_execution",holdingId:null,
      snapshotId:null,account:e.account,currency:e.currency??null,ticker:e.ticker,assetName:e.assetName,valueKrw:null});
  }
  for (const exit of exits.values()) {
    const row = !unverified.has(exit.account) && !unverified.has(null) && close(exit);
    if (row) rows.push(row);
    else {
      const p = exit.snapshots[0] ?? exit.fills[0];
      exclusions.push({subject:"snapshot",reason:"incomplete_trade_attribution",source:"daily_position_snapshot",
        holdingId:exit.id,snapshotId:exit.snapshots[0]?.id??null,account:exit.account,currency:p.currency??null,
        ticker:p.ticker,assetName:p.assetName,valueKrw:null});
    }
  }
  return {rows,exclusions};
}
