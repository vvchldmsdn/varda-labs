type Instrument = Readonly<{
  market: string;
  currency: string;
  ticker: string | null;
  assetId: string;
}>;
export type ContributionBuyHoldEdit = Readonly<{ accountId: string; key: string; value: boolean }>;

/** A fresh plan must still match these account settings at the instant it is saved. */
export function contributionPlanHoldSnapshot(rows: readonly {
  allocationKey: string; buyHold?: boolean; value: {currency: string}; metadata: unknown;
}[]): ContributionBuyHoldEdit[] | null {
  const snapshot: ContributionBuyHoldEdit[] = [];
  for (const row of rows) {
    const meta = row.metadata as {accountId?: string; market?: string; ticker?: string | null} | null;
    if (!meta?.accountId || !meta.market || !row.allocationKey) return null;
    const key = contributionBuyHoldKey({assetId: row.allocationKey, market: meta.market, currency: row.value.currency, ticker: meta.ticker ?? null});
    snapshot.push({accountId: meta.accountId, key, value: row.buyHold === true});
  }
  return snapshot;
}

// Keys live on their owning account. A quoted instrument keeps its setting
// when an import or native trade replaces the holding UUID or quantity.
export function contributionBuyHoldKey(row: Instrument) {
  return JSON.stringify([
    row.market.trim().toLowerCase(),
    row.currency.trim().toUpperCase(),
    row.ticker?.trim().toUpperCase() || row.assetId,
  ]);
}

export function readContributionBuyHold(flags: unknown, row: Instrument): boolean {
  const key = contributionBuyHoldKey(row);
  return typeof flags === "object" && flags !== null &&
    Object.hasOwn(flags, key) && (flags as Record<string, unknown>)[key] === true;
}

export function readContributionBuyHoldEdits(rows: readonly (Instrument & { accountId: string })[], data: FormData) {
  const edits: ContributionBuyHoldEdit[] = [];
  for (const [index, row] of rows.entries()) {
    const values = data.getAll(`buyHold:${index}`);
    if (!values.length) continue;
    if (values.length !== 1 || (values[0] !== "true" && values[0] !== "false")) return null;
    edits.push({ accountId: row.accountId, key: contributionBuyHoldKey(row), value: values[0] === "true" });
  }
  return edits;
}

