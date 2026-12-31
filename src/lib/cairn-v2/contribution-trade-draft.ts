import { Decimal, type Currency } from "../money.ts";
import { SHARE_QUANTITY } from "../share-quantity.ts";
import type { ContributionOrderKind } from "./contribution-order-plan";

/** Ephemeral origin metadata. Never parse this from a URL or use it as
 * execution evidence. A plan can contain two separate buys of one holding. */
export type ContributionTradeDraft = {
  key: string;
  phase: "sale" | "immediate" | "settlement";
  currency: Currency;
  unit: "share" | "gram";
  rule: ContributionOrderKind;
  quantity: string | number | null;
  principalMinor?: number;
};

export function plannedTradeFields(draft: ContributionTradeDraft, selection: {
  accountId: string; assetId: string; action: string; currency: string; unit: "share" | "gram";
}): Record<string,string> | null {
  if (draft.key !== selection.accountId + ":" + selection.assetId ||
      draft.currency !== selection.currency || draft.unit !== selection.unit ||
      selection.action !== (draft.phase === "sale" ? "sell" : "buy")) return null;
  const fields: Record<string,string> = {allocationPhase:draft.phase};
  if (draft.quantity != null) {
    try {
      const exact = Decimal.from(draft.quantity).toExactString();
      if (!SHARE_QUANTITY.test(exact) || Number(exact) <= 0) return null;
      fields.quantity = exact;
    } catch { return null; }
  } else if (draft.rule !== "fractional-amount" || draft.phase === "sale") return null;
  if (draft.unit === "share" && (draft.rule !== "whole" || fields.quantity?.includes("."))) {
    fields.tradeKind = "fractional";
    // USD principal converted at a valuation rate is not a KRW order budget.
    if (draft.rule === "fractional-amount" && draft.currency === "KRW" && draft.phase !== "sale" &&
        draft.principalMinor != null && Number.isSafeInteger(draft.principalMinor) && draft.principalMinor > 0) {
      fields.orderAmountKrw = String(draft.principalMinor);
    }
  }
  return fields;
}
