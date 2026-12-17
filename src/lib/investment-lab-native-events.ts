import type { FxEvidence } from "./currency-valuation.ts";
import { datedExecution, TRADE_REFERENCE_AGE_MS } from "./native-execution.ts";
import { validateNativeDateEvidence, type NativeEvent } from "./native-portfolio-ledger.ts";
import { resolveSnapshotCycle } from "./snapshots/market-calendar.ts";
import type { InvestmentLabScopeEventCandidate } from "./investment-lab-analysis-scope.ts";

export const LAB_TRADE_FX_AGE_MS = TRADE_REFERENCE_AGE_MS;
export type LabNativeTradeIssue = "fx_missing" | "unsupported" | "opening_boundary";
export type LabNativeAmountBasis = "recorded_krw" | "reported_execution_krw" | "historical_fx";
export type LabNativeTrace =
  | { reason: LabNativeTradeIssue }
  | { basis: LabNativeAmountBasis };
export type LabEffectiveEvent = {
  accountId: string; account: string; sequence: number;
  event: NativeEvent | { type: "opening"; at: string };
  linkedAssetId: string | null; legacyAssetId: string | null; assetName: string | null;
  market: string | null; assetType: string | null;
};

/** The caller supplies only effective entries. Revisions are not transactions. */
export function projectLabNativeEvents(rows: readonly LabEffectiveEvent[], fx: readonly FxEvidence[], asOf = new Date().toISOString()): InvestmentLabScopeEventCandidate[] {
  const projected: InvestmentLabScopeEventCandidate[] = [];
  for (const row of rows) {
    const e = row.event;
    if (!e || !Number.isFinite(Date.parse(e.at))) throw new Error("lab_native_event_date_missing");
    // These changes do not move money across the invested-position boundary.
    if (["deposit","withdraw","exchange","transfer","dividend","fee","split","cost_basis"].includes(e.type)) continue;
    const trade = e.type === "buy" || e.type === "sell" ? e : null;
    if (trade) validateNativeDateEvidence(trade.at, trade.dateEvidence);
    const eventDate = trade?.dateEvidence?.reportedDate ?? resolveSnapshotCycle(new Date(e.at)).snapshotDate;
    let amountKrw: string | null = null;
    let nativeTrace: LabNativeTrace = { reason: e.type === "opening" ? "opening_boundary" : "unsupported" };
    if (trade && row.linkedAssetId === trade.assetId) {
      try {
        const execution = datedExecution(trade, fx, asOf);
        if (execution.grossKrw) {
          amountKrw = execution.grossKrw.toExactString();
          nativeTrace = { basis: execution.source === "daily_reference" ? "historical_fx" :
            execution.source === "legacy_gross" || execution.source === "reported_gross" ? "recorded_krw" : "reported_execution_krw" };
        } else if (trade.currency === "USD") nativeTrace = { reason: "fx_missing" };
      } catch {
        // Invalid or conflicting execution evidence stays blocked.
      }
    }
    projected.push({
      accountId: row.accountId, account: row.account, assetId: trade?.assetId ?? null,
      legacyAssetId: row.legacyAssetId, assetName: row.assetName,
      market: row.market, currency: trade?.currency ?? null, assetCurrency: trade?.currency ?? null, assetType: row.assetType,
      eventDate, eventType: trade?.type ?? e.type, sequence: row.sequence, amountKrw,
      // Only the validated amount crosses this boundary. The legacy engine's
      // quantity × price fallback must never bypass an unresolved native amount.
      quantityDelta: null, price: null, fxRate: null, isCorrection: false,
      nativeTrace,
    });
  }
  return projected;
}
