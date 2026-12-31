export type TradeRecordAction = "buy" | "sell" | "cost_basis";
export type TradeRecordHint = {
  accountId?: string; assetId?: string; action?: string;
  orderDraft?: import("./cairn-v2/contribution-trade-draft").ContributionTradeDraft;
};
type SelectableAccount = { id: string; active?: boolean; assets: readonly { id: string }[] };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function normalizeTradeRecordHint(input: { accountId?: unknown; assetId?: unknown; action?: unknown }): TradeRecordHint {
  return {
    accountId: typeof input.accountId === "string" && UUID.test(input.accountId) ? input.accountId : undefined,
    assetId: typeof input.assetId === "string" && UUID.test(input.assetId) ? input.assetId : undefined,
    action: input.action === "buy" || input.action === "sell" || input.action === "cost_basis" ? input.action : undefined,
  };
}
/** Navigation hints never establish account ownership; resolve only against the authenticated account list. */
export function resolveTradeRecordSelection(accounts: readonly SelectableAccount[], input: TradeRecordHint) {
  const hint = normalizeTradeRecordHint(input);
  const account = accounts.find(row => row.active !== false && row.id === hint.accountId);
  const asset = account?.assets.find(row => row.id === hint.assetId);
  return { accountId: account?.id ?? "", assetId: asset?.id ?? "", action: ((!hint.accountId || account) ? hint.action ?? "buy" : "buy") as TradeRecordAction };
}
export function tradeRecordHref(input: TradeRecordHint = {}, reportingCurrency?: string, beta = false) {
  const hint = normalizeTradeRecordHint(input), params = new URLSearchParams();
  if (hint.accountId) params.set("accountId", hint.accountId);
  if (hint.assetId && hint.accountId) params.set("assetId", hint.assetId);
  if (hint.action) params.set("action", hint.action);
  if (reportingCurrency === "KRW" || reportingCurrency === "USD") params.set("currency", reportingCurrency);
  if (beta) {
    params.set("mode", "domain");
    params.set("scope", hint.accountId ? `account:${hint.accountId}` : "all");
    return "/beta/portfolio/ledger?" + params.toString();
  }
  return "/portfolio/ledger" + (params.size ? "?" + params.toString() : "");
}
export function tradePhotoImportHref(input: TradeRecordHint = {}, reportingCurrency?: string, beta = false) {
  const href = tradeRecordHref(input, reportingCurrency).replace("/portfolio/ledger", "/portfolio/trades/import");
  return beta ? href + (href.includes("?") ? "&" : "?") + "frontend=beta" : href;
}
/** Opening holdings do not complete the requested trade; retain instrument selection, never opening amounts. */
export function fieldsAfterLedgerSave(previous: Record<string, string>, wasOpening: boolean, at: string): Record<string, string> {
  const selection = wasOpening ? Object.fromEntries(["assetId", "name", "ticker", "assetType", "inputMode"].filter(key => previous[key] !== undefined).map(key => [key, previous[key]])) : {};
  return { currency: previous.currency ?? "USD", at, assetType: "etf", ...selection };
}
