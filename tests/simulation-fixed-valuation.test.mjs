import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { importUiWithPorts } from "./helpers/import-ui-with-ports.mjs";
import { simulationFixedValuation } from "../src/lib/cairn-v2/simulation-fixed-valuation.ts";
import { verifiedSimulationManualGold } from "../src/lib/cairn-v2/simulation-manual-gold.ts";
import { buildSimulationOwnerInputCandidate } from "../src/lib/shared-domain/simulation-owner-input-candidate.ts";
import { buildSimulationOwnerInputPreflightModel } from "../src/lib/shared-domain/simulation-owner-input-preflight.ts";
import { buildSimulationOwnerResearchExecution, resolveSimulationOwnerExecutionEndSelection } from "../src/lib/shared-domain/simulation-owner-research-execution.ts";
import { buildPrivateOwnerRawHistory } from "../src/lib/shared-domain/simulation-private-owner-raw-history.ts";
import { simulationExpectedCloseDate, simulationExpectedServiceDates } from "../src/lib/shared-domain/simulation-market-calendar.ts";
import { resolveSimulationResearchHorizon } from "../src/lib/shared-domain/simulation-research-horizon.ts";
import { importWithPorts } from "./helpers/import-with-ports.mjs";

const [{ adaptOwnerResearch, ownerSimulationState }] = await importWithPorts(["src/lib/cairn-v2/simulation-adapter.ts"], {});
const gold = { account: "brokerage", market: "korea", currency: "KRW", assetType: "commodity", name: "금현물",
  ticker: null, priceSource: "manual_entry", priceAsOf: "2026-09-20T01:00:00Z",
  priceEvidenceSource: "asset_current_price_fallback", quantity: 2, currentPrice: 100, currentValueKrw: 200 };
const listed = { ...gold, name: "ETF", assetType: "etf", ticker: "069500", currentValueKrw: 800 };
const fount = { ...listed, account: "irp", name: "Fount 일임서비스", ticker: null, currentValueKrw: 400 };
const dates = simulationExpectedServiceDates(["korea"], "2026-02-01", "2026-09-23").slice(-91);
const prices = dates.map((date, index) => ({
  market: listed.market, currency: listed.currency, ticker: listed.ticker,
  priceDate: simulationExpectedCloseDate("korea", date), closePrice: 100 + (index % 7),
  source: "kis_history", providerSymbol: listed.ticker, providerExchange: "KRX", fetchedAt: date + "T12:00:00Z",
}));

function fixture(holdingRows, { exclusions = [], end = dates.at(-1), priceRows = prices } = {}) {
  const candidate = buildSimulationOwnerInputCandidate({ scopeKey: "all", portfolio: { holdingRows, exclusions } });
  const endSelection = resolveSimulationOwnerExecutionEndSelection({ suppliedValue: end ?? undefined, latestCommonStoredServiceDate: null });
  const historicalPreflight = end && candidate.selection ? buildPrivateOwnerRawHistory({
    requestedEndServiceDate: end, instruments: candidate.selection.instruments, priceRows, fxRows: [],
  }) : null;
  const inputPreflight = buildSimulationOwnerInputPreflightModel({ candidate, historicalPreflight });
  const execution = buildSimulationOwnerResearchExecution({ candidate, inputPreflight, endSelection,
    horizonSelection: resolveSimulationResearchHorizon("63"), matrix: historicalPreflight?.matrix ?? null });
  const verifiedManualGold = verifiedSimulationManualGold({ holdingRows }, candidate, new Date("2026-10-01"));
  const model = adaptOwnerResearch({ execution, inputPreflight, verifiedManualGold });
  return { ...ownerSimulationState(model), resultIdentity: "fixture", model };
}

const mixed = fixture([listed, gold, fount]);
test("the terminal distribution includes manual KRW at both endpoints and preserves the listed-only execution", () => {
  const execution = mixed.model.execution;
  assert.equal(execution.status, "ready");
  const before = structuredClone(execution);
  const combined = simulationFixedValuation(mixed);
  assert.equal(combined.kind, "mixed");
  assert.equal(combined.fountExcluded, 1);
  assert.equal(combined.coveragePct, 100);
  assert.equal(combined.startKrw, 1000);
  assert.deepEqual(execution.executionWeights.map(row => row.ticker), [listed.ticker]);
  const lastBand = execution.bands.at(-1);
  for (const [i, key] of ["p10", "p50", "p90"].entries()) {
    const expected = 200 + 8 * lastBand[key];
    assert.ok(Math.abs(combined.outcomes[i].endKrw - expected) < 1e-10);
    assert.ok(Math.abs(combined.outcomes[i].returnPct - (expected - 1000) / 10) < 1e-10);
  }
  assert.deepEqual(execution, before);
});

