import type { assets, dailyPositionSnapshots } from "../db/schema";
import type { CurrentHoldingMovement } from "./current-holding-movement";
import type { DashboardHolding } from "./portfolio-dashboard";
import { currentManualGold } from "./market-data/current-manual-gold.ts";
import { isKrxGoldManualAssetCandidate, MANUAL_ASSET_PRICE_POLICY } from "./market-data/manual-asset-price.ts";
import { toNumber } from "./portfolio-math.ts";

type Position = typeof dailyPositionSnapshots.$inferSelect;
type Asset = typeof assets.$inferSelect;
type ManualMark = {
  holdingId: string; name: string; priceAsOf: string; previousValueKrw: number; valueKrw: number;
  canEditGoldPrice?: true;
};
const sameAmount = (a: number, b: number) => Math.abs(a - b) <= 0.01;
const closeSource = "varda_manual_daily_snapshot";

function recordedManualTime(holding: DashboardHolding, row: Position, asset: Asset, cycleStart: Date, now: Date) {
  if (row.priceBasis !== "manual_current" || holding.currency !== "KRW" || toNumber(row.fxRate) !== 1 ||
      !(holding.currentPrice > 0) || toNumber(row.unitPrice ?? row.currentPrice) !== holding.currentPrice ||
      (row.currentPrice != null && toNumber(row.currentPrice) !== holding.currentPrice)) return null;
  if (holding.priceSource === MANUAL_ASSET_PRICE_POLICY.source &&
      holding.priceQuoteType === MANUAL_ASSET_PRICE_POLICY.quoteType &&
      holding.priceStatus === MANUAL_ASSET_PRICE_POLICY.status && row.priceSource === holding.priceSource &&
      holding.priceAsOf && Date.parse(holding.priceAsOf) < cycleStart.getTime()) return holding.priceAsOf;
  // Legacy gold may have no price timestamp. Only the same owner's dated,
  // unchanged saved manual mark can corroborate that current input.
  if (asset.priceAsOf || !asset.currentPrice || !row.capturedAt || !(asset.updatedAt <= row.capturedAt)) return null;
  return currentManualGold({ ...asset, currentPrice: asset.currentPrice }, [row], now)?.manualRecordedAt ?? null;
}

/** Keep the quoted P&L separate. A carried valuation may extend the denominator
 * only after every opening position and account total have been reconciled. */
