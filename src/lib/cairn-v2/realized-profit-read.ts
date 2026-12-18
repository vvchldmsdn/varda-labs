import "server-only";
import { readNativeSaleLedger } from "@/db/queries/native-portfolio-ledger";
import { readRecordedSaleFx } from "@/db/queries/native-recorded-sale-fx";
import { readBrokerRealizedStatements } from "@/db/queries/broker-realized-statements";
import { loadTenantPortfolioGroupMemberships } from "@/db/queries/tenant-group-reads";
import { resolveNativeGroupSelection } from "../native-group-scope";
import { projectNativeRecordedSales } from "../native-recorded-sales";
import { recordedHistoricalFx, valueRecordedSales } from "../currency-tracked-portfolio";
import type { Currency } from "../money";
import type { TenantContext } from "../session-resolver-contract";
import type { PortfolioAnalysisScope } from "../portfolio-analysis-scope";
import { loadNativeInvestmentBasis } from "@/db/queries/native-investment-basis";
import { investmentEventKey } from "../native-investment-basis";
import { summarizeRecordedSales, type BetaRealizedProfit, type SaleSupplement } from "./realized-profit";

export async function readRecordedLedgerProfit(tenant:TenantContext, scope:PortfolioAnalysisScope, asOf:string) {
  const [stored, memberships] = await Promise.all([
    readNativeSaleLedger(tenant,scope.kind==="account" ? scope.accountId : undefined),
    scope.kind==="portfolio_group"
      ? loadTenantPortfolioGroupMemberships({mode:"all",portfolioGroupId:scope.portfolioGroupId,tenantContext:tenant}) : null,
  ]);
  // An archived account may retain its immutable state for audit. A sold-out
  // active account still contributes all its effective sales.
  const ledger = scope.kind === "all" ? {...stored,accounts:stored.accounts.filter(a=>a.active)} : stored;
  const selection = memberships && resolveNativeGroupSelection(memberships,asOf);
  const sales = projectNativeRecordedSales(tenant.ownerUserId,asOf,ledger,scope.kind,selection ?? undefined);
  const dates = await readRecordedSaleFx(sales.realizedTrades ?? [],asOf);
  const includedAccounts = new Set(ledger.accounts.filter(a=>!selection || selection.wholeAccountIds.includes(a.id) ||
    a.assets.some(h=>selection.directAssetIds.includes(h.id))).map(a=>a.id));
  const captures = ledger.captures.filter(row=>includedAccounts.has(row.accountId) && Date.parse(row.at)<Date.parse(asOf) &&
    (!selection || Date.parse(row.at)>=Date.parse(selection.stableSince)));
  function report(reporting:Currency) {
    const captured = captures.filter(row=>!row.currencies || row.currencies.includes(reporting))
      .flatMap(row=>row.fx.map(fx=>({...fx,capturedAt:row.capturedAt ?? row.at})));
    return valueRecordedSales({ownerId:tenant.ownerUserId,...sales,reporting,asOf,maxFxAgeMs:3*86_400_000},
      recordedHistoricalFx([...dates,...captured],asOf));
  }
  const krw = report("KRW");
  const missing = new Set(krw.rows.filter(r=>r.reason==="missing_cost_evidence" ||
    r.reason==="sale_proceeds_missing" || r.reason==="fx_missing").map(r=>r.id));
  const supplements = new Map<string,SaleSupplement>();
  if (missing.size) {
    // Use exactly the record screen's execution-only replay. A second read
    // may race a correction, so require the same revision AND effective event.
    const accounts = new Map(ledger.accounts.map(a=>[a.id,a]));
    const entries = new Map(ledger.entries.filter(e=>missing.has(e.id)).map(e=>[e.id,e]));
    const needed = new Set(Array.from(entries.values(), entry=>entry.accountId));
    const single = needed.size === 1 ? needed.values().next().value : undefined;
    const basis = !needed.size ? [] : await loadNativeInvestmentBasis(tenant,undefined,false,
      scope.kind==="account" ? scope.accountId : single,true).catch(()=>[]);
    for (const account of basis) {
      const storedAccount = accounts.get(account.accountId);
      if (!storedAccount?.state || storedAccount.state.sequence !== account.sourceSequence ||
          account.ledgerSequence !== account.sourceSequence) continue;
      for (const trade of account.trades) {
        const row = entries.get(trade.id);
        if (!row || row.accountId !== account.accountId || row.data.event.type !== "sell" ||
            trade.eventKey !== investmentEventKey(row.data.event) || trade.costKrw === null ||
            trade.amountKrw === null || trade.realizedPnlKrw === null) continue;
        supplements.set(trade.id,{pnl:trade.realizedPnlKrw,
          estimated:!!trade.costEstimated || trade.executionSource==="daily_reference"});
      }
    }
  }
  return {KRW:summarizeRecordedSales(krw,supplements),USD:summarizeRecordedSales(report("USD"))};
}

export async function readBetaRealizedProfit(tenant:TenantContext, scope:PortfolioAnalysisScope, now=new Date()):Promise<BetaRealizedProfit> {
  const [ledger,broker] = await Promise.allSettled([
    readRecordedLedgerProfit(tenant,scope,now.toISOString()),readBrokerRealizedStatements(tenant,scope),
  ]);
  if (ledger.status==="rejected" && broker.status==="rejected") throw new Error("realized_profit_unavailable");
  return {scope:scope.key,ledger:ledger.status==="fulfilled" ? ledger.value : null,broker:broker.status==="fulfilled" ? broker.value : null};
}
