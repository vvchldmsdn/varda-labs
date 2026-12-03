import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { describe, it } from "node:test";
import { additionalContributionCostBasisKrw } from "../src/lib/additional-contribution-policy-input.ts";
import { buildTargetPolicyHoldingUniverse } from "../src/lib/target-policy-holding-universe.ts";
import { buildTargetPolicyReviewPacket } from "../src/lib/target-policy-review-packet.ts";
import { adaptContribution, parseContributionInput, parseMinimumBuyPct } from "../src/lib/cairn-v2/planning-contract.ts";

const ownerUserId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const accountId = "11111111-1111-4111-8111-111111111111";
const tenantContext = Object.freeze({ ownerUserId });
const scope = Object.freeze({ kind: "account", key: `account:${accountId}`, accountId, accountCode: "isa", label: "ISA" });
const now = new Date("2026-09-08T01:00:00Z");
let moduleSequence = 0;

describe("additional contribution query to policy integration", () => {
  it("honors a scenario minimum without changing the saved percentage or reusing a stale calculation", async () => {
    const fixture = makeFixture();
    fixture.settings = [{ minExecutionRatioPct:"80", trimDriftThreshold:null, useTrendFilter:false }];
    const query = await loadQuery(fixture);
    for (const raw of ["0", "47.25", "100"]) {
      const parsed = parseMinimumBuyPct(raw);
      assert.equal(parsed.ok,true);
      const preview = await query.getReadOnlyTenantAdditionalContributionPreviewForScope({
        cashAmountKrw:100000, scope, tenantContext, now, minimumBuyPct:parsed.value,
      });
      assert.equal(preview.calculationParameters.minimumExecutionRatioPct,Number(raw));
      const args = betaAdmission(fixture, preview);
      const result = adaptContribution({...args,context:{...args.context,minBuyPct:raw}});
      assert.equal(result.state,"ready");
      assert.deepEqual(result.result.rows[0].ruleSteps,preview.rows[0].ruleSteps);
      assert.deepEqual(adaptContribution({...args,context:{...args.context,minBuyPct:"42"}}).blockers,["planning_minimum_ratio_mismatch"]);
    }
    assert.equal((await run(query)).calculationParameters.minimumExecutionRatioPct,80);
    for (const invalid of ["", "-1", "101", "0.123", ["85","40"]]) assert.equal(parseMinimumBuyPct(invalid).ok,false);
    assert.deepEqual(parseMinimumBuyPct(undefined),{ok:true,value:undefined});
  });
  it("preserves tickerless identity from the shared query through beta admission and serialization", async () => {
    // Same names with different asset types must remain distinct; no account-specific exception.
    for (const assetType of ["commodity", "pension", "stock"]) {
      const fixture = makeFixture();
      fixture.model.rows = [
        modelRow("AAA", 550000.12345, 5000, { ticker: null, assetName: "Manual holding", assetType }),
        modelRow("BBB", 450000.54321, 5000),
      ];
      const preview = await run(await loadQuery(fixture));
      assert.equal(preview.status, "ready");
      assert.equal(preview.rows[0].assetType, assetType);
      const args = betaAdmission(fixture, preview);
      const admitted = adaptContribution(args);
      assert.equal(admitted.state, "ready", JSON.stringify(admitted.blockers));
      assert.equal(admitted.result.rows[0].assetType, assetType);
      assert.deepEqual(admitted.result.rows.map(row=>row.currentValueKrw), preview.rows.map(row=>row.currentValueKrw));
      for (const change of [
        { assetType: "another_type" }, { assetType: null }, { name: "Another holding" },
        { accountCode: "foreign" }, { currentValueKrw: preview.rows[0].currentValueKrw + 1 },
      ]) {
        const changed = { ...preview, rows: preview.rows.map((row,index)=>index ? row : {...row,...change}) };
        assert.deepEqual(adaptContribution({...args,preview:changed}).blockers, ["planning_valuation_mismatch"]);
      }
      assert.deepEqual(adaptContribution({...args,after:{...args.after,rows:args.after.rows.slice(1)}}).blockers, ["planning_basis_changed"]);
    }
  });

  it("uses null defaults and honors explicit zero through the actual query and engine", async () => {
    const fixture = makeFixture();
    const query = await loadQuery(fixture);
    const defaults = await run(query, 1000);
    assert.equal(defaults.status, "ready");
    assert.equal(defaults.calculationParameters.trimDriftThresholdPct, 12);
    assert.equal(defaults.calculationParameters.minimumExecutionRatioPct, 85);
    assert.equal(defaults.totalTrimProceedsKrw, 0);

    fixture.settings = [{ minExecutionRatioPct: "0", trimDriftThreshold: "0", useTrendFilter: false }];
    const zero = await run(query, 1000);
    assert.equal(zero.status, "ready");
    assert.equal(zero.calculationParameters.trimDriftThresholdPct, 12);
    assert.equal(zero.totalTrimProceedsKrw, 0);
    assert.equal(zero.rows[0].allocationKey, `${accountId}:${fixture.model.rows[0].assetId}`);
    assert.ok(fixture.calls.every((call) => call.tenantContext === tenantContext));
  });

  it("requires both tenant and asset MA switches, and keeps gold and bonds exempt", async () => {
    const fixture = makeFixture();
    fixture.model.rows = [
      modelRow("AAA", 250000, 2500, { maAssetClass: "thematic" }),
      modelRow("BBB", 250000, 2500, { maAssetClass: "thematic", maRuleEnabled: false }),
      modelRow("CCC", 250000, 2500, { maAssetClass: "bond" }),
      modelRow("DDD", 250000, 2500, { assetName: "금현물", assetType: "commodity", ticker: null, maAssetClass: null }),
    ];
    fixture.ma = evidence(fixture.model.rows);
    const query = await loadQuery(fixture);
    const off = await run(query, 400000);
    assert.equal(off.status, "ready");
    assert.ok(off.rows.every((row) => row.maEffectiveMultiplier === 1));
    fixture.settings[0].useTrendFilter = true;
    const on = await run(query, 400000);
    assert.equal(on.status, "ready");
    assert.deepEqual(on.rows.map((row) => row.maEffectiveMultiplier), [0.5, 1, 1, 1]);
    assert.equal(on.ma120Evidence.mode, "enabled");
  });

  it("reinvests an overweight sale while preserving unknown fractional cost", async () => {
    const fixture = makeFixture();
    fixture.model.rows[0].currentValueKrw = 700000;
    fixture.model.rows[0].costBasisKrw = additionalContributionCostBasisKrw({ quantity: "2", averageCost: "100000", currency: "KRW", fractionalKrwValue: "350000", fractionalAvgCost: null }, null);
    const result = await run(await loadQuery(fixture), 1000);
    assert.equal(result.status, "ready");
    assert.equal(result.rows[0].costBasisKrw, null);
    assert.equal(result.rows[0].saleBucket, "A");
    assert.ok(result.netSaleProceedsKrw > 0);
  });

  it("retains the policy while reporting an MA evidence read failure", async () => {
    const fixture = makeFixture();
    fixture.settings[0].useTrendFilter = true;
    fixture.maFailure = true;
    const result = await run(await loadQuery(fixture));
    assert.equal(result.status, "ready");
    assert.equal(result.ma120Evidence.status, "read_failed");
    assert.ok(result.rows.every((row) => row.maEffectiveMultiplier === 1));
  });

  it("does not use a legacy foreign average cost converted at current FX as KRW sale-profit evidence", async () => {
    const fixture = makeFixture();
    fixture.model.rows[0].currentValueKrw = 700000;
    fixture.model.rows[0].currency = "USD";
    fixture.model.rows[0].market = "us";
    fixture.model.rows[0].costBasisKrw = 1;
    const result = await run(await loadQuery(fixture), 1000);
    assert.equal(result.status, "ready");
    assert.equal(result.rows[0].costBasisKrw, null);
    assert.equal(result.rows[0].saleBucket, "A");
    assert.ok(result.netSaleProceedsKrw > 0);
  });

  it("blocks an incomplete current vector and null valuation instead of silently filling them", async () => {
    const fixture = makeFixture();
    const query = await loadQuery(fixture);
    fixture.model.rows[1].targetWeightBps = 4000;
    const weights = await run(query);
    assert.equal(weights.status, "blocked");
    assert.ok(weights.blockers.includes("target_policy_incomplete"));
    fixture.model.rows[1].targetWeightBps = 5000;
    fixture.model.rows[1].currentValueKrw = null;
    const value = await run(query);
    assert.equal(value.status, "blocked");
    assert.ok(value.blockers.includes("valuation_identity_missing"));
  });

  it("admits an exit with zero new money and rejects duplicated sale funding", async () => {
    const fixture = makeFixture();
    fixture.model.rows[0].targetWeightBps = 0;
    fixture.model.rows[1].targetWeightBps = 10000;
    const input = parseContributionInput("0");
    assert.equal(input.state,"ready");
    const preview = await run(await loadQuery(fixture), input.amount);
    assert.equal(preview.status,"ready");
    assert.equal(preview.cashAmountKrw,0);
    const exit = fixture.model.rows[0].currentValueKrw;
    assert.equal(preview.netSaleProceedsKrw,exit);
    assert.equal(preview.totalAllocatedKrw,exit);
    assert.equal(preview.totalAvailableFundsKrw,exit);
    assert.equal(preview.postTopupTotalKrw,preview.currentPortfolioTotalKrw);
    const args = betaAdmission(fixture,preview);
    assert.equal(adaptContribution(args).state,"ready");
    for (const changed of [
      {totalAvailableFundsKrw:exit*2,residualCashKrw:exit},
      {postTopupTotalKrw:preview.currentPortfolioTotalKrw+exit},
    ]) {
      assert.deepEqual(adaptContribution({...args,preview:{...args.preview,...changed}}).blockers,["planning_funding_invariant"]);
    }
  });

  it("admits historical reduced-denominator previews under their saved versions and enforces v10 pooled funds", async () => {
    const fixture = makeFixture();
    fixture.settings[0].useTrendFilter = true;
    fixture.settings[0].minExecutionRatioPct = "80";
    const preview = await run(await loadQuery(fixture), 100000);
    const args = betaAdmission(fixture, preview);
    assert.equal(preview.cashAmountKrw, 100000);
    assert.equal(preview.totalAllocatedKrw, 80000);
    assert.equal(preview.postTopupTotalKrw, 1100000);
    assert.equal(preview.buyBudgetKrw, 100000);
    assert.equal(preview.minimumExecutionTargetKrw, 80000);
    const oldFunding = {initialNewBudgetKrw:80000, newBudgetKrw:80000, postTopupTotalKrw:1080000, buyBudgetKrw:80000};
    for (const version of ["gyeol_fin_explainable_rebalance_v8", "gyeol_fin_explainable_rebalance_v9"]) {
      const historical = {...args.preview, ...oldFunding, calculationPolicy:{...args.preview.calculationPolicy,version}};
      const admitted = adaptContribution({...args,preview:historical});
      assert.equal(admitted.state, "ready", JSON.stringify(admitted.blockers));
      assert.equal(admitted.result.buyBudgetKrw, 80000);
      assert.equal(admitted.result.postTopupTotalKrw, 1080000);
      assert.equal(admitted.result.calculationPolicy.version, version);
    }
    for (const wrong of [oldFunding, {buyBudgetKrw:80000}, {minimumExecutionTargetKrw:79000}]) {
      assert.deepEqual(adaptContribution({...args,preview:{...args.preview,...wrong}}).blockers, ["planning_funding_invariant"]);
    }
  });

  it("bridges a valid legacy vector to exact account and asset UUIDs including zero targets", async () => {
    const fixture = makeFixture();
    fixture.model.policyValidation.status = "missing";
    fixture.legacy = legacyFixture(fixture.model.rows, [10000, 0]);
    const result = await run(await loadQuery(fixture), 1000);
    assert.equal(result.status, "ready");
    assert.equal(result.source, "legacy_account_policy");
    assert.deepEqual(result.rows.map(row=>row.assetType), fixture.model.rows.map(row=>row.assetType));
    assert.deepEqual(result.rows.map((row) => row.targetWeightPct), [100, 0]);
    assert.equal(result.rows[1].trimReason, "eligible_zero_target_exit");
    assert.equal(result.rows[1].saleBucket, "A");
    assert.deepEqual(result.rows.map((row) => row.allocationKey), fixture.model.rows.map((row) => `${accountId}:${row.assetId}`));
    assert.equal(fixture.calls.filter((call) => call.kind === "universe").length, 1);
    assert.equal(fixture.calls.filter((call) => call.kind === "structure").length, 0);
  });

  it("stops a missing or conflicting legacy policy without a second universe or valuation read", async () => {
    for (const status of ["missing", "conflict"]) {
      const fixture = makeFixture();
      fixture.model.policyValidation.status = "missing";
      fixture.legacy.policy = { status, policy: null };
      const result = await run(await loadQuery(fixture));
      assert.equal(result.status, "blocked");
      assert.equal(result.source, "legacy_account_policy");
      assert.deepEqual(result.blockers, [status === "missing" ? "target_policy_missing" : "target_policy_conflict"]);
      assert.equal(fixture.calls.filter((call) => call.kind === "legacy").length, 1);
      assert.equal(fixture.calls.some((call) => ["universe", "structure"].includes(call.kind)), false);
    }
  });

  it("reuses the exact scoped valuation but still validates the independently read legacy universe", async () => {
    const fixture = makeFixture();
    fixture.model.policyValidation.status = "missing";
    fixture.legacy.structure = {
      ...fixture.legacy.structure,
      holdingRows: fixture.legacy.structure.holdingRows.map((row) => ({ ...row, currentValueKrw: 999999 })),
    };
    const query = await loadQuery(fixture);
    const result = await run(query);
    assert.equal(result.status, "ready");
    assert.deepEqual(result.rows.map((row) => row.currentValueKrw), [550000, 450000]);
    assert.equal(fixture.calls.some((call) => call.kind === "structure"), false);

    fixture.legacy.universe = buildTargetPolicyHoldingUniverse({
      account: "isa",
      holdings: [...fixture.legacy.universe.rows, { name: "new holding", market: "korea", currency: "KRW", ticker: "CCC" }],
    });
    const changedUniverse = await run(query);
    assert.equal(changedUniverse.status, "blocked");
    assert.ok(changedUniverse.blockers.includes("target_policy_universe_mismatch"));
  });

  it("blocks model omissions and duplicate legacy mappings instead of borrowing an instrument target", async () => {
    for (const mutation of [
      (fixture) => fixture.model.rows.pop(),
      (fixture) => fixture.model.rows.push(modelRow("AAA", 100000, 0, { assetId: "99999999-9999-4999-8999-999999999999" })),
    ]) {
      const fixture = makeFixture();
      fixture.model.policyValidation.status = "missing";
      fixture.legacy = legacyFixture(fixture.model.rows);
      mutation(fixture);
      const result = await run(await loadQuery(fixture));
      assert.equal(result.status, "blocked");
      assert.ok(result.blockers.some((reason) => reason.startsWith("valuation_identity_")));
    }
  });

  it("rejects a foreign account UUID before reading a legacy account-code policy", async () => {
    const fixture = makeFixture();
    fixture.model.policyValidation.status = "missing";
    fixture.model.rows[0].accountId = "99999999-9999-4999-8999-999999999999";
    const result = await run(await loadQuery(fixture));
    assert.equal(result.status, "blocked");
    assert.deepEqual(result.blockers, ["valuation_account_mismatch"]);
    assert.equal(fixture.calls.some((call) => call.kind === "legacy"), false);
  });

  it("projects settings through the supplied tenant transaction without coercing null to zero", async () => {
    let observedOwner;
    let observedSql;
    const settingsModule = await importWithPorts("../src/db/queries/tenant-settings.ts", {
      "@/db/tenant-transaction-context": {
        runTenantReadTransaction: async (owner, build) => {
          observedOwner = owner;
          return Promise.all(build({ query: async (sql) => {
            observedSql = sql;
            return [{ min_execution_ratio_pct: null, trim_drift_threshold: "0", usd_krw_rate: "1500", use_trend_filter: true }];
          } }));
        },
      },
    });
    const rows = await settingsModule.loadLatestTenantPortfolioSettingsRows(tenantContext);
    assert.equal(observedOwner, ownerUserId);
    assert.equal(rows[0].minExecutionRatioPct, null);
    assert.equal(rows[0].trimDriftThreshold, "0");
    assert.equal(rows[0].useTrendFilter, true);
    assert.match(observedSql, /where is_sample = false/);
  });

  it("keeps ambiguous valuation identities unknown in the real model query and scopes both joined owners", async () => {
    const { PgDialect } = await import("drizzle-orm/pg-core");
    const rows = [modelRow("AAA", 550000, 5000), modelRow("AAA", 450000, 5000, { assetId: "99999999-9999-4999-8999-999999999999" })]
      .map((row) => ({ ...row, quantity: "2", currentPrice: "110000", averageCost: "100000", fractionalKrwValue: "50000", fractionalAvgCost: null }));
    let predicate;
    let selectIndex=0;
    const select=()=>{ const index=selectIndex++; const result=index===1?[{id:accountId,code:"brokerage",name:"Synthetic"}]:rows;
      return {from(){return this;},innerJoin(){return this;},where(value){if(index===0)predicate=value;return this;},orderBy(){return Promise.resolve(result);},then(resolve){return Promise.resolve(result).then(resolve);}};
    };
    const modelModule = await importWithPorts("../src/db/queries/portfolio-target-policy.ts", {
      "@/db/client": { db: { select } },
      "@/db/queries/portfolio-analysis-scope-targets": { getPortfolioAnalysisScopeTargets: async ({ tenantContext: context }) => {
        assert.equal(context, tenantContext);
        return { includesAllOwnedAccounts: false, wholeAccountIds: [accountId], directAssetIds: [] };
      } },
      "@/db/queries/portfolio-structure": { getReadOnlyTenantPortfolioStructureForScope: async () => ({ holdingRows: rows.map((row) => ({ ...row, name: row.assetName, account: row.accountCode })), usdKrwRate: 1500, dataHealth: {} }) },
      "@/db/queries/tenant-target-policies": { loadCurrentTenantPortfolioTargetPolicy: async ({ tenantContext: context, scopeAccountId }) => {
        assert.equal(context, tenantContext);
        assert.equal(scopeAccountId, accountId);
        return { status: "missing", policy: null };
      } },
    });
    const model = await modelModule.getReadOnlyTenantPortfolioTargetPolicyModel({ scope, serviceDate: "2026-09-07", tenantContext });
    assert.equal(model.rows.length, 2);
    assert.ok(model.rows.every((row) => row.currentValueKrw === null && row.costBasisKrw === null));
    assert.deepEqual(new Set(model.rows.map((row) => row.assetId)), new Set(rows.map((row) => row.assetId)));
    const query = new PgDialect().sqlToQuery(predicate);
    assert.equal(query.params.filter((value) => value === ownerUserId).length, 2);
    assert.ok(query.params.includes(accountId));
  });
});

