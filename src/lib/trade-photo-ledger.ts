import type { ExistingPhotoFillTrade } from './trade-photo-fill';
import type { TradeImportContext } from './trade-photo-import';

/** The quick ledger only displays 100 trades across all accounts. Fetch
 * the bounded import history only on explicit application of a photo. */
export async function readPhotoFillHistory(accountId: string, sessionKey: string, sequence: number, signal: AbortSignal): Promise<ExistingPhotoFillTrade[]> {
  const response = await fetch("/api/portfolio/ledger?view=import&accountId=" + encodeURIComponent(accountId), {
    cache: "no-store", credentials: "same-origin", signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  });
  if (!response.ok) throw new Error("history_not_loaded");
  const context = await response.json() as TradeImportContext;
  if (context.sessionKey !== sessionKey || context.scopeAccountId !== accountId || !context.canWrite ||
      context.accounts.find(account => account.id === accountId && account.active !== false)?.state?.sequence !== sequence)
    throw new Error("account_changed");
  if (!context.complete) throw new Error("incomplete_history");
  return context.entries.flatMap(entry => {
    if (entry.accountId !== accountId || (entry.type !== "buy" && entry.type !== "sell") || !entry.assetId || !entry.quantity) return [];
    return [{ assetId: entry.assetId, side: entry.type, date: entry.date, at: entry.dateOnly ? undefined : entry.at,
      quantity: entry.quantity, price: entry.price, executionTotal: entry.executionTotal }];
  });
}

type RecordedTrade = { accountId: string; event: {
  type: string; at: string; assetId?: string; quantity?: string; currency?: string;
  price?: string; executionTotal?: { amount: string; currency: string };
  executionUnitPrice?: { amount: string; currency: string };
  dateEvidence?: { reportedDate: string };
} };

/** Compare only this authenticated account's known execution evidence. Cash
 * settlement amounts in another currency are not execution consideration. */
export function existingPhotoFillTrades(trades: readonly RecordedTrade[], accountId: string): ExistingPhotoFillTrade[] {
  return trades.flatMap(({ accountId: owner, event }) => {
    if (owner !== accountId || !['buy', 'sell'].includes(event.type) || !event.assetId || !event.quantity || !Number.isFinite(Date.parse(event.at))) return [];
    return [{ assetId: event.assetId, side: event.type as 'buy' | 'sell',
      date: event.dateEvidence?.reportedDate ?? new Date(Date.parse(event.at) + 9 * 3600000).toISOString().slice(0, 10),
      at: event.dateEvidence ? undefined : event.at,
      quantity: event.quantity,
      price: event.price ?? (event.executionUnitPrice?.currency === event.currency ? event.executionUnitPrice?.amount : undefined),
      executionTotal: event.executionTotal?.currency === event.currency ? event.executionTotal?.amount : undefined,
    }];
  });
}
