import { isFinalizedKisPriceEvidence } from "../shared-domain/market-data/kis-history-finalization.ts";

/** Only the original KIS daily bar, received after its NY date ended,
 * qualifies as a US official close. Other sources keep their own admission rules. */
export function allowsSnapshotCloseReceipt(row: {
  market: string; currency: string;
  ticker: string; priceDate: string; source: string | null; providerSymbol: string | null;
  providerExchange: string | null; fetchedAt: Date | null;
}, asOf: Date) {
  if (row.market !== "us" || !row.source?.toLowerCase().startsWith("kis")) return true;
  const source = /^kis_overseas_dailyprice:(NAS|NYS|AMS)(:raw_v2)?$/.exec(row.source);
  return !!source && row.currency === "USD" && row.providerSymbol === row.ticker &&
    source[1] === row.providerExchange && !!row.fetchedAt && row.fetchedAt <= asOf &&
    isFinalizedKisPriceEvidence(row, row.fetchedAt);
}
