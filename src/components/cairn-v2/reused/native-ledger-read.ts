import type { NativeMutation, NativeStoredAccount } from "@/db/queries/native-portfolio-ledger";
import { resolveTradeRecordSelection, type TradeRecordHint } from "@/lib/trade-record-intent";
import { readTradeEntry, tradeEntryKey, tradeEntryStorage } from "@/lib/trade-entry-draft";
import { restoreTradeFields } from "@/lib/ledger-form-draft";

export type LedgerAccount = NativeStoredAccount & {
  active?: boolean;
  assets: (NativeStoredAccount["assets"][number] & { name?: string; ticker?: string })[];
};
export type LedgerData = {
  serverNow: string;
  sessionKey: string;
  accounts: LedgerAccount[];
  canWrite: boolean;
  ordering?: { id:string; accountId:string; type:string; at:string }[];
  trades?: { id:string; accountId:string; event: NonNullable<NativeMutation["event"]> }[];
};

export type LedgerReceipt = { accountId: string; sequence: number; revision?: number };

/** The initial read may have raced a timed-out write. A receipt only
 * establishes freshness for its own account, never an aggregate sequence. */
export function ledgerIncludesReceipt(data: LedgerData, receipt: LedgerReceipt) {
  const account = data.accounts.find(row => row.id === receipt.accountId);
  return !!account?.state && account.state.sequence >= receipt.sequence &&
    (receipt.revision == null || (account.revision ?? 0) >= receipt.revision);
}

/** A read is owned by one mounted form. Never reuse an authenticated response
 * across forms or across the write that invalidated it. */
export async function readLedger(signal: AbortSignal): Promise<LedgerData> {
  const response = await fetch("/api/portfolio/ledger", {
    cache: "no-store", credentials: "same-origin",
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
  });
  if (response.status === 401 || response.status === 403) throw new Error("sign_in_required");
  const body = await response.json();
  if (body?.error === "account_changed") throw new Error("account_changed");
  if (!response.ok || typeof body?.sessionKey !== "string" || !Array.isArray(body.accounts)) {
    throw new Error("ledger_read_failed");
  }
  return body;
}

export function resolveLedgerSelection(data: LedgerData, hint: TradeRecordHint) {
  return resolveTradeRecordSelection(data.accounts, {
    ...hint, accountId: hint.accountId ?? (hint.assetId
      ? data.accounts.find(row => row.assets.some(asset => asset.id === hint.assetId))?.id
      : data.accounts.find(row => row.active !== false)?.id),
  });
}

export function initialLedgerDraft(data: LedgerData, hint: TradeRecordHint, selectedId: string, newInstrument: boolean) {
  const draft = readTradeEntry(tradeEntryStorage(), tradeEntryKey(data.sessionKey, hint));
  if (!draft || (hint.accountId && draft.accountId !== hint.accountId) ||
      (hint.assetId && draft.fields.assetId !== hint.assetId && draft.suspended?.fields.assetId !== hint.assetId)) {
    return null;
  }
  const account = data.accounts.find(row => row.id === draft.accountId && row.active !== false);
  const unselected = !draft.fields.assetId && !draft.fields.replaces && !hint.assetId && !newInstrument &&
    selectedId === draft.accountId;
  if (!account || (!unselected && draft.fields.assetId !== "new" &&
      !account.assets.some(asset => asset.id === draft.fields.assetId))) return null;
  return {
    ...draft, fields: { ...restoreTradeFields(draft.fields), afterEventId: "" },
    suspended: draft.suspended ? {
      kind: draft.suspended.kind, fields: restoreTradeFields(draft.suspended.fields), accountId: draft.accountId,
    } : null,
  };
}