function run(query, cashAmountKrw = 100000) {
  return query.getReadOnlyTenantAdditionalContributionPreviewForScope({ cashAmountKrw, scope, tenantContext, now });
}

function betaAdmission(fixture, preview) {
  const model = {
    ...fixture.model, scope, serviceDate: preview.serviceDate,
    startingWeightSource: "approved_policy", exactPolicyUniverse: true,
    currentUniverseHash: "fixture-universe", plannedTargetRows: [],
    approvedPolicy: {status:"available",policy:{...fixture.model.approvedPolicy.policy,
      policyVersion:"portfolio_target_policy_v1",approvalRevision:1,universeHash:"fixture-universe",vectorHash:"fixture-vector"}},
    structure: {...fixture.model.structure, exclusions:[],holdingRows:fixture.model.rows.map(row=>({
      ...row,account:row.accountCode,name:row.assetName,priceAsOf:"2026-09-08T00:00:00Z",
      currentWeightPct:row.currentValueKrw / preview.currentPortfolioTotalKrw * 100,
    }))},
  };
  return {preview:{...preview,policyVersion:"portfolio_target_policy_v1"},before:model,after:structuredClone(model),
    legacyBefore:null,legacyAfter:null,targets:{state:"ready"},
    context:{mode:"domain",scope:scope.key,currency:"KRW"},serviceDate:preview.serviceDate,input:parseContributionInput(String(preview.cashAmountKrw))};
}

