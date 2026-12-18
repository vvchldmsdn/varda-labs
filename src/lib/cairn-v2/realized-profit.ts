import type { BrokerRealizedStatement } from "../broker-realized-statement";
import type { Currency } from "../money";
import type { valueRecordedSales } from "../currency-tracked-portfolio";
import { Decimal } from "../money.ts";

export type RealizedLedgerSummary = {
  total:string|null; verifiedSubtotal:string|null; through:string;
  sales:number; valued:number; missingCostSales:number; scopeComplete:boolean; fees:"separate";
  missingProceedsSales?:number; missingFxSales?:number; otherSales?:number; estimatedSales?:number;
};
export type BetaRealizedProfit = {
  scope:string; ledger:Record<Currency,RealizedLedgerSummary>|null; broker:BrokerRealizedStatement[]|null;
};

export type SaleSupplement = { pnl:string; estimated:boolean };

export function summarizeRecordedSales(report:ReturnType<typeof valueRecordedSales>,
  supplements?:ReadonlyMap<string,SaleSupplement>):RealizedLedgerSummary {
  let subtotal = Decimal.from(report.verifiedSubtotal), valued = report.coverage.valued;
  let missingCostSales=0, missingProceedsSales=0, missingFxSales=0, otherSales=0, estimatedSales=0;
  for (const row of report.rows) {
    if (row.pnl !== null) continue;
    const supplement = report.reporting === "KRW" && (row.reason==="missing_cost_evidence" || row.reason==="sale_proceeds_missing" || row.reason==="fx_missing") && supplements?.get(row.id);
    if (supplement) {
      subtotal = subtotal.add(supplement.pnl);
      valued++;
      if (supplement.estimated) estimatedSales++;
    } else if (row.reason === "missing_cost_evidence") missingCostSales++;
    else if (row.reason === "sale_proceeds_missing") missingProceedsSales++;
    else if (row.reason?.startsWith("fx_")) missingFxSales++;
    else otherSales++;
  }
  const { sales, scopeComplete } = report.coverage;
  const amount = subtotal.toExactString();
  return {total:scopeComplete && valued===sales ? amount : null,verifiedSubtotal:valued ? amount : null,
    through:report.through,sales,valued,scopeComplete,missingCostSales,missingProceedsSales,missingFxSales,
    otherSales,estimatedSales,fees:"separate"};
}
