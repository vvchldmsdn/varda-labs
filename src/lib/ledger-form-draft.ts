import { updateNativeLedgerLocalMinute } from "./native-ledger-clock.ts";

/** Form transitions only. No amounts, FX rates or financial records are inferred. */
type Fields = Record<string, string>;
export function executionDraftMode(fields: Fields) {
  return fields.inputMode === "execution_total" || fields.executionInputMode === "execution_total" ? "execution_total" : "execution";
}

export function editLedgerDraft(fields: Fields, kind: string, name: string, value: string, assetCurrency: string): Fields {
  if (name === "atMinute") {
    const previous = fields.atBeforeEdit || fields.at || "";
    const at = updateNativeLedgerLocalMinute(previous, value);
    return { ...fields, at, atBeforeEdit: at.length < 16 ? previous : "" };
  }
  if (name === "at") return { ...fields, at: value, atBeforeEdit: "" };
  if (kind === "exchange" && name === "currency" && value !== fields.currency) {
    return { ...fields, currency: value, amount: fields.credit ?? "", credit: fields.amount ?? "", fee: "", exchangeDirectionChanged: "yes" };
  }
  if (kind !== "buy" && kind !== "sell") return { ...fields, [name]: value };
  if (name === "timePrecision" && fields.timePrecision === "date_only" && value === "exact") {
    // The service-day midpoint is never an observed execution time.
    return { ...fields, timePrecision: value, at: "", atBeforeEdit: "" };
  }
  if (name === "assetId" && value !== fields.assetId) {
    if (fields.replaces) return fields;
    const next = freshLedgerKindDraft(fields, kind);
    // Past sells can reference an asset that is no longer held.
    return { ...next, assetId: value, name: "", ticker: "", tradeKind: fields.tradeKind ?? "",
      ...(fields.historyMode && value !== "new" ? { historyMode: fields.historyMode } : {}) };
  }
  if (name === "currency" && fields.assetId === "new" && value !== assetCurrency) {
    return { ...freshLedgerKindDraft(fields, kind), currency: value, tradeKind: fields.tradeKind ?? "" };
  }
  if (name === "tradeKind") {
    const current = fields.tradeKind === "fractional" ? "fractional" : "general";
    if (current === value) return fields;
    const next: Fields = { ...fields, tradeKind: value };
    for (const field of ["inputMode", "executionInputMode", "settlementMode", "settlementCurrency", "quantity", "price", "executionTotal", "total", "netTotal", "fee", "tax", "feeCurrency", "taxCurrency", "costsReset"]) {
      next[`${current}.${field}`] = fields[field] ?? "";
      next[field] = fields[`${value}.${field}`] || (field === "inputMode" ? "execution" : "");
    }
    if (fields[`${value}.inputMode`] === undefined) {
      next.quantity = fields.quantity ?? "";
      next.price = fields.inputMode === "execution_total" ? "" : fields.price ?? "";
    }
    return next;
  }
  const beforeCash = fields.inputMode === "net" || fields.inputMode === "total";
  let next = { ...fields, [name]: value };
  if (name === "inputMode") {
    const executionMode = value === "execution" || value === "execution_total" ? value : executionDraftMode(fields);
    next = { ...next, executionInputMode: executionMode, settlementMode: value === "net" || value === "total" ? value : "none" };
  } else if (name === "settlementMode" && value === "none") {
    next.inputMode = executionDraftMode(fields);
    next.executionInputMode = next.inputMode;
  }
  const afterCash = next.inputMode === "net" || next.inputMode === "total";
  const beforeCurrency = beforeCash ? fields.settlementCurrency || assetCurrency : assetCurrency;
  const afterCurrency = afterCash ? next.settlementCurrency || assetCurrency : assetCurrency;
  if (name === "settlementCurrency" && (fields.settlementCurrency || assetCurrency) !== value) {
    // Both modes share the currency, including the currently hidden amount.
    next = { ...next, total: "", netTotal: "" };
  }
  if (beforeCurrency !== afterCurrency) {
    next = { ...next, fee: "", tax: "", feeCurrency: "", taxCurrency: "", costsReset: "yes" };
  }
  return next;
}

export function selectNewInstrument(fields: Fields, choice: { name: string; ticker: string; currency: string; assetType: string }): Fields {
  const changed = fields.ticker !== choice.ticker || fields.currency !== choice.currency || fields.assetType !== choice.assetType;
  const draft = changed ? freshLedgerKindDraft(fields, "buy") : fields;
  return { ...draft, tradeKind: fields.tradeKind ?? "", name: choice.name, ticker: choice.ticker, currency: choice.currency, assetType: choice.assetType };
}

/** A fresh record type inherits context, never another type's amounts or confirmations. */
export function freshLedgerKindDraft(fields: Fields, kind: string): Fields {
  const result: Fields = { currency: fields.currency ?? "USD", at: fields.at ?? "", assetType: fields.assetType ?? "etf", inputMode: "execution" };
  if (["buy", "sell", "split", "cost_basis", "dividend", "fee"].includes(kind) && fields.assetId !== "new") result.assetId = fields.assetId ?? "";
  if (kind === "buy" && fields.assetId === "new") for (const key of ["assetId", "name", "ticker"]) if (fields[key] !== undefined) result[key] = fields[key];
  if (kind === "buy" || kind === "sell") for (const key of ["timePrecision", "tradeDate"]) if (fields[key] !== undefined) result[key] = fields[key];
  return result;
}

/** A reviewed photo starts a new execution, never reuses another draft's cash,
 * correction target, fees or confirmations. The caller retains the old draft
 * until the user explicitly applies the photo. */
export function applyTradePhotoFields(previous: Fields, assetId: string, photo: Fields): Fields {
  return {
    at: previous.at ?? "", assetType: previous.assetType ?? "etf",
    ...photo, assetId, settlementMode: "none",
    ...(previous.historyMode ? { historyMode: "yes" } : {}),
  };
}
