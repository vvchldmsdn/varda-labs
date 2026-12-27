import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { importWithPorts } from "./helpers/import-with-ports.mjs";
import { labCloseRevisionSql } from "../src/lib/snapshots/holdings-revision-policy.ts";

test("daily worker stores a closed return, repairs the next link, and rejects a superseded worker", async () => {
  const pg = new PGlite();
  try {
    await pg.exec("create role varda_tenant_app");
    for (const { tag } of JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")).entries) {
      await pg.exec(readFileSync("drizzle/" + tag + ".sql", "utf8"));
    }
    await pg.query("select set_config('app.trade_reliability_version','0059',false)");
    const owner = randomUUID(), account = randomUUID(), asset = randomUUID(), code = "test_close";
    await pg.query("insert into app_users(id,status,role) values($1,'active','user')", [owner]);
    await pg.query("insert into accounts(id,canonical_owner_user_id,code,name,account_type,currency) values($1,$2,$3,'Demo','brokerage','KRW')", [account,owner,code]);
    await pg.query("insert into assets(id,canonical_owner_user_id,account_id,account,name,ticker,market,currency,quantity,current_price) values($1,$2,$3,$4,'Demo','TEST','korea','KRW',8,121)", [asset,owner,account,code]);
    const commands = build => build({query: (sql, params=[]) => ({sql,params})});
    const batch = async (tx, queries) => {
      const result = [];
      for (const {sql,params} of queries) result.push((await tx.query(sql,params)).rows);
      return result;
    };
    const [worker] = await importWithPorts(["src/lib/snapshots/durable-work.ts"], {
      "@/db/client": {sqlClient: {
        query: async (sql,params) => (await pg.query(sql,params)).rows,
        transaction: build => pg.transaction(tx => batch(tx,commands(build))),
      }},
      "@/db/tenant-transaction-context": {runTenantReadTransaction: (userId,build) => pg.transaction(async tx => {
        await tx.query("select set_config('app.current_user_id',$1,true)", [userId]);
        return batch(tx,commands(build));
      })},
    });
    const save = async (date, quantity, price) => {
      const id = randomUUID();
      await pg.query(`insert into daily_portfolio_snapshots(id,canonical_owner_user_id,account_id,account,snapshot_date,source,
        cycle_end_at,num_assets,total_market_value,total_return_pct,description)
        values($1,$2,$3,$4,$5,'varda_manual_daily_snapshot',($5::date+time '07:00') at time zone 'Asia/Seoul',1,$6,-40,'snapshot_status=complete')`,
        [id,owner,account,code,date,quantity*price]);
      await pg.query(`insert into daily_position_snapshots(canonical_owner_user_id,account_id,asset_id,account,snapshot_date,source,
        asset_name,market,currency,price_source,price_basis,quantity,unit_price,market_value_krw)
        values($1,$2,$3,$4,$5,'varda_manual_daily_snapshot','Demo','korea','KRW','test_close','official_close',$6,$7,$8)`,
        [owner,account,asset,code,date,quantity,price,quantity*price]);
      return id;
    };
    const claim = async date => {
      await pg.query("insert into daily_snapshot_work(canonical_owner_user_id,account_id,snapshot_date,stage) values($1,$2,$3,'legacy') on conflict do nothing", [owner,account,date]);
      const work = await worker.claimSnapshotWork("legacy",date);
      assert.equal(work?.snapshotDate,date);
      return work;
    };
    const load = async id => (await pg.query("select closing_performance,total_return_pct from daily_portfolio_snapshots where id=$1",[id])).rows[0];
    const first = await save("2026-10-05",10,100);
    const third = await save("2026-10-07",8,121);
    const missing = await claim("2026-10-07");
    assert.equal(await worker.finishValuedSnapshot(missing),true);
    assert.equal((await load(third)).closing_performance.dailyReturnPct,null);
    assert.equal((await load(third)).closing_performance.reason,"valuation");

    const second = await save("2026-10-06",8,110);
    await pg.query(`insert into event_ledger_entries(canonical_owner_user_id,account_id,account,asset_id,event_type,event_date,
      source,asset_name,legacy_asset_id,before_value,after_value,quantity_delta,amount_krw,price,fx_rate)
      values($1,$2,$3,$4,'sell','2026-10-05','test','Demo','000000000000000000000001','10','8',-2,220,110,1)`,
      [owner,account,code,asset]);
    const complete = await claim("2026-10-06");
    assert.equal(await worker.finishValuedSnapshot(complete),true);
    const closed = await load(second);
    assert.equal(closed.closing_performance.date,"2026-10-05");
    assert.equal(closed.closing_performance.previousSnapshotId,first);
    assert.ok(Math.abs(closed.closing_performance.dailyReturnPct - 10) < 1e-8);
    assert.equal(Number(closed.total_return_pct),-40,"profit on purchase cost is an independent metric");
    assert.equal(await worker.finishValuedSnapshot(complete),false,"an acknowledged lease cannot publish twice");
    const next = await claim("2026-10-07");
    assert.equal(await worker.finishValuedSnapshot(missing),false);
    assert.equal((await load(third)).closing_performance.dailyReturnPct,null);
    assert.equal(await worker.finishValuedSnapshot(next),true);
    const healed = (await load(third)).closing_performance;
    assert.equal(healed.previousSnapshotId,second);
    assert.ok(Math.abs(healed.dailyReturnPct - 10) < 1e-8);
    assert.equal(await worker.claimSnapshotWork("legacy","2026-10-07"),null);

    // Once a reviewed close is installed under the real portfolio key, a
    // retry keeps its evidence. New daily jobs compound the saved opening.
    const audited = {version:1,date:"2026-10-04",basis:"invested_assets_excluding_cash",currency:"KRW",
      returnPct:20,dailyReturnPct:null,segment:"2026-02-02",reviewEstimated:true,reviewEvidenceHash:"d".repeat(64),
      excludedLabels:[],excludedTickers:[],reviewedTrades:[]};
    await pg.query("update daily_portfolio_snapshots set rule_version='broker_account_review_close_v1', closing_performance=$2 where id=$1",[first,JSON.stringify(audited)]);
    assert.equal(await worker.finishValuedSnapshot(await claim("2026-10-05")),true);
    assert.deepEqual((await load(first)).closing_performance,audited);
    await pg.query("update daily_snapshot_work set status='pending',next_attempt_at=null,reason=null where account_id=$1 and snapshot_date='2026-10-06'",[account]);
    assert.equal(await worker.finishValuedSnapshot(await claim("2026-10-06")),true);
    const corrected=(await load(second)).closing_performance;
    assert.ok(Math.abs(corrected.returnPct-32)<1e-8);
    assert.ok(Math.abs(corrected.dailyReturnPct-10)<1e-8);
    assert.equal(corrected.segment,audited.segment);

    // A date-only sale was confirmed after this cutoff, days after work stopped.
    await pg.query("select set_trade_reliability_mode('compatible','Synthetic close ordering test')");
    await pg.query(`update daily_portfolio_snapshots set rule_version='varda-manual-daily-snapshot-v1',
      description='snapshot_status=complete; native_revision=0; valuation_policy=execution_collection_v1', captured_at=cycle_end_at where id=$1`,[second]);
    await pg.query(`update daily_position_snapshots set description='original',cycle_end_at=($2::date+time '07:00') at time zone 'Asia/Seoul'
      where account_id=$1 and snapshot_date=$2::date`,[account,"2026-10-06"]);
    await pg.query(`insert into native_ledger_revisions(canonical_owner_user_id,account_id,operation_id,marker_sequence,affected_at,recorded_at,reason,effective_entries)
      values($1,$2,$3,1,'2026-10-05T22:00:00Z','2026-10-06T11:00:00Z','Synthetic ordering',$4)`,
      [owner,account,randomUUID(),JSON.stringify(["opening","sell"].map((type, sequence) =>
        ({accountId:account,data:{event:{type,sequence,at:"2026-10-06T03:00:00Z"},state:{sequence,accountId:account}}})))]);
    await pg.query(`insert into daily_snapshot_work(canonical_owner_user_id,account_id,snapshot_date,stage,revision,status,reason,finished_at)
      values($1,$2,'2026-10-06','legacy',1,'blocked','revision_intraday_order_unknown',clock_timestamp())
      on conflict(account_id,snapshot_date,stage,revision) do update set status='blocked',reason=excluded.reason,finished_at=excluded.finished_at`,[owner,account]);
    const workId=(await pg.query("select id from daily_snapshot_work where account_id=$1 and revision=1 and snapshot_date='2026-10-06' and stage='legacy'",[account])).rows[0].id;
    const retry=()=>worker.claimSnapshotWork("legacy","2026-10-06",{ownerUserId:owner,accountId:account,workId});
    assert.equal(await retry(),null);
    await pg.query(`insert into holdings_snapshot_repair_archive(canonical_owner_user_id,account_id,snapshot_date,revision,portfolio_id,portfolio,positions)
      select s.canonical_owner_user_id,s.account_id,s.snapshot_date,1,s.id,to_jsonb(s),jsonb_agg(to_jsonb(p))
      from daily_portfolio_snapshots s join daily_position_snapshots p using(account_id,snapshot_date) where s.id=$1 group by s.id`,[second]);
    const tag="; confirmed_after_cutoff_revision=1@2026-10-05T22:00:00.000000Z";
    await pg.query("update daily_portfolio_snapshots set description=description||$2 where id=$1",[second,tag]);
    assert.equal(await retry(),null,"an unstamped position must not be admitted");
    await pg.query("update daily_position_snapshots set description=description||$2,quantity=4,unit_price=220 where account_id=$1 and snapshot_date='2026-10-06'",[account,tag]);
    assert.equal(await retry(),null,"equal total does not prove unchanged positions");
    await pg.query("update daily_position_snapshots set quantity=8,unit_price=110 where account_id=$1 and snapshot_date='2026-10-06'",[account]);
    const confirmed=await retry();
    assert.equal(confirmed?.returnOnly,true);
    assert.equal(await worker.finishValuedSnapshot(confirmed),true);
    assert.deepEqual((await load(second)).closing_performance,corrected);
    assert.equal((await pg.query("select status from daily_snapshot_work where id=$1",[confirmed.id])).rows[0].status,"completed");
    assert.equal(await retry(),null);
    const readRevision=async()=> (await pg.query(`select ${labCloseRevisionSql()} as rev from daily_portfolio_snapshots where id=$1`,[second])).rows[0].rev;
    assert.equal(await readRevision(),0);
    await pg.query("update daily_portfolio_snapshots set closing_performance=jsonb_set(closing_performance,'{revision}','1') where id=$1",[second]);
    assert.equal(await readRevision(),1);
    await pg.query("update daily_portfolio_snapshots set closing_performance=jsonb_set(closing_performance,'{revision}','2') where id=$1",[second]);
    assert.equal(await readRevision(),0,"an unrelated receipt cannot supply its own revision");
  } finally {
    await pg.close();
  }
});
