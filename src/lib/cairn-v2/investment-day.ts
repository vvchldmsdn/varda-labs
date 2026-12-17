import { percentOrNull } from "../portfolio-math.ts";
import { todayChangeForHistory } from "./history-current.ts";
import type { BetaView } from "./read-contract.ts";

/** A reviewed balance is a cross-check, never proof of cash flows. Historical
 * charts deliberately retain the unadjusted balance difference. */
export function investmentDay(view: BetaView) {
  const d = view.domain;
  const history = todayChangeForHistory(view);
  const source = d && !["loading","unauthorized","unavailable"].includes(d.state) ? d.currentHoldingMovement : undefined;
  const market = history && source?.basis !== "execution_adjusted_price_fx" && !history.manualNames.length
    ? undefined : source;
  const partial = !!(market?.partial || market?.excludedCount);
  const changeKrw = market?.changeKrw ?? null;
  const carried = !!history?.manualNames.length;
  const verified = history && changeKrw !== null && history.valueKrw != null &&
    (carried || !partial && market?.previousValueKrw != null && Math.abs(market.previousValueKrw - history.previousValueKrw) <= .01) &&
    Math.abs(history.valueKrw - history.previousValueKrw - changeKrw - (market?.quantityChangeKrw ?? 0)) <= .01;
  const review = verified ? history : null;
  const returnPct = review ? percentOrNull(changeKrw, review.previousValueKrw)
    : partial ? null : market?.returnPct ?? null;
  return { market, review, changeKrw, returnPct };
}