test("other omissions stay excluded and return calculations use amounts before rounding", () => {
  const read = structuredClone(mixed);
  const { candidate, execution } = read.model;
  candidate.instruments.push({ instrumentKey: "korea|KRW|TINY", weightBps: 0, currentValueKrw: 0.01 });
  execution.coverage.candidateCurrentValueKrw += 0.01;
  execution.terminal = { p10Index: 75, p50Index: 100, p90Index: 125 };
  const result = simulationFixedValuation(read);
  assert.equal(result.excludedCount, 1);
  assert.ok(result.coveragePct < 100);
  assert.deepEqual(result.outcomes, [
    { endKrw: 800, returnPct: -20 }, { endKrw: 1000, returnPct: 0 }, { endKrw: 1200, returnPct: 20 },
  ]);
});

test("the manual-inclusive summary pairs each percentile with its KRW ending value and combined return", async () => {
  const [{default:SimulationResultDetail}]=await importUiWithPorts(["src/components/cairn-v2/simulation-result-detail.tsx"],{
    "@/components/i18n/locale-provider":{useI18n:()=>({t:ko=>ko})},
    "@/components/cairn-v2/research-disclosure":{ResearchDisclosure:({children})=>children},
  });
  const read={...mixed,scopes:[],context:{mode:"domain",currency:"KRW",scope:"all"}};
  const markup=renderToStaticMarkup(createElement(SimulationResultDetail,{
    read,context:read.context,heading:false,fixed:simulationFixedValuation(read),
  }));
  const summary=markup.match(/<section [^>]*aria-label="수동 평가액 포함[^"]*">(.*?)<\/section>/s)?.[1];
  assert.ok(summary?.includes("1,000원") && summary.includes("200원") && summary.includes("FOUNT 1건 제외"));
  const rows=[...summary.matchAll(/<dt>(P\d+).*?<\/dt><dd>(.*?)<\/dd><dd>(.*?)<\/dd>/gs)];
  assert.equal(rows.length,3);
  for (const [index,key] of ["p10","p50","p90"].entries()) {
    const value=200+8*read.model.execution.bands.at(-1)[key];
    const pct=(value-1000)/10;
    assert.deepEqual(rows[index].slice(1),[key.toUpperCase(),Math.round(value).toLocaleString("ko-KR")+"원",
      (pct>0?"+":"")+pct.toFixed(2)+"%"]);
  }
});

test("only positive, admitted manual KRW is added, never a second copy or an invalid observation", () => {
  for (const change of [
    { currentValueKrw: null }, { currentValueKrw: 0 }, { currentValueKrw: NaN }, { currentValueKrw: Infinity },
    { currency: "USD" }, { classification: "listed_instrument" }, { admissionStatus: "fx_incomplete" },
    { admissionStatus: "price_history_incomplete" },
  ]) {
    const read = structuredClone(mixed);
    Object.assign(read.model.candidate.instruments.find(item => item.name === gold.name), change);
    assert.equal(simulationFixedValuation(read), null);
  }
  const duplicate = structuredClone(mixed);
  duplicate.model.execution.executionWeights.push(duplicate.model.candidate.instruments.find(item => item.name === gold.name));
  assert.equal(simulationFixedValuation(duplicate), null);
  const missing = structuredClone(mixed);
  missing.model.execution.terminal.p10Index = null;
  assert.equal(simulationFixedValuation(missing), null);
  assert.equal(simulationFixedValuation({ ...mixed, state: "loading" }), null);
});

test("manual-only positions are displayed without creating a distribution, for explicit and automatic dates", () => {
  for (const end of [dates.at(-1), null]) {
    const read = fixture([gold], { end, priceRows: [] });
    assert.equal(read.model.execution.terminal, null);
    const result = simulationFixedValuation(read);
    assert.equal(result.kind, "fixed-only");
    assert.equal(result.fixedKrw, gold.currentValueKrw);
    assert.equal(result.outcomes, undefined);
  }
  assert.equal(simulationFixedValuation(fixture([gold, listed], { end: null })), null);
  assert.equal(simulationFixedValuation(fixture([gold, listed], { priceRows: [] })), null);
  assert.equal(simulationFixedValuation(fixture([gold], { exclusions: [{ ...listed, reason: "missing_fx" }] })), null);
});

test("a name match or positive value cannot establish manual price provenance", () => {
  for (const change of [
    { priceSource: "kis" }, { priceSource: null }, { priceAsOf: null },
    { priceAsOf: "2027-01-01" }, { priceEvidenceSource: "live_price_quote" },
    { ticker: "OTHER" }, { currentValueKrw: 201 },
  ]) {
    assert.equal(simulationFixedValuation(fixture([{ ...gold, ...change }], { end: null })), null);
  }
  assert.equal(simulationFixedValuation(fixture([gold, gold], { end: null })), null);
});