function modelRow(ticker, currentValueKrw, targetWeightBps, overrides = {}) {
  const digit = String(ticker.charCodeAt(0) - 64);
  return { accountCode: "isa", accountId, accountName: "ISA", assetId: `${digit.repeat(8)}-${digit.repeat(4)}-4${digit.repeat(3)}-8${digit.repeat(3)}-${digit.repeat(12)}`, assetName: ticker, assetType: "etf", market: "korea", currency: "KRW", ticker, buyability: "buyable", currentValueKrw, targetWeightBps, costBasisKrw: currentValueKrw - 50000, maAssetClass: "broad_index", maRuleEnabled: true, ...overrides };
}

function makeFixture() {
  const rows = [modelRow("AAA", 550000, 5000), modelRow("BBB", 450000, 5000)];
  const legacy = legacyFixture(rows);
  return {
    calls: [], settings: [{ minExecutionRatioPct: null, trimDriftThreshold: null, useTrendFilter: false }],
    model: { status: "ready", rows, structure: { ...legacy.structure, selectedAccount: "all" }, ma120HoldingRows: legacy.structure.holdingRows, policyValidation: { status: "available" }, approvedPolicy: { policy: { effectiveServiceDate: "2026-07-01", policyVersion: "fixture-v1" } } },
    ma: evidence(rows), maFailure: false, legacy,
  };
}

