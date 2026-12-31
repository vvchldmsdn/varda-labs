import { eligibleEffectTrade, type EffectTrade, type SavedContributionEffect } from "../contribution-effect.ts";

export type ContributionBrief = {
  scope: string;
  effectId: string;
  recorded: number | null;
  total: number | null;
};

/** Saved comparisons contain alternative allocations. Only present a fraction
 * when both visible alternatives cover exactly the same instruments. */
export function contributionBrief(accountId: string, saved: SavedContributionEffect, trades: readonly EffectTrade[]): ContributionBrief {
  const {document, tradeIds} = saved;
  if (document.version !== "contribution_effect_v1" || accountId !== document.accountId ||
      document.comparison.status !== "ready" || !Array.isArray(tradeIds)) throw new Error("invalid_allocation");
  const result: ContributionBrief = {scope:"account:" + accountId, effectId:saved.id, recorded:null, total:null};
  const linked = new Set(tradeIds);
  const effective = trades.filter(trade => linked.has(trade.id) && eligibleEffectTrade(document, trade));
  // Corrections or deletions may invalidate a saved link. Don't silently count
  // a missing event as zero and don't count multiple fills as multiple assets.
  if (linked.size !== tradeIds.length || new Set(effective.map(t => t.id)).size !== linked.size) return result;
  const assets = new Set(effective.map(trade => trade.assetId));
  result.recorded = assets.size;
  const {ratio, adjusted} = document.comparison;
  const planned = new Set<string>();
  for (const key of new Set([...Object.keys(ratio.amounts), ...Object.keys(adjusted.amounts)])) {
    const left = ratio.amounts[key] ?? 0, right = adjusted.amounts[key] ?? 0;
    if (!Number.isFinite(left) || !Number.isFinite(right) || (left > 0) !== (right > 0)) return result;
    if (left > 0) {
      const asset = document.quotes.find(row => row.key === key)?.assetId;
      if (!asset) return result;
      planned.add(asset);
    }
  }
  if (planned.size && [...assets].every(id => planned.has(id))) result.total = planned.size;
  return result;
}
