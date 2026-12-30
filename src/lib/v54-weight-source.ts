import "server-only";

import { getReadOnlyTenantPortfolioStructureForScope } from "@/db/queries/portfolio-structure";
import { getLatestCommonTenantRawServiceDate, getReadOnlyTenantRawHistory } from "@/db/queries/tenant-simulation-history";
import { getReadOnlyTenantInvestmentLabAnalysisScopeEvidence } from "@/db/queries/investment-lab-scope-evidence";
import { readResearchRevision } from "@/db/queries/investment-lab";
import { buildSimulationOwnerInputCandidate } from "./shared-domain/simulation-owner-input-candidate";
import { allocateBasisPointsByValue } from "./shared-domain/basis-point-allocation";
import { SIMULATION_RESEARCH_UNIVERSE_SPECIAL_IDENTITIES } from "./shared-domain/simulation-research-universe-preflight-policy";
import { simulationExpectedServiceDates } from "./shared-domain/simulation-market-calendar";
import { resolveInvestmentLabAnchorSelection } from "./investment-lab-anchor-basket-anchor";
import { shiftRiskDate } from "./portfolio-risk-calendar";
import type { SimulationResearchUniverseSelection } from "./simulation-research-universe-preflight";
import type { SimulationRunOptions } from "./cairn-v2/simulation-service";
import { compareWeights, weightExperimentSeries, type WeightResult, type WeightAsset, type WeightSteps } from "./v54-weight-experiment";

type Scope = Pick<SimulationRunOptions, "scope" | "tenantContext" | "serviceDate">;
type Mode = { monthly: null } | { monthly: number; anchor: string };

// The selected universe is always derived from the server-authorized holdings.
// A gap outside the experiment is harmless only when provenance is intact.
// Never retry a missing observation under a different FX policy.
async function market(selection: SimulationResearchUniverseSelection, endServiceDate: string,
  assets: WeightAsset[], steps: WeightSteps, train: boolean) {
  const returnStepCount = train && steps === 252 ? 504 : !train && steps === 63 ? 90 : 252;
  const history = await getReadOnlyTenantRawHistory({selection, endServiceDate, returnStepCount});
  if (history.status === "blocked" || !history.matrix || history.matrix.matrix.length !== returnStepCount ||
      history.requestedServiceDates.at(-1) !== endServiceDate) return null;
  const keys = assets.map(a => a.key);
  if (history.status === "incomplete" && (history.scopeAdmission.status !== "ready" ||
      history.instruments.length !== keys.length || !keys.every(key => history.instruments.some(row =>
        row.instrumentKey === key && row.provenance?.status === "complete" &&
        (row.admissionStatus === "ready" || row.admissionStatus === "price_history_incomplete" ||
          row.admissionStatus === "fx_incomplete"))))) return null;
  return weightExperimentSeries(history.matrix, keys, history.requestedServiceDates, steps, train);
}

async function oneTime(input: Scope, steps: WeightSteps): Promise<WeightResult> {
  const portfolio = await getReadOnlyTenantPortfolioStructureForScope(input);
  const candidate = buildSimulationOwnerInputCandidate({scopeKey:input.scope.key, portfolio});
  const {summary, instruments} = candidate;
  const gold = SIMULATION_RESEARCH_UNIVERSE_SPECIAL_IDENTITIES.krxGold;
  if (!candidate.selection || candidate.status !== "ready_for_historical_preflight" ||
      instruments.some(row => !row.weightBps || (row.classification !== "listed_instrument" &&
        !(row.classification === gold.classification && row.ticker === gold.ticker &&
          row.currency === gold.currency && row.market === gold.market)))) return {status:"holdings"};
  // The experiment redistributes only capital for which market returns exist.
  // A verified manual gold position is neither tradable capital nor a zero-return series.
  const listed = instruments.filter(row => row.classification === "listed_instrument");
  if (!listed.length) return {status:"holdings"};
  if (listed.length < 2) return {status:"single"};
  const goldExcluded = listed.length !== instruments.length;
  const weights = allocateBasisPointsByValue(listed.map(row => ({key:row.instrumentKey, value:row.currentValueKrw})));
  if (!weights || listed.some(row => !weights.get(row.instrumentKey))) return {status:"holdings"};
  const selection: SimulationResearchUniverseSelection = goldExcluded ? {
    ...candidate.selection,
    instruments:candidate.selection.instruments.filter(row => row.classification === "listed_instrument")
      .map(row => ({...row, weightBps:weights.get(row.instrumentKey)!})),
  } : candidate.selection;
  const end = await getLatestCommonTenantRawServiceDate({selection, serviceDate:input.serviceDate});
  if (!end || end > input.serviceDate) return {status:"missing"};
  const assets = listed.map(row => ({key:row.instrumentKey, ticker:row.ticker, name:row.name, valueKrw:row.currentValueKrw}));
  const series = await market(selection, end, assets, steps, true);
  if (!series) return {status:"missing"};
  const result = compareWeights({assets, series, steps, monthly:null,
    fountExcluded:summary.fountExcludedHoldingCount > 0 || summary.fountExcludedValuationGapCount > 0});
  return goldExcluded && result.status === "ready" ? {...result, goldExcluded} : result;
}

