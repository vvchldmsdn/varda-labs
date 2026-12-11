type Position = {
  key: string; name: string; ticker: string; market?: string | null; nativeCurrency?: string | null;
  account: string | null; weight: number | null; target: number | null; gold: boolean;
};
export type Listing = "domestic" | "overseas" | "gold" | "unknown";
const listings: Listing[] = ["overseas", "domestic", "gold", "unknown"];

function listingOf(position: Position): Listing {
  if (position.gold) return "gold";
  switch (position.market?.toLowerCase()) {
    case "korea": return "domestic";
    case "us": return "overseas";
    default: return "unknown";
  }
}

/** Display projection of the already admitted weights. A missing target or weight stays unknown. */
export function researchAllocation(positions: readonly Position[], complete = true) {
  const grouped = new Map<string, { key: string; name: string; share: number }>();
  const marketWeights = new Map<Listing, number>();
  const differences: { key: string; name: string; account: string | null; difference: number; target: number; share: number }[] = [];
  for (const position of positions) {
    const share = position.weight;
    if (share === null || !Number.isFinite(share) || share < 0) continue;
    const market = listingOf(position);
    const key = position.ticker && position.market && position.nativeCurrency
      ? JSON.stringify([position.market, position.nativeCurrency, position.ticker.toUpperCase()])
      : position.key;
    const existing = grouped.get(key);
    if (existing) existing.share += share;
    else grouped.set(key, { key, name: position.name, share });
    marketWeights.set(market, (marketWeights.get(market) ?? 0) + share);
    if (complete && position.target !== null && Number.isFinite(position.target)) {
      differences.push({ key: position.key, name: position.name, account: position.account, share, target: position.target, difference: share - position.target });
    }
  }
  const holdings = [...grouped.values()].filter(item => item.share > 0).sort((a, b) => b.share - a.share || a.key.localeCompare(b.key));
  const top = holdings.slice(0, 3);
  const markets = listings.map(key => ({ key, share: marketWeights.get(key) ?? 0 })).filter(item => item.share > 0).sort((a, b) => b.share - a.share);
  differences.sort((a, b) => Math.abs(b.difference) - Math.abs(a.difference) || a.key.localeCompare(b.key));
  return { top, topShare: top.reduce((sum, item) => sum + item.share, 0), remainder: holdings.slice(3).reduce((sum, item) => sum + item.share, 0), markets, differences: differences.slice(0, 3) };
}
