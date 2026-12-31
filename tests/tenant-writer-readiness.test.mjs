import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, it } from "node:test";

import { TENANT_WRITER_REGISTRY } from "../src/lib/tenant-writer-registry.ts";
import {
  TenantWritePolicyError,
  assertActiveTenantWriteAllowed,
  canonicalOwnerAssignment,
  prepareMigrationOwnerContext,
  prepareSnapshotWriteScope,
  prepareTenantWriteContext,
} from "../src/lib/tenant-write-context.ts";
import {
  CANONICAL_OWNER_IN_SCOPE_USER_TABLE_NAMES,
  EXPANDED_TENANT_TABLE_POLICIES,
  LEGACY_EXCLUDED_USER_TABLE_NAMES,
} from "../scripts/lib/tenant-ownership-policy.mjs";

const ROOT = process.cwd();
// Deployed tables outside the historical canonical-owner migration inventory.
// Audit metadata only: these entries do not grant database or session privileges.
const RELEASE_WRITER_TABLE_POLICIES = [
  { table: "cairn_signup.approvals", classification: "identity_system", canonicalOwnerRolloutScope: "not_applicable" },
  ...["jobs", "observations", "series_state", "runs"].map(name => ({
    table: "cairn_forecast." + name, classification: "admin_system", canonicalOwnerRolloutScope: "not_applicable",
  })),
  { table: "cairn_market.kis_history_pairs", classification: "shared_reference", canonicalOwnerRolloutScope: "not_applicable" },
  { table: "contribution_effects", classification: "user_owned", canonicalOwnerRolloutScope: "not_applicable" },
  { table: "personal_forecasts", classification: "user_owned", canonicalOwnerRolloutScope: "not_applicable" },
  { table: "instrument_catalog", classification: "shared_reference", canonicalOwnerRolloutScope: "not_applicable" },
  { table: "daily_valuation_fx", classification: "shared_reference", canonicalOwnerRolloutScope: "not_applicable" },
  { table: "drizzle.__drizzle_migrations", classification: "admin_system", canonicalOwnerRolloutScope: "not_applicable" },
];
const OWNER_A = "11111111-1111-4111-8111-111111111111";
const OWNER_B = "22222222-2222-4222-8222-222222222222";
const DRIZZLE_DML_PATTERN = /\.(?:insert|update|delete)\s*\(/i;
const DB_IMPORT_PATTERN =
  /import\s+\{[^}]*\bdb\b[^}]*\}\s+from\s+["'][^"']+["']/s;
