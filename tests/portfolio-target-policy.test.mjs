import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { contributionBuyHoldKey, readContributionBuyHold, readContributionBuyHoldEdits } from "../src/lib/contribution-buy-hold.ts";
import { UPDATE_CONTRIBUTION_BUY_HOLD } from "../src/db/contribution-buy-hold-sql.ts";

import {
  buildCurrentAllocationStartingWeights,
  preservePortfolioTargetDraft,
  buildPortfolioTargetPolicyRecord,
  createPortfolioTargetUniverseHash,
  normalizePortfolioTargetUniverse,
  parseTargetWeightPercent,
  serializePortfolioTargetPolicyRows,
} from "../src/lib/portfolio-target-policy.ts";

const ACCOUNT_A = "11111111-1111-4111-8111-111111111111";
const ACCOUNT_B = "22222222-2222-4222-8222-222222222222";
const ASSET_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ASSET_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ASSET_C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

const allScope = Object.freeze({ kind: "all", key: "all", label: "전체" });

describe("portfolio target policy", () => {
  it("accepts explicit complete liquidation and refuses missing or empty target fields", () => {
    const universe = normalizePortfolioTargetUniverse([
      holding({accountId:ACCOUNT_A,assetId:ASSET_A,value:100,ticker:"V"}),
      holding({accountId:ACCOUNT_A,assetId:ASSET_B,value:200,ticker:"Q"}),
    ]).rows;
    const record = decisions => buildPortfolioTargetPolicyRecord({universe, scope:allScope, effectiveServiceDate:"2026-12-02", decisions});
    const zeros = universe.map(row=>({assetId:row.assetId,targetWeightBps:0}));
    assert.equal(record(zeros).status,"ready");
    assert.equal(record(zeros.slice(0,1)).status,"blocked");
    for(const value of [null,undefined,""]) assert.equal(record([zeros[0],{...zeros[1],targetWeightBps:value}]).status,"blocked");
  });

  it("keeps a buy hold through a holding replacement, zero quantity and quote refresh; omitted edits do not release it", async () => {
    const pg = new PGlite();
    const owner = "11111111-aaaa-4111-8111-111111111111";
    const row = {market:"us",currency:"USD",ticker:"VOO",assetId:ASSET_A,accountId:ACCOUNT_A};
    const data = new FormData();
    try {
      await pg.exec("create table accounts(id uuid primary key, canonical_owner_user_id uuid, is_active boolean default true)");
      await pg.query("insert into accounts(id,canonical_owner_user_id) values ($1,$3),($2,$3)",[ACCOUNT_A,ACCOUNT_B,owner]);
      await pg.exec(await readFile(new URL("../drizzle/0071_contribution_buy_holds.sql",import.meta.url),"utf8"));
      const flags = async id => (await pg.query("select contribution_buy_holds as flags from accounts where id=$1",[id])).rows[0].flags;
      assert.equal(readContributionBuyHold(undefined,row),false);
      assert.equal(readContributionBuyHold(await flags(ACCOUNT_A),row),false);
      const saveEdits = async () => {
        for(const edit of readContributionBuyHoldEdits([row],data)) {
          await pg.query(UPDATE_CONTRIBUTION_BUY_HOLD,[owner,edit.accountId,edit.key,edit.value]);
        }
      };
      data.set("buyHold:0","true"); await saveEdits();
      data.delete("buyHold:0"); await saveEdits();
      const imported = {...row,assetId:ASSET_C,ticker:" voo ",market:"US",currency:"usd",quantity:0,currentPrice:400};
      assert.equal(readContributionBuyHold(await flags(ACCOUNT_A),imported),true);
      assert.equal(readContributionBuyHold(await flags(ACCOUNT_B),imported),false);
      assert.equal(readContributionBuyHold(await flags(ACCOUNT_A),{...imported,ticker:"VXUS"}),false);
      await assert.rejects(pg.query(UPDATE_CONTRIBUTION_BUY_HOLD,[ACCOUNT_B,ACCOUNT_A,contributionBuyHoldKey(row),false]));
      assert.equal(readContributionBuyHold(await flags(ACCOUNT_A),row),true);
      data.set("buyHold:0","false"); await saveEdits();
      assert.deepEqual(await flags(ACCOUNT_A),{});
      data.set("buyHold:0",""); assert.equal(readContributionBuyHoldEdits([row],data),null);
    } finally { await pg.close(); }
  });
  it("retains explicit zero and prior intent after new holdings without assigning new targets", () => {
    const universe = normalizePortfolioTargetUniverse([
      holding({ accountId: ACCOUNT_A, assetId: ASSET_A, value: 600, ticker: "AAA" }),
      holding({ accountId: ACCOUNT_A, assetId: ASSET_B, value: 300, ticker: "BBB" }),
      holding({ accountId: ACCOUNT_B, assetId: ASSET_C, value: 100, ticker: "AAA" }),
    ]).rows;
    const previous = universe.slice(0, 2).map((row, i) => ({ ...row, targetWeightBps: i === 0 ? 0 : 10_000 }));
    const draft = preservePortfolioTargetDraft(universe, previous);
    assert.equal(draft.get(ASSET_A), 0);
    assert.equal(draft.get(ASSET_B), 10_000);
    assert.equal(draft.get(ASSET_C), null, "same ticker in another account never inherits an intent");
    assert.equal(preservePortfolioTargetDraft([{...universe[0], currency: "USD"}], previous).get(ASSET_A), null);
    assert.equal(preservePortfolioTargetDraft(universe, [...previous, previous[0]]).get(ASSET_A), null);
  });
  it("uses account and asset identity when the same ticker exists in two accounts", () => {
    const universe = normalizePortfolioTargetUniverse([
      holding({ accountId: ACCOUNT_B, assetId: ASSET_B, value: 400, ticker: "VOO" }),
      holding({ accountId: ACCOUNT_A, assetId: ASSET_A, value: 600, ticker: "VOO" }),
    ]);

    assert.equal(universe.status, "ready");
    assert.deepEqual(
      universe.rows.map((row) => [row.accountId, row.assetId, row.ticker]),
      [
        [ACCOUNT_A, ASSET_A, "VOO"],
        [ACCOUNT_B, ASSET_B, "VOO"],
      ],
    );

    const record = buildPortfolioTargetPolicyRecord({
      decisions: [
        { assetId: ASSET_A, targetWeightBps: 6_000 },
        { assetId: ASSET_B, targetWeightBps: 4_000 },
      ],
      effectiveServiceDate: "2026-08-13",
      scope: allScope,
      universe: universe.rows,
    });
    assert.equal(record.status, "ready");
    assert.match(record.universeHash, /^sha256:[0-9a-f]{64}$/);
    assert.match(record.vectorHash, /^sha256:[0-9a-f]{64}$/);
  });

  it("preserves an explicit zero row for an asset that is not buyable", () => {
    const universe = normalizePortfolioTargetUniverse([
      holding({ accountId: ACCOUNT_A, assetId: ASSET_A, value: 1_000 }),
      holding({
        accountId: ACCOUNT_A,
        assetId: ASSET_C,
        assetName: "Fount",
        assetType: "managed_portfolio",
        value: 200,
        ticker: null,
      }),
    ]);
    const accepted = buildPortfolioTargetPolicyRecord({
      decisions: [
        { assetId: ASSET_A, targetWeightBps: 10_000 },
        { assetId: ASSET_C, targetWeightBps: 0 },
      ],
      effectiveServiceDate: "2026-08-13",
      scope: allScope,
      universe: universe.rows,
    });
    const rejected = buildPortfolioTargetPolicyRecord({
      decisions: [
        { assetId: ASSET_A, targetWeightBps: 9_000 },
        { assetId: ASSET_C, targetWeightBps: 1_000 },
      ],
      effectiveServiceDate: "2026-08-13",
      scope: allScope,
      universe: universe.rows,
    });

    assert.equal(accepted.status, "ready");
    assert.equal(accepted.rows.find((row) => row.assetId === ASSET_C)?.targetWeightBps, 0);
    assert.equal(rejected.status, "blocked");
    assert.ok(rejected.blockers.includes("positive_target_not_buyable"));
  });

  it("allows the reviewed manual KRX gold holding to have a positive target", () => {
    const universe = normalizePortfolioTargetUniverse([
      holding({ accountId: ACCOUNT_A, assetId: ASSET_A, value: 900 }),
      holding({
        accountId: ACCOUNT_A,
        assetId: ASSET_C,
        assetName: "금현물",
        assetType: "commodity",
        value: 100,
        ticker: null,
      }),
    ]);
    const record = buildPortfolioTargetPolicyRecord({
      decisions: [
        { assetId: ASSET_A, targetWeightBps: 9_000 },
        { assetId: ASSET_C, targetWeightBps: 1_000 },
      ],
      effectiveServiceDate: "2026-08-13",
      scope: allScope,
      universe: universe.rows,
    });

    assert.equal(universe.status, "ready");
    assert.equal(
      universe.rows.find((row) => row.assetId === ASSET_C)?.buyability,
      "buyable",
    );
    assert.equal(record.status, "ready");
    assert.equal(
      record.rows.find((row) => row.assetId === ASSET_C)?.targetWeightBps,
      1_000,
    );
  });

  it("builds deterministic hashes and exact current-allocation starting weights", () => {
    const forward = normalizePortfolioTargetUniverse([
      holding({ accountId: ACCOUNT_A, assetId: ASSET_A, value: 2 }),
      holding({ accountId: ACCOUNT_B, assetId: ASSET_B, value: 1 }),
    ]);
    const reverse = normalizePortfolioTargetUniverse([
      holding({ accountId: ACCOUNT_B, assetId: ASSET_B, value: 1 }),
      holding({ accountId: ACCOUNT_A, assetId: ASSET_A, value: 2 }),
    ]);

    assert.equal(
      createPortfolioTargetUniverseHash({ scope: allScope, universe: forward.rows }),
      createPortfolioTargetUniverseHash({ scope: allScope, universe: reverse.rows }),
    );
    const weights = buildCurrentAllocationStartingWeights(forward.rows);
    assert.equal([...weights.values()].reduce((sum, value) => sum + value, 0), 10_000);
    assert.deepEqual([weights.get(ASSET_A), weights.get(ASSET_B)], [6_667, 3_333]);
  });

  it("parses percent input to exact basis points", () => {
    assert.equal(parseTargetWeightPercent("35"), 3_500);
    assert.equal(parseTargetWeightPercent("12.34"), 1_234);
    assert.equal(parseTargetWeightPercent("100.01"), null);
    assert.equal(parseTargetWeightPercent("1.234"), null);
  });

  it("serializes persistence rows with the exact PostgreSQL record keys", () => {
    const rows = JSON.parse(
      serializePortfolioTargetPolicyRows([
        {
          accountId: ACCOUNT_A,
          assetId: ASSET_A,
          assetName: "KODEX 200",
          market: "korea",
          currency: "KRW",
          ticker: "069500",
          buyability: "buyable",
          targetWeightBps: 10_000,
        },
      ]),
    );

    assert.deepEqual(rows, [
      {
        account_id: ACCOUNT_A,
        asset_id: ASSET_A,
        asset_name: "KODEX 200",
        market: "korea",
        currency: "KRW",
        ticker: "069500",
        buyability: "buyable",
        target_weight_bps: 10_000,
      },
    ]);
    assert.equal("accountId" in rows[0], false);
    assert.equal("targetWeightBps" in rows[0], false);
  });
});

