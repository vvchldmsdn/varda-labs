import { buildTrackedCurrencyPortfolio } from "./currency-tracked-portfolio.ts";
import { Decimal } from "./money.ts";
import type { NativeSnapshotEvidence } from "./native-portfolio-projection.ts";
import { buildCycleForSnapshotDate } from "./snapshots/market-calendar.ts";
import type { InvestmentLabScopePositionCandidate, InvestmentLabScopeSnapshotProvenance } from "./investment-lab-analysis-scope.ts";
import { LAB_CUTOFF_SOURCE, LAB_CUTOFF_RULE } from "./investment-lab-source-segment-authority.ts";

type Cutoff = NativeSnapshotEvidence & {
  revision?: number; snapshotDate: string; cycleEnd: string; valuationPolicy: string;
};

// A native close stores its positions inside the frame, not in the daily
// position table. Only replay the frozen frame and its own closing FX.
export function projectLabCutoff(ownerId: string, row: {
  accountId: string; account: string; snapshotDate: string; source: string;
  ruleVersion: string | null; nativeEvidence: unknown;
}) {
  const data = row.nativeEvidence as Cutoff;
  const { account, accountId, snapshotDate } = row;
  const { frame, capturedAt } = data;
  const revision = data.revision ?? 0;
  const expectedSource = revision === 0 ? "native_ledger_cutoff_v2" : "native_ledger_cutoff_v3:r" + revision;
  if (!ownerId || !accountId || data.version !== 1 || !capturedAt || !Number.isFinite(Date.parse(capturedAt)) ||
      !Number.isSafeInteger(revision) || revision < 0 || row.source !== expectedSource ||
      row.ruleVersion !== "service_day_before_0700_v2" || data.valuationPolicy !== "cutoff_latest_then_verified_close_v3" ||
      data.snapshotDate !== snapshotDate ||
      frame?.boundary !== "before" || !frame.scopeComplete || frame.at !== data.cycleEnd ||
      frame.at !== buildCycleForSnapshotDate(snapshotDate, new Date(capturedAt)).cycleEndAt.toISOString() ||
      frame.positions.some(p => p.ownerId !== ownerId || p.accountId !== accountId ||
        (p.kind !== "holding" && p.kind !== "cash") || p.observation?.at !== frame.at)) {
    throw new Error("lab_invalid_cutoff");
  }
  // Some older frames have only a USD valuation or lack a service-date
  // fixing. Keep the gap on its own date, including for direct asset groups.
  const admitted = data.availableCurrencies?.includes("KRW") &&
    data.fx.every(rate => rate.fixing?.serviceDate === snapshotDate && rate.fixing.cutoffAt === frame.at &&
      Date.parse(rate.fetchedAt) <= Date.parse(capturedAt));
  const current = admitted ? buildTrackedCurrencyPortfolio({
    ownerId, reporting: "KRW", asOf: capturedAt, current: frame, history: [], trades: null,
    fx: data.fx, maxFxAgeMs: 3 * 86400000, maxPriceAgeMs: 10 * 86400000,
  }).current : null;
  const common = { account, accountId, snapshotDate, source: LAB_CUTOFF_SOURCE };
  const positions: InvestmentLabScopePositionCandidate[] = [];
  const currencies = new Set<string>();
  let cash = Decimal.from(0);
  for (const [index, p] of frame.positions.entries()) {
    const value = current?.complete ? current.positions[index]?.value : null;
    const mark = p.observation;
    if (!mark) throw new Error("lab_unvalued_cutoff");
    if (p.kind === "cash") {
      if (currencies.has(mark.currency) || mark.price !== "1") throw new Error("lab_invalid_cash");
      currencies.add(mark.currency);
      if (value != null) cash = cash.add(value);
    } else {
      positions.push({ ...common, assetId: p.id, assetName: p.name, ticker: p.ticker ?? null,
        market: p.market ?? null, currency: mark.currency, assetType: null, quantity: mark.quantity,
        marketValueKrw: value, currentPrice: mark.price, priceSource: mark.source,
        referenceDate: mark.priceReferenceDate ?? null, capturedAt });
    }
  }
  if (!currencies.has("KRW") || !currencies.has("USD")) throw new Error("lab_incomplete_cash");
  const provenance: InvestmentLabScopeSnapshotProvenance = {
    ...common, ruleVersion: current?.complete ? LAB_CUTOFF_RULE : null,
    cashValue: current?.complete ? cash.toExactString() : null,
    usdKrw: current?.complete ? data.fx.find(rate => rate.base === "USD" && rate.quote === "KRW")?.rate ?? null : null,
  };
  return { positions, provenance };
}
