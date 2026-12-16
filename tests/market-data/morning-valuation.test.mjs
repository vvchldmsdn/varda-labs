import assert from "node:assert/strict";
import { it } from "node:test";
import { importWithPorts } from "../helpers/import-with-ports.mjs";
import { openingValuationFx } from "../../src/lib/market-data/current-valuation-fx.ts";
import { isFreshFxEvidence } from "../../src/lib/market-data/tenant-live-fx-sync-policy.ts";
import { allowsSnapshotCloseReceipt } from "../../src/lib/snapshots/official-close-receipt.ts";
import { ECB_VALUATION_POLICY, ECB_VALUATION_SOURCE } from "../../src/lib/market-data/ecb-valuation-fx.ts";

const day = "2026-12-16";
const beforePublication = new Date("2026-12-15T23:01:00Z");
const fixing = {serviceDate:day, referenceDate:"2026-12-15", fetchedAt:new Date("2026-12-15T22:58:00Z"),
  rate:"1341.55", source:ECB_VALUATION_SOURCE, policy:ECB_VALUATION_POLICY, evidenceKind:"closing_reference"};
const publication = { observedAt:new Date("2026-12-16T00:02:31Z"), fetchedAt:new Date("2026-12-16T00:15:00Z"),
  usdKrw:"1340.713379", rateKind:"daily_reference",status:"ok",source:"er-api_open_access" };

it("uses only the published service fixing before a dated quote, never a backfill or future receipt",async()=>{
  const mark=openingValuationFx(fixing,beforePublication);
  assert.equal(mark.rate,"1341.55");
  assert.equal(mark.observedAt,"2026-12-15T22:00:00.000Z");
  assert.equal(mark.fetchedAt,fixing.fetchedAt.toISOString());
  assert.equal(openingValuationFx(fixing,new Date("2026-12-15T22:57:00Z")),null);
  for(const override of [{serviceDate:"2026-12-15"},{referenceDate:day},{evidenceKind:"historical_reconstruction"},{policy:"old"},{rate:"0"}])
    assert.equal(openingValuationFx({...fixing,...override},beforePublication),null);
  let reads=0;
  const [reader]=await importWithPorts(["src/db/queries/portfolio-opening-fx.ts"],{
    "@/db/queries/daily-valuation-fx":{loadDailyValuationFx:async d=>{assert.equal(d,day);reads++;return fixing;}},
  });
  const stale={...publication,observedAt:new Date("2026-12-15T00:02:31Z"),fetchedAt:fixing.fetchedAt};
  assert.equal((await reader.loadPortfolioOpeningFx([stale],beforePublication)).rate,fixing.rate);
  assert.equal(await reader.loadPortfolioOpeningFx([publication],publication.fetchedAt),null);
  assert.equal(await reader.loadPortfolioOpeningFx([publication,{...publication,usdKrw:"1399"}],publication.fetchedAt),null);
  assert.equal(reads,1);
});

it("expires a dated reference at 07:00 KST regardless of when the provider was checked",()=>{
  const next=new Date("2026-12-16T22:00:00.000Z");
  assert.equal(isFreshFxEvidence(publication,new Date(next.getTime()-1)),true);
  assert.equal(isFreshFxEvidence({...publication,fetchedAt:next},next),false);
  for(const override of [{observedAt:null},{rateKind:null},{source:"kis"},{observedAt:new Date("2026-12-16T00:20:00Z")}])
    assert.equal(isFreshFxEvidence({...publication,...override},publication.fetchedAt),false);
});

it("does not publish stale, future or undated ER responses or claim a protected row was replaced",async t=>{
  t.mock.timers.enable({apis:["Date"],now:publication.fetchedAt});
  let request={},writes=0,result={status:"skipped",plannedWrite:{reason:"imported_legacy_row_preserved"}};
  const [job]=await importWithPorts(["src/lib/market-data/session-fx-refresh.ts"],{
    "@/db/client":{db:{select:()=>({from:()=>({where:()=>({orderBy:()=>({limit:async()=>[]})})})})}},
    "@/lib/market-data/fx-refresh":{fetchUsdKrwFxCandidate:async()=>({
      provider:"er-api-open",pair:"USD/KRW",rateDate:day,...publication,providerTimestamp:publication.observedAt.toISOString(),...request,
    })},
    "@/lib/market-data/fx-refresh-job":{runUsdKrwFxCandidateJob:async()=>{writes++;return result;}},
  });
  for(request of [{rateDate:"2026-12-15"},{providerTimestamp:null},{providerTimestamp:"2026-12-16T13:00:00Z"},{usdKrw:0}])
    assert.equal((await job.refreshSessionFx()).ok,false);
  assert.equal(writes,0);
  request={};
  assert.equal((await job.refreshSessionFx()).ok,false);
  result={status:"written"};
  assert.equal((await job.refreshSessionFx()).ok,true);
  assert.equal(writes,2);
});

