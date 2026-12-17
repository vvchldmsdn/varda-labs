import "server-only";
import { cache } from "react";
import { sqlClient } from "@/db/client";
import type { TenantContext } from "@/lib/session-resolver-contract";
import { readNativeLedger } from "./native-portfolio-ledger";
import { investmentKrwEvidence } from "../../lib/native-investment-basis";
import { projectWithOpeningReview } from "../../lib/reviewed-opening-cost";
import { TRADE_REFERENCE_AGE_MS } from "../../lib/native-execution";
import type { FxEvidence } from "../../lib/currency-valuation";

/** Only existing effective owner ledger and stored historical FX. No provider,
 * write, collection, current-FX fallback or client-supplied owner identity. */
export const loadNativeInvestmentBasis = cache(async (
  tenant: TenantContext, asOf?: string, inclusive = false, accountId?: string, allowPartialAccounts = false,
) => {
  const ledger = await readNativeLedger(tenant, accountId, { includeSnapshots: false, includeOpeningReview: true });
  if (!ledger.accountsComplete || !ledger.entriesComplete) throw new Error("investment_history_incomplete");
  const at = asOf ?? new Date().toISOString();
  const accounts = ledger.accounts.flatMap(account => {
    if (!account.state) return [];
    try {
      const projected = projectWithOpeningReview(account, ledger.entries, ledger.reviews, { asOf, boundary: inclusive ? "inclusive" : "before" });
      return projected ? [{ accountId: account.id, ledgerSequence: account.state.sequence, projected }] : [];
    } catch (error) {
      // The dashboard checks every selected native account against this result.
      if (!allowPartialAccounts) throw error;
      return [];
    }
  });
  // Include acquisition dates even if the last sale consumed every lot.
  // Each lot enters through an opening, a cost correction or a purchase.
  const times = new Set<string>();
  for (const { projected } of accounts) {
    for (const { data } of projected.entries) {
      const event = data.event;
      if (event.type === "opening") {
        for (const p of data.state.positions) {
          for (const lot of p.costLots ?? []) if (lot.currency === "USD") times.add(lot.at);
        }
      } else if (event.type === "cost_basis") {
        for (const lot of event.costLots) if (lot.currency === "USD") times.add(lot.at);
      } else if ((event.type === "buy" || event.type === "sell") &&
        (event.currency === "USD" || event.settlement?.currency === "USD")) {
        times.add(event.at);
      }
    }
  }
  const fx = await readNativeInvestmentFx([...times], at);
  return accounts.map(account => ({ accountId: account.accountId, ledgerSequence: account.ledgerSequence, ...investmentKrwEvidence(account.projected, fx, at),
    splits: account.projected.entries.flatMap(row => row.data.event.type === "split" ? [{
      id: row.id, assetId: row.data.event.assetId, at: row.data.event.at, reportedDate: row.data.event.dateEvidence?.reportedDate,
      ratio: row.data.event.ratio,
    }] : []),
  }));
});

/** Shared historical reference rates only. Callers resolve owner-scoped events
 * separately, so a revision worker can reuse its existing ledger read. */
export async function readNativeInvestmentFx(times: readonly string[], at: string): Promise<FxEvidence[]> {
  if (!times.length) return [];
  // A same-day ordering midpoint can lie after the live valuation. Bound
  // both ends by the observation clock. Admission is still per execution.
  const observed = Date.parse(at);
  let first = Infinity, last = -Infinity;
  for (const time of times) {
    const instant = Math.min(Date.parse(time), observed);
    first = Math.min(first, instant);
    last = Math.max(last, instant);
  }
  const from = new Date(first - TRADE_REFERENCE_AGE_MS).toISOString();
  const through = new Date(last).toISOString();
  const result = await sqlClient.query(`select usdkrw::text as rate,observed_at::text as "observedAt",fetched_at::text as "fetchedAt",source,rate_kind as kind
      from fx_rates where not is_sample and status='ok' and rate_kind='daily_reference'
        and observed_at >= $1::timestamptz and observed_at <= $2::timestamptz
      order by observed_at,fetched_at limit 5001`, [from, through]);
  if (result.length > 5000) throw new Error("investment_fx_scope_too_large");
  return result.map(row => ({ base: "USD", quote: "KRW", rate: String(row.rate), observedAt: String(row.observedAt), fetchedAt: String(row.fetchedAt), source: String(row.source ?? ""), kind: "daily_reference" }));
}
