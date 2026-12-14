import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { guardProductionDatabaseTarget } from "../src/lib/deployment/production-database-target.ts";
import { PREVIEW_DATABASE_TARGET_GUARD_POLICY as policy, sha256Fingerprint } from "../src/lib/deployment/preview-database-target.ts";
import { planPreviewMigrations } from "../src/lib/deployment/preview-migration-plan.ts";

const migration = "0074_forecast_research";
const readFile = name => readFileSync(new URL("../drizzle/" + name, import.meta.url), "utf8");
const forecastColumns = {
  jobs: "day lease started_at finished_at status summary",
  observations: "id series source series_id unit period value released_at received_at details fingerprint",
  observations_id_seq: null,
  runs: "version benchmark kind cutoff horizon alternate created_at manifest snapshot scored_at outcome_end score outcome_hash",
  series_state: "series checked_at last_success cursor_before repair_from issues attempts calls added",
};

function reviewedRelease() {
  const { entries } = JSON.parse(readFile("meta/_journal.json"));
  const sql = readFile(migration + ".sql");
  // This dedicated release can install only 0074. Pin the full reviewed
  // prefix even after later application migrations have been added.
  const localMigrations = entries.slice(0,75).map(({ idx, tag, when }, index) => {
    assert.ok(idx === index && /^\d{4}_[a-z0-9_]+$/.test(tag), "invalid_journal");
    const source = tag === migration ? sql : readFile(tag + ".sql");
    return { tag, createdAt: when, sha256: createHash("sha256").update(source).digest("hex") };
  });
  const artifact = policy.allowedPendingMigrations.find(row => row.tag === migration);
  assert.deepEqual(localMigrations.at(-1), artifact, "forecast_artifact_mismatch");
  const ledger = localMigrations.map(({ createdAt, sha256 }) => ({ createdAt, sha256 }));
  assert.equal(ledger.length, 75, "journal_count_mismatch");
  assert.equal(sha256Fingerprint(JSON.stringify(ledger)), "sha256:7f0e899f27e9b256d9ae475243d99d9aae6a51eac144bc2814efb2920100105e", "journal_hash_mismatch");
  return { sql, artifact, localMigrations };
}

async function readLedger(client) {
  const { rows } = await client.query(`select created_at, hash from drizzle.__drizzle_migrations order by created_at`);
  return rows.map(({ created_at, hash }) => ({ createdAt: Number(created_at), sha256: hash }));
}

export async function verifyForecastSchema(client, installed) {
  if (!installed) {
    const { rows: [row] } = await client.query(`select
      to_regnamespace('cairn_forecast') is null as absent,
      to_regrole('varda_tenant_app') is not null and has_database_privilege(current_database(), 'CREATE') as ready`);
    assert.equal(row.absent, true, "unexpected_forecast_schema");
    assert.equal(row.ready, true, "forecast_roles_unavailable");
    return;
  }

  // Effective tenant permissions include PUBLIC, membership and column grants.
  const { rows } = await client.query(`
    select c.relname, case when c.relkind = 'r' then (
      select string_agg(a.attname, ' ' order by a.attnum) from pg_attribute a
      where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
    ) end as columns,
      has_schema_privilege(n.oid, 'USAGE')
      and not has_schema_privilege('varda_tenant_app', n.oid, 'USAGE,CREATE')
      and case when c.relkind = 'S' then
        has_sequence_privilege(c.oid, 'USAGE')
        and not has_sequence_privilege('varda_tenant_app', c.oid, 'USAGE,SELECT,UPDATE')
      else
        c.relkind = 'r' and c.relrowsecurity and not c.relforcerowsecurity
        and not row_security_active(c.oid)
        and not exists (select 1 from pg_policy where polrelid = c.oid)
        and exists (select 1 from pg_index where indrelid = c.oid and indisprimary and indisvalid)
        and (c.relname not in ('observations','runs') or exists (
          select 1 from pg_index i join pg_class idx on idx.oid = i.indexrelid
          where i.indrelid = c.oid and i.indisvalid
            and idx.relname = case c.relname when 'observations' then 'forecast_asof' else 'forecast_pending' end))
        and has_table_privilege(c.oid, 'SELECT') and has_table_privilege(c.oid, 'INSERT')
        and (c.relname = 'observations' or has_table_privilege(c.oid, 'UPDATE'))
        and not has_table_privilege('varda_tenant_app', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
        and not has_any_column_privilege('varda_tenant_app', c.oid, 'SELECT,INSERT,UPDATE,REFERENCES')
      end as secured
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'cairn_forecast' and c.relkind in ('r','p','v','m','f','S')
  `);
  assert.deepEqual(Object.fromEntries(rows.map(row => [row.relname, row.columns])),
    forecastColumns, "forecast_relations_mismatch");
  assert.ok(rows.every(row => row.secured === true), "forecast_access_mismatch");
}

export async function migrateForecastResearch(client, mode = "--check") {
  if (!["--check", "--apply"].includes(mode)) throw new Error("invalid_mode");
  const apply = mode === "--apply";
  const { sql, artifact, localMigrations } = reviewedRelease();
  await client.query(apply ? "begin" : "begin isolation level repeatable read read only");
  try {
    await client.query("set local lock_timeout = '5s'");
    await client.query("set local statement_timeout = '30s'");
    await client.query("set local search_path = pg_catalog");
    if (apply) await client.query("lock table drizzle.__drizzle_migrations in share row exclusive mode");
    const appliedMigrations = await readLedger(client);
    const { pendingTags } = planPreviewMigrations({
      localMigrations, appliedMigrations, allowedPendingMigrations: [artifact],
    });
    const installed = pendingTags.length === 0;
    await verifyForecastSchema(client, installed);
    if (apply && !installed) {
      await client.query(sql);
      await client.query("insert into drizzle.__drizzle_migrations (hash, created_at) values ($1,$2)",
        [artifact.sha256, artifact.createdAt]);
      await verifyForecastSchema(client, true);
      assert.deepEqual(await readLedger(client),
        [...appliedMigrations, { createdAt: artifact.createdAt, sha256: artifact.sha256 }], "forecast_ledger_mismatch");
    }
    await client.query("commit");
    return { migration, sha256: artifact.sha256, status: installed ? "already_applied" : apply ? "applied" : "ready" };
  } catch (error) {
    await client.query("rollback");
    throw error;
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  let client;
  try {
    const mode = process.argv[2] ?? "--check";
    if (process.argv.length > 3 || !["--check", "--apply"].includes(mode)) throw new Error("invalid_mode");
    guardProductionDatabaseTarget(process.env);
    const { Client } = await import("pg");
    const connectionString = process.env.DATABASE_URL_UNPOOLED.trim();
    const url = new URL(connectionString);
    client = new Client({ connectionString, connectionTimeoutMillis: 15000 });
    // pg also parses connection parameters from the query string. Verify the effective target.
    if (client.host !== url.hostname || String(client.port) !== (url.port || "5432") ||
        client.user !== decodeURIComponent(url.username) || client.database !== decodeURIComponent(url.pathname.slice(1)) ||
        client.connectionParameters.options) throw new Error("forecast_target_mismatch");
    await client.connect();
    console.log(JSON.stringify(await migrateForecastResearch(client, mode)));
  } catch {
    console.error("forecast_migration_failed");
    process.exitCode = 1;
  } finally {
    await client?.end();
  }
}
