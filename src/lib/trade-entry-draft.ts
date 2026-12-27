/** Unsubmitted input only. Pending operations use the separate immutable recovery log. */
export type TradeEntryDraft = { at: number; accountId: string; kind: "buy" | "sell"; fields: Record<string, string>; suspended?: { kind: "buy" | "sell"; fields: Record<string, string> } };
type StoragePort = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const prefix = "cairn:trade-entry:v1:";
export function tradeEntryStorage(): StoragePort | null { try { return typeof sessionStorage === "undefined" ? null : sessionStorage; } catch { return null; } }
export function tradeEntryKey(sessionKey: string, hint: { accountId?: string; assetId?: string; action?: string }) {
  if (!/^[a-f0-9]{64}$/.test(sessionKey)) return null;
  return `${prefix}${sessionKey}:${hint.accountId ?? "all"}:${hint.assetId ?? "new"}:${hint.action ?? "any"}`;
}
export function readTradeEntry(storage: StoragePort | null, key: string | null, now = Date.now()): TradeEntryDraft | null {
  if (!key || !storage) return null;
  try {
    const draft = JSON.parse(storage.getItem(key) ?? "null");
    if (!draft) return null;
    if (!Number.isFinite(draft.at) || now < draft.at || now - draft.at > 86400000 || !["buy", "sell"].includes(draft.kind) || typeof draft.accountId !== "string" || !draft.fields || typeof draft.fields !== "object" || Array.isArray(draft.fields) || Object.values(draft.fields).some(value => typeof value !== "string") || JSON.stringify(draft).length > 16000) { storage.removeItem(key); return null; }
    if (draft.suspended && (!["buy", "sell"].includes(draft.suspended.kind) || !draft.suspended.fields || typeof draft.suspended.fields !== "object" || Array.isArray(draft.suspended.fields) || Object.values(draft.suspended.fields).some(value => typeof value !== "string") || draft.suspended.fields.replaces)) { storage.removeItem(key); return null; }
    return draft;
  } catch { return null; }
}
export function saveTradeEntry(storage: StoragePort | null, key: string | null, draft: TradeEntryDraft) {
  if (!key || !storage) return false;
  try { const value = JSON.stringify(draft); if (value.length > 16000) return false; storage.setItem(key, value); return true; } catch { return false; }
}
export function clearTradeEntry(storage: StoragePort | null, key: string | null) { if (key) try { storage?.removeItem(key); } catch { /* The pending-operation log remains authoritative. */ } }

/** Called only after the immutable recovery log is verified. A correction may
 * have displaced an unrelated, unfinished trade in the same storage slot. */
export function detachSubmittedTradeEntry(storage: StoragePort | null, key: string | null,
  submitted: Pick<TradeEntryDraft, "accountId" | "kind" | "fields">) {
  if (!storage || !key) return;
  const draft = readTradeEntry(storage, key);
  if (!draft || draft.accountId !== submitted.accountId || draft.kind !== submitted.kind ||
      Object.keys(draft.fields).length !== Object.keys(submitted.fields).length ||
      Object.entries(draft.fields).some(([name, value]) => submitted.fields[name] !== value)) return;
  const next = draft.suspended ? JSON.stringify({
    at: draft.at, accountId: draft.accountId, kind: draft.suspended.kind, fields: draft.suspended.fields,
  }) : null;
  try {
    if (next === null) storage.removeItem(key);
    else storage.setItem(key, next);
    if (storage.getItem(key) !== next) throw new Error();
  } catch { throw new Error("recovery_storage_unavailable"); }
}