function holding({
  accountId,
  assetId,
  assetName,
  assetType = "etf",
  value,
  ticker = "069500",
}) {
  return Object.freeze({
    accountCode: accountId === ACCOUNT_A ? "brokerage" : "second",
    accountId,
    accountName: accountId === ACCOUNT_A ? "증권" : "두 번째 계좌",
    assetId,
    assetName: assetName ?? ticker ?? "관리형 자산",
    assetType,
    market: "korea",
    currency: "KRW",
    ticker,
    currentValueKrw: value,
  });
}


describe("independent target plan identities",()=>{
  it("retains 0/50/50 intent across first purchase and liquidation without creating holdings",async()=>{
    const {unionTargetPlanRows,targetPlanRowId}=await import("../src/lib/portfolio-target-plan.ts");
    const accounts=[{id:ACCOUNT_A,code:"brokerage",name:"Synthetic"}];
    const a=holding({accountId:ACCOUNT_A,assetId:ASSET_A,value:60,ticker:"AAA"});
    const b=holding({accountId:ACCOUNT_A,assetId:ASSET_B,value:40,ticker:"BBB"});
    const id=targetPlanRowId(ASSET_A,ACCOUNT_A,"korea","KRW","CCC");
    const saved=[{...a,originAssetId:ASSET_A,targetWeightBps:0},{...b,originAssetId:ASSET_B,targetWeightBps:5000},{...a,assetId:id,originAssetId:null,ticker:"CCC",assetName:"Candidate",targetWeightBps:5000}];
    const before=unionTargetPlanRows([a,b],saved,accounts);
    assert.equal(before.length,3);assert.equal(before.reduce((n,r)=>n+r.currentValueKrw,0),100);
    assert.equal(before.find(r=>r.assetId===id).heldAssetId,null);
    const after=unionTargetPlanRows([a,b,{...a,assetId:ASSET_C,ticker:"CCC",currentValueKrw:25}],saved,accounts);
    assert.equal(after.length,3);assert.equal(after.find(r=>r.assetId===id).heldAssetId,ASSET_C);
    const sold=unionTargetPlanRows([a],saved,accounts);
    assert.equal(sold.find(r=>r.assetId===ASSET_B).currentValueKrw,0);
    assert.equal(sold.find(r=>r.assetId===ASSET_B).heldAssetId,null);
    assert.deepEqual(saved.map(r=>r.targetWeightBps),[0,5000,5000]);
    assert.throws(()=>unionTargetPlanRows([a,a],saved,accounts),/ambiguous_holding/);
    assert.throws(()=>unionTargetPlanRows([],saved,[]),/target_account/);
    assert.notEqual(targetPlanRowId(ASSET_A,ACCOUNT_B,"korea","KRW","CCC"),id);
    const record=buildPortfolioTargetPolicyRecord({scope:allScope,effectiveServiceDate:"2026-09-29",policyVersion:"portfolio_target_policy_v2",universe:normalizePortfolioTargetUniverse(before).rows,decisions:saved.map(r=>({assetId:r.assetId,targetWeightBps:r.targetWeightBps}))});
    assert.equal(record.status,"ready");
    const serialized=JSON.parse(serializePortfolioTargetPolicyRows(record.rows,record.policyVersion));
    assert.equal(serialized.find(r=>r.asset_id===id).origin_asset_id,null);
  });
});
