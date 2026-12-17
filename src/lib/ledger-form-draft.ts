import { updateNativeLedgerLocalMinute } from "./native-ledger-clock.ts";

/** Form transitions only. No amounts, FX rates or financial records are inferred. */
type Fields = Record<string, string>;
/** Resume older, unsubmitted drafts without sending a hidden debit or
 * relabelling a broker total as execution evidence. An operation already
 * dispatched is recovered separately with its original immutable payload. */
export function restoreTradeFields(fields: Fields): Fields {
  const draft = { ...fields };
  for (const prefix of ["", "general.", "fractional."]) {
    const mode = draft[prefix + "inputMode"];
    if (mode !== "net" && mode !== "total" && mode !== "unit" && mode !== "price") continue;
    if (fields.replaces && mode !== "net") continue;
    for (const key of ["fee", "tax"]) {
      if (draft[prefix + key] && draft[prefix + "settlementCurrency"]) {
        draft[prefix + key + "Currency"] ||= draft[prefix + "settlementCurrency"];
      }
    }
    draft[prefix + "inputMode"] = fields.replaces ? "total"
      : draft[prefix + "executionInputMode"] === "execution_total" ? "execution_total" : "execution";
    if (fields.replaces) draft[prefix + "total"] = ""; // Require the gross amount for an unfinished net correction.
    else delete draft[prefix + "total"];
    delete draft[prefix + "netTotal"];
  }
  return draft;
}

export function editLedgerDraft(fields: Fields, kind: string, name: string, value: string, assetCurrency: string): Fields {
  if (name === "atMinute") {
    const previous = fields.atBeforeEdit || fields.at || "";
    const at = updateNativeLedgerLocalMinute(previous, value);
    return { ...fields, at, atBeforeEdit: at.length < 16 ? previous : "" };
  }
  if (name === "at") return { ...fields, at: value, atBeforeEdit: "" };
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
    // A correction edits one record. Its separate broker total, price and
    // charges remain visible when correcting a fractional order designation.
    if (fields.replaces) return next;
    for (const field of ["inputMode", "executionInputMode", "quantity", "price", "executionTotal", "fee", "tax", "feeCurrency", "taxCurrency", "reportedFxRate", "executionGrossKrw", "netSettlementKrw"]) {
      next[`${current}.${field}`] = fields[field] ?? "";
      next[field] = fields[`${value}.${field}`] || (field === "inputMode" ? "execution" : "");
    }
    if (fields[`${value}.inputMode`] === undefined) {
      next.quantity = fields.quantity ?? "";
      next.price = fields.inputMode === "execution_total" ? "" : fields.price ?? "";
    }
    return next;
  }
  if (name === "inputMode") {
    if (fields.executionInputMode === "paired" || (fields.replaces && fields.price && fields.executionTotal)) return fields;
    if (value !== "execution" && value !== "execution_total") return fields;
    return { ...fields, inputMode: value, executionInputMode: value };
  }
  return { ...fields, [name]: value };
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
    ...photo, assetId,
    ...(previous.historyMode ? { historyMode: "yes" } : {}),
  };
}