const RAW_SQL_DML_PATTERN =
  /\b(?:insert\s+into|update\s+[a-z_\"]+\s+set|delete\s+from|truncate)\b/i;
const RAW_CANONICAL_OWNER_DML_PATTERN =
  /insert\s+into\s+[^()]+\([^)]*canonical_owner_user_id|update\s+[a-z_\"]+\s+set(?:(?!\bwhere\b)[\s\S]){0,2000}canonical_owner_user_id\s*=|canonical_owner_user_id\s*=\s*excluded\.canonical_owner_user_id/i;
const DRIZZLE_CANONICAL_OWNER_DML_PATTERN =
  /\.(?:values|set)\s*\(\s*\{[\s\S]{0,2000}canonicalOwnerUserId\s*:/i;
const DB_SCHEMA_IMPORT_PATTERN =
  /import\s*\{([\s\S]*?)\}\s*from\s*["']@\/db\/schema["']/g;
const LEGACY_SCHEMA_IDENTIFIER_PATTERN =
  /\b(?:goals|transactions|fixedTransactions|monthlyIncomes)\b/;
const LEGACY_TABLE_LITERAL_PATTERN =
  /["'](?:goals|transactions|fixed_transactions|monthly_incomes)["']/;
const LEGACY_RAW_SQL_TABLE_PATTERN =
  /\b(?:from|join|into|update|delete\s+from)\s+["']?(?:goals|transactions|fixed_transactions|monthly_incomes)\b/i;
const REHEARSAL_ONLY_DML_PATHS = new Set([
  "scripts/measure-simulation-execution-sql.mjs", // Embedded PGlite; no socket/ambient DB.
  "scripts/simulation-execution-process-cases.mjs", // Called only by new isolated loopback cluster runner.
  // New loopback cluster only; safety contract is tested in krw-usd-rc-rehearsal.test.mjs.
  "scripts/krw-usd-rc-rehearsal.mjs",
  "scripts/krw-usd-rc-rehearsal-cases.mjs",
  "scripts/native-trade-cutoff-rehearsal-cases.mjs",
  "scripts/broker-securities-rehearsal-cases.mjs", // Synthetic fixtures injected by the isolated loopback runner only.
  "scripts/reliability-postgres-cases.mjs", // Disposable cluster pools injected by the reviewed runner.
  "scripts/cutoff-upgrade-audit.mjs", // Synthetic upgrade sentinels on the injected disposable cluster only.
  "scripts/cutoff-observation-postgres-cases.mjs", // Synthetic external responses; actual writers on injected disposable PostgreSQL only.
  "scripts/reliability-contribution-ui-cases.mjs", // UI fixtures use the existing isolated full-app runner's injected database.
  "scripts/reliability-retry-cases.mjs", // Same injected loopback cluster; no remote connection configuration.
  "scripts/reliability-compatibility-cases.mjs", // Separate database in the injected disposable loopback cluster.
  "scripts/reliability-fullapp-cases.mjs", // Actual Next app against the isolated cluster through a loopback-only SQL bridge.
  "scripts/reliability-fullapp-trade-revisions.mjs", // Synthetic revision fixtures through the same injected disposable cluster.
  "scripts/reliability-auto-refresh-ui-cases.mjs", // Injected disposable cluster only; synthetic automatic-refresh UI fixtures.
  "scripts/reliability-onboarding-qa-cases.mjs", // Same injected disposable cluster; synthetic holdings/FX fixtures, never a product writer.
  "scripts/guided-entry-fullapp-cases.mjs", // Same injected disposable cluster; synthetic catalog/account fixtures for guided registration.
  "scripts/context-readiness-fullapp-cases.mjs", // Injected disposable cluster; synthetic accounts and analysis evidence only.
  "scripts/context-drafts-fullapp-cases.mjs", // Injected disposable cluster; current FX fixture for USD draft navigation only.
  "scripts/ui-convergence-fullapp-cases.mjs", // Same injected disposable cluster; synthetic UI fixtures only.
  "scripts/reliability-limit-cases.mjs", // Bounded synthetic replay fixtures on injected isolated pools.
  "scripts/reliability-browser-cases.mjs", // Browser fixture uses the same isolated DB and synthetic identity ports.
  "scripts/rehearse-tenant-expand.mjs",
  "scripts/rehearse-identity-pairing-consume-writer.mjs",
  "scripts/rehearse-identity-bootstrap-claim-handoff.mjs",
  "scripts/lib/legacy-account-owner-assignment-rehearsal-cases.mjs",
  "scripts/lib/legacy-account-owner-assignment-rehearsal-fixture.mjs",
]);

describe("tenant writer Phase 1D-A readiness", () => {
  it("keeps reliability fixture DML outside product writers and production imports", () => {
    for (const fixture of ["scripts/reliability-postgres-cases.mjs", "scripts/reliability-browser-cases.mjs"]) {
      assert.equal(REHEARSAL_ONLY_DML_PATHS.has(fixture), true);
      const source = readFileSync(join(ROOT, fixture), "utf8");
      assert.doesNotMatch(source, /DATABASE_URL|process\.env\.(?!NODE_ENV)|dotenv|fetch\(/);
      assert.match(source, /export async function run(?:Reliability|Browser)Cases\(\{admin,worker,tenant,report/);
      assert.equal(TENANT_WRITER_REGISTRY.some(writer => writer.implementationPaths.includes(fixture)), false);
    }
    for (const path of walkProductRuntimeFiles(join(ROOT, "src"))) {
      assert.doesNotMatch(readFileSync(path, "utf8"), /reliability-(?:browser|postgres)-cases/);
    }
  });

  it("confines cutoff upgrade sentinels to the disposable rehearsal", () => {
    const file = "scripts/cutoff-upgrade-audit.mjs";
    const source = readFileSync(join(ROOT, file), "utf8");
    assert.equal(REHEARSAL_ONLY_DML_PATHS.has(file), true);
    assert.doesNotMatch(source, /DATABASE_URL|process\.env|dotenv|fetch\(|new (?:Client|Pool)/);
    assert.match(source, /export async function prepareCutoffUpgradeAudit\(db\)/);
    for (const path of walkProductRuntimeFiles(join(ROOT, "src"))) {
      assert.doesNotMatch(readFileSync(path, "utf8"), /cutoff-upgrade-audit/);
    }
  });

  it("confines analysis context fixtures to the injected full-app rehearsal", () => {
    for (const file of ["scripts/context-readiness-fullapp-cases.mjs", "scripts/context-drafts-fullapp-cases.mjs"]) {
      const source = readFileSync(join(ROOT, file), "utf8");
      assert.equal(REHEARSAL_ONLY_DML_PATHS.has(file), true);
      assert.doesNotMatch(source, /DATABASE_URL|process\.env|dotenv|fetch\(|new (?:Client|Pool)/);
      assert.match(source, /localhost/);
      assert.equal(TENANT_WRITER_REGISTRY.some(writer => writer.implementationPaths.includes(file)), false);
    }
    for (const file of walkProductRuntimeFiles(join(ROOT, "src"))) {
      assert.doesNotMatch(readFileSync(file, "utf8"), /context-(?:readiness|drafts)-fullapp-cases/);
    }
  });

  it("registers owner-scoped revisions and recovery cancellation through the verified ledger writer", () => {
    const writer = TENANT_WRITER_REGISTRY.find(({ id }) => id === "session_native_portfolio_ledger");
    assert.equal(writer.authorization, "server_verified_session");
    assert.equal(writer.canonicalOwnerHttpInput, "forbidden");
    for (const table of ["native_ledger_revisions", "native_operation_cancellations", "daily_snapshot_work"]) {
      assert.deepEqual(writer.targets.find(target => target.table === table), {
        table, classification: "user_owned", operations: ["insert"], ownerPolicy: "trusted_context_required",
      });
    }
    const source = readFileSync(join(ROOT, "src/db/queries/native-portfolio-ledger.ts"), "utf8");
    assert.match(source, /getTenantSqlClient\(\)/);
    assert.match(source, /set_config\('app.current_user_id',\$1,true\)/);
    assert.match(source, /select apply_native_trade_revision\(/);
    assert.match(source, /select cancel_native_operation\(/);
    assert.doesNotMatch(source, /(?:insert into|update|delete from)\s+(?:public\.)?(?:native_ledger_revisions|native_operation_cancellations|daily_snapshot_work)\b/i);
    const migration = readFileSync(join(ROOT, "drizzle/0059_trade_daily_reliability.sql"), "utf8");
    for (const table of ["native_ledger_revisions", "native_operation_cancellations"]) {
      assert.match(migration, new RegExp(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`));
      assert.match(migration, new RegExp(`GRANT SELECT ON ${table} TO varda_tenant_app`));
      assert.doesNotMatch(migration, new RegExp(`GRANT[^;]*\\b(?:INSERT|UPDATE|DELETE|ALL)\\b[^;]*\\bON\\s+(?:TABLE\\s+)?(?:public\\.)?${table}\\s+TO\\s+varda_tenant_app`, "i"));
    }
    for (const functionName of ["apply_native_trade_revision", "cancel_native_operation"]) {
      const body = migration.match(new RegExp(`CREATE FUNCTION ${functionName}\\([\\s\\S]*?END \\$\\$;`))?.[0];
      assert.ok(body, `${functionName} must use the reviewed fixed function boundary`);
      assert.match(body, /SECURITY DEFINER SET search_path=pg_catalog/);
      assert.match(body, /p_owner IS DISTINCT FROM nullif\(current_setting\('app.current_user_id',true\)/);
      assert.match(body, /investment_plan_tenant_active\(\)/);
      assert.match(body, /pg_advisory_xact_lock/);
    }
  });

  it("keeps daily work account-owned while only the trusted worker has direct DML", () => {
    const workerPath = "src/lib/snapshots/durable-work.ts";
    const writer = TENANT_WRITER_REGISTRY.find(({ id }) => id === "cron_market_cycle_controller");
    assert.equal(writer.authorization, "machine_admin");
    assert.equal(writer.canonicalOwnerHttpInput, "forbidden");
    assert.ok(writer.implementationPaths.includes(workerPath));
    assert.deepEqual(writer.targets.find(target => target.table === "daily_snapshot_work"), {
      table: "daily_snapshot_work", classification: "user_owned", operations: ["insert", "update"], ownerPolicy: "trusted_context_required",
    });
    const source = readFileSync(join(ROOT, workerPath), "utf8");
    assert.match(source, /import "server-only"/);
    assert.match(source, /select a\.canonical_owner_user_id/);
    assert.match(source, /join app_users u on u\.id=a\.canonical_owner_user_id/);
    assert.match(source, /u\.status='active'/);
    const migration = readFileSync(join(ROOT, "drizzle/0059_trade_daily_reliability.sql"), "utf8");
    assert.match(migration, /ALTER TABLE daily_snapshot_work FORCE ROW LEVEL SECURITY/);
    assert.match(migration, /REVOKE ALL ON daily_snapshot_work FROM PUBLIC,varda_tenant_app/);
    assert.doesNotMatch(migration, /GRANT\s+(?:ALL|SELECT|INSERT|UPDATE|DELETE)[^;]*\bON\s+daily_snapshot_work\s+TO\s+varda_tenant_app/i);
  });
  it("registers provider-free retry and confines operator recovery to isolated exact scope",()=>{
    const retry=TENANT_WRITER_REGISTRY.find(({id})=>id==="cron_snapshot_retry");
    assert.equal(retry.authorization,"machine_admin");assert.equal(retry.canonicalOwnerHttpInput,"forbidden");
    assert.deepEqual(retry.entrypoints,["/api/cron/snapshots/retry", "/api/cron/snapshots/reconcile"]);
    assert.ok(retry.targets.every(target=>target.classification==="user_owned"));
    const operator=TENANT_WRITER_REGISTRY.find(({id})=>id==="isolated_snapshot_work_operator");
    assert.equal(operator.authorization,"migration_cli");assert.equal(operator.canonicalOwnerHttpInput,"forbidden");
    assert.deepEqual(operator.targets.map(({table,operations})=>({table,operations})),[{table:"daily_snapshot_work",operations:["update"]},{table:"market_data_sync_runs",operations:["insert"]}]);
    const source=readFileSync(join(ROOT,operator.implementationPaths[0]),"utf8");
    assert.match(source,/inet_server_addr/);assert.match(source,/local_server_identity_mismatch/);assert.match(source,/work_scope_mismatch/);assert.match(source,/work_revision_or_account_changed/);assert.match(source,/work_generation_changed/);assert.match(source,/work_not_requeueable/);
    assert.doesNotMatch(source,/process\.env|DATABASE_URL|fetch\(/);
    assert.equal(REHEARSAL_ONLY_DML_PATHS.has(operator.implementationPaths[0]),false);
  });
  it("limits after-close confirmation to an offline archive and snapshot evidence updates", () => {
    const path = "scripts/confirm-trade-after-close.mjs";
    const writer = TENANT_WRITER_REGISTRY.find(({ id }) => id === "operator_trade_after_close_confirmation");
    assert.equal(writer.authorization, "migration_cli");
    assert.equal(writer.classification, "user_owned");
    assert.equal(writer.canonicalOwnerHttpInput, "forbidden");
    assert.equal(writer.transition.prepare, "dry_run_only");
    assert.equal(writer.transition.freeze, "freeze_without_verified_owner");
    assert.deepEqual(writer.entrypoints, [path]);
    assert.deepEqual(writer.implementationPaths, [path]);
    assert.equal(REHEARSAL_ONLY_DML_PATHS.has(path), false);
    assert.deepEqual(writer.targets.map(({ table, operations }) => ({ table, operations })), [
      { table: "holdings_snapshot_repair_archive", operations: ["insert"] },
      { table: "daily_position_snapshots", operations: ["update"] },
      { table: "daily_portfolio_snapshots", operations: ["update"] },
    ]);
    const source = readFileSync(join(ROOT, path), "utf8");
    assert.match(source, /const apply = process\.argv\.includes\('--apply'\)/);
    assert.match(source, /readOnly:\s*!apply/);
    assert.match(source, /pg_advisory_xact_lock/);
    assert.match(source, /where s\.canonical_owner_user_id=\$1::uuid and s\.account_id=\$2::uuid and s\.snapshot_date=\$3::date/);
    assert.match(source, /s\.cycle_end_at=\$5::timestamptz/);
    assert.match(source, /join daily_position_snapshots p on p\.canonical_owner_user_id=s\.canonical_owner_user_id\s+and p\.account_id=s\.account_id and p\.snapshot_date=s\.snapshot_date/);
    assert.deepEqual([...source.matchAll(/\b(?:insert\s+into|update|delete\s+from|truncate)\s+\w+/gi)].map(([operation]) => operation), [
      "insert into holdings_snapshot_repair_archive",
      "update daily_position_snapshots",
      "update daily_portfolio_snapshots",
    ]);
    for (const table of ["daily_position_snapshots", "daily_portfolio_snapshots"]) {
      assert.match(source, new RegExp("update " + table + " p set description=p\\.description\\|\\|s\\.evidence_tag\\s+from eligible s join archived"));
    }
  });
  it("registers broker evidence recovery only as a guarded offline operator", () => {
    const writer = TENANT_WRITER_REGISTRY.find(({ id }) => id === "approved_broker_evidence_recovery");
    assert.equal(writer.authorization, "migration_cli");
    assert.equal(writer.classification, "user_owned");
    assert.equal(writer.canonicalOwnerHttpInput, "forbidden");
    assert.equal(writer.transition.prepare, "dry_run_only");
    assert.equal(writer.transition.activate, "atomic_broker_evidence_recovery");
    assert.deepEqual(writer.entrypoints, ["scripts/lib/broker-securities-recovery.mjs#recoverBrokerSecurities"]);
    assert.deepEqual(writer.targets.map(({ table, operations }) => ({ table, operations })), [
      { table: "broker_recovery_batches", operations: ["insert", "update"] },
      { table: "daily_portfolio_snapshots", operations: ["insert"] },
      { table: "daily_position_snapshots", operations: ["insert"] },
      { table: "assets", operations: ["insert", "update"] },
      { table: "event_ledger_entries", operations: ["insert"] },
      { table: "portfolio_group_asset_memberships", operations: ["update", "delete"] },
      { table: "holding_lifecycle_events", operations: ["insert"] },
    ]);
    const operator = readFileSync(join(ROOT, writer.implementationPaths[0]), "utf8");
    assert.match(operator, /write = false/); assert.match(operator, /restoreVerified = false/);
    assert.match(operator, /recovery_confirmation_mismatch/); assert.match(operator, /restore_not_verified/);
    assert.match(operator, /recovery_state_changed/); assert.match(operator, /recovery_owner_inactive/);
    assert.match(operator, /pg_advisory_xact_lock/);
    assert.match(operator, /write\?'commit':'rollback'/);
    assert.doesNotMatch(operator, /process\.env|DATABASE_URL|fetch\(/);
    assert.equal(REHEARSAL_ONLY_DML_PATHS.has(writer.implementationPaths[0]), false);
    for (const path of walkProductRuntimeFiles(join(ROOT, "src"))) {
      if (relativePath(path) !== "src/lib/tenant-writer-registry.ts") assert.doesNotMatch(readFileSync(path, "utf8"), /broker-securities-recovery|recoverBrokerSecurities/);
    }
    const rehearsal = readFileSync(join(ROOT, "scripts/broker-securities-rehearsal-cases.mjs"), "utf8");
    assert.doesNotMatch(rehearsal, /process\.env|DATABASE_URL|fetch\(/);
    assert.match(rehearsal, /Synthetic broker/);
  });
  it("registers the disabled provider collection seam as operational-only without session or owner writes", () => {
    const writer = TENANT_WRITER_REGISTRY.find(({ id }) => id === "machine_twelve_data_collection");
    assert.equal(writer.classification, "admin_system");
    assert.equal(writer.authorization, "machine_admin");
    assert.equal(writer.canonicalOwnerRolloutScope, "not_applicable");
    assert.equal(writer.canonicalOwnerHttpInput, "forbidden");
    assert.deepEqual(writer.entrypoints, [
      "src/lib/market-data/twelve-data-collection.ts#enqueueTwelveDataCollection",
      "src/lib/market-data/twelve-data-collection.ts#drainTwelveDataCollection",
    ]);
    assert.deepEqual(writer.targets.map(({ table, ownerPolicy, operations }) => ({ table, ownerPolicy, operations })), [
      { table: "market_provider_budgets", ownerPolicy: "owner_forbidden", operations: ["insert", "update"] },
      { table: "market_provider_reservations", ownerPolicy: "owner_forbidden", operations: ["insert", "delete"] },
      { table: "market_collection_jobs", ownerPolicy: "owner_forbidden", operations: ["insert", "update", "delete"] },
    ]);
    const source = readFileSync(join(ROOT, "src/lib/market-data/twelve-data-collection.ts"), "utf8");
    assert.match(source, /if \(!enabled\(config\)\) return \{ status: "disabled"/);
    assert.doesNotMatch(readFileSync(join(ROOT, "src/lib/market-data/twelve-data-budget.ts"), "utf8"), /canonical_owner_user_id|owner_user_id/);
    assert.equal(TENANT_WRITER_REGISTRY.filter(({ implementationPaths }) => implementationPaths.includes("src/lib/market-data/twelve-data-budget.ts")).length, 1);
  });
  it("restricts the personal forecast archive to inserts from the verified owner", () => {
    const writer = TENANT_WRITER_REGISTRY.find(({ id }) => id === "session_personal_forecasts");
    assert.equal(writer.authorization, "server_verified_session");
    assert.deepEqual(writer.entrypoints, ["src/app/beta/api/personal-forecast/route.ts"]);
    assert.deepEqual(writer.targets, [{ table: "personal_forecasts", classification: "user_owned", operations: ["insert"], ownerPolicy: "trusted_context_required" }]);
    const source = readFileSync(join(ROOT, writer.implementationPaths[0]), "utf8");
    assert.match(source, /set_config\('app.current_user_id',\$1,true\).*tenant.ownerUserId/);
    assert.match(source, /insert into personal_forecasts\(owner_user_id,scope_key,id/);
    assert.match(source, /on conflict do nothing returning id/);
    assert.doesNotMatch(source, /\b(?:update|delete from) personal_forecasts/i);
  });
  it("registers approximate portfolio drafts as a verified-session writer independent of actual holdings", () => {
    const writer = TENANT_WRITER_REGISTRY.find(({ id }) => id === "session_portfolio_drafts");
    assert.equal(writer.authorization, "server_verified_session");
    assert.equal(writer.canonicalOwnerHttpInput, "forbidden");
    assert.equal(writer.canonicalOwnerRolloutScope, "not_applicable");
    assert.deepEqual(writer.targets, [{ table: "portfolio_drafts", classification: "user_owned", operations: ["insert", "delete"], ownerPolicy: "trusted_context_required" }]);
    const source = readFileSync(join(ROOT, writer.implementationPaths[0]), "utf8");
    assert.match(source, /investment_plan_tenant_active\(\)/);
    assert.match(source, /owner_user_id = \$1::uuid/);
    assert.doesNotMatch(source, /canonical_owner_user_id|insert into assets|insert into transactions/i);
  });
  it("registers native investment plans with verified session authority and no holding or legacy owner writes", () => {
    const writer = TENANT_WRITER_REGISTRY.find(({ id }) => id === "session_investment_plans");
    assert.equal(writer.authorization, "server_verified_session");
    assert.equal(writer.canonicalOwnerRolloutScope, "not_applicable");
    assert.equal(writer.canonicalOwnerHttpInput, "forbidden");
    assert.deepEqual(writer.targets, [{ table: "investment_plans", classification: "user_owned", operations: ["insert", "delete"], ownerPolicy: "trusted_context_required" }]);
    const source = readFileSync(join(ROOT, writer.implementationPaths[0]), "utf8");
    const route = readFileSync(join(ROOT, writer.entrypoints[0]), "utf8");
    const session = readFileSync(join(ROOT, "src/lib/shared-backend/saved-plan-session.ts"), "utf8");
    assert.match(route, /savedPlanSession\(request.headers.get\("X-Cairn-Draft-Owner"\)\)/);
    assert.match(session, /resolveCurrentTenantContext\(\)/);
    assert.match(session, /readCurrentSessionSubject\(\)/);
    assert.match(route, /request.headers.get\("X-Cairn-Plan-Session"\) !== result.key/);
    assert.match(route, /saveInvestmentPlan\(auth.tenant, value.id, parsed.input\)/);
    assert.match(source, /getTenantSqlClient\(\)/);
    assert.match(source, /set_config\('app.current_user_id', \$1, true\)/);
    assert.match(source, /owner_user_id = \$1::uuid/);
    assert.match(source, /investment_plan_tenant_active\(\)/);
    assert.match(source, /pg_advisory_xact_lock/);
    assert.doesNotMatch(source, /canonical_owner_user_id|insert into assets|insert into transactions/i);
  });
  it("registers every current DML implementation exactly once by path", () => {
    const discoveredPaths = discoverDmlPaths().sort();
    const registeredPaths = [
      ...new Set(
        TENANT_WRITER_REGISTRY.flatMap(
          ({ implementationPaths }) => implementationPaths,
        ),
      ),
    ].sort();

    assert.deepEqual(registeredPaths, discoveredPaths);
    assert.equal(TENANT_WRITER_REGISTRY.length, 58);
    assert.equal(registeredPaths.length, 74);
    assert.equal(
      new Set(TENANT_WRITER_REGISTRY.map(({ id }) => id)).size,
      TENANT_WRITER_REGISTRY.length,
    );

    for (const path of registeredPaths) {
      assert.equal(existsSync(join(ROOT, path)), true, `${path} must exist`);
    }
    for (const path of REHEARSAL_ONLY_DML_PATHS) {
      assert.equal(
        existsSync(join(ROOT, path)),
        true,
        `${path} rehearsal allowlist entry must exist`,
      );
    }
  });

  it("keeps writer target classes aligned with the table ownership policy", () => {
    const policyByTable = new Map(
      [...EXPANDED_TENANT_TABLE_POLICIES, ...RELEASE_WRITER_TABLE_POLICIES].map(({ table, classification }) => [
        table,
        classification,
      ]),
    );

    for (const writer of TENANT_WRITER_REGISTRY) {
      assert.equal(writer.canonicalOwnerHttpInput, "forbidden");
      for (const target of writer.targets) {
        assert.equal(
          target.classification,
          policyByTable.get(target.table),
          `${writer.id}:${target.table}`,
        );
        assert.equal(
          target.ownerPolicy,
          target.classification === "user_owned"
            ? "trusted_context_required"
            : "owner_forbidden",
        );
      }
    }
  });

  it("keeps legacy cashflow and goal writers frozen outside owner rollout", () => {
    const policyByTable = new Map(
      [...EXPANDED_TENANT_TABLE_POLICIES, ...RELEASE_WRITER_TABLE_POLICIES].map((policy) => [policy.table, policy]),
    );
    const scopeCounts = Object.fromEntries(
      ["in_scope", "intentionally_skipped_legacy", "not_applicable"].map(
        (scope) => [scope, 0],
      ),
    );

    for (const writer of TENANT_WRITER_REGISTRY) {
      scopeCounts[writer.canonicalOwnerRolloutScope] += 1;
      const userTargets = writer.targets.filter(
        ({ classification }) => classification === "user_owned",
      );

      const expectedTableScope = writer.canonicalOwnerRolloutScope;
      for (const target of userTargets) {
        assert.equal(
          policyByTable.get(target.table)?.canonicalOwnerRolloutScope,
          expectedTableScope,
          `${writer.id}:${target.table}`,
        );
      }
    }

    assert.deepEqual(scopeCounts, {
      in_scope: 27,
      intentionally_skipped_legacy: 1,
      not_applicable: 30,
    });

    const legacyWriter = TENANT_WRITER_REGISTRY.find(
      ({ id }) => id === "base44_cashflow_goal_import",
    );
    assert.equal(
      legacyWriter?.canonicalOwnerRolloutScope,
      "intentionally_skipped_legacy",
    );
    assert.deepEqual(legacyWriter?.transition, {
      prepare: "dry_run_only",
      activate: "keep_frozen_legacy",
      freeze: "freeze_legacy_writer",
    });
    assert.deepEqual(
      legacyWriter?.targets.map(({ table }) => table),
      LEGACY_EXCLUDED_USER_TABLE_NAMES,
    );

    const inScopeTargetTables = new Set(
      TENANT_WRITER_REGISTRY.filter(
        ({ canonicalOwnerRolloutScope }) =>
          canonicalOwnerRolloutScope === "in_scope",
      ).flatMap(({ targets }) =>
        targets
          .filter(({ classification }) => classification === "user_owned")
          .map(({ table }) => table),
      ),
    );
    for (const table of CANONICAL_OWNER_IN_SCOPE_USER_TABLE_NAMES) {
      assert.equal(inScopeTargetTables.has(table), true, table);
    }
    for (const table of LEGACY_EXCLUDED_USER_TABLE_NAMES) {
      assert.equal(inScopeTargetTables.has(table), false, table);
    }
  });

  it("keeps legacy cashflow and goal tables out of product runtime paths", () => {
    const runtimePaths = [
      join(ROOT, "src", "app"),
      join(ROOT, "src", "components"),
      join(ROOT, "src", "db", "queries"),
      join(ROOT, "src", "lib"),
    ]
      .flatMap(walkProductRuntimeFiles)
      .filter(
        (path) =>
          relativePath(path) !== "src/lib/tenant-writer-registry.ts",
      );

    for (const path of runtimePaths) {
      const source = readFileSync(path, "utf8");
      for (const match of source.matchAll(DB_SCHEMA_IMPORT_PATTERN)) {
        assert.doesNotMatch(
          match[1],
          LEGACY_SCHEMA_IDENTIFIER_PATTERN,
          relativePath(path),
        );
      }
      assert.doesNotMatch(
        source,
        LEGACY_TABLE_LITERAL_PATTERN,
        relativePath(path),
      );
      assert.doesNotMatch(
        source,
        LEGACY_RAW_SQL_TABLE_PATTERN,
        relativePath(path),
      );
    }
  });

  it("splits mixed writers by target class, including market context", () => {
    const mixedWriters = TENANT_WRITER_REGISTRY.filter(
      ({ classification }) => classification === "mixed",
    );

    assert.deepEqual(
      mixedWriters.map(({ id }) => id).sort(),
      [
        "admin_market_price_sync",
        "base44_history_import",
        "base44_market_context_import",
        "cron_market_cycle_controller",
        "expired_simulation_execution_cleanup",
        "isolated_snapshot_work_operator",
        "missing_raw_close_collection",
        "operator_investment_lab_stress_history_completion",
        "session_holding_analysis_data_preparation",
        "session_holding_onboarding",
        "session_portfolio_live_price_sync",
      ],
    );

    for (const writer of mixedWriters) {
      assert.ok(new Set(writer.targets.map(({ classification }) => classification)).size > 1);
    }

    const marketContext = TENANT_WRITER_REGISTRY.find(
      ({ id }) => id === "base44_market_context_import",
    );
    assert.deepEqual(
      marketContext?.targets.map(({ table, classification }) => ({
        table,
        classification,
      })),
      [
        { table: "market_regime_daily", classification: "user_owned" },
        { table: "global_market_factors", classification: "shared_reference" },
      ],
    );
  });

  it("keeps owner input out of HTTP and limits active write context to the reviewed session writer", () => {
    for (const path of walkFiles(join(ROOT, "src", "app", "api"))) {
      const source = readFileSync(path, "utf8");
      assert.doesNotMatch(source, /canonicalOwnerUserId|canonical_owner_user_id/);
    }

    const activeContextWriters = [];
    for (const writer of TENANT_WRITER_REGISTRY) {
      for (const path of writer.implementationPaths) {
        const source = readFileSync(join(ROOT, path), "utf8");
        if (/tenant-write-context/.test(source)) {
          activeContextWriters.push(writer.id);
        }
      }
    }

    assert.deepEqual(activeContextWriters, [
      "session_manual_krx_gold_price",
      "session_holding_onboarding",
      "session_holding_state_correction",
      "session_holding_lifecycle",
      "session_portfolio_group_management",
      "session_account_management",
      "portfolio_target_policy_session_write",
    ]);
  });

  it("limits canonical owner DML to reviewed trusted-context writers", () => {
    const canonicalOwnerWriters = [];

    for (const writer of TENANT_WRITER_REGISTRY) {
      for (const path of writer.implementationPaths) {
        const source = readFileSync(join(ROOT, path), "utf8");
        const hasRawCanonicalOwnerDml =
          RAW_CANONICAL_OWNER_DML_PATTERN.test(source);
        const hasDrizzleCanonicalOwnerDml =
          DRIZZLE_CANONICAL_OWNER_DML_PATTERN.test(source);

        if (
          [
            "approved_broker_evidence_recovery",
            "native_portfolio_snapshots",
            "machine_native_portfolio_snapshots",
            "post_consume_account_owner_assignment",
            "session_holding_onboarding",
            "session_holding_state_correction",
            "session_holding_lifecycle",
            "session_portfolio_group_management",
            "session_account_management",
            "portfolio_target_policy_session_write",
          ].includes(writer.id) &&
          hasRawCanonicalOwnerDml
        ) {
          canonicalOwnerWriters.push(writer.id);
        } else if (writer.id === "operator_trade_after_close_confirmation" && path === "scripts/confirm-trade-after-close.mjs" && hasRawCanonicalOwnerDml) {
          assert.match(source, /insert into holdings_snapshot_repair_archive\(canonical_owner_user_id,account_id,[^)]*\)\s+select s\.canonical_owner_user_id,s\.account_id,[\s\S]*?from eligible s returning portfolio_id/);
          canonicalOwnerWriters.push(writer.id);
        } else if (["admin_daily_snapshot","cron_market_cycle_controller","cron_snapshot_retry"].includes(writer.id) && path === "src/lib/snapshots/holdings-revision-repair.ts" && hasRawCanonicalOwnerDml) {
          assert.match(source, /where s\.id=\$2::uuid and s\.canonical_owner_user_id=\$1::uuid/);
          assert.match(source, /varda\.portfolio_mutation\.v1:/);
          canonicalOwnerWriters.push(writer.id);
        } else if (((["cron_market_cycle_controller","cron_snapshot_retry"].includes(writer.id) && path === "src/lib/snapshots/durable-work.ts") || (writer.id==="cron_snapshot_retry"&&path==="src/db/queries/native-portfolio-snapshots.ts")) && hasRawCanonicalOwnerDml) {
          // Only the reviewed database-derived owner discovery path, never all
          // implementations sharing the cron writer ID, receives this allowance.
          canonicalOwnerWriters.push(writer.id);
        } else {
          assert.equal(
            hasRawCanonicalOwnerDml,
            false,
            `${writer.id}:${path} raw canonical owner DML`,
          );
        }
        assert.equal(
          hasDrizzleCanonicalOwnerDml,
          false,
          `${writer.id}:${path} Drizzle canonical owner DML`,
        );
      }
    }

    assert.deepEqual(canonicalOwnerWriters, [
      "approved_broker_evidence_recovery",
      "approved_broker_evidence_recovery",
      "native_portfolio_snapshots",
      "machine_native_portfolio_snapshots",
      "post_consume_account_owner_assignment",
      "session_holding_onboarding",
      "session_holding_state_correction",
      "session_holding_lifecycle",
      "session_portfolio_group_management",
      "session_account_management",
      "portfolio_target_policy_session_write",
      "admin_daily_snapshot",
      "cron_snapshot_retry",
      "cron_snapshot_retry",
      "cron_snapshot_retry",
      "operator_trade_after_close_confirmation",
      "cron_market_cycle_controller",
      "cron_market_cycle_controller",
    ]);
  });

  it("keeps atomic onboarding owner parameters tied to the verified session", () => {
    const source = readFileSync(join(ROOT, "src/lib/holding-onboarding-write.ts"), "utf8");
    assert.match(source, /const ownerUserId = resolution\.tenantContext\.ownerUserId/);
    assert.match(source, /prepareTenantWriteContext\([\s\S]*?canonicalOwnerUserId: ownerUserId/);
    assert.match(source, /assertActiveTenantWriteAllowed\(/);
    assert.match(source, /runPortfolioMutation\(ownerUserId, ATOMIC_ONBOARDING_QUERY, \[\s*ownerUserId,/);
    assert.match(source, /where id = \$3::uuid and canonical_owner_user_id = \$1::uuid and is_active = true/);
    const groupSelection = source
      .split("), existing_group as materialized (")[1]
      ?.split("), created_group as (")[0];
    assert.ok(groupSelection, "onboarding selects a group in its owner-locked mutation");
    assert.match(groupSelection, /where canonical_owner_user_id = \$1::uuid and archived_at is null\s+and \(id = \$4::uuid or \(\$4::uuid is null and lower\(name\) = lower\(coalesce\(\$6::varchar, '\$\{DEFAULT_HOLDING_PORTFOLIO_GROUP_NAME\}'\)\)\)\)/);
    assert.match(groupSelection, /for update/);
    assert.doesNotMatch(source, /(?:formData\.get|input\.)\(?["']?canonicalOwner/);
  });

  it("registers provider leases for machine and verified-session callers with separate owner targets", () => {
    const leasePath = "src/lib/market-data/kis-refresh-lease.ts";
    const leaseWriters = TENANT_WRITER_REGISTRY.filter((writer) => writer.implementationPaths.includes(leasePath));
    assert.deepEqual(leaseWriters.map(({ id, authorization }) => ({ id, authorization })), [
      { id: "session_holding_onboarding", authorization: "server_verified_session" },
      { id: "admin_market_price_sync", authorization: "machine_admin" },
      { id: "session_portfolio_live_price_sync", authorization: "server_verified_session" },
      { id: "session_holding_analysis_data_preparation", authorization: "server_verified_session" },
      { id: "cron_market_cycle_controller", authorization: "machine_admin" },
    ]);
    const sessionWriter = leaseWriters.find(({ id }) => id === "session_portfolio_live_price_sync");
    assert.deepEqual(sessionWriter.entrypoints, ["/api/portfolio/live-prices/sync"]);
    assert.ok(sessionWriter.targets.every(({ ownerPolicy }) => ownerPolicy === "owner_forbidden"));
    const onboardingWriter = leaseWriters.find(({ id }) => id === "session_holding_onboarding");
    assert.deepEqual(onboardingWriter.entrypoints, [
      "/portfolio/holdings/new#createHoldingOnboarding",
      "/portfolio/holdings/new#createHoldingBatch",
    ]);
    assert.deepEqual(onboardingWriter.transition, {
      prepare: "split_target_classes",
      activate: "owner_aware_repository_or_freeze",
      freeze: "freeze_user_targets_only",
    });
    assert.deepEqual(onboardingWriter.targets.map(({ table, ownerPolicy }) => ({ table, ownerPolicy })), [
      { table: "market_provider_budgets", ownerPolicy: "owner_forbidden" },
      { table: "market_collection_jobs", ownerPolicy: "owner_forbidden" },
      { table: "portfolio_groups", ownerPolicy: "trusted_context_required" },
      { table: "assets", ownerPolicy: "trusted_context_required" },
      { table: "holding_onboarding_evidence", ownerPolicy: "trusted_context_required" },
      { table: "portfolio_group_asset_memberships", ownerPolicy: "trusted_context_required" },
      { table: "market_data_sync_runs", ownerPolicy: "owner_forbidden" },
      { table: "live_price_quotes", ownerPolicy: "owner_forbidden" },
      { table: "asset_price_snapshots", ownerPolicy: "owner_forbidden" },
    ]);
    const closeRevalidationWriters = leaseWriters.filter(writer => writer.implementationPaths.includes("src/lib/market-data/latest-close-revalidation.ts"));
    assert.equal(closeRevalidationWriters.length, 4);
    assert.ok(closeRevalidationWriters.every(writer => writer.targets.some(target => target.table === "asset_price_snapshots" && target.ownerPolicy === "owner_forbidden")));
    const historyWriter = leaseWriters.find(({ id }) => id === "session_holding_analysis_data_preparation");
    assert.deepEqual(historyWriter.entrypoints, [
      "/portfolio/holdings#prepareHoldingAnalysisData",
      "/portfolio/first-look#prepareHoldingAnalysisData",
    ]);
    assert.ok(historyWriter.targets.some(t=>t.table==="cairn_market.kis_history_pairs" && t.classification==="shared_reference" &&
      t.operations.join(",")==="insert,update"));
    assert.ok(historyWriter.targets.every(({ ownerPolicy }) => ownerPolicy === "owner_forbidden"));
    for (const writer of leaseWriters) {
      assert.ok(writer.targets.some(({ table, classification }) => table === "market_data_sync_runs" && classification === "admin_system"));
    }
    const route = readFileSync(join(ROOT, "src/app/api/portfolio/live-prices/sync/route.ts"), "utf8");
    const liveSessionResolution = route.indexOf("await resolveCurrentTenantContext()");
    const liveCollection = route.indexOf("enqueueMarketCollection(lane)");
    assert.ok(liveSessionResolution >= 0 && liveCollection > liveSessionResolution);
    assert.match(route, /getTenantLivePriceTargets\(resolution\.tenantContext\)/);
    const preparation = readFileSync(join(ROOT, "src/lib/holding-analysis-data-preparation-write.ts"), "utf8");
    const sessionResolution = preparation.indexOf("await resolveCurrentTenantContext()");
    const ownedTargetRead = preparation.indexOf("await getReadOnlyTenantHoldingAnalysisPreparationTarget({");
    const leasedHistoryPreparation = preparation.indexOf("await enqueueMarketCollection([");
    assert.ok(sessionResolution >= 0 && sessionResolution < ownedTargetRead && ownedTargetRead < leasedHistoryPreparation);
    assert.match(preparation, /getReadOnlyTenantHoldingAnalysisPreparationTarget\(\{\s+tenantContext: resolution\.tenantContext,\s+holdingId: parsed\.holdingId,/);
    const onboarding = readFileSync(join(ROOT, "src/lib/holding-onboarding-write.ts"), "utf8");
    assert.match(onboarding, /enqueueMarketCollection\(\[\{ kind: "live", ticker: input\.ticker, market: input\.market, currency: input\.currency \}\]/);
    assert.doesNotMatch(onboarding, /runMarketPriceSync\(/);
    const lease = readFileSync(join(ROOT, leasePath), "utf8");
    assert.match(lease, /const context = new AsyncLocalStorage/);
    assert.doesNotMatch(lease, /canonicalOwnerUserId|canonical_owner_user_id|export const context/);
  });

  it("separates legacy import evidence from verified canonical ownership", () => {
    const shadow = prepareMigrationOwnerContext({
      mode: "shadow",
      legacyOwnerUserId: "base44-import",
    });

    assert.equal(shadow.legacyOwnerUserId, "base44-import");
    assert.equal(shadow.tenantWriteContext.canonicalOwnerUserId, null);
    assert.deepEqual(canonicalOwnerAssignment(shadow.tenantWriteContext), {});

    assertPolicyError(
      () =>
        prepareMigrationOwnerContext({
          mode: "shadow",
          legacyOwnerUserId: "base44-import",
          canonicalOwnerUserId: "base44-import",
          canonicalOwnerVerified: true,
        }),
      "invalid_canonical_owner",
    );
    assertPolicyError(
      () => prepareMigrationOwnerContext({ mode: "active" }),
      "missing_canonical_owner",
    );

    const active = prepareMigrationOwnerContext({
      mode: "active",
      legacyOwnerUserId: "base44-import",
      canonicalOwnerUserId: OWNER_A,
      canonicalOwnerStatus: "provisioning",
      canonicalOwnerVerified: true,
      provisioningOwnerApproved: true,
    });
    assert.deepEqual(canonicalOwnerAssignment(active.tenantWriteContext), {
      canonicalOwnerUserId: OWNER_A,
    });
  });

  it("rejects untrusted, unverified, and forbidden owner candidates", () => {
    assertPolicyError(
      () =>
        prepareTenantWriteContext({
          mode: "shadow",
          source: "session",
          targetClassification: "user_owned",
          untrustedOwnerInputLocations: ["body"],
        }),
      "untrusted_owner_input",
    );
    assertPolicyError(
      () =>
        prepareTenantWriteContext({
          mode: "active",
          source: "session",
          targetClassification: "user_owned",
          canonicalOwnerUserId: OWNER_A,
          canonicalOwnerStatus: "active",
        }),
      "unverified_canonical_owner",
    );
    assertPolicyError(
      () =>
        prepareTenantWriteContext({
          mode: "active",
          source: "machine_job",
          targetClassification: "shared_reference",
          canonicalOwnerUserId: OWNER_A,
          canonicalOwnerStatus: "active",
          canonicalOwnerVerified: true,
        }),
      "owner_forbidden_for_target",
    );
  });

  it("enforces app-user status by trusted writer source", () => {
    assertPolicyError(
      () =>
        prepareTenantWriteContext({
          mode: "active",
          source: "session",
          targetClassification: "user_owned",
          canonicalOwnerUserId: OWNER_A,
          canonicalOwnerStatus: "provisioning",
          canonicalOwnerVerified: true,
          provisioningOwnerApproved: true,
        }),
      "owner_status_not_allowed",
    );
    assertPolicyError(
      () =>
        prepareTenantWriteContext({
          mode: "active",
          source: "session",
          targetClassification: "user_owned",
          canonicalOwnerUserId: OWNER_A,
          canonicalOwnerStatus: "unknown",
          canonicalOwnerVerified: true,
        }),
      "owner_status_not_allowed",
    );
    assertPolicyError(
      () =>
        prepareTenantWriteContext({
          mode: "active",
          source: "migration_cli",
          targetClassification: "user_owned",
          canonicalOwnerUserId: OWNER_A,
          canonicalOwnerStatus: "provisioning",
          canonicalOwnerVerified: true,
        }),
      "provisioning_owner_not_approved",
    );
    assertPolicyError(
      () =>
        prepareTenantWriteContext({
          mode: "active",
          source: "machine_job",
          targetClassification: "user_owned",
          canonicalOwnerUserId: OWNER_A,
          canonicalOwnerStatus: "disabled",
          canonicalOwnerVerified: true,
        }),
      "owner_status_not_allowed",
    );
    assert.doesNotThrow(() =>
      prepareTenantWriteContext({
        mode: "active",
        source: "migration_cli",
        targetClassification: "user_owned",
        canonicalOwnerUserId: OWNER_A,
        canonicalOwnerStatus: "provisioning",
        canonicalOwnerVerified: true,
        provisioningOwnerApproved: true,
      }),
    );
  });

  it("rejects cross-owner update, reference, and delete fixtures", () => {
    const context = activeUserContext(OWNER_A);
    const actions = [
      () =>
        assertActiveTenantWriteAllowed({
          context,
          operation: "update",
          existingOwnerUserId: OWNER_B,
        }),
      () =>
        assertActiveTenantWriteAllowed({
          context,
          operation: "reference",
          referencedOwnerUserIds: [OWNER_B],
        }),
      () =>
        assertActiveTenantWriteAllowed({
          context,
          operation: "delete",
          existingOwnerUserId: OWNER_B,
        }),
    ];

    for (const action of actions) {
      const error = capturePolicyError(action);
      assert.doesNotMatch(error.message, new RegExp(`${OWNER_A}|${OWNER_B}`));
    }

    assert.doesNotThrow(() =>
      assertActiveTenantWriteAllowed({
        context,
        operation: "update",
        existingOwnerUserId: OWNER_A,
        referencedOwnerUserIds: [OWNER_A],
      }),
    );
  });

  it("makes all-account snapshots owner-specific and preserves legacy-only rows", () => {
    const scopeA = prepareSnapshotWriteScope({
      context: activeUserContext(OWNER_A),
      snapshotDate: "2026-07-10",
      account: "all",
      observedOwnerUserIds: [OWNER_A],
      legacyOnlyPositionCount: 52,
    });
    const repeatedScopeA = prepareSnapshotWriteScope({
      context: activeUserContext(OWNER_A),
      snapshotDate: "2026-07-10",
      account: "all",
      observedOwnerUserIds: [OWNER_A],
      legacyOnlyPositionCount: 52,
    });
    const scopeB = prepareSnapshotWriteScope({
      context: activeUserContext(OWNER_B),
      snapshotDate: "2026-07-10",
      account: "all",
      observedOwnerUserIds: [OWNER_B],
      legacyOnlyPositionCount: 52,
    });

    assert.deepEqual(scopeA.identity, repeatedScopeA.identity);
    assert.notDeepEqual(scopeA.identity, scopeB.identity);
    assert.equal(scopeA.identity.account, "all");
    assert.equal(scopeA.legacyOnlyPositionCount, 52);

    assertPolicyError(
      () =>
        prepareSnapshotWriteScope({
          context: activeUserContext(OWNER_A),
          snapshotDate: "2026-07-10",
          account: "all",
          observedOwnerUserIds: [OWNER_A, OWNER_B],
          legacyOnlyPositionCount: 52,
        }),
      "snapshot_owner_integrity",
    );
  });
});

function activeUserContext(ownerUserId) {
  return prepareTenantWriteContext({
    mode: "active",
    source: "session",
    targetClassification: "user_owned",
    canonicalOwnerUserId: ownerUserId,
    canonicalOwnerStatus: "active",
    canonicalOwnerVerified: true,
  });
}

function assertPolicyError(action, expectedCode) {
  const error = capturePolicyError(action);
  assert.equal(error.code, expectedCode);
  assert.doesNotMatch(error.message, /[0-9a-f]{8}-[0-9a-f-]{27,}/i);
}

function capturePolicyError(action) {
  let caught = null;
  try {
    action();
  } catch (error) {
    caught = error;
  }

  assert.ok(caught instanceof TenantWritePolicyError);
  return caught;
}

function discoverDmlPaths() {
  return [join(ROOT, "src"), join(ROOT, "scripts")]
    .flatMap(walkFiles)
    .filter((path) => !REHEARSAL_ONLY_DML_PATHS.has(relativePath(path)))
    .filter((path) => {
      const source = readFileSync(path, "utf8");
      return (
        RAW_SQL_DML_PATTERN.test(source) || /\bselect\s+(?:apply_native_portfolio_(?:tenant_)?mutation|apply_native_trade_revision|cancel_native_operation|record_snapshot_cutoff_fx)\s*\(/i.test(source) ||
        (DB_IMPORT_PATTERN.test(source) && DRIZZLE_DML_PATTERN.test(source))
      );
    })
    .map(relativePath);
}

function walkFiles(root) {
  const files = [];
  for (const entry of readdirSync(root)) {
    const path = join(root, entry);
    if (statSync(path).isDirectory()) {
      files.push(...walkFiles(path));
    } else if (path.endsWith(".ts") || path.endsWith(".mjs")) {
      files.push(path);
    }
  }
  return files;
}

function walkProductRuntimeFiles(root) {
  const files = [];
  for (const entry of readdirSync(root)) {
    const path = join(root, entry);
    if (statSync(path).isDirectory()) {
      files.push(...walkProductRuntimeFiles(path));
    } else if (path.endsWith(".ts") || path.endsWith(".tsx")) {
      files.push(path);
    }
  }
  return files;
}

function relativePath(path) {
  return relative(ROOT, path).split(sep).join("/");
}