function evidence(rows) {
  return { policyVersion: "fixture", allocationEffect: "bounded_overlay", status: "ready", suppliedHoldingCount: rows.length, evaluatedHoldingCount: rows.length, usableCount: rows.length, unavailableCount: 0, rows: rows.filter((row) => row.ticker).map((row) => ({ instrumentKey: `${row.market}:${row.currency}:${row.ticker}`, status: "below_ma", priceBasis: "private_kis_raw_close", evidence: { availableObservationCount: 120, latestWindowPriceDate: "2026-09-07", ma120: 100, distanceFromMaPct: -4 }, unavailableReason: null })) };
}

function legacyFixture(rows, weights = rows.map((row) => row.targetWeightBps)) {
  const universe = buildTargetPolicyHoldingUniverse({ account: "isa", holdings: rows.map((row) => ({ ...row, name: row.assetName })) });
  const packet = buildTargetPolicyReviewPacket({ account: "isa", policyVersion: "legacy-fixture", effectiveServiceDate: "2026-07-01", currentHoldings: universe.rows, decisions: rows.map((row, index) => ({ market: row.market, currency: row.currency, ticker: row.ticker, targetWeightBps: weights[index], decision: weights[index] === 0 ? "zero_target" : "positive_target", exclusionReason: null })) });
  assert.equal(packet.status, "reviewable");
  return {
    universe,
    policy: { status: "available", policy: { approvalState: "approved", policyId: packet.policy.policyId, account: "isa", policyVersion: "legacy-fixture", effectiveServiceDate: "2026-07-01", universeHash: universe.universeHash, vectorHash: packet.vectorHash, vector: packet.canonicalVector } },
    structure: { selectedAccount: "isa", holdingRows: rows.map((row) => ({ ...row, account: "isa", name: row.assetName })), totalValueKrw: rows.reduce((sum, row) => sum + row.currentValueKrw, 0) },
  };
}

