import { isKrxGoldManualAssetCandidate, MANUAL_ASSET_PRICE_POLICY, parseManualAssetPriceInput } from "../market-data/manual-asset-price.ts";
import type { PortfolioStructureResult } from "../portfolio-structure";
import type { SimulationOwnerInputCandidate } from "../shared-domain/simulation-owner-input-candidate";

/** Check the actual scoped holding before the candidate drops its price provenance.
 * A missing source or timestamp cannot be corroborated by this read. */
export function verifiedSimulationManualGold(
  portfolio: Pick<PortfolioStructureResult, "holdingRows">,
  candidate: Pick<SimulationOwnerInputCandidate, "instruments">,
  now: Date,
) {
  const gold = candidate.instruments.find(row => row.classification === "physical_commodity_position");
  if (!gold) return false;
  const holdings = portfolio.holdingRows.filter(row => isKrxGoldManualAssetCandidate({ ...row, accountCode: row.account }));
  const row = holdings[0];
  return holdings.length === 1 && row.priceSource === MANUAL_ASSET_PRICE_POLICY.source &&
    row.priceEvidenceSource === "asset_current_price_fallback" &&
    !!row.priceAsOf && Date.parse(row.priceAsOf) <= now.getTime() &&
    parseManualAssetPriceInput(String(row.currentPrice)).ok &&
    Number.isFinite(row.quantity) && row.quantity > 0 &&
    row.quantity * row.currentPrice === row.currentValueKrw && row.currentValueKrw === gold.currentValueKrw;
}
