import assert from "node:assert/strict";
import { test } from "node:test";
import { importWithPorts } from "./helpers/import-with-ports.mjs";
import { applyNativeEvent, createNativePortfolioState } from "../src/lib/native-portfolio-ledger.ts";
import { investmentKrwEvidence } from "../src/lib/native-investment-basis.ts";
import { previewReviewedOpening } from "../src/lib/reviewed-opening-cost.ts";

const instrument = { key:"KRW:123456", market:"korea", currency:"KRW", ticker:"123456", name:"Test" };
function fixture() {
  const assetId = "asset", accountId = "account", at = "2025-01-04T01:00:00.000Z";
  const { state } = createNativePortfolioState({accountId, at, cashTracking:"excluded",
    positions:[{assetId, currency:"KRW", quantity:"6", costLots:null}]});
  const entries = [{id:"start", accountId, data:{event:{type:"opening", at}, state}}];
  const account = {id:accountId, active:true, state, assets:[{...instrument,id:assetId}]};
  const point = (day, quantity, quantityDelta, price) => ({
    date:"2025-01-0"+day, valueKrw:quantity*price,
    trades:[{...instrument, quantityDelta, price, fxRate:1, flowKrw:quantityDelta*price}],
    positions:[{...instrument, quantity, price, fxRate:1, valueKrw:quantity*price}],
  });
  const approved = {accountId, history:{source:"broker_account_review_v1", materialized:true,
    currency:"KRW", basis:"reviewed_holdings_excluding_cash", excludedLabels:[],
    startDate:"2025-01-02", endDate:"2025-01-04",
    points:[point(2,5,5,100), point(3,10,5,200), point(4,6,-4,150)]}};
  return {account, entries, approved};
}

test("opening preview reconciles daily units and reuses proportional disposal without adding a second purchase", () => {
  const {account,entries,approved} = fixture();
  const sale = {id:"sale",type:"sell",assetId:"asset",at:"2025-01-05T00:00:00.000Z",sequence:1,source:"test",
    currency:"KRW",quantity:"2",price:"175",settlementStatus:"unconfirmed"};
  const result = applyNativeEvent(account.state, sale);
  assert.ok(result.ok);
  entries.push({id:"sale", accountId:account.id, data:{event:sale,state:result.next}});
  account.state = result.next;
  const copy = structuredClone(entries);
  const preview = previewReviewedOpening(account, entries, approved);
  const report = investmentKrwEvidence(preview.projected, [], "2025-01-05T01:00:00.000Z");
  assert.deepEqual(preview.restored, ["asset"]);
  assert.equal(report.positions[0].costKrw,"600");
  assert.equal(report.trades.length,1);
  assert.equal(report.trades[0].realizedPnlKrw,"50");
  assert.deepEqual(entries,copy);
  assert.deepEqual(previewReviewedOpening(account,entries,approved),preview);
});

test("opening preview rejects wrong account, absent approval, gaps and inconsistent flow evidence", () => {
  for (const mutate of [a => a.accountId = "other", a => delete a.history.materialized,
    a => a.history.points.splice(1,1), a => delete a.history.points[1].trades,
    a => a.history.points[1].trades[0].flowKrw = 999]) {
    const {account,entries,approved} = fixture();
    mutate(approved);
    assert.throws(() => previewReviewedOpening(account,entries,approved),/review_/);
  }
});

test("duplicate symbols with an existing basis and missing intermediate marks cannot supply an opening", () => {
  const {account,entries,approved} = fixture();
  const partial = structuredClone(approved);
  Object.assign(partial.history.points[1], {valueKrw:null,positions:[],trades:[]});
  assert.throws(() => previewReviewedOpening(account,entries,partial), /review_evidence_incomplete/);
  account.assets.push({...account.assets[0],id:"duplicate"});
  account.state.positions.push({...account.state.positions[0],assetId:"duplicate",costLots:[{
    at:account.state.at,amount:"100",currency:"KRW",source:"test",remaining:{n:"1",d:"1"},
  }]});
  assert.throws(() => previewReviewedOpening(account,entries,approved), /review_identity_ambiguous/);
});

test("matching final shares cannot conceal an earlier discrepancy or an ambiguous intraday sale", () => {
  for (const mixed of [true,false]) {
    const {account,entries,approved} = fixture();
    const trades = approved.history.points[0].trades;
    if (mixed) trades.push({...trades[0], quantityDelta:-1,flowKrw:-100});
    else Object.assign(trades[0],{quantityDelta:4,flowKrw:400});
    const result = previewReviewedOpening(account,entries,approved);
    assert.equal(result.unresolved[0].reason,mixed ? "intraday_order_unknown" : "daily_quantity_mismatch");
    assert.equal(result.projected.state.positions[0].costLots,null);
  }
});

test("a full sale still uses pre-opening acquisition FX and avoids fetching FX for won-only accounts", async () => {
  for (const currency of ["USD","KRW"]) {
    const old = "2025-01-01T00:00:00.000Z", at = "2025-06-01T00:00:00.000Z", sold = "2025-06-03T00:00:00.000Z";
    const {state} = createNativePortfolioState({accountId:"a",at,cashTracking:"excluded",
      positions:[{assetId:"asset",quantity:"1",currency,costLots:[{at:old,amount:"100",currency,source:"test",remaining:{n:"1",d:"1"}}]}]});
    const event = {id:"sale",type:"sell",assetId:"asset",at:sold,sequence:1,source:"test",
      currency,quantity:"1",price:"120",settlementStatus:"unconfirmed"};
    const result = applyNativeEvent(state,event);
    assert.ok(result.ok);
    let queries = 0;
    const [{loadNativeInvestmentBasis}] = await importWithPorts(["src/db/queries/native-investment-basis.ts"],{
      "@/db/client": {sqlClient:{query: async (_, [from, through]) => {
        queries++;
        return [[old,"1300"],[sold,"1400"]].filter(([date])=>date>=from && date<=through)
          .map(([date,rate])=>({observedAt:date, fetchedAt:date, rate, source:"test"}));
      }}},
      "@/db/queries/native-portfolio-ledger": {readNativeLedger:async()=>({
        accountsComplete:true, entriesComplete:true, accounts:[{id:"a",state:result.next}],
        entries:[{id:"opening",accountId:"a",data:{event:{type:"opening",at},state}},
          {id:"sale", accountId:"a",data:{event,state:result.next}}]
      })},
    });
    const [basis] = await loadNativeInvestmentBasis({ownerUserId:"test"}, "2025-06-04T00:00:00.000Z",false,"a");
    assert.equal(basis.trades[0].realizedPnlKrw,currency==="USD" ? "38000" : "20");
    assert.equal(queries,currency==="USD" ? 1 : 0);
  }
});