async function loadQuery(fixture) {
  const read = (kind, value) => async (args) => { fixture.calls.push({ kind, ...args }); return value(); };
  return importWithPorts("../src/db/queries/additional-contribution.ts", {
    '@/db/queries/additional-contribution-modifiers':{readAdditionalContributionModifiers:async()=>({modifiers:{fundingBasis:'KRW',fx:{status:'unavailable',reason:'fixture'},regime:{status:'unavailable',reason:'fixture'},eventScore:{status:'unavailable',reason:'fixture'},performance:{status:'unavailable',reason:'fixture'}},rows:{}})},
    "@/db/queries/portfolio-target-policy": { getReadOnlyTenantPortfolioTargetPolicyModel: read("model", () => fixture.model) },
    "@/db/queries/tenant-settings": { loadLatestTenantPortfolioSettingsRows: async (context) => { fixture.calls.push({ kind: "settings", tenantContext: context }); return fixture.settings; } },
    "@/db/queries/additional-contribution-ma120": { getReadOnlyTenantAdditionalContributionMa120Evidence: async () => { if (fixture.maFailure) throw new Error("fixture unavailable"); return fixture.ma; } },
    "@/db/queries/portfolio-structure": { getReadOnlyTenantPortfolioStructure: read("structure", () => fixture.legacy.structure) },
    "@/db/queries/target-policy": { getReadOnlyTenantApprovedTargetPolicy: read("legacy", () => fixture.legacy.policy) },
    "@/db/queries/target-policy-holding-universe": { getReadOnlyTenantTargetPolicyHoldingUniverse: read("universe", () => fixture.legacy.universe) },
  });
}

// Exercise production orchestration and calculation; replace only I/O modules.
// Each import owns its ports and removes the hook before the test executes.
async function importWithPorts(path, ports) {
  const registryKey = `__vardaContributionTestPorts${++moduleSequence}`;
  globalThis[registryKey] = ports;
  const stubUrls = new Map(Object.entries(ports).map(([specifier, exports]) => [specifier, `data:text/javascript,${encodeURIComponent(Object.keys(exports).map((name) => `export const ${name} = globalThis[${JSON.stringify(registryKey)}][${JSON.stringify(specifier)}][${JSON.stringify(name)}];`).join("\n"))}`]));
  const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
    if (specifier === "server-only") return { url: "data:text/javascript,export {};", shortCircuit: true };
    if (stubUrls.has(specifier)) return { url: stubUrls.get(specifier), shortCircuit: true };
    if (specifier.startsWith("@/")) return nextResolve(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
    return nextResolve(specifier, context);
  } });
  try {
    const url = new URL(path, import.meta.url);
    url.searchParams.set("query-integration", String(moduleSequence));
    return await import(url.href);
  } finally {
    hooks.deregister();
    delete globalThis[registryKey];
  }
}
