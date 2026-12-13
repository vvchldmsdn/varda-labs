import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { migrateForecastResearch } from "../scripts/migrate-forecast-research.mjs";
import { PREVIEW_MIGRATION_HASH_COMPATIBILITY as historical } from "../src/lib/deployment/preview-migration-compatibility.ts";

test("forecast rollout checks the entire legacy ledger, installs only 0074 atomically and enforces access on replay", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const client = {
    query: (sql, args) => sql.includes("--> statement-breakpoint") ? db.exec(sql) : db.query(sql, args),
  };
  const release = mode => migrateForecastResearch(client, mode);
  const state = async () => (await db.query(`select to_regnamespace('cairn_forecast') is not null as installed,
    count(*)::int as entries from drizzle.__drizzle_migrations`)).rows[0];
  const migrations = readMigrationFiles({ migrationsFolder: fileURLToPath(new URL("../drizzle/", import.meta.url)) });
  const journal = JSON.parse(readFileSync(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
  const target = journal.entries.findIndex(entry => entry.tag === "0074_forecast_research");
  assert.equal(target, 74);
  const history = migrations.slice(0, target).map(({ folderMillis, hash }) => ({
    created_at: folderMillis, hash: folderMillis === historical.createdAt ? historical.appliedSha256 : hash,
  }));
  await db.exec(`create role varda_tenant_app;
    create role forecast_guest;
    create schema drizzle;
    create table drizzle.__drizzle_migrations(hash text not null, created_at bigint not null);`);
  const append = entries => db.query(`insert into drizzle.__drizzle_migrations
    select hash,created_at from jsonb_to_recordset($1) as x(hash text, created_at bigint)`, [JSON.stringify(entries)]);
  await append(history.slice(0, -1));
  await assert.rejects(release(true), /invalid_mode/);
  await assert.rejects(release("--apply"), /not allowlisted: 0073/);
  await append(history.slice(-1));
  await db.query("update drizzle.__drizzle_migrations set hash = repeat('a',64) where created_at=$1", [history[0].created_at]);
  await assert.rejects(release("--apply"), /ledger diverges/);
  await db.query("update drizzle.__drizzle_migrations set hash=$1 where created_at=$2", [history[0].hash, history[0].created_at]);
  await db.exec("create schema cairn_forecast");
  await assert.rejects(release("--apply"), /unexpected_forecast_schema/);
  await db.exec("drop schema cairn_forecast");
  assert.equal((await release()).status, "ready");
  assert.deepEqual(await state(), { installed: false, entries: target });

  // A grant injected after the ledger insert must roll back both the DDL and ledger.
  await db.exec(`create function sabotage() returns trigger language plpgsql as $$
    begin grant usage on schema cairn_forecast to public; return new; end $$;
    create trigger unsafe_grant after insert on drizzle.__drizzle_migrations for each row execute function sabotage();`);
  await assert.rejects(release("--apply"), /forecast_access_mismatch/);
  assert.deepEqual(await state(), { installed: false, entries: target });
  await db.exec("drop trigger unsafe_grant on drizzle.__drizzle_migrations");
  assert.equal((await release("--apply")).status, "applied");
  assert.equal((await release("--apply")).status, "already_applied");
  assert.equal((await release("--check")).status, "already_applied");
  assert.deepEqual(await state(), { installed: true, entries: target + 1 });
  const { rows } = await db.query("select hash from drizzle.__drizzle_migrations where created_at=$1", [historical.createdAt]);
  assert.equal(rows[0].hash, historical.appliedSha256);

  await db.exec(`insert into cairn_forecast.jobs(day,lease,status) values(current_date,gen_random_uuid(),'running');
    update cairn_forecast.jobs set status='completed';`);
  for (const role of ["varda_tenant_app", "forecast_guest"]) {
    await db.exec("set role " + role);
    await assert.rejects(db.query("select * from cairn_forecast.jobs"), { code: "42501" });
    await assert.rejects(db.query("delete from cairn_forecast.jobs"), { code: "42501" });
    await db.exec("reset role");
  }
  for (const [change, restore] of [
    ["grant select(snapshot) on cairn_forecast.runs to public", "revoke select(snapshot) on cairn_forecast.runs from public"],
    ["grant usage on sequence cairn_forecast.observations_id_seq to varda_tenant_app",
      "revoke usage on sequence cairn_forecast.observations_id_seq from varda_tenant_app"],
    ["alter table cairn_forecast.series_state disable row level security",
      "alter table cairn_forecast.series_state enable row level security"],
    ["alter index cairn_forecast.forecast_asof rename to broken_index",
      "alter index cairn_forecast.broken_index rename to forecast_asof"],
  ]) {
    await db.exec(change);
    await assert.rejects(release("--apply"), /forecast_access_mismatch/);
    await db.exec(restore);
  }
  assert.equal((await db.query("select status from cairn_forecast.jobs")).rows[0].status, "completed");
  await db.exec(`grant usage on schema drizzle, cairn_forecast to forecast_guest;
    grant select on drizzle.__drizzle_migrations to forecast_guest;
    grant select, insert, update on all tables in schema cairn_forecast to forecast_guest;
    grant usage on all sequences in schema cairn_forecast to forecast_guest;
    set role forecast_guest;`);
  // Server-like ACLs alone cannot satisfy the release check when RLS blocks that role.
  await assert.rejects(release("--check"), /forecast_access_mismatch/);
  await db.exec("reset role; alter table cairn_forecast.runs drop column manifest");
  await assert.rejects(release("--check"), /forecast_relations_mismatch/);
});
