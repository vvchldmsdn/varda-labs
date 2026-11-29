import { calculateExplainableAdditionalContribution } from "./additional-contribution-policy-engine.ts";
import { contributionPreviewAmounts, contributionPreviewRow, type AdditionalContributionResultPreview } from "./additional-contribution-view.ts";
import type { DemoHoldingRow } from "./demo-portfolio.ts";

export function buildDemoContribution(holdings: readonly DemoHoldingRow[], amount: number, equalTargets = false): AdditionalContributionResultPreview | null {
  if (!Number.isSafeInteger(amount) || amount < 0 || amount > 1_000_000_000 || holdings.length === 0) return null;
  const weights = holdings.map(row => equalTargets ? 1 : row.sampleTargetPct ?? 0);
  const total = weights.reduce((sum, value) => sum + value, 0);
  if (total <= 0) return null;
  const targets = weights.map(weight => Math.floor(weight / total * 10_000));
  let remaining = 10_000 - targets.reduce((sum, value) => sum + value, 0);
  const order = weights.map((weight, index) => ({ index, remainder: weight / total * 10_000 - targets[index] })).sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (const row of order) { if (remaining-- <= 0) break; targets[row.index]++; }
  const calculation = calculateExplainableAdditionalContribution({ cashAmountKrw: amount, minimumExecutionRatioPct: 85, trimDriftThresholdPct: 12,
    rows: holdings.map((row, index) => ({ allocationKey: `${row.account}:${row.ticker}`, assetType: row.assetType, buyable: true,
      costBasisKrw: null, currentValueKrw: row.currentValueKrw, targetExplicit: equalTargets || row.sampleTargetPct != null, targetWeightBps: targets[index], maAssetClass: null, maRuleEnabled: true,
      ma120Evidence: { status: "unavailable", distanceFromMaPct: null }, metadata: row })) });
  if (calculation.status !== "ready") return null;
  return { status: "ready", ...contributionPreviewAmounts(calculation), effectiveServiceDate: "2026-08-21",
    policyLabel: equalTargets ? "체험용 동일 비중" : "체험용 목표 비중", serviceDate: "2026-08-21",
    ma120Evidence: { mode: "enabled", status: "unavailable", usableCount: 0, totalReductionKrw: 0 },
    rows: calculation.rows.map(row => ({ ...contributionPreviewRow(row),
      accountCode: row.metadata.account, accountName: row.metadata.account, currency: row.metadata.currency,
      market: row.metadata.market, assetType: row.metadata.assetType, name: row.metadata.name, ticker: row.metadata.ticker,
      ma120Evidence: { status: "unavailable", priceBasis: null, availableObservationCount: 0, latestWindowPriceDate: null, ma120: null, distanceFromMaPct: null } })) };
}
