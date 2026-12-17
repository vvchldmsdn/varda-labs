import type { PortfolioAnalysisScope } from "../portfolio-analysis-scope";

/** Use the same closing evidence for a sole active account and All. Call
 * after resolving the requested scope against the session owner's catalog.
 * Never use a client-supplied account count, or narrow a group. */
export function historyEvidenceScope(selected: PortfolioAnalysisScope, catalog: readonly PortfolioAnalysisScope[]) {
  if (selected.kind !== "all" || selected.key !== "all" ||
      !catalog.some(s => s.kind === "all" && s.key === selected.key)) return selected;
  const accounts = catalog.filter(s => s.kind === "account");
  return accounts.length === 1 && accounts[0].key === "account:" + accounts[0].accountId ? accounts[0] : selected;
}
