import type { LedgerAccount } from "./native-ledger-read";
import type { TradeEntryDraft } from "@/lib/trade-entry-draft";

type Fields = TradeEntryDraft["fields"];
export type ParkedEntry = TradeEntryDraft & { sessionKey: string; unit: string; switchedSide?: boolean };

function currency(account: LedgerAccount, fields: Fields) {
  return account.assets.find(asset => asset.id === fields.assetId)?.currency ?? fields.currency;
}

function sameInstrument(previous: Fields, next: Fields) {
  if (previous.assetId !== next.assetId) return false;
  return next.assetId !== "new" || (previous.ticker === next.ticker &&
    previous.assetType === next.assetType && previous.currency === next.currency);
}

/** Only unfinished, unsubmitted entries are switched. The active draft is
 * persisted separately. Never turn a correction or a confirmed order into a
 * suggestion for a different instrument, account, or currency. */
export function switchTradeEntry(
  parked: ParkedEntry[], sessionKey: string, kind: "buy" | "sell",
  account: LedgerAccount, previous: Fields, edited: boolean,
  destination: LedgerAccount, next: Fields, destinationKind = kind,
) {
  const now = Date.now();
  const sameAccount = destination.id === account.id;
  const switchedSide = kind !== destinationKind;
  if (previous.replaces || (!switchedSide && sameAccount && sameInstrument(previous, next))) return next;
  for (let index = parked.length - 1; index >= 0; index--) {
    const entry = parked[index];
    if (entry.sessionKey !== sessionKey || now - entry.at > 86_400_000 || entry.at > now ||
        (entry.accountId === account.id && entry.kind === kind && sameInstrument(entry.fields, previous))) {
      parked.splice(index, 1);
    }
  }
  if (edited && account.state) {
    // Bound the per-form list, including partial symbols entered by hand.
    if (parked.length>=32) parked.pop();
    parked.unshift({
      sessionKey, at: now, accountId: account.id, kind, unit: currency(account, previous), switchedSide,
      fields: { ...previous, afterEventId: "", notInOpening: "" },
    });
  }
  if (!destination.state || destination.active === false) return next;
  const index = parked.findIndex(entry => {
    if (entry.kind !== destinationKind || entry.accountId !== destination.id) return false;
    const asset = entry.fields.assetId;
    if (asset && asset !== "new" && !destination.assets.some(row => row.id === asset)) return false;
    if (entry.unit !== currency(destination, entry.fields)) return false;
    // Changing sides restores the last explicit side draft only. Other
    // instruments wait for the user to select that instrument again.
    if (switchedSide) return entry.switchedSide === true;
    if (!sameAccount) return true;
    if (asset === "new" && next.assetId === "new" && previous.assetId !== "new") return true;
    return sameInstrument(entry.fields, next);
  });
  return index < 0 ? next : parked.splice(index, 1)[0].fields;
}
