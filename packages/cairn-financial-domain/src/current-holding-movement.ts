import {
  buildDailyPositionMovement,
  hasPostTradeQuote,
  buildPreviousCloseMovement,
  currentExecutionContribution,
  currentLocalPurchaseMovement,
  eventMatchesHolding,
  isPortfolioMovementEligibleHolding,
  positionSnapshotMatchesHolding,
  type PortfolioMovementEventInput,
  type PortfolioMovementHoldingInput,
  type PortfolioMovementPositionSnapshotInput,
  type PortfolioMovementPriceSnapshotInput,
  type PortfolioMovementCycle,
  type PortfolioMovementContribution,
  type PortfolioMovementExclusion,
  type PortfolioMovementExclusionReason,
} from './portfolio-movement.ts';
import { closedInvestmentMovements } from './closed-investment-movement.ts';
import { verifiedSplitRatio, normalizeTicker, toNumber, SHARE_RECONCILIATION_TOLERANCE } from './portfolio-math.ts';

export type CurrentHoldingMovement = {
  basis: 'current_quantity_price_fx' | 'execution_adjusted_price_fx';
  changeKrw: number | null;
  priceChangeKrw: number | null;
  fxChangeKrw: number | null;
  returnPct: number | null;
  previousValueKrw: number | null;
  includedCount: number;
  excludedCount: number;
  partial: boolean;
  estimatedFx?: boolean;
  valuationChangeKrw: number | null;
  quantityChangeKrw: number | null;
  rows: PortfolioMovementContribution[];
  exclusions: PortfolioMovementExclusion[];
};

/** An explicit ledger (including an empty one) requests investment P&L.
 * Without ledger evidence only the separate constant-basket comparison is available. */
