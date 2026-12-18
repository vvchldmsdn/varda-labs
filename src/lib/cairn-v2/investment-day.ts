import { percentOrNull } from "../portfolio-math.ts";
import { todayChangeForHistory } from "./history-current.ts";
import type { BetaView } from "./read-contract.ts";

export type InvestmentDayScope = "full" | "estimated" | "partial" | "unavailable";

/** A reviewed balance is a cross-check, never proof of cash flows. Historical
 * charts deliberately retain the unadjusted balance difference. */
export function investmentDay(view: BetaView) {
  const d = view.domain;
  const history = todayChangeForHistory(view);
  const close = d?.manualCarryClose;
  // A reviewed close can coexist with a stored manual close. Require the
  // same endpoints even when the history chart prefers the reviewed source.
  const carry = close && history?.valueKrw != null && history.cutoffDate === close.cutoffDate &&
    Math.abs(history.previousValueKrw - close.previousValueKrw) <= .01 &&
    Math.abs(history.valueKrw - close.valueKrw) <= .01 ? close : null;
  const source = d && !["loading","unauthorized","unavailable"].includes(d.state) ? d.currentHoldingMovement : undefined;
  const market = history && source?.basis !== "execution_adjusted_price_fx" && !carry
    ? undefined : source;
  const partial = !!(market?.partial || market?.excludedCount);
  const changeKrw = market?.changeKrw ?? null;
  const subtotalReturnPct = percentOrNull(changeKrw, market?.previousValueKrw ?? null);
  const verified = history && changeKrw !== null && history.valueKrw != null &&
    (carry || !partial && market?.previousValueKrw != null && Math.abs(market.previousValueKrw - history.previousValueKrw) <= .01) &&
    Math.abs(history.valueKrw - history.previousValueKrw - changeKrw - (market?.quantityChangeKrw ?? 0)) <= .01;
  const review = verified ? { ...history, manualNames: carry?.manualNames ?? [] } : null;
  const manualMarks = review && carry ? carry.manualMarks : [];
  const scope: InvestmentDayScope = changeKrw === null ? "unavailable" : manualMarks.length ? "estimated"
    : partial ? "partial" : "full";
  const previousValueKrw = review?.previousValueKrw ?? market?.previousValueKrw ?? null;
  // The engine's nullable whole-portfolio rate remains separate from a rate
  // over just the included rows, including when their actual profit is zero.
  const returnPct = review ? percentOrNull(changeKrw, previousValueKrw)
    : partial ? subtotalReturnPct : market?.returnPct ?? null;
  return { market, review, changeKrw, returnPct, scope, previousValueKrw, manualMarks, subtotalReturnPct };
}