export function reconcileManualCarryWithClose(input: {
  holdings: readonly DashboardHolding[]; positions: readonly Position[]; movement: CurrentHoldingMovement;
  closingRows: readonly {account: string; snapshotDate: string; source: string | null; totalMarketValue: string | number | null}[];
  accounts: readonly string[]; assets: readonly Asset[]; now: Date;
  cutoffDate: string; cycleStart: Date; hasCycleEvents: boolean;
  tradedAssetIds: readonly (string | null | undefined)[];
}) {
  const { holdings, positions, movement, cutoffDate, tradedAssetIds } = input;
  if (!movement.excludedCount || movement.exclusions.length !== movement.excludedCount ||
      !movement.includedCount || movement.changeKrw === null || movement.previousValueKrw === null ||
      movement.basis !== "execution_adjusted_price_fx" || movement.quantityChangeKrw == null ||
      input.hasCycleEvents !== !!tradedAssetIds.length) return null;
  if (movement.exclusions.some(row => row.subject !== "holding" ||
      !["missing_quoted_instrument", "manual_valuation_not_updated_in_cycle"].includes(row.reason))) return null;
  const excluded = new Set(movement.exclusions.map(row => row.holdingId));
  const flows = new Map(movement.rows.map(r => [r.holdingId, r]));
  if (flows.size !== movement.includedCount ||
      tradedAssetIds.some(id => !id || !flows.has(id) || excluded.has(id))) return null;

  const byAsset = new Map(positions.map(row => [row.assetId, row]));
  const assetsById = new Map(input.assets.map(asset => [asset.id, asset]));
  const priorByAccount = new Map(input.accounts.map(account => [account, 0]));
  if (byAsset.size !== positions.length || priorByAccount.size !== input.accounts.length ||
      new Set(holdings.map(row => row.id)).size !== holdings.length) return null;
  for (const row of positions) {
    const previous = toNumber(row.marketValueKrw);
    if (row.source !== closeSource || row.snapshotDate !== cutoffDate || !priorByAccount.has(row.account) ||
        previous === null || previous < 0) return null;
    priorByAccount.set(row.account, priorByAccount.get(row.account)! + previous);
  }
  const closes = input.closingRows.filter(row => row.snapshotDate === cutoffDate && row.source === closeSource);
  if (closes.length !== priorByAccount.size) return null;
  let previousValueKrw = 0;
  for (const row of closes) {
    const amount = toNumber(row.totalMarketValue);
    const prior = priorByAccount.get(row.account);
    if (amount === null || amount < 0 || prior === undefined || !sameAmount(prior, amount)) return null;
    previousValueKrw += amount;
    priorByAccount.delete(row.account);
  }
  if (previousValueKrw <= 0) return null;

  const manualMarks: ManualMark[] = [];
  let valueKrw = 0, manualValueKrw = 0;
  for (const holding of holdings) {
    const row = byAsset.get(holding.id);
    const previous = toNumber(row?.marketValueKrw);
    if (!(holding.quantity > 0) || !(holding.valueKrw >= 0) ||
        (row && (row.account !== holding.account || row.accountId !== holding.accountId ||
          row.currency !== holding.currency))) return null;
    if (excluded.has(holding.id)) {
      const asset = assetsById.get(holding.id);
      if (!row || !asset || previous === null || previous <= 0 || toNumber(row.quantity) !== holding.quantity ||
          !sameAmount(holding.quantity * holding.currentPrice, previous) || !sameAmount(previous, holding.valueKrw)) return null;
      const priceAsOf = recordedManualTime(holding, row, asset, input.cycleStart, input.now);
      if (!priceAsOf) return null;
      manualMarks.push({ holdingId: holding.id, name: holding.name, priceAsOf, previousValueKrw: previous, valueKrw: holding.valueKrw,
        ...(asset.currentPrice != null && isKrxGoldManualAssetCandidate({ ...asset, accountCode: asset.account })
          ? { canEditGoldPrice: true } : {}) });
      manualValueKrw += previous;
    } else {
      const flow = flows.get(holding.id);
      if (!flow || flow.closed || (!row && !tradedAssetIds.includes(holding.id)) ||
          !sameAmount(flow.previousValueKrw, previous ?? 0) ||
          !sameAmount(flow.previousValueKrw + flow.changeKrw + flow.tradeFlowKrw, holding.valueKrw)) return null;
      flows.delete(holding.id);
    }
    byAsset.delete(holding.id);
    valueKrw += holding.valueKrw;
  }
  // Closed positions, new purchases and round trips use the same verified
  // executions as the quoted subtotal. Never classify them as manual marks.
  for (const [id, flow] of flows) {
    const row = byAsset.get(id);
    if (!flow.closed || !tradedAssetIds.includes(id) || (row && row.account !== flow.closed.account) ||
        !sameAmount(flow.previousValueKrw, toNumber(row?.marketValueKrw) ?? 0)) return null;
    byAsset.delete(id);
  }
  if (byAsset.size || manualMarks.length !== movement.excludedCount ||
      !sameAmount(movement.previousValueKrw + manualValueKrw, previousValueKrw) ||
      !sameAmount(valueKrw - previousValueKrw, movement.changeKrw + movement.quantityChangeKrw)) return null;
  return { cutoffDate, previousValueKrw, valueKrw, manualNames: manualMarks.map(mark => mark.name), manualMarks };
}