export function buildCurrentHoldingMovement(request: {
  holdings: PortfolioMovementHoldingInput[];
  eventRows?: PortfolioMovementEventInput[];
  positionRows: PortfolioMovementPositionSnapshotInput[];
  priceRows: PortfolioMovementPriceSnapshotInput[];
  baselineDate: string | null;
  usdKrwRate: number;
  movementCycle: PortfolioMovementCycle;
}): CurrentHoldingMovement {
  const events = request.eventRows?.filter(e => e.eventDate === request.movementCycle.snapshotDate &&
    (e.movementEvidence || ['buy','sell','split'].includes(e.eventType)));
  const active = request.holdings.filter(h => h.quantity !== 0 || h.valueKrw !== 0);
  const exits = events ? closedInvestmentMovements(active, request.positionRows, events) : { rows: [], exclusions: [] };
  // Convert the opening mark to post-split units once. Mixed legs require ordering
  // evidence and must not be silently scaled along with the opening.
  const admitted = new Set<PortfolioMovementEventInput>();
  const positionRows = events?.some(e => e.splitRatio) ? request.positionRows.map(row => {
    const h = active.find(a => positionSnapshotMatchesHolding(row, a));
    if (!h) return row;
    const trades = events.filter(e => eventMatchesHolding(e,h,'all'));
    const split = trades[0], ratio = split?.splitRatio;
    const factor = verifiedSplitRatio(row.quantity ?? null,h.quantity,ratio);
    if (trades.length !== 1 || split.eventType !== 'split' || split.movementEvidence || !factor ||
        !hasPostTradeQuote(h, trades, request.movementCycle)) return row;
    const price = toNumber(row.unitPrice) ?? toNumber(row.closePrice) ?? toNumber(row.currentPrice);
    if (!price) return row;
    admitted.add(split);
    return { ...row, quantity:h.quantity, unitPrice:price / factor };
  }) : request.positionRows;
  const input = { ...request, positionRows, holdings: events ? active : request.holdings, eventRows: events?.filter(e => !admitted.has(e)) };
  const normalized = input.holdings.flatMap(holding => {
    const exact = input.positionRows.filter(row => row.assetId === holding.id && (!row.account || row.account === holding.account));
    const candidates = exact.length ? exact : input.positionRows.filter(row => !row.assetId && row.account === holding.account && (
      (row.legacyAssetId && row.legacyAssetId === holding.legacyBase44Id) ||
      (normalizeTicker(row.ticker) && normalizeTicker(row.ticker) === normalizeTicker(holding.ticker))
    ));
    if (candidates.length !== 1) return [];
    const row = candidates[0];
    const price = toNumber(row.unitPrice) ?? toNumber(row.closePrice) ?? toNumber(row.currentPrice);
    const fx = holding.currency === 'KRW' ? 1 : toNumber(row.fxRate) ?? toNumber(row.previousFxRate);
    if (price === null || price <= 0 || fx === null || fx <= 0) return [];
    return [{ ...row, quantity: holding.quantity, marketValueKrw: holding.quantity * price * fx }];
  });
  const snapshots = buildDailyPositionMovement({ ...input, positionRows: normalized, eventRows: [], selectedAccount: 'all' });
  const closes = buildPreviousCloseMovement({ holdings: input.holdings, priceRows: input.priceRows, referenceDate: input.baselineDate, usdKrwRate: input.usdKrwRate, movementCycle: input.movementCycle });
  // Keep a common source for all rows, rather than silently mixing periods.
  const selected = snapshots.contributionRows.length ? snapshots : closes;
  // A legacy fixed KRW balance can be part of valueKrw without known exposed
  // quantity. Its unexplained amount is not a price/FX return.
  let comparable = selected.contributionRows;
  const issues = new Map<string, PortfolioMovementExclusionReason>();
  const localPurchases = new Map<string, NonNullable<PortfolioMovementExclusion['localPurchases']>>();
  if (input.eventRows !== undefined) {
    const scoped = new Map<string, PortfolioMovementEventInput[]>();
    for (const event of input.eventRows) {
      if (event.eventDate !== input.movementCycle.snapshotDate) continue;
      if (!event.movementEvidence && !['buy', 'sell', 'split'].includes(event.eventType)) continue;
      const unknownIdentity = !event.assetId && !event.legacyAssetId && !normalizeTicker(event.ticker) && !event.assetName;
      const matches = input.holdings.filter(holding => unknownIdentity ?
        !event.account || event.account === holding.account : eventMatchesHolding(event, holding, 'all'));
      for (const holding of matches) {
        if (event.eventType === 'ledger_evidence_unavailable') issues.set(holding.id, 'incomplete_trade_attribution');
        else if (matches.length > 1 || unknownIdentity) issues.set(holding.id, 'ambiguous_trade_identity');
        else scoped.set(holding.id, [...(scoped.get(holding.id) ?? []), event]);
      }
    }
    comparable = [];
    for (const holding of input.holdings) {
      if (issues.has(holding.id) || !isPortfolioMovementEligibleHolding(holding)) continue;
      const snapshots = input.positionRows.filter(snapshot => positionSnapshotMatchesHolding(snapshot, holding));
      if (snapshots.length > 1 || snapshots.some(snapshot =>
          input.holdings.filter(candidate => positionSnapshotMatchesHolding(snapshot, candidate)).length > 1)) {
        issues.set(holding.id, 'ambiguous_baseline_identity');
        continue;
      }
      const snapshot = snapshots[0];
      const trades = scoped.get(holding.id);
      if (trades?.length) {
        const movement = currentExecutionContribution(holding, snapshot, trades, input.usdKrwRate, input.movementCycle);
        if (typeof movement === 'string') {
          issues.set(holding.id, movement);
          if (['missing_current_fx', 'missing_trade_fx', 'missing_baseline_fx', 'missing_baseline_snapshot'].includes(movement)) {
            const local = currentLocalPurchaseMovement(holding, snapshot, trades, input.movementCycle);
            if (local) localPurchases.set(holding.id, local);
          }
        } else comparable.push(movement);
        continue;
      }
      const unchanged = selected.contributionRows.find(row => row.holdingId === holding.id);
      if (snapshot && !unchanged) {
        const known = currentExecutionContribution(holding,snapshot,[],input.usdKrwRate,input.movementCycle);
        if (typeof known !== 'string' && known.grossOnly) comparable.push(known);
        continue;
      }
      if (!snapshot || toNumber(snapshot.quantity) === null) {
        issues.set(holding.id, 'missing_baseline_snapshot');
        continue;
      }
      if (!unchanged) continue;
      // Repricing today's quantity at yesterday's close must not hide an
      // observed change of quantity for which no comparable fill was found.
      const quantity = toNumber(snapshot?.quantity);
      const value = toNumber(snapshot?.marketValueKrw);
      if (quantity !== null && Math.abs(quantity - holding.quantity) > SHARE_RECONCILIATION_TOLERANCE ||
          value !== null && Math.abs(value - unchanged.previousValueKrw) > Math.max(.01, value * 1e-10)) {
        issues.set(holding.id, 'incomplete_trade_attribution');
        continue;
      }
      comparable.push(unchanged);
    }
  }
  const rows = [...comparable.filter(r => r.priceChangeKrw !== null && r.fxChangeKrw !== null || r.grossOnly), ...exits.rows];
  const decomposed = rows.length > 0 && rows.every(r => r.priceChangeKrw !== null && r.fxChangeKrw !== null);
  const previous = rows.reduce((sum, row) => sum + row.previousValueKrw, 0);
  const change = rows.reduce((sum, row) => sum + row.changeKrw, 0);
  const excludedCount = input.holdings.length - (rows.length - exits.rows.length) + exits.exclusions.length;
  const includedIds = new Set(rows.map(row => row.holdingId));
  const exclusions: PortfolioMovementExclusion[] = input.holdings.filter(holding => !includedIds.has(holding.id)).map(holding => {
    const recorded = selected.exclusions.find(row => row.subject !== 'aggregate' && row.holdingId === holding.id);
    if (recorded && !issues.has(holding.id)) return recorded;
    const ticker = normalizeTicker(holding.ticker);
    const reason = issues.get(holding.id) ?? (!ticker || ticker === '-' ? 'missing_quoted_instrument'
      : !isPortfolioMovementEligibleHolding(holding) ? 'unsupported_asset_type'
      : selected.reason === 'missing_previous_close_fallback' ? 'missing_previous_close_fallback'
      : 'missing_comparison_evidence');
    return { subject: 'holding', reason, source: selected.source, holdingId: holding.id, snapshotId: null,
      ticker: holding.ticker, assetName: holding.name, account: holding.account, currency: holding.currency, valueKrw: holding.valueKrw,
      ...(localPurchases.has(holding.id) ? { localPurchases: localPurchases.get(holding.id) } : {}) };
  });
  exclusions.push(...exits.exclusions);
  const tradeFlow = rows.reduce((sum, r) => sum + r.tradeFlowKrw, 0);
  const rawChange = rows.length && (events || rows.every(r => r.source === 'daily_position_snapshot'))
    ? change + tradeFlow : null;
  return { basis: input.eventRows === undefined ? 'current_quantity_price_fx' : 'execution_adjusted_price_fx', changeKrw: rows.length ? change : null,
    priceChangeKrw: decomposed ? rows.reduce((sum, row) => sum + row.priceChangeKrw!, 0) : null,
    fxChangeKrw: decomposed ? rows.reduce((sum, row) => sum + row.fxChangeKrw!, 0) : null,
    ...(events?.some(e => e.estimatedFx) ? { estimatedFx: true } : {}),
    returnPct: rows.length && (!events || !excludedCount) && previous > 0 ? change / previous * 100 : null,
    previousValueKrw: rows.length ? previous : null, includedCount: rows.length, excludedCount,
    partial: excludedCount > 0, valuationChangeKrw: rawChange, quantityChangeKrw: rawChange === null ? null : tradeFlow,
    rows, exclusions };
}