it("recovers only the shared fixing when a manual click precedes the 07:00 cron",async t=>{
  t.mock.timers.enable({apis:["Date"],now:beforePublication});
  let stored=null,calls=0;
  const [job]=await importWithPorts(["src/lib/market-data/session-fx-refresh.ts"],{
    "@/db/client":{db:{select:()=>({from:()=>({where:()=>({orderBy:()=>({limit:async()=>[]})})})})}},
    "@/db/queries/daily-valuation-fx":{
      loadDailyValuationFx:async()=>stored,
      ensureDailyValuationFx:async date=>{assert.equal(date,day);calls++;stored=fixing;},
    },
    "@/lib/market-data/fx-refresh":{fetchUsdKrwFxCandidate:async()=>assert.fail("before publication")},
    "@/lib/market-data/fx-refresh-job":{runUsdKrwFxCandidateJob:async()=>assert.fail("wrong writer")},
  });
  assert.equal(await job.getCurrentUsdKrwEvidence(),null);
  assert.equal(calls,0);
  assert.deepEqual(await job.refreshSessionFx({manual:true}),{ok:true,cacheHit:false});
  assert.equal((await job.getCurrentUsdKrwEvidence()).usdKrw,fixing.rate);
  assert.equal((await job.refreshSessionFx({manual:true})).cacheHit,true);
  assert.equal(calls,1);
});

it("rechecks an older daily quote without changing first receipt or accepting same-time conflicts",async t=>{
  t.mock.timers.enable({apis:["Date"],now:publication.fetchedAt});
  let calls=0,writes=0,override={};
  const [job]=await importWithPorts(["src/lib/market-data/session-fx-refresh.ts"],{
    "@/db/client":{db:{select:()=>({from:()=>({where:()=>({orderBy:()=>({limit:async()=>[publication]})})})})}},
    "@/lib/market-data/fx-refresh":{fetchUsdKrwFxCandidate:async()=>{
      calls++;
      return {...publication,provider:"er-api-open",pair:"USD/KRW",rateDate:day,fetchedAt:new Date().toISOString(),
        providerTimestamp:publication.observedAt.toISOString(),...override};
    }},
    "@/lib/market-data/fx-refresh-job":{runUsdKrwFxCandidateJob:async()=>{writes++;return {status:"written"};}},
  });
  t.mock.timers.tick(3599999);
  assert.equal((await job.refreshSessionFx({manual:true})).cacheHit,true);
  t.mock.timers.tick(1);
  assert.equal((await job.refreshSessionFx()).cacheHit,true);
  assert.equal(calls,0);
  assert.deepEqual(await job.refreshSessionFx({manual:true}),{ok:true,cacheHit:false,recheckAfterSeconds:3600});
  assert.equal(calls,1);
  override={usdKrw:"9999"};
  assert.equal((await job.refreshSessionFx({manual:true})).ok,false);
  assert.equal(writes,0);
  override={usdKrw:"1370",providerTimestamp:"2026-12-16T01:00:00Z"};
  assert.equal((await job.refreshSessionFx({manual:true})).ok,true);
  assert.equal(writes,1);
});

it("protects both authenticated crons, including the write switch and response redaction",async()=>{
  let authorized=false,calls=0;
  const prior=process.env.MARKET_CYCLE_CRON_WRITE_ENABLED;
  const routes=await importWithPorts(["src/app/api/cron/market-reference/run/route.ts","src/app/api/cron/snapshots/reconcile/route.ts"],{
    "@/lib/admin-auth":{isAuthorizedAdminJob:()=>authorized},
    "@/lib/market-data/fx-collection":{collectScheduledReference:async()=>{calls++;throw Error("sensitive_detail");}},
    "@/lib/snapshots/retry-runner":{runSnapshotRetry:async()=>{calls++;return {ok:true,status:"completed"};}},
    "next/server":{NextResponse:{json:(body,options)=>Response.json(body,options)}},
  });
  try {
    for (const [i,route] of routes.entries()) {
      const req=query=>new Request("https://example.invalid/cron"+(query??""));
      authorized=false;
      assert.equal((await route.GET(req())).status,401);
      authorized=true;
      assert.equal((await route.GET(req("?account=other"))).status,400);
      process.env.MARKET_CYCLE_CRON_WRITE_ENABLED="false";
      assert.equal((await route.GET(req())).status,409);
      assert.equal(calls,i);
      process.env.MARKET_CYCLE_CRON_WRITE_ENABLED="true";
      const response=await route.GET(req());
      assert.equal(response.status,i===0?502:200);
      assert.equal(response.headers.get("cache-control"),"no-store");
      assert.doesNotMatch(await response.text(),/sensitive_detail/);
      assert.equal(calls,i+1);
    }
  } finally {
    if(prior==null)delete process.env.MARKET_CYCLE_CRON_WRITE_ENABLED;
    else process.env.MARKET_CYCLE_CRON_WRITE_ENABLED=prior;
  }
});

it("only accepts an exact KIS raw close after the NY date has ended, including DST",()=>{
  const row={market:"us",currency:"USD",ticker:"VOO",priceDate:"2026-12-15",providerSymbol:"VOO",providerExchange:"AMS",
    source:"kis_overseas_dailyprice:AMS:raw_v2",fetchedAt:new Date("2026-12-16T05:00:00Z")};
  assert.equal(allowsSnapshotCloseReceipt(row,row.fetchedAt),true);
  for (const v of [{fetchedAt:new Date("2026-12-16T04:59:59Z")},{source:"kis_overseas_dailyprice:AMS:adjusted_v1"},{providerExchange:"NAS"},{providerSymbol:"QQQ"}])
    assert.equal(allowsSnapshotCloseReceipt({...row,...v},row.fetchedAt),false);
  assert.equal(allowsSnapshotCloseReceipt({...row,priceDate:"2026-09-08",fetchedAt:new Date("2026-09-09T04:00:00Z")},row.fetchedAt),true);
});