// Never substitute the current universe for a historical account. Query only
// the requested close, requiring the verified personal observation, account
// totals and the lab's dated, source-matched position basket to agree.
async function recurring(input: Scope, steps: WeightSteps, anchor: string, monthly: number): Promise<WeightResult> {
  if (anchor >= input.serviceDate || anchor < "2015-01-02") return {status:"period"};
  const evidence = await getReadOnlyTenantInvestmentLabAnalysisScopeEvidence({
    scope: input.scope, tenantContext: input.tenantContext, includeEffectiveNativeTrades:true, personalOnly:true,
    period:{startServiceDate:anchor, endServiceDate:anchor},
  });
  const point = evidence.personalHistory?.points.find(p => p.date === anchor);
  const snapshots = evidence.snapshotRows.filter(row => row.snapshotDate === anchor);
  if (!point || point.valueKrw === null || point.missing || !point.components.length ||
      point.components.some(c => c.estimated || c.exclusions.length) || !snapshots.length ||
      snapshots.some(row => row.totalMarketValue == null || !(Number(row.totalMarketValue) > 0))) return {status:"anchor"};
  const basket = resolveInvestmentLabAnchorSelection({account:evidence.engineAccount, requestedAnchorDate:anchor,
    serviceDates:[anchor, input.serviceDate], snapshotRows:snapshots, positionRows:evidence.anchorPositionRows});
  if (basket.status !== "ready" || basket.selectedAnchorDate !== anchor) return {status:"anchor"};
  const assets: WeightAsset[] = [];
  for (const item of basket.instruments) {
    if (item.valuationModel !== "listed_close" || !item.ticker || !/^[A-Z0-9][A-Z0-9._^-]{0,49}$/.test(item.ticker))
      return {status:"anchor"};
    assets.push({key:[item.market,item.currency,item.ticker].join("|"), name:item.label, ticker:item.ticker, valueKrw:item.storedMarketValueKrw});
  }
  const capital = assets.reduce((s,r) => s + r.valueKrw, 0);
  if (Math.abs(capital - point.valueKrw) > .01 ||
      Math.abs(capital - snapshots.reduce((s,r) => s + Number(r.totalMarketValue), 0)) > .01) return {status:"anchor"};
  if (assets.length < 2) return {status:"single"};
  const weights = allocateBasisPointsByValue(assets.map(a => ({key:a.key, value:a.valueKrw})));
  if (!weights || assets.some(a => !weights.get(a.key))) return {status:"anchor"};
  const selection: SimulationResearchUniverseSelection = {
    status:"valid", rawValue:"server-derived-historical-basket", issues:[], totalWeightBps:10_000,
    instruments:basket.instruments.map(({market,currency},i) => ({
      instrumentKey:assets[i].key, market, currency, ticker:assets[i].ticker,
      weightBps:weights.get(assets[i].key)!, classification:"listed_instrument" as const,
    })),
  };
  const markets = [...new Set(selection.instruments.map(i => i.market))];
  const limit = shiftRiskDate(anchor, steps * 2 + 14);
  const dates = simulationExpectedServiceDates(markets, shiftRiskDate(anchor,-1), limit < input.serviceDate ? limit : input.serviceDate);
  if (dates[0] !== anchor || !dates[steps]) return {status:"period"};
  const series = await market(selection, dates[steps], assets, steps, false);
  if (!series || series.dates.at(-steps - 1) !== anchor) return {status:"missing"};
  return compareWeights({assets, series, steps, monthly, fountExcluded:evidence.fountAdjustment.status === "applied"});
}

export async function readWeightExperiment(input: Scope, steps: WeightSteps, mode: Mode) {
  const revision = await readResearchRevision(input);
  const report = await (mode.monthly === null
    ? oneTime(input, steps) : recurring(input, steps, mode.anchor, mode.monthly));
  if (revision !== await readResearchRevision(input)) throw new Error("lab_revision_changed");
  return report;
}
